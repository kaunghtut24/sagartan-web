# Backend migration: process-per-request spike → persistent llama-server

## Status

| | Current (spike) | Planned (target) |
|---|---|---|
| Backend id | `raj-mtmd` | `raj-server` (new; spike stays selectable) |
| Binary | `runtime/bin/llama/llama-mtmd-cli.exe` | `runtime/bin/llama/llama-server.exe` (same download) |
| Lifetime | Spawned per transcription; model loads + unloads every request | Spawned once (lazy, on first use); reused for the server's lifetime |
| Interface | `TranscriptionBackend` (`lib/backends/interface.js`) | **Unchanged** — server, pipeline, and UI do not change |

The spike proved the file→text contract (see README "Verified backend
contract"). Its cost is visible in the structured timings: `backendMs`
includes process start + model load on every call (~30–40 s total for a
~4 s clip on the dev laptop, most of it not audio encoding). The migration
exists to remove exactly that cost — nothing else about behavior changes.

## Contract to verify BEFORE implementing (spike checklist)

The persistent path is **not yet verified**. Do not write the adapter until
these are confirmed on this Windows CPU build with the same GGUF pair:

1. `llama-server.exe -m runtime/models/raj-0.6b/Raj-0.6B-Q8_0.gguf --mmproj runtime/models/raj-0.6b/mmproj-Raj-0.6B-Q8_0.gguf --host 127.0.0.1 --port <ephemeral>` starts and answers `GET /health`.
2. Audio payload format for `POST /v1/chat/completions`: determine empirically which content encoding llama-server accepts for audio (candidate: `input_audio` with base64-encoded WAV, or an `audio_url` data URI). Confirm the request shape against the Raj prompt: user turn containing the audio plus the `<__media__>` marker semantics the server expects.
3. Response parsing: confirm `choices[0].message.content` carries the same `language …<asr_text>…` output, so the existing `<asr_text>` strip (shared parsing helper) applies unchanged.
4. Parameter equivalents: context size, batch/ubatch equivalents, and token caps as server flags (`--ctx-size`, generation `max_tokens` in the request body). Confirm `-c 8192`-class limits hold for the same clips.
5. Long-audio behavior/errors: how the server responds when audio tokens + generation exceed context (error shape → map to a clear HTTP error; segmentation remains future work either way).

## Adapter design (when implemented)

- New file `lib/backends/rajServer.js` implementing `TranscriptionBackend`; register as `'raj-server'` in `lib/backends/index.js`. Keep `'raj-mtmd'` registered as fallback.
- Lifecycle owned by the adapter:
  - Lazy-start on first `transcribe()`; poll `GET /health` until ready (bounded wait, clear timeout error).
  - Single owned child process on an ephemeral localhost port; never expose it beyond 127.0.0.1.
  - Restart once on crash/failed health check; surface `BACKEND_FAILED` if it stays down.
  - Graceful shutdown: kill the child on `SIGINT`/`SIGTERM`/server `close` (register once, idempotent). No orphan `llama-server.exe` after exit — verify explicitly.
- Request path: POST the verified audio payload; reuse the shared `<asr_text>` parsing; measure `backendMs` around the HTTP call only (model load excluded — that is the point).
- `capabilities()` deltas vs spike: `persistent: true`, `executionModel: 'persistent-server'`, same `directInputFormats` (audio still normalized by the pipeline before sending).
- Concurrency stays 1 at the HTTP layer for now; `--parallel` slots are a later tuning knob, not a migration blocker.

## Acceptance tests for the migration

1. Parity: `example.mp3` yields the same transcript via `raj-server` as via `raj-mtmd`.
2. Warm path: second consecutive transcription skips model load (`backendMs` drops vs cold call; `queueWaitMs` unaffected).
3. Endurance: ≥20 sequential transcriptions without crash, hang, or unbounded memory growth.
4. Failure transparency: kill the server child mid-run → next request either transparently restarts it or returns a clear `BACKEND_FAILED`; never hangs until timeout.
5. Shutdown cleanliness: stopping the Node server leaves no orphan `llama-server.exe`.
6. Rollback: `SAGARTAN_BACKEND=raj-mtmd npm start` reproduces spike behavior exactly.

## Explicitly not in this migration

Segmentation of long files, streaming partials, live microphone, diarization,
multi-model picker UI. Those layer onto the same interface later; the
persistent backend is the prerequisite for live/streaming work, which is
why it comes first.

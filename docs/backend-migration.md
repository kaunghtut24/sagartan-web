# Backend migration: process-per-request spike → persistent llama-server

## Status — IMPLEMENTED (2026-12-14)

| | Spike (rollback) | New default |
|---|---|---|
| Backend id | `raj-mtmd` | `raj-server` |
| Binary | `runtime/bin/llama/llama-mtmd-cli.exe` | `runtime/bin/llama/llama-server.exe` (same download) |
| Lifetime | Spawned per transcription; model loads + unloads every request | Spawned once (lazy, on first use); reused for the server's lifetime |
| Interface | `TranscriptionBackend` (`lib/backends/interface.js`) | **Unchanged** — server, pipeline, and UI do not change |
| Selected via | `SAGARTAN_BACKEND=raj-mtmd` | default (`SAGARTAN_BACKEND=raj-server`) |

The persistent backend is implemented in `lib/backends/rajServer.js` and
registered in `lib/backends/index.js`. Both backends share `<asr_text>`
parsing (`lib/backends/common.js`). The HTTP server stops the child on
SIGINT/SIGTERM and on process exit; the adapter also restarts it cleanly if
it dies.

The spike proved the file→text contract (see README "Verified backend
contract"). Its cost is visible in the structured timings: `backendMs`
includes process start + model load on every call (~30–40 s total for a
~4 s clip on the dev laptop, most of it not audio encoding). The migration
exists to remove exactly that cost — nothing else about behavior changes.

## Contract to verify BEFORE implementing (spike checklist)

All items below were **verified by spike on 2026-12-14** before the adapter
was written (Windows, llama.cpp b13171 win-cpu-x64, same GGUF pair):

1. `llama-server.exe -m runtime/models/raj-0.6b/Raj-0.6B-Q8_0.gguf --mmproj runtime/models/raj-0.6b/mmproj-Raj-0.6B-Q8_0.gguf --host 127.0.0.1 --port <ephemeral>` starts and answers `GET /health`.
2. Audio payload format for `POST /v1/chat/completions`: determine empirically which content encoding llama-server accepts for audio (candidate: `input_audio` with base64-encoded WAV, or an `audio_url` data URI). Confirm the request shape against the Raj prompt: user turn containing the audio plus the `<__media__>` marker semantics the server expects.
3. Response parsing: confirm `choices[0].message.content` carries the same `language …<asr_text>…` output, so the existing `<asr_text>` strip (shared parsing helper) applies unchanged.
4. Parameter equivalents: context size, batch/ubatch equivalents, and token caps as server flags (`--ctx-size`, generation `max_tokens` in the request body). Confirm `-c 8192`-class limits hold for the same clips.
5. Long-audio behavior/errors: a 123k-token base64 string-as-text request returned `{"error":{"type":"exceed_context_size_error",...}}` → mapped to `BACKEND_CONTEXT` (HTTP 413); segmentation remains future work either way.

### Verified payload (do not guess — this is what works)

```
POST http://127.0.0.1:<port>/v1/chat/completions
Content-Type: application/json
{
  "messages": [{ "role": "user", "content": [
    { "type": "input_audio", "input_audio": { "data": "<base64 of the audio file>", "format": "<wav|mp3|flac>" } },
    { "type": "text", "text": "<__media__>" }
  ]}],
  "max_tokens": 4096,
  "temperature": 0
}
```
Response: `choices[0].message.content` = `language None<asr_text><transcript>`
— fed through the shared `parseAsrText` helper unchanged.

Rejected alternatives: `audio_url` content type → HTTP 400
`unsupported content[].type`; base64 data URI as plain text content →
`exceed_context_size_error`. `/props` reports `modalities.audio: true`, a
randomized `media_marker`, and `chat_template_caps.supports_typed_content:
false` (the server converts typed media parts to the marker internally).

Measured: `example.mp3` cold request ~13.7 s total (`backendMs` 6.8 s —
model load is excluded from `backendMs`); warm request ~9.6 s
(`backendMs` 5.4 s). Direct warm HTTP calls were ~1.6–2 s. Translations
carried the same Burmese words as the spike (small spacing differences in
CTC tokenization).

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

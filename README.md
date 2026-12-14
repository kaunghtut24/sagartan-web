# SagarTan Web — Windows MVP

A **local, localhost-only** web version of SagarTan's file transcription,
built to run on Windows with nothing but Node.js: pick an audio file →
Transcribe → read/copy the Burmese/English transcript.

This is **not** a port of the macOS app. The Swift app is untouched; this
folder reuses its model choice (Raj 0.6B) and parsing behavior behind a
backend interface so engines can be swapped without touching the UI/server.

## Run

Requires Node.js ≥ 18 on PATH. No `npm install` needed (zero dependencies).

```powershell
cd sagartan-web
npm run download-assets   # once: llama.cpp Windows build + Raj 0.6B GGUF (~875 MB, into ignored runtime/)
npm start                 # http://localhost:3000/
```

Runtime binaries and model files are **downloaded into the ignored
`runtime/` tree** (`runtime/bin/llama/`, `runtime/models/raj-0.6b/`,
`runtime/cache/`, `runtime/tmp/`) and are never committed.

Optional: install ffmpeg (PATH, `FFMPEG_PATH`, or `tools/ffmpeg/ffmpeg.exe`).
With ffmpeg, any decodable format works (normalized to 16 kHz mono WAV with
0.2 s trailing-silence padding, like the native engine). Without ffmpeg,
WAV/MP3/FLAC still work — the backend decodes those itself (magic-byte
sniffed, so mislabeled extensions are fine).

## Configuration (environment variables)

| Variable | Default |
|---|---|
| `PORT` | `3000` |
| `SAGARTAN_BACKEND` | `raj-mtmd` (see "Backends") |
| `SAGARTAN_MODEL` | `runtime/models/raj-0.6b/Raj-0.6B-Q8_0.gguf` |
| `SAGARTAN_MMPROJ` | `runtime/models/raj-0.6b/mmproj-Raj-0.6B-Q8_0.gguf` |
| `LLAMA_MTMD_CLI` | `runtime/bin/llama/llama-mtmd-cli[.exe]` |
| `FFMPEG_PATH` | auto-detected |
| `SAGARTAN_TRANSCRIBE_TIMEOUT_MS` | `600000` |

## HTTP API

- `GET /` — single-page UI.
- `GET /health` — selected backend availability (`ok`, `missing`, `details`, ffmpeg path).
- `GET /capabilities` — schema v1: selected backend capabilities (formats,
  languages, execution model), audio pipeline info, feature flags, limits.
- `POST /transcribe` (multipart field `audio`) → JSON:
  ```json
  { "requestId": "…", "transcript": "…", "modelName": "Raj 0.6B (Qwen3-ASR)",
    "backendId": "raj-mtmd",
    "audio": { "format": "mp3", "formatSource": "sniff", "strategy": "passthrough", "normalizedByFfmpeg": false },
    "timings": { "totalMs": 40210.5, "uploadMs": 3.1, "parseMs": 0.8, "prepareMs": 1.9,
                 "queueWaitMs": 0.4, "transcribeMs": 40180.2, "backendMs": 40175.0,
                 "audioStages": [{ "name": "detect-format", "durationMs": 0.6, "status": "ok" }, …] } }
  ```
  Errors: `{ "requestId": "…", "error": { "code": "…", "message": "…" } }`
  (audio failures also carry `error.details.audioStages`). Every attempt
  emits a structured JSON log line (`transcribe.completed` / `.failed`).

## Layout

```
sagartan-web/
  server.js                    HTTP server: /, /health, /capabilities, POST /transcribe
  lib/backends/
    interface.js               TranscriptionBackend contract (the stable seam)
    index.js                   registry: SAGARTAN_BACKEND -> backend instance
    rajMtmd.js                 Raj via llama-mtmd-cli — TEMPORARY spike (see below)
  lib/audio/
    sniff.js                   magic-byte format detection (wav/mp3/flac)
    ffmpeg.js                  ffmpeg discovery + normalization invocation
    pipeline.js                staged normalization pipeline (detect → decide → execute, timed)
    errors.js
  lib/multipart.js  lib/timing.js
  public/index.html            single-page UI
  scripts/download-assets.mjs  fetches llama.cpp + Raj GGUFs into runtime/
  docs/backend-migration.md    spike → persistent llama-server plan + acceptance tests
  runtime/                     downloaded binaries/models/cache/tmp (gitignored)
  tools/ffmpeg/                optional user-supplied ffmpeg.exe (gitignored)
```

## Backends

The server talks to engines only through the `TranscriptionBackend`
interface (`lib/backends/interface.js`): `checkAvailability()`,
`capabilities()`, `transcribe(audioPath)`. The audio pipeline consumes the
selected backend's `directInputFormats` capability, so passthrough vs.
normalize decisions are backend-driven.

**Current backend `raj-mtmd` is a temporary spike**: it spawns
`llama-mtmd-cli` per request (model reloads every time — visible in
`timings.backendMs`). It proved the Windows file→text path and stays as a
fallback. The planned migration to a persistent `llama-server` backend
behind the same interface — including the contract-verification checklist
and acceptance tests — is documented in
[docs/backend-migration.md](docs/backend-migration.md). To add a backend:
implement the interface, register a factory in `lib/backends/index.js`,
select via `SAGARTAN_BACKEND`. No server/UI/pipeline changes needed.

### Verified spike contract (2026-12-14)

`llama-mtmd-cli -m Raj-0.6B-Q8_0.gguf --mmproj mmproj-… --audio in.mp3 -p "<__media__>" -c 8192 -b 2048 -ub 2048`
exits 0; transcript on stdout as `language None<asr_text><transcript>`
(same parse as `RajEngine.swift`). Test clip `example.mp3`
(freococo/myanmar_asr) → `စစ်ကောင်စီအတွက် လေယာဉ်ဆီရောင်းချဖြန့်ဖြူးပေးနေတဲ့`.

## Known limitations (intentional MVP scope)

- Process-per-request spike backend (~30–40 s for a 4 s clip, mostly model
  reload). Persistent backend is the documented next step.
- One transcription at a time (serialized; `queueWaitMs` in timings).
- Long files may exceed the 8k context; segmentation is future work.
- WAV/MP3/FLAC without ffmpeg; other formats need ffmpeg installed.
- No live microphone, streaming partials, diarization, model picker,
  Gemma cleanup, global hotkey, or paste-at-cursor.

## Out of scope here

Electron/desktop shell, tray, global shortcuts, paste automation,
microphone capture, speaker diarization, cloud services, native port.
The backend interface + pipeline seams are designed so a future desktop
wrapper can host this server/UI unchanged.

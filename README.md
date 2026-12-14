# SagarTan Web — Windows MVP

A **local, localhost-only** web version of SagarTan's transcription,
built to run on Windows with nothing but Node.js:

- **File transcription** — pick a WAV/MP3/FLAC (or any format if ffmpeg is installed) → Transcribe.
- **Microphone transcription** — click Record, speak, click Stop.
- **Copy** the transcript to the clipboard, or **Export** it as `.txt` / `.md`.

All Burmese/English transcription runs locally through Raj 0.6B (Qwen3-ASR)
via llama.cpp. Nothing leaves the machine.

This is **not** a port of the macOS app. The Swift app is untouched; this
folder reuses its model choice (Raj 0.6B) and parsing behavior behind a
backend interface so engines can be swapped without touching the UI/server.

## Quick start (Windows)

1. Install Node.js ≥ 18 from <https://nodejs.org/> (or extract the portable
   build anywhere and put it on PATH).

2. Double-click **`start.bat`** in this folder.

   On first run, `start.bat` will:
   - check Node.js is available,
   - download the llama.cpp Windows build + Raj 0.6B GGUF (~875 MB) into the
     ignored `runtime/` tree (skipped on later runs),
   - start the server and open <http://localhost:3000/> in your default browser.

   To run manually instead:

   ```powershell
   npm run download-assets   # once: llama.cpp Windows build + Raj 0.6B GGUF (~875 MB, into ignored runtime/)
   npm start                 # http://localhost:3000/
   ```

3. Use the page:
   - **Transcribe** a file: pick a WAV/MP3/FLAC, click *Transcribe*, watch the
     upload progress, then read the transcript.
   - **Record** from the mic: click *Record*, speak, click *Stop* (or wait for
     the 5 s auto-cap). The browser asks for microphone permission the first
     time. Audio is captured via `MediaRecorder`, decoded with the Web Audio
     API, and sent to the server as 16-bit PCM WAV.
   - **Copy** the transcript to the clipboard, or **Export .txt / Export .md**.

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
| `SAGARTAN_BACKEND` | `raj-server` (persistent; `raj-mtmd` = spike rollback) |
| `SAGARTAN_MODEL` | `runtime/models/raj-0.6b/Raj-0.6B-Q8_0.gguf` |
| `SAGARTAN_MMPROJ` | `runtime/models/raj-0.6b/mmproj-Raj-0.6B-Q8_0.gguf` |
| `LLAMA_MTMD_CLI` | `runtime/bin/llama/llama-mtmd-cli[.exe]` |
| `FFMPEG_PATH` | auto-detected |
| `SAGARTAN_TRANSCRIBE_TIMEOUT_MS` | `600000` |

## HTTP API

- `GET /` — single-page UI (file picker, Record/Stop, transcript, Copy/Export).
- `GET /favicon.ico` — minimal transparent PNG (keeps DevTools quiet).
- `GET /health` — selected backend availability (`ok`, `missing`, `details`, ffmpeg path).
- `GET /capabilities` — schema v1: selected backend capabilities (formats,
  languages, execution model, `liveMicrophone: true`), audio pipeline info,
  feature flags, limits.
- `POST /transcribe` (multipart field `audio`) → JSON:
  ```json
  { "requestId": "…", "transcript": "…", "modelName": "Raj 0.6B (Qwen3-ASR)",
    "backendId": "raj-mtmd",
    "audio": { "format": "mp3", "formatSource": "sniff", "strategy": "passthrough", "normalizedByFfmpeg": false },
    "timings": { "totalMs": 40210.5, "uploadMs": 3.1, "parseMs": 0.8, "prepareMs": 1.9,
                 "queueWaitMs": 0.4, "transcribeMs": 40180.2, "backendMs": 40175.0,
                 "audioStages": [{ "name": "detect-format", "durationMs": 0.6, "status": "ok" }, …] } }
  ```
  Errors: `{ "requestId": "…", "error": { "code": "…", "message": "…" } }`.
  Audio failures also carry `error.details.audioStages`; empty-transcript
  failures also carry `error.details.rawBackendOutput` (first 2 KB of
  mtmd-cli stdout) to aid diagnosis. Every attempt emits a structured JSON
  log line (`transcribe.completed` / `.failed`).

## Layout

```
sagartan-web/
  start.bat                   one-click launcher (checks Node, downloads assets, starts server, opens browser)
  server.js                   HTTP server: /, /favicon.ico, /health, /capabilities, POST /transcribe
  lib/backends/
    interface.js              TranscriptionBackend contract (the stable seam)
    index.js                  registry: SAGARTAN_BACKEND -> backend instance
    common.js                 shared BackendError + <asr_text> parsing
    rajServer.js              Raj via llama-server - DEFAULT, persistent
    rajMtmd.js                Raj via llama-mtmd-cli - spike rollback (see below)
  lib/audio/
    sniff.js                  magic-byte format detection (wav/mp3/flac)
    ffmpeg.js                 ffmpeg discovery + normalization invocation
    pipeline.js               staged normalization pipeline (detect → decide → execute, timed)
    errors.js
  lib/multipart.js  lib/timing.js
  public/index.html           single-page UI (file + mic + copy + export)
  scripts/download-assets.mjs fetches llama.cpp + Raj GGUFs into runtime/
  docs/backend-migration.md   verified contract, implementation + acceptance tests
  runtime/                    downloaded binaries/models/cache/tmp (gitignored)
  tools/ffmpeg/               optional user-supplied ffmpeg.exe (gitignored)
```

## Backends

The server talks to engines only through the `TranscriptionBackend`
interface (`lib/backends/interface.js`): `checkAvailability()`,
`capabilities()`, `transcribe(audioPath)`. The audio pipeline consumes the
selected backend's `directInputFormats` capability, so passthrough vs.
normalize decisions are backend-driven.

**Default backend `raj-server` is persistent**: it spawns one `llama-server`
process (lazily, on first use) and reuses it — the model loads once instead of
every request. `backendMs` now measures only the HTTP inference call (excludes
model load). Warm transcriptions took ~2 s in testing vs ~40 s for the spike.
`raj-mtmd` (process-per-request `llama-mtmd-cli`) is kept as a rollback/fallback:
`SAGARTAN_BACKEND=raj-mtmd npm start`. The verified contract, implementation
notes and acceptance tests are in
[docs/backend-migration.md](docs/backend-migration.md). To add a backend:
implement the interface, register a factory in `lib/backends/index.js`,
select via `SAGARTAN_BACKEND`. No server/UI/pipeline changes needed.

### Verified contracts (2026-12-14)

`llama-mtmd-cli -m Raj-0.6B-Q8_0.gguf --mmproj mmproj-… --audio in.mp3 -p "<__media__>" -c 8192 -b 2048 -ub 2048`
exits 0; transcript on stdout as `language None<asr_text><transcript>`
(same parse as `RajEngine.swift`). Test clip `example.mp3`
(freococo/myanmar_asr) → `စစ်ကောင်စီအတွက် လေယာဉ်ဆီရောင်းချဖြန့်ဖြူးပေးနေတဲ့`.

## Known limitations (intentional MVP scope)

- First transcription after launch still pays model load (a few seconds),
  hidden from `backendMs` but included in `totalMs`; later ones are warm.
- One transcription at a time (serialized; `queueWaitMs` in timings).
- Long files may exceed the 8k context; segmentation is future work.
- WAV/MP3/FLAC without ffmpeg; other formats need ffmpeg installed.
- Mic recording is capped at 5 s in this MVP; no streaming partials.
- No diarization, model picker, Gemma cleanup, global hotkey, or
  paste-at-cursor.

## Out of scope here

Electron/desktop shell, tray, global shortcuts, paste automation,
speaker diarization, cloud services, native port.
The backend interface + pipeline seams are designed so a future desktop
wrapper can host this server/UI unchanged.

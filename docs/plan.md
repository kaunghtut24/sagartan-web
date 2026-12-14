# SagarTan Web — Plan of Action

## Agent Summary

Build SagarTan as a **local-first web app** on Windows, using **Node.js + browser UI** as the primary interface. The first milestone is a **working file-transcription MVP**. Treat every backend path as a **verification spike first**. Keep the architecture modular so the app can grow into full feature parity with the original desktop app without a rewrite.

---

## 1. Objective

The long-term goal is to reproduce the core user-facing behavior of the original app in a **local browser-based UI**, including:

- file transcription
- microphone transcription
- model selection
- text cleanup / post-processing
- transcript copy/export
- status/progress feedback
- future expansion to other workflows from the original app

The system must remain local-only and should not rely on cloud services.

---

## 2. Current Delivery Target

### Phase 1 — Web MVP
Deliver a minimal Windows-compatible local web app that can:

1. open in the browser at `http://localhost:3000`
2. accept an audio file upload
3. transcribe the file locally
4. display the transcript
5. copy the transcript to clipboard

### Explicitly out of scope for Phase 1

- Electron
- tray icon / menu bar integration
- global hotkeys
- paste-at-cursor into other apps
- live microphone recording
- streaming partial results
- multi-model picker UI
- speaker diarization
- cloud transcription
- native macOS-specific UI behavior

---

## 3. Product Principles

### 3.1 Local-first
Everything runs on the user’s machine.

### 3.2 Windows-first
The current target environment is Windows with Node.js available.

### 3.3 Browser-first
The browser is the primary UI.

### 3.4 Verify before expanding
Do not assume a backend path works until it is proven with a spike.

### 3.5 Modular by design
Keep UI, server, audio preprocessing, and backend execution separated.

### 3.6 Minimal dependencies
Use the smallest practical dependency set for each phase.

---

## 4. Architecture Direction

The recommended structure is:

- **Browser UI**: upload, output, copy, status
- **Node.js server**: request handling, routing, capability reporting
- **Audio layer**: validation and optional normalization
- **Backend adapter**: model/runtime invocation and parsing
- **Runtime assets**: binaries, models, helper scripts, all outside Git

### Core rule
Backend-specific logic must stay behind a narrow adapter interface so it can be replaced later without changing the UI.

---

## 5. Phase 1 Scope

### Included
- local server
- static web UI
- file upload
- local transcription
- transcript display
- copy-to-clipboard
- health/capability endpoints
- clear error messages

### Not included
- microphone capture
- streaming transcription
- model switching
- desktop shell features
- OS-level integration
- cleanup pass
- diarization

---

## 6. Backend Strategy

### Decision rule
No backend path is committed until it is verified on Windows with real input and output.

For any candidate backend, verify:

- what input formats it accepts
- whether it runs on Windows
- what output it returns
- whether output parsing is stable
- whether normalization is required
- whether latency is acceptable for the MVP

If the path fails verification, stop and report the failure clearly.

### Backend adapter requirements
The adapter should:

- prepare invocation arguments
- call the runtime
- parse output
- normalize errors
- return structured results

### Performance note
If the backend reloads the model per request, treat that as acceptable only for the first spike. Plan to replace it later with a persistent backend if needed.

---

## 7. Audio Handling Strategy

The audio layer should be responsible for:

- validating uploads
- checking supported formats
- normalizing when required
- converting to the backend’s expected input form
- returning clear errors for unsupported input

Audio handling must remain independent of the UI and backend adapter.

---

## 8. Server Contract

Suggested endpoints:

- `GET /` — serve the UI
- `GET /health` — confirm server is alive
- `GET /capabilities` — report runtime/model support
- `POST /transcribe` — accept an audio file and return text

Server responsibilities:

- validate input
- enforce size/format limits
- call the backend adapter
- return structured JSON
- avoid embedding backend-specific assumptions in route code

---

## 9. UI Requirements

The UI should stay minimal in Phase 1.

### Required UI elements
- file picker
- Transcribe button
- output area
- Copy button
- visible status/error area

### Later additions
- microphone recording
- progress indicator
- model picker
- cleanup settings
- export actions
- richer state display

---

## 10. Model and Asset Strategy

Model files and runtime binaries are not source code.

### Rules
- keep model/runtime files outside Git
- download or install them into ignored local folders
- detect missing assets at runtime
- report missing assets clearly
- do not silently fail

### Asset layout expectation
Prefer a repo structure that separates:

- application code
- server code
- UI code
- helper scripts
- runtime assets
- downloaded models

---

## 11. Error Handling

The app must distinguish between:

- missing runtime
- missing model files
- unsupported audio format
- invalid upload
- backend timeout
- backend parse failure
- internal server error

Errors should be actionable, not generic.

---

## 12. Performance Tracking

The app should measure and expose:

- upload time
- normalization time
- backend startup time
- inference time
- total request time

These measurements are important for later optimization and backend comparison.

---

## 13. Change Control for Coding Agents

Any coding agent working on this project should follow these rules:

1. **Keep scope small**
   - finish one working slice before broadening

2. **Prove each assumption**
   - do not treat a backend path as valid until verified

3. **Preserve modularity**
   - avoid hard-coding backend logic into the UI or server routes

4. **Report blockers clearly**
   - if a path fails, explain why and stop

5. **Prefer reversible changes**
   - make it easy to swap implementations later

6. **Optimize after correctness**
   - do not spend time on performance before the first working path exists

---

## 14. Definition of Done — Phase 1

Phase 1 is complete when:

- the app runs locally on Windows
- the browser UI opens successfully
- a user can choose an audio file
- the file is transmitted to the server
- the server returns a transcript from a local backend
- the transcript is visible in the UI
- the transcript can be copied
- errors are understandable
- the codebase remains modular and extendable

---

## 15. Definition of Done — Full Goal

The project reaches its final target when the web UI can cover the original app’s major workflows with local-only execution, including:

- file transcription
- microphone transcription
- model selection
- text cleanup
- copy/export
- progress/status feedback
- backend abstraction that supports future model/runtime swaps

A desktop shell may be added later only if it provides clear value. The primary product should remain a web UI.

---

## 16. Immediate Next Step

Implement the Phase 1 web MVP around the verified file-transcription path, keep the backend behind a clean adapter, and document all capability limits directly in the app and repository.
'use strict';
/**
 * Transcription backend interface.
 *
 * Every backend (current or future) implements this contract. The HTTP
 * server and audio pipeline depend only on this interface — never on a
 * concrete engine — so backends can be added, swapped, or removed without
 * touching callers. See lib/backends/index.js for the registry and
 * docs/backend-migration.md for the planned persistent-server backend.
 *
 * @typedef {object} TranscriptionBackend
 * @property {string} id            Stable machine id, e.g. 'raj-mtmd'.
 * @property {string} modelName     Human-readable model label for the UI.
 * @property {() => {ok: boolean, missing: string[], details: object}} checkAvailability
 *   Synchronous presence check for runtime assets (binary, model files).
 *   Must never throw for missing assets; report them in `missing` instead.
 * @property {() => BackendCapabilities} capabilities
 *   Static description used by GET /capabilities and by the audio pipeline.
 * @property {(audioPath: string, options?: object) => Promise<TranscriptionResult>} transcribe
 *   Transcribe an audio file at `audioPath` into text.
 *
 * @typedef {object} BackendCapabilities
 * @property {string} id
 * @property {string} name                  Human-readable backend name.
 * @property {string} modelName
 * @property {boolean} available            Result of the availability check.
 * @property {string[]} missing             Missing assets (empty when available).
 * @property {'file'} kind                  MVP backends transcribe files.
 * @property {string[]} languages           e.g. ['my', 'en'].
 * @property {string[]} directInputFormats  Formats decoded without normalization
 *   ('wav' | 'mp3' | 'flac'); the audio pipeline passes these through when
 *   ffmpeg is unavailable.
 * @property {boolean} streaming            Whether partial results stream.
 * @property {boolean} liveMicrophone       Whether live mic input is supported.
 * @property {boolean} diarization          Whether speaker diarization is supported.
 * @property {boolean} persistent           Whether the engine stays loaded between calls.
 * @property {string} executionModel        e.g. 'process-per-request-spike'.
 *
 * @typedef {object} TranscriptionResult
 * @property {string} text                  Final transcript (never empty on success).
 * @property {string} [raw]                 Raw backend output, for debugging.
 * @property {string} backendId
 * @property {number} [backendMs]           Backend-internal elapsed ms (structured timing).
 */

function assertBackend(impl, registryId) {
  const required = ['checkAvailability', 'capabilities', 'transcribe'];
  for (const method of required) {
    if (!impl || typeof impl[method] !== 'function') {
      throw new Error(
        `Backend "${registryId}" does not implement the TranscriptionBackend ` +
          `interface (missing ${method}()). See lib/backends/interface.js.`
      );
    }
  }
  if (typeof impl.id !== 'string' || !impl.id) {
    throw new Error(`Backend "${registryId}" must expose a non-empty string id.`);
  }
  return impl;
}

module.exports = { assertBackend };

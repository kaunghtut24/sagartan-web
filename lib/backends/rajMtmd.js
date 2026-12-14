'use strict';
/**
 * Raj 0.6B (Qwen3-ASR GGUF) backend — TEMPORARY SPIKE IMPLEMENTATION.
 *
 * This adapter spawns `llama-mtmd-cli` once per transcription
 * (process-per-request). It exists to prove the file→text path on Windows
 * with zero compilation; it is NOT the long-term execution model. The
 * planned migration to a persistent `llama-server` backend behind this same
 * interface is documented in docs/backend-migration.md. Do not build new
 * features on the process-per-request assumption.
 *
 * Verified contract (spike, 2026-12-14; Windows, llama.cpp b13171 win-cpu-x64,
 * Raj-0.6B-Q8_0.gguf + mmproj):
 *   llama-mtmd-cli -m <model.gguf> --mmproj <mmproj.gguf> --audio <file>
 *                  -p "<__media__>" -n 512 -c 8192 -b 2048 -ub 2048
 *   -> exit 0, transcript on stdout, logs on stderr.
 *   stdout: language None<asr_text><transcript>
 * The prompt is deliberately just the media marker: mtmd-cli wraps it in the
 * model's chat template, reproducing the native Swift engine's raw prompt
 * (RajEngine.swift). Parsing mirrors RajEngine.swift: text after
 * "<asr_text>", trimmed.
 *
 * Assets live under the ignored runtime/ tree (downloaded by
 * scripts/download-assets.mjs); env vars can override each path.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const { nowMs } = require('../timing');
const { DIRECT_FORMATS } = require('../audio/sniff');

const WEB_ROOT = path.join(__dirname, '..', '..');
const MODEL_NAME = 'Raj 0.6B (Qwen3-ASR)';
const CONTEXT_TOKENS = 8192;
const MAX_GENERATED_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 600_000;

function resolvePaths() {
  const modelsDir = path.join(WEB_ROOT, 'runtime', 'models', 'raj-0.6b');
  return {
    modelPath:
      process.env.SAGARTAN_MODEL || path.join(modelsDir, 'Raj-0.6B-Q8_0.gguf'),
    mmprojPath:
      process.env.SAGARTAN_MMPROJ ||
      path.join(modelsDir, 'mmproj-Raj-0.6B-Q8_0.gguf'),
    cliPath:
      process.env.LLAMA_MTMD_CLI ||
      path.join(
        WEB_ROOT,
        'runtime',
        'bin',
        'llama',
        process.platform === 'win32' ? 'llama-mtmd-cli.exe' : 'llama-mtmd-cli'
      ),
  };
}

class BackendError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function runCli(cliPath, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const started = nowMs();
    const child = spawn(cliPath, args, { windowsHide: true });
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(
        new BackendError(
          'BACKEND_TIMEOUT',
          `Transcription timed out after ${Math.round(timeoutMs / 1000)} s. ` +
            'The audio may be too long for this MVP (try a shorter clip).',
          504
        )
      );
    }, timeoutMs);

    child.stdout.on('data', (d) => stdoutChunks.push(d));
    child.stderr.on('data', (d) => stderrChunks.push(d));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new BackendError(
          'BACKEND_MISSING',
          `Could not start the transcription binary (${cliPath}): ${err.message}. ` +
            'Run: npm run download-assets',
          503
        )
      );
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks);
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      const backendMs = Math.round((nowMs() - started) * 10) / 10;
      if (code !== 0) {
        const tail = stderr.trim().slice(-1500);
        reject(
          new BackendError(
            'BACKEND_FAILED',
            `Transcription failed (exit code ${code}).` + (tail ? `\n${tail}` : '')
          )
        );
        return;
      }
      resolve({ stdout, stderr, backendMs });
    });
  });
}

function parseOutput(stdout) {
  const raw = stdout.toString('utf8');
  const marker = '<asr_text>';
  const idx = raw.indexOf(marker);
  const text = (idx >= 0 ? raw.slice(idx + marker.length) : raw).trim();
  return { text, raw: raw.trim() };
}

/**
 * Implements the TranscriptionBackend interface (lib/backends/interface.js).
 * The public surface (id/modelName/checkAvailability/capabilities/transcribe)
 * is backend-generic; everything below the adapter boundary is spike-specific.
 */
class RajMtmdBackend {
  constructor() {
    this.id = 'raj-mtmd';
    this.modelName = MODEL_NAME;
    this.paths = resolvePaths();
  }

  checkAvailability() {
    const { cliPath, modelPath, mmprojPath } = this.paths;
    const details = {
      cli: fs.existsSync(cliPath),
      model: fs.existsSync(modelPath),
      mmproj: fs.existsSync(mmprojPath),
      cliPath,
      modelPath,
      mmprojPath,
    };
    const missing = [];
    if (!details.cli) missing.push(`llama-mtmd-cli binary (${cliPath})`);
    if (!details.model) missing.push(`Raj model file (${modelPath})`);
    if (!details.mmproj) missing.push(`Raj mmproj file (${mmprojPath})`);
    return { ok: missing.length === 0, missing, details };
  }

  capabilities() {
    const availability = this.checkAvailability();
    return {
      id: this.id,
      name: 'Raj 0.6B via llama.cpp mtmd-cli (spike)',
      modelName: this.modelName,
      available: availability.ok,
      missing: availability.missing,
      kind: 'file',
      languages: ['my', 'en'],
      directInputFormats: [...DIRECT_FORMATS],
      inputFormatsDescription:
        'WAV/MP3/FLAC decoded directly; other formats via ffmpeg normalization',
      streaming: false,
      liveMicrophone: true,
      diarization: false,
      persistent: false,
      executionModel: 'process-per-request-spike',
      contextTokens: CONTEXT_TOKENS,
      maxGeneratedTokens: MAX_GENERATED_TOKENS,
    };
  }

  /** @returns {Promise<{text: string, raw: string, backendId: string, backendMs: number}>} */
  async transcribe(audioPath, options = {}) {
    const availability = this.checkAvailability();
    if (!availability.ok) {
      throw new BackendError(
        'BACKEND_MISSING',
        'Transcription backend is not installed. Missing: ' +
          availability.missing.join('; ') +
          '. Run: npm run download-assets',
        503
      );
    }

    const timeoutMs =
      Number(options.timeoutMs) || Number(process.env.SAGARTAN_TRANSCRIBE_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    const args = [
      '-m', this.paths.modelPath,
      '--mmproj', this.paths.mmprojPath,
      '--audio', audioPath,
      '-p', '<__media__>',
      '-n', String(MAX_GENERATED_TOKENS),
      '-c', String(CONTEXT_TOKENS),
      '-b', '2048',
      '-ub', '2048', // audio embeddings decoded in one non-causal ubatch (as in RajEngine.swift)
    ];

    const { stdout, backendMs } = await runCli(this.paths.cliPath, args, timeoutMs);
    const { text, raw } = parseOutput(stdout);
    if (!text) {
      const err = new BackendError(
        'EMPTY_TRANSCRIPT',
        'The model returned no text. The audio may be silent, too short, or not speech.'
      );
      // Attach the raw backend output so the server/UI can show what
      // mtmd-cli actually emitted (logs go to stderr; this is stdout).
      err.raw = raw.slice(0, 2000);
      throw err;
    }
    return { text, raw, backendId: this.id, backendMs };
  }
}

module.exports = {
  BackendError,
  RajMtmdBackend,
  resolvePaths,
};

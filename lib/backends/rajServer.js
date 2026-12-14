'use strict';
/**
 * Raj 0.6B persistent backend via llama.cpp `llama-server` (target backend).
 *
 * Implements the same TranscriptionBackend interface (lib/backends/interface.js)
 * as the `raj-mtmd` spike, but keeps ONE server process alive across requests,
 * so the model is loaded once instead of on every transcription. The HTTP
 * server, audio pipeline and UI are unchanged.
 *
 * CONTRACT VERIFIED BY SPIKE (2026-12-14, Windows, llama.cpp b13171 win-cpu-x64,
 * Raj-0.6B-Q8_0.gguf + mmproj, same assets as the spike):
 *   llama-server.exe -m <model> --mmproj <mmproj> --host 127.0.0.1 --port <p> -c 8192
 *   -> GET /health answers 200 {"status":"ok"} once loaded (~0.3 s log time;
 *      allow a bounded startup window).
 *   /props reports modalities.audio = true; chat template is string-only
 *   (supports_typed_content=false) and advertises a randomized media_marker.
 *   POST /v1/chat/completions with a user message whose content is:
 *     [ { type: 'input_audio', input_audio: { data: <base64 WAV>, format: 'wav' } },
 *       { type: 'text', text: '<__media__>' } ]
 *   -> 200 with choices[0].message.content =
 *      "language None<asr_text><transcript>" (same shape as mtmd-cli stdout).
 *   Warm transcriptions took ~1.6-2 s vs ~40 s for the process-per-request spike.
 *   Rejected: audio_url content type ("unsupported content[].type"); base64
 *   data URI as plain text (123k tokens -> exceed_context_size_error).
 * Details and acceptance tests: docs/backend-migration.md.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const { nowMs } = require('../timing');
const { DIRECT_FORMATS, sniffAudioFormat, extensionToFormat } = require('../audio/sniff');
const { BackendError, parseAsrText } = require('./common');

const WEB_ROOT = path.join(__dirname, '..', '..');
const MODEL_NAME = 'Raj 0.6B (Qwen3-ASR)';
const CONTEXT_TOKENS = 8192;
const MAX_GENERATED_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 600_000;
const DEFAULT_READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 500;

function resolvePaths() {
  const modelsDir = path.join(WEB_ROOT, 'runtime', 'models', 'raj-0.6b');
  return {
    modelPath:
      process.env.SAGARTAN_MODEL || path.join(modelsDir, 'Raj-0.6B-Q8_0.gguf'),
    mmprojPath:
      process.env.SAGARTAN_MMPROJ ||
      path.join(modelsDir, 'mmproj-Raj-0.6B-Q8_0.gguf'),
    binPath:
      process.env.SAGARTAN_SERVER_BIN ||
      path.join(
        WEB_ROOT,
        'runtime',
        'bin',
        'llama',
        process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
      ),
  };
}

function checkAvailability(paths) {
  const details = {
    bin: fs.existsSync(paths.binPath),
    model: fs.existsSync(paths.modelPath),
    mmproj: fs.existsSync(paths.mmprojPath),
    binPath: paths.binPath,
    modelPath: paths.modelPath,
    mmprojPath: paths.mmprojPath,
  };
  const missing = [];
  if (!details.bin) missing.push(`llama-server binary (${paths.binPath})`);
  if (!details.model) missing.push(`Raj model file (${paths.modelPath})`);
  if (!details.mmproj) missing.push(`Raj mmproj file (${paths.mmprojPath})`);
  return { ok: missing.length === 0, missing, details };
}

/** Ask the OS for a free localhost port. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class RajServerBackend {
  constructor() {
    this.id = 'raj-server';
    this.modelName = MODEL_NAME;
    this.paths = resolvePaths();
    this.child = null;
    this.port = null;
    this.startPromise = null;
    this.stderrTail = '';
    this.exitedUnexpectedly = false;
    // Idempotent cleanup on normal process exit (no orphan llama-server).
    process.once('exit', () => this.close());
  }

  checkAvailability() {
    return checkAvailability(this.paths);
  }

  capabilities() {
    const availability = this.checkAvailability();
    return {
      id: this.id,
      name: 'Raj 0.6B via llama.cpp llama-server (persistent)',
      modelName: this.modelName,
      available: availability.ok,
      missing: availability.missing,
      kind: 'file',
      languages: ['my', 'en'],
      directInputFormats: [...DIRECT_FORMATS],
      inputFormatsDescription:
        'WAV/MP3/FLAC decoded directly; other formats via ffmpeg normalization',
      streaming: false,
      liveMicrophone: false,
      diarization: false,
      persistent: true,
      executionModel: 'persistent-server',
      contextTokens: CONTEXT_TOKENS,
      maxGeneratedTokens: MAX_GENERATED_TOKENS,
    };
  }

  /** Spawn llama-server once, lazily, and wait until /health is 200. */
  async ensureStarted() {
    if (this.child && !this.exitedUnexpectedly && !this.startPromise) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.#start().catch((err) => {
      this.startPromise = null;
      this.#killChild();
      throw err;
    });
    return this.startPromise;
  }

  async #start() {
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

    this.port = await freePort();
    this.exitedUnexpectedly = false;
    this.stderrTail = '';
    const args = [
      '-m', this.paths.modelPath,
      '--mmproj', this.paths.mmprojPath,
      '--host', '127.0.0.1',
      '--port', String(this.port),
      '-c', String(CONTEXT_TOKENS),
    ];
    const child = spawn(this.paths.binPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    child.on('error', (err) => {
      this.stderrTail += `\n[spawn error] ${err.message}`;
    });
    child.on('exit', () => {
      this.exitedUnexpectedly = true;
      this.child = null;
    });
    child.stderr.on('data', (d) => {
      const chunk = d.toString('utf8');
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.stdout.resume(); // consume so the pipe never fills

    const readyTimeout =
      Number(process.env.SAGARTAN_SERVER_READY_TIMEOUT_MS) || DEFAULT_READY_TIMEOUT_MS;
    const deadline = nowMs() + readyTimeout;
    let lastError = '';
    while (nowMs() < deadline) {
      if (this.exitedUnexpectedly || !this.child) {
        throw new BackendError(
          'BACKEND_FAILED',
          'llama-server exited before becoming ready.' +
            (this.stderrTail ? `\n${this.stderrTail.trim().slice(-1500)}` : '')
        );
      }
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        if (res.ok) return;
        lastError = `HTTP ${res.status}`;
      } catch (err) {
        lastError = err.message;
      }
      await sleep(READY_POLL_MS);
    }
    throw new BackendError(
      'BACKEND_TIMEOUT',
      `llama-server did not become ready within ${Math.round(readyTimeout / 1000)} s ` +
        `(last health error: ${lastError}).` +
        (this.stderrTail ? `\n${this.stderrTail.trim().slice(-1500)}` : ''),
      504
    );
  }

  #killChild() {
    if (this.child) {
      try { this.child.kill(); } catch { /* already gone */ }
      this.child = null;
    }
  }

  /** Stop the process. Idempotent; called on exit and by the HTTP server. */
  close() {
    this.#killChild();
    this.startPromise = null;
    this.exitedUnexpectedly = false;
  }

  /**
   * @returns {Promise<{text: string, raw: string, backendId: string, backendMs: number}>}
   */
  async transcribe(audioPath, options = {}) {
    if (this.exitedUnexpectedly) this.close(); // next call restarts cleanly
    await this.ensureStarted();
    if (!this.child) this.close();

    const timeoutMs =
      Number(options.timeoutMs) || Number(process.env.SAGARTAN_TRANSCRIBE_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    const audioBytes = fs.readFileSync(audioPath);
    const audioData = audioBytes.toString('base64');
    // decoding is by content; report the real format (magic bytes first).
    const audioFormat =
      sniffAudioFormat(audioBytes.subarray(0, 4096)) ||
      extensionToFormat(audioPath) ||
      'wav';
    const body = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'input_audio', input_audio: { data: audioData, format: audioFormat } },
            { type: 'text', text: '<__media__>' },
          ],
        },
      ],
      max_tokens: MAX_GENERATED_TOKENS,
      temperature: 0,
    };

    const started = nowMs();
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      this.close(); // force a clean restart on the next request
      throw new BackendError(
        'BACKEND_FAILED',
        `Could not reach llama-server (${err.message}).` +
          (this.stderrTail ? `\n${this.stderrTail.trim().slice(-1500)}` : '')
      );
    }
    const backendMs = Math.round((nowMs() - started) * 10) / 10;
    let payload;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const e = (payload && payload.error) || {};
      const code = e.type === 'exceed_context_size_error' ? 'BACKEND_CONTEXT' : 'BACKEND_FAILED';
      throw new BackendError(
        code,
        `llama-server returned HTTP ${res.status}: ${e.message || 'unknown error'}`,
        code === 'BACKEND_CONTEXT' ? 413 : 502
      );
    }

    const content =
      payload && payload.choices && payload.choices[0] && payload.choices[0].message
        ? payload.choices[0].message.content
        : '';
    const { text, raw } = parseAsrText(content);
    if (!text) {
      const err = new BackendError(
        'EMPTY_TRANSCRIPT',
        'The model returned no text. The audio may be silent, too short, or not speech.'
      );
      err.raw = raw.slice(0, 2000);
      throw err;
    }
    return { text, raw, backendId: this.id, backendMs };
  }
}

module.exports = { RajServerBackend, resolvePaths, checkAvailability };

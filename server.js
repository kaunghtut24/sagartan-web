'use strict';
/**
 * SagarTan Web — Windows MVP server (plain Node.js, zero dependencies).
 *
 *   GET  /            single-page UI (public/index.html)
 *   GET  /health      selected-backend availability diagnostics
 *   GET  /capabilities backend + audio + feature capabilities (schema v1)
 *   POST /transcribe  multipart audio upload -> { transcript, timings, ... }
 *
 * The server depends only on the generic backend interface
 * (lib/backends/interface.js) and the audio normalization pipeline
 * (lib/audio/pipeline.js). The concrete engine is selected at startup via
 * SAGARTAN_BACKEND (default 'raj-server', the persistent llama-server
 * backend - see docs/backend-migration.md; use 'raj-mtmd' to roll back to
 * the process-per-request spike).
 *
 * Every transcription response carries structured timings:
 *   { totalMs, uploadMs, parseMs, prepareMs, queueWaitMs, transcribeMs,
 *     backendMs, audioStages: [{name, durationMs, status}] }
 * and a matching JSON log line is written to stdout.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const backends = require('./lib/backends');
const { findFfmpeg, TRAILING_SILENCE_PAD_MS } = require('./lib/audio/ffmpeg');
const { prepareAudio } = require('./lib/audio/pipeline');
const { parseSingleFile } = require('./lib/multipart');
const { elapsedSince, nowMs } = require('./lib/timing');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 512 * 1024 * 1024; // 512 MB upload cap
const TRANSCRIBE_TIMEOUT_MS =
  Number(process.env.SAGARTAN_TRANSCRIBE_TIMEOUT_MS) || 600_000;
const INDEX_HTML = path.join(__dirname, 'public', 'index.html');
const RUNTIME_TMP = path.join(__dirname, 'runtime', 'tmp');

let backend;
try {
  backend = backends.getBackend(process.env.SAGARTAN_BACKEND || backends.DEFAULT_BACKEND);
} catch (err) {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
}

// One transcription at a time: the current spike backend is
// process-per-request; the queue also bounds memory for future backends.
let transcriptionChain = Promise.resolve();
function serialize(fn) {
  const run = transcriptionChain.then(fn, fn);
  transcriptionChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function logEvent(fields) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), ...fields }) + '\n');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, err, requestId) {
  const error = { code: err.code || 'INTERNAL_ERROR', message: String(err.message || err) };
  const details = {};
  if (err.audioStages) details.audioStages = err.audioStages;
  if (err.raw) details.rawBackendOutput = err.raw;
  if (Object.keys(details).length) error.details = details;
  sendJson(res, err.status || 500, { requestId, error });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_BODY_BYTES) {
        reject(
          Object.assign(new Error('Uploaded file is too large (max 512 MB).'), {
            code: 'UPLOAD_TOO_LARGE',
            status: 413,
          })
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleTranscribe(req, res) {
  const requestId = crypto.randomUUID();
  const timings = {};
  const totalStart = nowMs();
  let workDir = null;

  const fail = (err) => {
    timings.totalMs = elapsedSince(totalStart);
    logEvent({
      event: 'transcribe.failed',
      requestId,
      backendId: backend.id,
      code: err.code || 'INTERNAL_ERROR',
      timings,
    });
    sendError(res, err, requestId);
  };

  try {
    let phaseStart = nowMs();
    const body = await readBody(req);
    timings.uploadMs = elapsedSince(phaseStart);

    phaseStart = nowMs();
    const file = parseSingleFile(body, req.headers['content-type']);
    timings.parseMs = elapsedSince(phaseStart);
    if (!file || !file.filename) {
      return fail(
        Object.assign(
          new Error('No audio file was uploaded (expected a file field named "audio").'),
          { code: 'NO_FILE', status: 400 }
        )
      );
    }
    if (!file.data || file.data.length === 0) {
      return fail(
        Object.assign(new Error('The uploaded file is empty.'), {
          code: 'EMPTY_FILE',
          status: 400,
        })
      );
    }

    phaseStart = nowMs();
    fs.mkdirSync(RUNTIME_TMP, { recursive: true });
    workDir = fs.mkdtempSync(path.join(RUNTIME_TMP, 'req-'));
    const inputPath = path.join(workDir, 'upload');
    fs.writeFileSync(inputPath, file.data);
    const capabilities = backend.capabilities();
    const prepared = prepareAudio(inputPath, file.filename, workDir, {
      directFormats: capabilities.directInputFormats,
    });
    timings.prepareMs = elapsedSince(phaseStart);
    timings.audioStages = prepared.stages;

    const queuedAt = nowMs();
    const result = await serialize(async () => {
      timings.queueWaitMs = elapsedSince(queuedAt);
      const inferenceStart = nowMs();
      const outcome = await backend.transcribe(prepared.path, {
        timeoutMs: TRANSCRIBE_TIMEOUT_MS,
      });
      timings.transcribeMs = elapsedSince(inferenceStart);
      if (typeof outcome.backendMs === 'number') timings.backendMs = outcome.backendMs;
      return outcome;
    });

    timings.totalMs = elapsedSince(totalStart);
    logEvent({
      event: 'transcribe.completed',
      requestId,
      backendId: backend.id,
      transcriptChars: result.text.length,
      timings,
    });
    sendJson(res, 200, {
      requestId,
      transcript: result.text,
      modelName: backend.modelName,
      backendId: backend.id,
      audio: {
        format: prepared.format,
        formatSource: prepared.formatSource,
        strategy: prepared.strategy,
        normalizedByFfmpeg: prepared.normalized,
      },
      timings,
    });
  } catch (err) {
    if (err && err.audioStages && !timings.audioStages) {
      timings.audioStages = err.audioStages;
    }
    fail(err);
  } finally {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function handleHealth(res) {
  const availability = backend.checkAvailability();
  sendJson(res, 200, {
    ok: availability.ok,
    backendId: backend.id,
    modelName: backend.modelName,
    executionModel: backend.capabilities().executionModel,
    missing: availability.missing,
    details: availability.details,
    ffmpeg: findFfmpeg(),
  });
}

function handleCapabilities(res) {
  const capabilities = backend.capabilities();
  const ffmpegPath = findFfmpeg();
  sendJson(res, 200, {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    selectedBackend: backend.id,
    availableBackends: backends.availableBackendIds(),
    backends: [capabilities],
    audio: {
      ffmpeg: { found: Boolean(ffmpegPath), path: ffmpegPath },
      directInputFormats: capabilities.directInputFormats,
      normalizationTarget: 'wav, 16 kHz, mono',
      trailingSilencePadMs: TRAILING_SILENCE_PAD_MS,
    },
    features: {
      fileTranscription: true,
      copyToClipboard: true,
      liveMicrophone: true,
      streamingPartials: false,
      speakerDiarization: false,
      backendSelectionUI: false,
      textCleanup: false,
    },
    limits: {
      maxUploadBytes: MAX_BODY_BYTES,
      concurrency: 1,
      transcribeTimeoutMs: TRANSCRIBE_TIMEOUT_MS,
    },
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(INDEX_HTML);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length,
      });
      res.end(html);
    } else if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      // Minimal 1x1 transparent PNG so browsers stop 404ing.
      const ico = Buffer.from(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4' +
          '890000000d49444154789c63000100000005000100c00cf80000000049454e44ae426082',
        'hex'
      );
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': ico.length,
        'Cache-Control': 'no-cache',
      });
      res.end(ico);
    } else if (req.method === 'GET' && url.pathname === '/health') {
      handleHealth(res);
    } else if (req.method === 'GET' && url.pathname === '/capabilities') {
      handleCapabilities(res);
    } else if (req.method === 'POST' && url.pathname === '/transcribe') {
      await handleTranscribe(req, res);
    } else {
      sendError(
        res,
        Object.assign(new Error(`Not found: ${req.method} ${url.pathname}`), {
          code: 'NOT_FOUND',
          status: 404,
        }),
        null
      );
    }
  } catch (err) {
    sendError(res, err, null);
  }
});

server.listen(PORT, HOST, () => {
  const availability = backend.checkAvailability();
  const capabilities = backend.capabilities();
  logEvent({
    event: 'server.listening',
    url: `http://${HOST}:${PORT}/`,
    backendId: backend.id,
    modelName: backend.modelName,
    executionModel: capabilities.executionModel,
    backendAvailable: availability.ok,
  });
  console.log(`SagarTan Web listening on http://${HOST}:${PORT}/`);
  console.log(`Backend: ${backend.id} (${backend.modelName}) — ${capabilities.executionModel}`);
  if (capabilities.executionModel.includes('spike')) {
    console.log('NOTE: process-per-request spike execution; see docs/backend-migration.md.');
  }
  if (!availability.ok) {
    console.log('WARNING: transcription backend is incomplete. Missing:');
    for (const item of availability.missing) console.log(`  - ${item}`);
    console.log('Run: npm run download-assets');
  }
  const ffmpegPath = findFfmpeg();
  console.log(
    ffmpegPath
      ? `ffmpeg: ${ffmpegPath} (inputs will be normalized to 16 kHz mono WAV)`
      : 'ffmpeg: not found (backend-supported formats are passed directly)'
  );
});

// Graceful shutdown: stop any persistent backend process (no orphans).
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent({ event: 'server.shutdown', signal, backendId: backend.id });
  try {
    if (typeof backend.close === 'function') backend.close();
  } catch { /* ignore cleanup errors */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

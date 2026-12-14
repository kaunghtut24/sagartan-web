'use strict';
/**
 * Reusable audio normalization pipeline.
 *
 * The pipeline is a small ordered list of stages operating on a shared
 * context object. Each stage is timed and recorded, so callers get a
 * structured stage breakdown (`{name, durationMs, status}`) on both success
 * and failure (attached to the thrown error as `err.audioStages`).
 *
 * Stages:
 *   1. detect-format  — sniff magic bytes (preferred), fall back to extension
 *   2. decide         — ffmpeg present → normalize; else direct format → passthrough;
 *                       else reject with an actionable error
 *   3. execute        — ffmpeg conversion to 16 kHz mono WAV, or byte passthrough
 *
 * The passthrough format set is a *backend capability*, not a pipeline
 * constant: callers pass `directFormats` from the selected backend's
 * `capabilities()` (see lib/backends). Future stages (gain normalization,
 * resampling for a different backend, streaming chunks for live capture)
 * can be inserted into `this.stages` without changing callers.
 *
 * Verified backend contract (llama.cpp mtmd/miniaudio): WAV/MP3/FLAC decode
 * in-process and are resampled to the model's 16 kHz; anything else needs
 * ffmpeg normalization first.
 */
const fs = require('fs');
const path = require('path');

const { AudioError } = require('./errors');
const { findFfmpeg, runFfmpegNormalize } = require('./ffmpeg');
const { DIRECT_FORMATS, extensionToFormat, sniffAudioFormat } = require('./sniff');
const { nowMs } = require('../timing');

const FORMAT_EXTENSIONS = { wav: '.wav', mp3: '.mp3', flac: '.flac' };

function readHeaderBytes(filePath, maxBytes = 4096) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

class NormalizationPipeline {
  /**
   * @param {object} [options]
   * @param {string[]} [options.directFormats] formats the backend decodes directly
   * @param {string|null} [options.ffmpegPath] override discovery (null = auto-detect;
   *   pass `false` to force-disable ffmpeg, e.g. in tests)
   */
  constructor(options = {}) {
    this.directFormats = options.directFormats || DIRECT_FORMATS;
    this.ffmpegPath =
      options.ffmpegPath === false ? null : options.ffmpegPath || findFfmpeg();
    this.stages = [
      { name: 'detect-format', run: (ctx) => this.#detectFormat(ctx) },
      { name: 'decide', run: (ctx) => this.#decide(ctx) },
      { name: 'execute', run: (ctx) => this.#execute(ctx) },
    ];
  }

  #detectFormat(ctx) {
    const sniffed = sniffAudioFormat(readHeaderBytes(ctx.inputPath));
    const byExtension = extensionToFormat(ctx.originalName);
    ctx.format = sniffed || byExtension;
    ctx.formatSource = sniffed ? 'sniff' : byExtension ? 'extension' : 'none';
  }

  #decide(ctx) {
    if (this.ffmpegPath) {
      ctx.strategy = 'ffmpeg-normalize';
    } else if (ctx.format && this.directFormats.includes(ctx.format)) {
      ctx.strategy = 'passthrough';
    } else {
      ctx.strategy = 'reject';
      const ext = ctx.originalName
        ? (path.extname(ctx.originalName).toLowerCase() || '(no extension)')
        : '(unknown)';
      const directList = this.directFormats.map((f) => f.toUpperCase()).join('/');
      throw new AudioError(
        'UNSUPPORTED_AUDIO_FORMAT',
        `Audio format "${ext}" is not supported by the transcription backend, ` +
          'and ffmpeg was not found to convert it. Install ffmpeg ' +
          '(add it to PATH, set FFMPEG_PATH, or place ffmpeg.exe in sagartan-web/tools/ffmpeg/), ' +
          `or provide a ${directList} file.`,
        415
      );
    }
  }

  #execute(ctx) {
    if (ctx.strategy === 'ffmpeg-normalize') {
      ctx.outputPath = path.join(ctx.workDir, 'audio.wav');
      runFfmpegNormalize(this.ffmpegPath, ctx.inputPath, ctx.outputPath);
    } else {
      ctx.outputPath = path.join(
        ctx.workDir,
        `audio${FORMAT_EXTENSIONS[ctx.format] || '.bin'}`
      );
      fs.copyFileSync(ctx.inputPath, ctx.outputPath);
    }
  }

  /**
   * @param {string} inputPath uploaded file on disk
   * @param {string} originalName client filename (extension fallback)
   * @param {string} workDir scratch directory for this request
   * @returns {{path: string, format: string|null, formatSource: string,
   *   strategy: string, normalized: boolean, ffmpegPath: string|null,
   *   stages: Array<{name: string, durationMs: number, status: string}>}}
   */
  prepare(inputPath, originalName, workDir) {
    const ctx = {
      inputPath,
      originalName: originalName || '',
      workDir,
      format: null,
      formatSource: 'none',
      strategy: null,
      outputPath: null,
    };
    const stageResults = [];
    try {
      for (const stage of this.stages) {
        const started = nowMs();
        try {
          stage.run(ctx);
          stageResults.push({
            name: stage.name,
            durationMs: Math.round((nowMs() - started) * 10) / 10,
            status: 'ok',
          });
        } catch (err) {
          stageResults.push({
            name: stage.name,
            durationMs: Math.round((nowMs() - started) * 10) / 10,
            status: 'failed',
          });
          throw err;
        }
      }
    } catch (err) {
      // Attach structured stage timings so HTTP error responses stay diagnostic.
      if (err instanceof AudioError) err.audioStages = stageResults;
      throw err;
    }
    return {
      path: ctx.outputPath,
      format: ctx.format,
      formatSource: ctx.formatSource,
      strategy: ctx.strategy,
      normalized: ctx.strategy === 'ffmpeg-normalize',
      ffmpegPath: this.ffmpegPath,
      stages: stageResults,
    };
  }
}

/** Convenience one-shot used by the HTTP server. */
function prepareAudio(inputPath, originalName, workDir, options = {}) {
  return new NormalizationPipeline(options).prepare(inputPath, originalName, workDir);
}

module.exports = {
  AudioError,
  NormalizationPipeline,
  prepareAudio,
};

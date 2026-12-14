'use strict';
/**
 * ffmpeg discovery + invocation for audio normalization.
 *
 * Normalization target: WAV, 16 kHz, mono, plus 0.2 s trailing silence
 * (the native engine pads 3,200 samples at 16 kHz for the same reason —
 * an abrupt stop otherwise clips the last syllable; see RajEngine.swift).
 *
 * Discovery order:
 *   1. $FFMPEG_PATH
 *   2. <web-root>/tools/ffmpeg/ffmpeg(.exe)
 *   3. `ffmpeg` on PATH
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const { AudioError } = require('./errors');

const WEB_ROOT = path.join(__dirname, '..', '..');
const TRAILING_SILENCE_PAD_MS = 200;

function findFfmpeg() {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(WEB_ROOT, 'tools', 'ffmpeg', exeName),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const probe = spawnSync(
    process.platform === 'win32' ? 'where' : 'which',
    ['ffmpeg'],
    { encoding: 'utf8', windowsHide: true }
  );
  if (probe.status === 0 && probe.stdout && probe.stdout.trim()) {
    return probe.stdout.split(/\r?\n/)[0].trim();
  }
  return null;
}

function buildNormalizeArgs(inputPath, outputPath) {
  return [
    '-v', 'error',
    '-i', inputPath,
    '-af', `apad=pad_dur=${TRAILING_SILENCE_PAD_MS / 1000}`,
    '-ar', '16000',
    '-ac', '1',
    '-y', outputPath,
  ];
}

function runFfmpegNormalize(ffmpegPath, inputPath, outputPath) {
  const result = spawnSync(ffmpegPath, buildNormalizeArgs(inputPath, outputPath), {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) {
    throw new AudioError(
      'FFMPEG_FAILED',
      `Could not run ffmpeg (${ffmpegPath}): ${result.error.message}`,
      502
    );
  }
  if (result.status !== 0) {
    const tail = (result.stderr || '').trim().slice(-1500);
    throw new AudioError(
      'FFMPEG_FAILED',
      'ffmpeg could not decode this audio file.' + (tail ? `\n${tail}` : ''),
      502
    );
  }
  return outputPath;
}

module.exports = {
  TRAILING_SILENCE_PAD_MS,
  buildNormalizeArgs,
  findFfmpeg,
  runFfmpegNormalize,
};

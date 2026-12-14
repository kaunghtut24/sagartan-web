'use strict';
/**
 * Audio format detection.
 *
 * `sniffAudioFormat` identifies formats by magic bytes — the same checks the
 * transcription backend (llama.cpp mtmd/miniaudio) performs: WAV (RIFF/WAVE),
 * MP3 (ID3 tag or MPEG frame sync), FLAC (fLaC). Sniffing takes precedence
 * over the filename extension so mislabeled files still route correctly.
 *
 * The formats returned here are exactly the formats the current backend can
 * decode directly; the pipeline treats them as its default passthrough set
 * (a future backend can pass its own `directFormats`).
 */
const DIRECT_FORMATS = ['wav', 'mp3', 'flac'];

const EXTENSION_FORMATS = {
  '.wav': 'wav',
  '.mp3': 'mp3',
  '.flac': 'flac',
};

/** @returns {'wav'|'mp3'|'flac'|null} */
function sniffAudioFormat(buf) {
  if (!buf || buf.length < 4) return null;
  const ascii = (from, to) => buf.toString('ascii', from, to);
  if (buf.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (buf.length >= 3 && ascii(0, 3) === 'ID3') return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  return null;
}

/** @returns {'wav'|'mp3'|'flac'|null} format implied by a filename, if any */
function extensionToFormat(filename) {
  if (!filename) return null;
  const dot = filename.lastIndexOf('.');
  if (dot === -1) return null;
  return EXTENSION_FORMATS[filename.slice(dot).toLowerCase()] || null;
}

module.exports = { DIRECT_FORMATS, extensionToFormat, sniffAudioFormat };

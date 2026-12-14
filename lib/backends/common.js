'use strict';
/** Shared helpers for backend adapters. */

class BackendError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Parse the Raj output string: everything after "<asr_text>", trimmed.
 * Both the process-per-request spike (stdout) and the persistent server
 * (choices[0].message.content) emit the same `language …<asr_text>…` shape.
 */
function parseAsrText(raw) {
  const source = raw == null ? '' : String(raw);
  const marker = '<asr_text>';
  const idx = source.indexOf(marker);
  return {
    text: (idx >= 0 ? source.slice(idx + marker.length) : source).trim(),
    raw: source.trim(),
  };
}

module.exports = { BackendError, parseAsrText };

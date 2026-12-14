'use strict';

class AudioError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
    // Populated by the pipeline runner: [{name, durationMs, status}]
    this.audioStages = null;
  }
}

module.exports = { AudioError };

'use strict';
/**
 * Small structured-timing helpers shared by the server and the audio pipeline.
 * All durations are milliseconds (floats rounded to 0.1 ms in snapshots).
 */
const { performance } = require('perf_hooks');

function nowMs() {
  return performance.now();
}

function elapsedSince(startMs) {
  return Math.round((performance.now() - startMs) * 10) / 10;
}

/**
 * Sequential stage timer: each `mark(name)` records the time since the
 * previous mark (or construction). Used for per-request phase timings and
 * per-stage pipeline timings.
 */
class StageTimer {
  constructor() {
    this._start = nowMs();
    this._last = this._start;
    this.marks = [];
  }

  mark(name) {
    const t = nowMs();
    const durationMs = Math.round((t - this._last) * 10) / 10;
    this.marks.push({ name, durationMs });
    this._last = t;
    return durationMs;
  }

  totalMs() {
    return Math.round((nowMs() - this._start) * 10) / 10;
  }
}

module.exports = { StageTimer, elapsedSince, nowMs };

'use strict';
/**
 * Backend registry.
 *
 * To add a backend:
 *   1. Implement the TranscriptionBackend interface (./interface.js) in a new
 *      file in this directory.
 *   2. Register a factory below under a stable id.
 *   3. Select it with SAGARTAN_BACKEND=<id> (default: 'raj-mtmd').
 * No server, pipeline, or UI changes are required.
 *
 * The planned persistent llama-server backend (docs/backend-migration.md)
 * will register here as e.g. 'raj-server' and share Raj model files with
 * 'raj-mtmd'; the spike stays selectable as a fallback.
 */
const { assertBackend } = require('./interface');
const { RajMtmdBackend } = require('./rajMtmd');

const FACTORIES = {
  'raj-mtmd': () => new RajMtmdBackend(),
};

function availableBackendIds() {
  return Object.keys(FACTORIES);
}

function getBackend(id = 'raj-mtmd') {
  const factory = FACTORIES[id];
  if (!factory) {
    throw new Error(
      `Unknown transcription backend "${id}". ` +
        `Available backends: ${availableBackendIds().join(', ')}. ` +
        'Set SAGARTAN_BACKEND to one of them.'
    );
  }
  return assertBackend(factory(), id);
}

module.exports = { availableBackendIds, getBackend };

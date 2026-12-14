'use strict';
/**
 * Backend registry.
 *
 * To add a backend:
 *   1. Implement the TranscriptionBackend interface (./interface.js) in a new
 *      file in this directory.
 *   2. Register a factory below under a stable id.
 *   3. Select it with SAGARTAN_BACKEND=<id> (default: 'raj-server').
 * No server, pipeline, or UI changes are required.
 *
 * 'raj-server' (persistent llama-server) is the default; 'raj-mtmd' is the
 * process-per-request spike kept as a rollback/fallback. Both share the same
 * Raj GGUF pair. See docs/backend-migration.md.
 */
const { assertBackend } = require('./interface');
const { RajMtmdBackend } = require('./rajMtmd');
const { RajServerBackend } = require('./rajServer');

const FACTORIES = {
  'raj-server': () => new RajServerBackend(),
  'raj-mtmd': () => new RajMtmdBackend(),
};

const DEFAULT_BACKEND = 'raj-server';

function availableBackendIds() {
  return Object.keys(FACTORIES);
}

function getBackend(id = DEFAULT_BACKEND) {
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

module.exports = { availableBackendIds, getBackend, DEFAULT_BACKEND };

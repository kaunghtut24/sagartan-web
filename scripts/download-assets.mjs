#!/usr/bin/env node
/**
 * Downloads local runtime assets into the IGNORED runtime/ tree (skips files
 * already present). Nothing downloaded here is ever committed:
 *
 *   runtime/bin/llama/            llama.cpp Windows CPU build (b13171)
 *   runtime/models/raj-0.6b/      Raj 0.6B GGUF + mmproj
 *   runtime/cache/                download staging (e.g. llama.zip)
 *
 * Model URLs match ASRModel "raj-0.6b-gguf" in ../SagarTan/Models/ModelCatalog.swift
 * (repo aungzaythant/Raj-0.6B, subfolder gguf); the llama.cpp zip is the official
 * ggml-org Windows CPU release (the same project Packages/LlamaCpp wraps for macOS).
 * The zip is extracted with tar.exe (bsdtar ships with Windows 10+ and reads zip
 * archives); if that is unavailable, extract runtime/cache/llama.zip manually
 * into runtime/bin/llama/.
 *
 * Usage: npm run download-assets [--force]
 */
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = path.join(WEB_ROOT, 'runtime');
const FORCE = process.argv.includes('--force');

const LLAMA_ZIP_URL =
  'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cpu-x64.zip';

const MODEL_FILES = [
  {
    url: 'https://huggingface.co/aungzaythant/Raj-0.6B/resolve/main/gguf/Raj-0.6B-Q8_0.gguf',
    dest: path.join(RUNTIME, 'models', 'raj-0.6b', 'Raj-0.6B-Q8_0.gguf'),
    expectedSize: 639442816,
  },
  {
    url: 'https://huggingface.co/aungzaythant/Raj-0.6B/resolve/main/gguf/mmproj-Raj-0.6B-Q8_0.gguf',
    dest: path.join(RUNTIME, 'models', 'raj-0.6b', 'mmproj-Raj-0.6B-Q8_0.gguf'),
    expectedSize: 207941216,
  },
];

async function download(url, dest, expectedSize) {
  if (!FORCE && existsSync(dest) && statSync(dest).size > 0) {
    console.log(`skip (present): ${dest}`);
    return;
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  console.log(`downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  const size = statSync(dest).size;
  console.log(`  saved ${dest} (${size} bytes)`);
  if (expectedSize && size !== expectedSize) {
    throw new Error(`size mismatch for ${dest}: got ${size}, expected ${expectedSize}`);
  }
}

async function downloadLlama() {
  const llamaDir = path.join(RUNTIME, 'bin', 'llama');
  const cli = path.join(llamaDir, process.platform === 'win32' ? 'llama-mtmd-cli.exe' : 'llama-mtmd-cli');
  if (!FORCE && existsSync(cli)) {
    console.log(`skip (present): ${cli}`);
    return;
  }
  const cacheDir = path.join(RUNTIME, 'cache');
  mkdirSync(llamaDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  const zipPath = path.join(cacheDir, 'llama.zip');
  await download(LLAMA_ZIP_URL, zipPath, null);
  const tar = spawnSync('tar.exe', ['-xf', zipPath, '-C', llamaDir], { stdio: 'inherit' });
  if (tar.status !== 0) {
    console.error(
      `tar.exe could not extract ${zipPath}. Extract it manually into ${llamaDir} ` +
        '(e.g. Expand-Archive in PowerShell).'
    );
    process.exitCode = 1;
    return;
  }
  rmSync(zipPath, { force: true });
  console.log(`llama.cpp extracted to ${llamaDir}`);
}

for (const file of MODEL_FILES) {
  await download(file.url, file.dest, file.expectedSize);
}
await downloadLlama();
console.log('Done. Start the server with: npm start');

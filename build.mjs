// Builds the unpacked extension in extension/:
//   dist/    the service worker, offscreen document and pages, bundled with esbuild
//            (transformers.js imports onnxruntime-web by bare name, so a bundler is needed)
//   vendor/  the ONNX runtime's WASM files, so nothing loads from a CDN
//   models/  whisper-base (int8, word timestamps), about 77 MB
// The build never downloads the model. It uses extension/models when the files are there
// (npm run fetch-model puts them there), or copies them from SHOW_AND_TELL_MODELS, a folder
// holding onnx-community/whisper-base_timestamped.
//
//   npm install && npm run fetch-model && npm run build

import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, MODEL } from './scripts/model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.join(here, 'extension');
const MODEL_FILES = Object.keys(FILES);

await build({
  absWorkingDir: here,
  entryPoints: {
    background: 'src/background.js',
    offscreen: 'src/offscreen.js',
    popup: 'src/popup.js',
    onboarding: 'src/onboarding.js',
    review: 'src/review.js',
  },
  outdir: 'extension/dist',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome116',
  minify: true,
  legalComments: 'eof',
  logLevel: 'warning',
});

const vendor = path.join(ext, 'vendor');
fs.mkdirSync(vendor, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  fs.copyFileSync(path.join(here, 'node_modules/onnxruntime-web/dist', f), path.join(vendor, f));
}

const dest = path.join(ext, 'models', MODEL);
const missing = (dir) => MODEL_FILES.filter((f) => !fs.existsSync(path.join(dir, f)));
if (missing(dest).length) {
  const dir = process.env.SHOW_AND_TELL_MODELS;
  const from = dir && path.join(dir, MODEL);
  if (!from || missing(from).length) {
    console.error(`Model files missing in ${dest}${from ? ` and in ${from} (${missing(from).join(', ')})` : ''}.\n`
      + `The build does not download them. Run npm run fetch-model, or set SHOW_AND_TELL_MODELS to a folder holding ${MODEL}.`);
    process.exit(1);
  }
  for (const f of MODEL_FILES) {
    fs.mkdirSync(path.dirname(path.join(dest, f)), { recursive: true });
    fs.copyFileSync(path.join(from, f), path.join(dest, f));
  }
}

const size = (p) => fs.statSync(p).isDirectory() ? fs.readdirSync(p).reduce((n, f) => n + size(path.join(p, f)), 0) : fs.statSync(p).size;
const mb = (p) => (size(p) / 1e6).toFixed(1) + ' MB';
console.log(`built ${path.relative(process.cwd(), ext) || '.'}: dist ${mb(path.join(ext, 'dist'))}, vendor ${mb(vendor)}, models ${mb(path.join(ext, 'models'))}`);

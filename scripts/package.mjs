// Builds the release ZIP that people unzip and load with Load unpacked:
// out/show-and-tell-<version>.zip. Run `npm run build` first.
// Exits 1 if the build is incomplete or if any page or script would load code from the web.
//
//   npm run package

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, MODEL } from './model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ext = path.join(root, 'extension');
const problems = [];
const need = (ok, msg) => { if (!ok) problems.push(msg); };

const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
need(manifest.manifest_version === 3, 'manifest_version must be 3');
need(!(manifest.permissions || []).includes('nativeMessaging'), 'the extension must not ask for nativeMessaging');
for (const s of [16, 32, 48, 128]) need(fs.existsSync(path.join(ext, manifest.icons?.[s] || '-')), `icon ${s} is missing`);

// Built parts: the bundled code, the WebAssembly runtime, every model file.
need(fs.existsSync(path.join(ext, 'dist/offscreen.js')), 'extension/dist/ is missing: run npm run build');
need(fs.existsSync(path.join(ext, 'vendor/ort-wasm-simd-threaded.wasm')), 'the WebAssembly runtime is not in extension/vendor/: run npm run build');
for (const f of Object.keys(FILES)) need(fs.existsSync(path.join(ext, 'models', MODEL, f)), `model file ${f} is missing: run npm run fetch-model, then npm run build`);

// No code from the web.
const remote = [
  [/<script[^>]+src=["']https?:/i, 'an HTML page loads a script from the web'],
  [/\bimport\s*\(\s*["'`]https?:/, 'a dynamic import from the web'],
  [/\bimportScripts\s*\(\s*["'`]https?:/, 'importScripts from the web'],
  [/new\s+(?:Shared)?Worker\s*\(\s*["'`]https?:/, 'a worker loaded from the web'],
];
const files = execFileSync('find', [ext, '-type', 'f', '-not', '-name', '.DS_Store'], { encoding: 'utf8' }).trim().split('\n');
for (const f of files.filter((f) => /\.(m?js|html)$/.test(f))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const [re, what] of remote) need(!re.test(src), `${path.relative(ext, f)}: ${what}`);
}
if (fs.existsSync(path.join(ext, 'dist/offscreen.js'))) {
  const off = fs.readFileSync(path.join(ext, 'dist/offscreen.js'), 'utf8');
  need(/allowRemoteModels\s*=\s*(false|!1)/.test(off), 'dist/offscreen.js does not set allowRemoteModels to false');
}

if (problems.length) {
  console.log(`Not packaged: ${problems.length} problem${problems.length > 1 ? 's' : ''}`);
  for (const p of problems) console.log(`- ${p}`);
  process.exit(1);
}

const out = path.join(root, 'out');
fs.mkdirSync(out, { recursive: true });
const zip = path.join(out, `show-and-tell-${manifest.version}.zip`);
fs.rmSync(zip, { force: true });
execFileSync('zip', ['-q', '-r', '-X', zip, '.', '-x', '.DS_Store', '-x', '*/.DS_Store'], { cwd: ext });
// The licence texts travel with the download (they sit next to extension/ in the public repo).
const notices = ['LICENSE', 'THIRD_PARTY_NOTICES.md'].map((f) => path.join(root, f)).filter((f) => fs.existsSync(f));
if (notices.length) execFileSync('zip', ['-q', '-j', '-X', zip, ...notices]);
const listed = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n');
if (!listed.includes('manifest.json')) { console.log('manifest.json is not at the root of the ZIP'); process.exit(1); }
console.log(`${path.relative(process.cwd(), zip)}: ${listed.length} files, ${(fs.statSync(zip).size / 1e6).toFixed(1)} MB, version ${manifest.version}`);

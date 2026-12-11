// Downloads the speech model into extension/models/ (about 77 MB, once), from Hugging Face at
// the revision pinned in model.mjs, and checks every file's SHA-256. Files already there and
// correct are skipped. The extension itself never downloads anything: this runs before a build.
//
//   npm run fetch-model

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, MODEL, REVISION } from './model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'extension', 'models', MODEL);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

for (const [file, want] of Object.entries(FILES)) {
  const out = path.join(dest, file);
  if (fs.existsSync(out) && sha256(fs.readFileSync(out)) === want) { console.log(`ok   ${file}`); continue; }
  const url = `https://huggingface.co/${MODEL}/resolve/${REVISION}/${file}`;
  const res = await fetch(url);
  if (!res.ok) { console.error(`${file}: HTTP ${res.status} from ${url}`); process.exit(1); }
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (got !== want) { console.error(`${file}: SHA-256 is ${got}, expected ${want}. Nothing was saved.`); process.exit(1); }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buf);
  console.log(`got  ${file} (${(buf.length / 1e6).toFixed(1)} MB)`);
}
console.log(`\nModel ready in ${path.relative(root, dest)}. Next: npm run build`);

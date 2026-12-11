// The ZIP writer's output opens with the system unzip, byte for byte.
//   node test/zip.test.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, zipStore } from '../src/zip.js';

const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
if (crc32(new TextEncoder().encode('123456789')) !== 0xcbf43926) fail('crc32 check value');

const big = new Uint8Array(300000).map((_, i) => (i * 7919) & 0xff);
const files = [
  { name: 'shots/001-crop.png', data: big },
  { name: 'shots/001-full.png', data: new TextEncoder().encode('second file') },
  { name: 'shots/ünïcode.txt', data: new Uint8Array(0) },
];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dyno-zip-'));
try {
  const zip = path.join(dir, 'shots.zip');
  fs.writeFileSync(zip, zipStore(files, new Date(2026, 11, 8, 17, 30, 10)));
  execFileSync('unzip', ['-tq', zip]);
  // Names and contents through Python's zipfile, which honours the UTF-8 name flag (the
  // macOS unzip does not match non-ASCII names).
  for (const f of files) {
    const got = execFileSync('python3', ['-I', '-c',
      'import sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))', zip, f.name], { maxBuffer: 10e6 });
    if (Buffer.compare(got, Buffer.from(f.data)) !== 0) fail(`contents differ: ${f.name}`);
  }
  const listing = execFileSync('unzip', ['-l', zip], { encoding: 'utf8' });
  if (!listing.includes('12-08-2026 17:30')) fail('date not kept:\n' + listing);
  console.log(`PASS: zip of ${files.length} files opens with unzip, contents and date match`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

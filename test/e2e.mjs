// End-to-end test for the standalone extension (Show & Tell; internal name Dyno Review). No native host, no helper app.
// One throwaway Chrome for Testing, a fresh profile, a fake microphone fed from a WAV this
// script builds (a frequency sweep, then two `say` phrases), a local fixture page.
// Runs setup (consent, mic), a review (Control press, 2 Control-clicks plus a repeat, one
// Control rest), Stop, then checks the folder and latest.md in the profile's Downloads.
//
//   npm run build && PLAYWRIGHT=/path/to/node_modules/playwright node test/e2e.mjs
//   LONG_S=300 node test/e2e.mjs   timing only: one click, 5 minutes of the looping mic file, Stop,
//                                  then the extension's own transcribeMs against 60 s per 5 minutes
//   SLOW=1 LONG_S=300 ...          the same on the efficiency cores only (a slower-laptop stand-in)
//   EXT_DIR=/tmp/copy ...          test a copy of extension/ (for a manifest change)
//
// Silent: the speech goes into the fake microphone, not the speakers. Every request to a
// host outside this computer goes to a logging proxy that refuses it; the test expects none.

import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const extDir = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : path.join(root, 'extension'); // EXT_DIR: test a copy (a manifest change, say)
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || 'playwright')); }
catch (_) { console.error('Playwright not found. Set PLAYWRIGHT to a node_modules/playwright folder.'); process.exit(2); }

const SR = 16000;
const SWEEP_S = 3, SWEEP_F0 = 200, SWEEP_RATE = 500; // Hz, Hz per second: 200 Hz at 0 s, 1700 Hz at 3 s
const CLOCK_LIMIT_MS = 100;                           // amendment 2
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(ok ? 'ok  ' : 'FAIL', name, detail ? `(${detail})` : ''); };

if (!fs.existsSync(path.join(extDir, 'dist/offscreen.js')) || !fs.existsSync(path.join(extDir, 'models'))) {
  console.error('Build first: npm run build'); process.exit(2);
}
if (fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8').includes('nativeMessaging')) {
  console.error('The standalone manifest must not ask for nativeMessaging'); process.exit(2);
}

// ---------- the fake microphone ----------
function readWav16(file) {
  const b = fs.readFileSync(file);
  let o = 12, fmt = null;
  while (o < b.length) {
    const id = b.toString('ascii', o, o + 4), size = b.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(o + 10), rate: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) };
    if (id === 'data') {
      if (!fmt || fmt.ch !== 1 || fmt.rate !== SR || fmt.bits !== 16) throw new Error('say gave an unexpected WAV format ' + JSON.stringify(fmt));
      const out = new Float32Array(size / 2);
      for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(o + 8 + i * 2) / 32768;
      return out;
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('no data chunk in ' + file);
}

function writeWav16(file, samples) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}

/** Trim leading and trailing near-silence so phrase times are where the voice is. */
function trim(x) {
  let a = 0, b = x.length - 1;
  while (a < b && Math.abs(x[a]) < 0.01) a++;
  while (b > a && Math.abs(x[b]) < 0.01) b--;
  return x.subarray(a, b + 1);
}

function buildMic(dir) {
  const phrase = (name, text) => {
    const f = path.join(dir, `${name}.wav`);
    execFileSync('say', ['-r', '175', '-o', f, '--data-format=LEI16@16000', text]);
    return trim(readWav16(f));
  };
  const A = phrase('a', 'This headline feels way too heavy. Make it lighter and smaller.');
  const B = phrase('b', 'And this button is cramped. Give it more padding and make it bigger.');
  const plan = {};
  plan.aStart = SWEEP_S + 0.6;
  plan.aEnd = plan.aStart + A.length / SR;
  plan.restStart = plan.aEnd + 0.6;                  // silent Control rest on the paragraph
  plan.bStart = plan.restStart + 2.2;
  plan.bEnd = plan.bStart + B.length / SR;
  plan.stopAt = plan.bEnd + 1.6;
  plan.total = plan.stopAt + 3;                      // the fake device loops the file; stop well before
  const x = new Float32Array(Math.ceil(plan.total * SR));
  for (let i = 0; i < SWEEP_S * SR; i++) {
    const t = i / SR;
    x[i] = 0.3 * Math.sin(2 * Math.PI * (SWEEP_F0 * t + (SWEEP_RATE / 2) * t * t));
  }
  x.set(A, Math.round(plan.aStart * SR));
  x.set(B, Math.round(plan.bStart * SR));
  const file = path.join(dir, 'mic.wav');
  writeWav16(file, x);
  return { file, plan };
}

/** File time of each recorded sample, read off the sweep: the instantaneous frequency
 * between two rising zero crossings says where in the sweep (and so in the file) they are. */
function fileOffsetOfRecording(samples) {
  const cross = [];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) cross.push((i - 1 + samples[i - 1] / (samples[i - 1] - samples[i])) / SR);
  }
  const est = [];
  for (let k = 0; k + 1 < cross.length; k++) {
    const f = 1 / (cross[k + 1] - cross[k]);
    const m = (cross[k] + cross[k + 1]) / 2;
    const tau = (f - SWEEP_F0) / SWEEP_RATE;
    if (tau > 0.05 && tau < SWEEP_S - 0.05) est.push(tau - m);
  }
  if (est.length < 20) return null;
  est.sort((a, b) => a - b);
  return { offset: est[Math.floor(est.length / 2)], spread: est[Math.floor(est.length * 0.9)] - est[Math.floor(est.length * 0.1)], n: est.length };
}

// ---------- local servers: the fixture page and a proxy that logs and refuses everything ----------
const FIXTURE = `<!doctype html><html><head><title>Fixture: pricing</title>
<style>body{font-family:system-ui;margin:0;padding:48px}h1{font-size:56px;font-weight:800;margin:0 0 24px}
.card{border:1px solid #ddd;border-radius:12px;padding:24px;max-width:420px}
#copy{font-size:18px;margin:0 0 8px}
a.cta{display:inline-block;margin-top:16px;padding:6px 10px;background:#111;color:#fff;text-decoration:none;border-radius:6px}</style>
</head><body><h1 id="hero">Plans that grow with you.</h1>
<div class="card"><p id="copy">Unlimited projects. Cancel anytime.</p><a class="cta" href="/next">Start free</a></div>
<div style="height:200px"></div></body></html>`;

const outside = [];
const proxy = http.createServer((req, res) => { outside.push(`${req.method} ${req.url}`); res.writeHead(403); res.end(); });
proxy.on('connect', (req, sock) => { sock.on('error', () => {}); outside.push(`CONNECT ${req.url}`); sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
proxy.on('connection', (sock) => sock.on('error', () => {})); // Chrome resets refused connections
proxy.on('clientError', (_e, sock) => sock.destroy());
const site = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(req.url === '/next' ? '<h1>navigated</h1>' : FIXTURE);
});
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

// ---------- Chrome for Testing, spawned by hand so downloads keep their real names ----------
function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dirs = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome for Testing in ' + cache);
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(250);
  }
}

/** Every network request made by the extension's own pages, service worker, offscreen
 * document and their workers, through the DevTools protocol (the automated network panel). */
async function watchNetwork(port, extId) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map(), ours = new Map(), requests = [], asked = new Set();
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    pending.set(++id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); return m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    // Browser-level auto-attach skips some targets (the offscreen document), so attach to each
    // extension target by hand as Chrome announces it.
    if (m.method === 'Target.targetCreated' || m.method === 'Target.targetInfoChanged') {
      const t = m.params.targetInfo;
      if (t.url.startsWith(`chrome-extension://${extId}/`) && !asked.has(t.targetId)) {
        asked.add(t.targetId);
        send('Target.attachToTarget', { targetId: t.targetId, flatten: true }).catch(() => {});
      }
    }
    if (m.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = m.params;
      if (targetInfo.url.startsWith(`chrome-extension://${extId}/`) || ours.has(m.sessionId)) {
        ours.set(sessionId, `${targetInfo.type} ${targetInfo.url.replace(/^chrome-extension:\/\/[a-z]+/, '')}`);
        send('Network.enable', {}, sessionId).catch(() => {});
        send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
      }
    }
    if (m.method === 'Network.requestWillBeSent' && ours.has(m.sessionId)) {
      requests.push({ from: ours.get(m.sessionId), url: m.params.request.url, method: m.params.request.method });
    }
  };
  await send('Target.setDiscoverTargets', { discover: true });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  return { requests, targets: ours, close: () => ws.close() };
}
const local = (u) => /^(chrome-extension|blob|data):/.test(u);

// Read the extension's IndexedDB from its service worker.
const idb = (sw, store, key) => sw.evaluate(async ([store, key]) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('dyno-review'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const out = await new Promise((res, rej) => {
    const s = db.transaction(store).objectStore(store);
    const r = key === undefined ? s.getAll() : s.get(key);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  db.close();
  const plain = (v) => (v instanceof Float32Array ? Array.from(v) : v instanceof Blob ? { blob: v.size } : v);
  if (Array.isArray(out)) return out.map((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, plain(v)])));
  return out ? Object.fromEntries(Object.entries(out).map(([k, v]) => [k, plain(v)])) : null;
}, [store, key]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dyno-review-e2e-'));
const profile = path.join(tmp, 'profile');
const downloads = path.join(tmp, 'Downloads');
let chrome, browser;
// One browser per run, gone whatever happens: a crash in this script must not leave it behind.
process.on('exit', () => {
  try { if (chrome && chrome.exitCode === null) chrome.kill('SIGKILL'); } catch (_) {}
  if (!process.env.KEEP) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
});
try {
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(profile, 'Default/Preferences'), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true },
    savefile: { default_directory: downloads },
  }));
  const { file: micWav, plan } = buildMic(tmp);
  console.log(`mic file: sweep 0 to ${SWEEP_S} s, phrase A ${plan.aStart.toFixed(2)} to ${plan.aEnd.toFixed(2)} s, B ${plan.bStart.toFixed(2)} to ${plan.bEnd.toFixed(2)} s`);
  const proxyPort = await listen(proxy);
  const sitePort = await listen(site);
  const url = `http://127.0.0.1:${sitePort}/`;

  // SLOW=1 runs Chrome on the efficiency cores only (macOS taskpolicy), a stand-in for a slower
  // laptop when timing transcription.
  const slow = process.env.SLOW === '1';
  chrome = spawn(slow ? 'taskpolicy' : chromePath(), [
    ...(slow ? ['-c', 'background', chromePath()] : []),
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--headless=new',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-default-apps', '--metrics-recording-only', '--password-store=basic', '--use-mock-keychain',
    // AudioServiceSandbox: the sandboxed audio process cannot open the fake microphone file
    // and records silence. Only one --disable-features flag counts, so all go in this one.
    '--disable-features=Translate,OptimizationHints,MediaRouter,AudioServiceSandbox,NetworkTimeServiceQuerying',
    '--disable-client-side-phishing-detection', '--disable-field-trial-config', '--no-service-autorun', '--window-size=1280,800',
    `--proxy-server=http://127.0.0.1:${proxyPort}`, '--proxy-bypass-list=<-loopback>;127.0.0.1',
    `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`,
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${micWav}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (d) => { stderr += d; });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await waitFor(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0], 20000, 'Chrome to start');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  // Playwright sets its own download behaviour on connect (GUID names or deny). Put Chrome's
  // own back, so files land under the profile's Downloads folder with their real names.
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  const context = browser.contexts()[0];

  // Chrome for Testing runs built-in extensions too; ours is the one serving dist/background.js.
  const sw = await waitFor(() => context.serviceWorkers().find((w) => w.url().endsWith('/dist/background.js')), 20000, 'the service worker');
  const extId = new URL(sw.url()).host;
  const net = await watchNetwork(port, extId);
  const ext = (p) => `chrome-extension://${extId}/${p}`;
  console.log('extension', extId);

  // ----- wave 3: setup -----
  const setup = await waitFor(() => context.pages().find((p) => p.url().startsWith(ext('onboarding.html'))), 15000, 'the setup tab to open on install');
  check('setup tab opens on install', !!setup);
  const early = await setup.evaluate(() => chrome.runtime.sendMessage({ type: 'start', title: 'too early' }));
  check('Start is refused before consent', early && !early.ok && early.needsSetup, early && early.error);
  check('consent text shown', (await setup.textContent('#consentText')).startsWith("Show & Tell will record your voice only while you're reviewing a page, turn it into text on this computer, then delete the recording. It never sends anything off this computer."));
  check('mic button waits for consent', await setup.isDisabled('#micBtn'));
  await setup.click('#agree');
  await setup.click('#micBtn');
  await setup.waitForSelector('#micOk', { state: 'visible', timeout: 10000 });
  const stored = await setup.evaluate(() => chrome.storage.local.get(['consent', 'mic']));
  check('consent and mic grant stored after one click each', stored.consent && stored.consent.at && stored.mic === true);
  check('consent stored as version 2', stored.consent && stored.consent.version === 2, stored.consent && stored.consent.version);
  // Someone who agreed to the old text (version 1) is sent back to setup, not recorded.
  await setup.evaluate((c) => chrome.storage.local.set({ consent: { ...c, version: 1 } }), stored.consent);
  const old = await setup.evaluate(() => chrome.runtime.sendMessage({ type: 'start', title: 'old consent' }));
  check('Start is refused for consent to the old text', old && !old.ok && old.needsSetup, old && old.error);
  await setup.evaluate((c) => chrome.storage.local.set({ consent: c }), stored.consent);
  for (const p of context.pages()) if (p !== setup && p.url().startsWith(ext('onboarding.html'))) await p.close();

  // ----- start -----
  const popup = await context.newPage();
  await popup.goto(ext('popup.html'));
  await popup.fill('#title', 'E2E fixture');
  await popup.click('#go');
  await popup.waitForFunction(() => document.getElementById('go').textContent === 'Stop review', null, { timeout: 30000 });
  const state = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }));
  const sid = state.sessionId;
  const session0 = await waitFor(async () => { const s = await idb(sw, 'sessions', sid); return s && s.recDebug && s; }, 10000, 'the recorder start stamp');
  // The store exists once a review has started. Ten finished reviews from last month plus one that never finished, so the clean-up after
  // each export has something to delete (it keeps the newest 10 and never an unfinished one).
  await popup.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('dyno-review'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const t0 = Date.now() - 30 * 86400000;
    const tx = db.transaction(['sessions', 'marks', 'shots', 'chunks', 'results'], 'readwrite');
    for (let i = 1; i <= 10; i++) {
      const id = `seed-${String(i).padStart(2, '0')}`;
      tx.objectStore('sessions').put({ id, title: id, startedAt: t0 + i * 60000, status: 'done' });
      tx.objectStore('marks').put({ sessionId: id, n: 1, t: 0 });
      tx.objectStore('shots').put({ sessionId: id, name: '001-crop.png', blob: new Blob(['x']) });
      tx.objectStore('chunks').put({ sessionId: id, i: 0 });
      tx.objectStore('results').put({ sessionId: id, result: {} });
    }
    tx.objectStore('sessions').put({ id: 'seed-unfinished', title: 'unfinished', startedAt: t0, status: 'transcribing' });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    db.close();
  });
  const { gumAt } = session0.recDebug;
  const fileAt = (t) => gumAt + t * 1000; // page time of a file offset, to schedule the clicks
  const until = async (t) => { const d = fileAt(t) - Date.now(); if (d > 0) await sleep(d); };
  console.log('started', sid, `recorder stamp ${session0.recStartedAt - gumAt} ms after getUserMedia resolved`);

  const LONG_S = Number(process.env.LONG_S || 0);
  if (LONG_S) {
    const p = await context.newPage();
    await p.goto(url);
    await p.bringToFront();
    await sleep(1000);
    await p.click('#hero', { modifiers: ['Control'] });
    await sleep(LONG_S * 1000);
    await popup.bringToFront();
    await popup.click('#go');
    await popup.waitForFunction(() => document.getElementById('go').textContent === 'Start review', null, { timeout: 30000 });
    const t0 = Date.now();
    await waitFor(async () => {
      const s2 = await idb(sw, 'sessions', sid);
      if (s2 && s2.status === 'failed') throw new Error('review failed: ' + s2.error);
      return s2 && s2.status === 'done';
    }, 15 * 60 * 1000, 'the long review to finish');
    const r = await idb(sw, 'results', sid);
    check(`a ${(r.audioSeconds / 60).toFixed(1)}-minute review transcribes in ${(LONG_S / 5).toFixed(0)} s or less`, r.transcribeMs <= (LONG_S / 5) * 1000,
      `${r.audioSeconds.toFixed(0)} s of audio in ${(r.transcribeMs / 1000).toFixed(1)} s, ${r.words.length} words; Stop to files on disk ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    throw Object.assign(new Error('long run done'), { longRun: true });
  }

  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.text().includes('[dyno-review]')) logs.push(m.text()); });
  await page.goto(url);
  await page.bringToFront();
  await sleep(400);

  // Control pressed with the pointer still: outline, no hover (under 300 ms).
  const box = async (sel) => page.locator(sel).boundingBox();
  const hero = await box('#hero');
  await page.mouse.move(hero.x + 40, hero.y + hero.height / 2);
  await page.keyboard.down('Control');
  await sleep(150);
  await page.keyboard.up('Control');

  // The clock: the first second of audio, read before transcription deletes it.
  const chunk0 = await waitFor(() => idb(sw, 'chunks', [sid, 0]), 5000, 'the first audio chunk');
  const sweep = fileOffsetOfRecording(Float32Array.from(chunk0.samples));

  // Note 1: Control-click the headline while phrase A is said.
  await until(plan.aStart + (plan.aEnd - plan.aStart) * 0.55);
  await page.click('#hero', { modifiers: ['Control'] });

  // A silent Control rest on the paragraph for 1 s, then off and release: one hover.
  await until(plan.restStart);
  const copy = await box('#copy');
  await page.keyboard.down('Control');
  await page.mouse.move(copy.x + 30, copy.y + copy.height / 2);
  await sleep(1000);
  await page.mouse.move(copy.x + copy.width + 300, copy.y + 300);
  await page.keyboard.up('Control');

  // Note 2: rest on the button with Control held, then click it (the rest is dropped),
  // and click it again (a repeat click, merged into the same note). The link must not navigate.
  await until(plan.bStart + (plan.bEnd - plan.bStart) * 0.3);
  const cta = await box('a.cta');
  await page.keyboard.down('Control');
  await page.mouse.move(cta.x + 10, cta.y + cta.height / 2);
  await sleep(500);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Control');
  await until(plan.bEnd + 0.3);
  await page.click('a.cta', { modifiers: ['Control'] });
  await sleep(300);
  const stayed = page.url() === url;

  // ----- stop -----
  await until(plan.stopAt);
  await popup.bringToFront();
  await popup.click('#go');
  await popup.waitForFunction(() => document.getElementById('go').textContent === 'Start review', null, { timeout: 30000 });
  const stoppedAt = Date.now();

  // The review page opens on Stop and shows progress.
  const reviewPage = await waitFor(() => context.pages().find((p) => p.url().startsWith(ext('review.html'))), 10000, 'the review page');
  const sawProgress = await reviewPage.textContent('#status').catch(() => '');
  const popupProgress = await popup.textContent('#lastStatus').catch(() => '');

  // ----- wave 4 and 5: transcribe, match, export -----
  const done = await waitFor(async () => {
    const s = await idb(sw, 'sessions', sid);
    if (s && s.status === 'failed') throw new Error('review failed: ' + s.error);
    return s && s.status === 'done' && s;
  }, 5 * 60 * 1000, 'the review to finish');
  const total = Date.now() - stoppedAt;
  const res = await idb(sw, 'results', sid);
  const marks = (await idb(sw, 'marks')).filter((m) => m.sessionId === sid);
  const hovers = (await idb(sw, 'hovers')).filter((h) => h.sessionId === sid);
  const chunksLeft = (await idb(sw, 'chunks')).filter((c) => c.sessionId === sid).length;

  // Wave 3 checks
  check('start note shown on a page opened mid-review', logs.some((l) => l.includes("toast You're recording. Talk through the page")));
  check('Control press outlines the element under a still pointer', logs.some((l) => l.includes('outline h1: "Plans that grow with you."')));
  check('three clicks saved as marks, each with a crop and a full shot', marks.length === 3 && marks.every((m) => m.crop && m.full), `${marks.length} marks`);
  check('toast says "Note N saved"', logs.some((l) => l.includes('toast Note 1 saved')) && !logs.some((l) => l.includes('toast Mark ')));
  check('Control-click on a link did not navigate', stayed);
  const h = hovers.filter((x) => x.sessionId === sid);
  // The store build keeps hover rests off (SAVE_HOVERS in content.js): the 1 s Control rest on
  // the paragraph saves nothing, and no screenshot is taken for it.
  const hoverShots = (await idb(sw, 'shots')).filter((x) => x.sessionId === sid && /(^|\/)hover-/.test(String(x.name || '')));
  check('a 1 s Control rest saves no hover and no screenshot (hovers off in the store build)', h.length === 0 && hoverShots.length === 0,
    h.map((x) => `${x.info.selector} ${x.until - x.t} ms`).join(', '));
  if (sweep) {
    const deviceStart = done.recStartedAt - sweep.offset * 1000;
    const err = deviceStart - gumAt;
    check(`recorder stamp within ${CLOCK_LIMIT_MS} ms of the page clock`, Math.abs(err) <= CLOCK_LIMIT_MS,
      `audio says capture began ${err.toFixed(0)} ms from getUserMedia resolving; sweep fit spread ${(sweep.spread * 1000).toFixed(1)} ms over ${sweep.n} periods`);
  } else check(`recorder stamp within ${CLOCK_LIMIT_MS} ms of the page clock`, false, 'the sweep was not found in the first second of audio');

  // Wave 4 checks
  check('progress shown on the review page and in the popup', /voice into text|Saving|Saved/i.test(sawProgress) && /voice into text|Saving|Saved/i.test(popupProgress),
    `page "${sawProgress}", popup "${popupProgress}"`);
  const notes = res.result.notes;
  const words = notes.map((n) => (n.words || '').toLowerCase());
  check('two notes (the repeat click merged)', notes.length === 2 && notes[1].clicks === 2, notes.map((n) => `${n.n}: ${n.info.selector} x${n.clicks}`).join(' | '));
  check('note 1 is the headline and holds phrase A', notes[0] && notes[0].info.selector.includes('hero') && words[0].includes('headline') && !words[0].includes('button'), words[0]);
  check('note 2 is the button and holds phrase B', notes[1] && notes[1].info.selector.includes('cta') && words[1].includes('button') && !words[1].includes('headline'), words[1]);
  check('audio deleted after transcription', chunksLeft === 0);
  check('clicks on text save the text bounds', notes.every((n) => n.info.textRect && n.info.textRect.width > 0 && n.info.textRect.width <= n.info.rect.width + 0.5),
    notes.map((n) => JSON.stringify(n.info.textRect)).join(' | '));
  console.log(`  ${res.audioSeconds.toFixed(1)} s of audio transcribed in ${res.transcribeMs} ms; Stop to files on disk in ${total} ms`);

  // Wave 5 checks: the folder and latest.md
  const ex = done.exported;
  const folder = path.join(downloads, 'Show and Tell', sid);
  check('folder written under Downloads/Show and Tell/<session>', ex && ex.dir === folder && fs.existsSync(folder), ex && ex.dir);
  const md = fs.existsSync(path.join(folder, 'review.md')) ? fs.readFileSync(path.join(folder, 'review.md'), 'utf8') : '';
  const files = ['review.json', 'review.md', 'review.html', 'shots/001-crop.png', 'shots/001-full.png', 'shots/002-crop.png', 'shots/002-full.png'];
  check('review.json, review.md, review.html and the shots are on disk', files.every((f) => fs.existsSync(path.join(folder, f))),
    files.filter((f) => !fs.existsSync(path.join(folder, f))).join(', ') || 'all there');
  const shotFiles = fs.existsSync(path.join(folder, 'shots')) ? fs.readdirSync(path.join(folder, 'shots')).sort() : [];
  check('only the images the notes show are downloaded (2 per note)', shotFiles.join(' ') === '001-crop.png 001-full.png 002-crop.png 002-full.png', shotFiles.join(' '));
  const latest = path.join(downloads, 'Show and Tell', 'latest.md');
  check('latest.md is next to the session folders and matches review.md', fs.existsSync(latest) && fs.readFileSync(latest, 'utf8') === md);
  check('review.md points at its images by absolute path', md.includes(`crop \`${folder}/shots/001-crop.png\``));
  const handoffLine = await popup.evaluate(async () => {
    const s = await chrome.runtime.sendMessage({ type: 'getState' });
    return s.lastSession && s.lastSession.exported && `Work through my Show & Tell notes on ${s.lastSession.title}: ${s.lastSession.exported.review}`;
  });
  check('Copy for your agent names the real path, read back from the download', handoffLine === `Work through my Show & Tell notes on E2E fixture: ${folder}/review.md`, handoffLine);
  await reviewPage.reload();
  await reviewPage.waitForSelector('#review article', { timeout: 10000 });
  const pageImgs = await reviewPage.$$eval('#review img', (els) => els.filter((i) => i.complete && i.naturalWidth > 0).length);
  check('review page shows both notes with their screenshots', pageImgs === 2, `${pageImgs} images loaded`);
  const layout = await reviewPage.evaluate(() => ({
    pins: document.querySelectorAll('#review .said a.pin').length,
    said: (document.querySelector('#review .said .run') || {}).textContent || '',
    rings: document.querySelectorAll('#review .shot .ring').length,
    folder: [...document.querySelectorAll('#review .meta button')].map((b) => b.textContent),
  }));
  check('review page opens with the running text, one pin per note', layout.pins === 2 && /headline/i.test(layout.said), `${layout.pins} pins`);
  check('each note box outlines the clicked words', layout.rings === 2, `${layout.rings} outlines`);
  check('review page has Show in Finder (Mac) and Copy for your agent', layout.folder.includes('Show in Finder') && layout.folder.includes('Copy for your agent'), layout.folder.join(', '));
  // A second, short review, the usual way round: the page is open before Start. ZIP mode is on,
  // and the service worker is stopped mid-review and mid-transcription, as Chrome does to an
  // idle worker after 30 s (the debugger sessions here would otherwise keep it alive).
  // latest.md must now be this review, overwritten in place.
  const stopWorkers = async () => {
    const s = await context.newCDPSession(page);
    await s.send('ServiceWorker.enable');
    await s.send('ServiceWorker.stopAllWorkers');
    await s.detach();
  };
  const swNow = () => waitFor(async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().endsWith('/dist/background.js')).reverse()) {
      if (await w.evaluate(() => 1).catch(() => 0)) return w;
    }
    return null;
  }, 15000, 'a live service worker');
  // A marker in the worker's memory: gone means the worker really was stopped and started again.
  const setMarker = async () => (await swNow()).evaluate(() => { self.__e2eMarker = 1; });
  const restarted = async () => !(await (await swNow()).evaluate(() => self.__e2eMarker));
  await popup.bringToFront();
  await popup.check('#zip');
  await popup.fill('#title', 'Second pass');
  await popup.click('#go');
  await popup.waitForFunction(() => document.getElementById('go').textContent === 'Stop review', null, { timeout: 30000 });
  const sid2 = (await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'getState' }))).sessionId;
  await page.bringToFront();
  await setMarker();
  await sleep(1500);
  await stopWorkers();
  await sleep(1000);
  await page.click('#hero', { modifiers: ['Control'] });
  await sleep(1500);
  const restartedMidReview = await restarted();
  await setMarker();
  await stopWorkers();
  await sleep(1000);
  await popup.bringToFront();
  await popup.click('#go');
  await popup.waitForFunction(() => document.getElementById('go').textContent === 'Start review', null, { timeout: 30000 });
  await sleep(300);
  await stopWorkers();
  await waitFor(async () => {
    const s2 = await idb(await swNow(), 'sessions', sid2);
    if (s2 && s2.status === 'failed') throw new Error('second review failed: ' + s2.error);
    return s2 && s2.status === 'done';
  }, 3 * 60 * 1000, 'the second review to finish');
  const restartedAfterStop = await restarted();
  const sw2 = await swNow();
  // Clean-up: two exports, so the two oldest finished seeds are gone from every store.
  const kept = await waitFor(async () => {
    const ids = (await idb(sw2, 'sessions')).map((x) => x.id);
    return !ids.includes('seed-02') && ids;
  }, 10000, 'the clean-up after the second export');
  const leftovers = [];
  for (const store of ['marks', 'shots', 'chunks', 'results']) {
    for (const row of await idb(sw2, store)) if (row.sessionId === 'seed-01' || row.sessionId === 'seed-02') leftovers.push(store);
  }
  check('clean-up keeps the newest 10 reviews and never an unfinished one', !kept.includes('seed-01') && kept.includes('seed-03')
    && kept.includes('seed-unfinished') && kept.includes(sid) && kept.includes(sid2) && leftovers.length === 0,
    `kept ${kept.length}: ${kept.join(' ')}; leftovers in ${leftovers.join(' ') || 'none'}`);
  const marks2 = (await idb(sw2, 'marks')).filter((m) => m.sessionId === sid2);
  const res2 = await idb(sw2, 'results', sid2);
  check('the service worker really restarted mid-review and after Stop', restartedMidReview && restartedAfterStop,
    `mid-review ${restartedMidReview}, after Stop ${restartedAfterStop}`);
  check('review 2 (page open before Start, worker stopped) saved one mark and one note', marks2.length === 1 && res2.result.notes.length === 1,
    `${marks2.length} marks, ${res2.result.notes.length} notes`);
  const folder2 = path.join(downloads, 'Show and Tell', sid2);
  const md2 = fs.existsSync(path.join(folder2, 'review.md')) ? fs.readFileSync(path.join(folder2, 'review.md'), 'utf8') : '';
  const zip2 = path.join(folder2, 'shots.zip');
  let zipList = '';
  try { execFileSync('unzip', ['-tq', zip2]); zipList = execFileSync('unzip', ['-Z1', zip2], { encoding: 'utf8' }).trim().split('\n').sort().join(' '); } catch (_) {}
  check('ZIP mode: one shots.zip that unzips, holding the note images, and no loose shots', zipList === 'shots/001-crop.png shots/001-full.png'
    && !fs.existsSync(path.join(folder2, 'shots')), zipList || 'no readable shots.zip');
  check('ZIP mode: review.md says to unzip', md2.includes(`Screenshots are in \`${folder2}/shots.zip\``));
  const rootFiles = fs.readdirSync(path.join(downloads, 'Show and Tell'));
  check('a second review overwrites latest.md in place', md2 && md2 !== md && fs.readFileSync(latest, 'utf8') === md2
    && !rootFiles.some((x) => x !== 'latest.md' && /^latest/.test(x)), rootFiles.join(', '));

  const external = net.requests.filter((r) => !local(r.url));
  const modelFetch = net.requests.some((r) => r.from.includes('/offscreen.html') && r.url.includes('/models/'));
  check('the network watch saw the offscreen document load the bundled model', modelFetch,
    `${net.requests.length} requests; watched ${[...new Set(net.targets.values())].join(', ')}`);
  check('the extension sent no request off this computer', external.length === 0,
    external.slice(0, 5).map((r) => `${r.from}: ${r.method} ${r.url.slice(0, 80)}`).join(', ') || 'none');
  console.log(`  Chrome's own traffic to the refusing proxy (not the extension): ${[...new Set(outside.map((o) => o.replace(/\?.*$/, '')))].join(', ') || 'none'}`);
  net.close();

  if (process.env.KEEP) console.log('kept', tmp);
} catch (e) {
  if (!e.longRun) {
    console.error(e);
    results.push({ name: 'ran to the end', ok: false });
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  if (chrome) { chrome.kill('SIGTERM'); await sleep(500); if (chrome.exitCode === null) chrome.kill('SIGKILL'); }
  proxy.close();
  site.close();
  if (!process.env.KEEP) fs.rmSync(tmp, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `FAIL: ${failed.length} of ${results.length} checks` : `PASS: ${results.length} checks`);
process.exitCode = failed.length ? 1 : 0;

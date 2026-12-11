// Offscreen document: the only page that can hold the microphone while the user browses.
// 1. Records: microphone -> AudioWorklet (16 kHz mono float) -> one-second chunks in IndexedDB.
// 2. On Stop: transcribes the chunks with the bundled Whisper model (word times), cuts the
//    words into lines, matches them to the clicks and saves the result. Audio is then deleted.
// 3. On export: renders review.md and review.html and hands the service worker blob URLs,
//    because only a document can make them and only the service worker can download.
// Nothing here talks to the network: the model and the ONNX runtime ship in the package.

import { env, pipeline } from '@huggingface/transformers';
import { REPEAT_CLICK_MS, match, wordsFromSeconds, wordsToLines } from './match.js';
import { renderHtml, renderMarkdown } from './render.js';
import { dropSession, forSession, get, put, updateSession } from './db.js';
import { zipStore } from './zip.js';

const SR = 16000;
const MODEL = 'onnx-community/whisper-base_timestamped';
const THREADS = 4;          // measured in wave 0: 4 threads halve the time of 1
const WIN_S = 25;           // Whisper windows of 25 s ...
const OVER_S = 2.5;         // ... overlapping by 2.5 s; each word is kept by the window whose middle holds it

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL('models/');
env.useBrowserCache = false;
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.mjs'),
  wasm: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.wasm'),
};
env.backends.onnx.wasm.numThreads = THREADS;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.debug('[dyno-review offscreen]', ...a);

// ---------- recording ----------
let rec = null;

async function recStart(sessionId) {
  if (rec) await recStop();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const gumAt = Date.now();
  let ctx = new AudioContext({ sampleRate: SR });
  let source;
  try {
    source = ctx.createMediaStreamSource(stream);
  } catch (e) {
    // Some builds refuse a stream at another rate; record at the device rate and resample.
    await ctx.close();
    ctx = new AudioContext();
    source = ctx.createMediaStreamSource(stream);
  }
  await ctx.audioWorklet.addModule(chrome.runtime.getURL('recorder-worklet.js'));
  const node = new AudioWorkletNode(ctx, 'dyno-review-recorder', {
    numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit',
  });
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);

  const r = {
    sessionId, stream, ctx, node, gumAt, startedAt: null,
    chunk: new Float32Array(SR), fill: 0, i: 0, samples: 0, writes: Promise.resolve(),
  };
  r.started = new Promise((res) => { r.onStarted = res; });
  r.flushed = new Promise((res) => { r.onFlushed = res; });
  node.port.onmessage = (e) => onWorklet(r, e.data);
  rec = r;
  await ctx.resume();
  const startedAt = await Promise.race([r.started, sleep(3000).then(() => null)]);
  log('recording', sessionId, 'rate', ctx.sampleRate, 'startedAt', startedAt, 'gum', gumAt);
  return { ok: true, startedAt, gumAt };
}

function onWorklet(r, d) {
  if (d.first !== undefined) {
    // The worklet saw its first input frame at context time first/rate. Map that to the page
    // clock (Date.now(), the clock clicks use) through the context's current time, then take
    // off the input latency the track reports. Amendment 2: within 100 ms of the page clock.
    const now = Date.now();
    const firstS = d.first / d.rate;
    const latency = r.stream.getAudioTracks()[0]?.getSettings().latency || 0;
    r.startedAt = Math.round(now - (r.ctx.currentTime - firstS) * 1000 - latency * 1000);
    updateSession(r.sessionId, {
      recStartedAt: r.startedAt,
      recDebug: { gumAt: r.gumAt, firstMessageAt: now, contextRate: d.rate, latencyMs: Math.round(latency * 1000) },
    }).catch(() => {});
    r.onStarted(r.startedAt);
  }
  if (d.samples) {
    let src = d.samples;
    while (src.length) {
      const take = Math.min(src.length, SR - r.fill);
      r.chunk.set(src.subarray(0, take), r.fill);
      r.fill += take;
      r.samples += take;
      src = src.subarray(take);
      if (r.fill === SR) writeChunk(r);
    }
  }
  if (d.flushed) r.onFlushed();
}

function writeChunk(r) {
  if (!r.fill) return;
  const rec0 = { sessionId: r.sessionId, i: r.i++, samples: r.chunk.slice(0, r.fill) };
  r.fill = 0;
  r.writes = r.writes.then(() => put('chunks', rec0)).catch((e) => log('chunk write failed', e));
}

async function recStop() {
  const r = rec;
  if (!r) return { ok: true, already: true };
  rec = null;
  r.node.port.postMessage('flush');
  await Promise.race([r.flushed, sleep(1000)]);
  writeChunk(r);
  r.stream.getTracks().forEach((t) => t.stop());
  await r.ctx.close().catch(() => {});
  await r.writes;
  log('stopped', r.sessionId, (r.samples / SR).toFixed(1), 's in', r.i, 'chunks');
  return { ok: true, startedAt: r.startedAt, seconds: r.samples / SR, chunks: r.i };
}

// ---------- transcription ----------
function progress(sessionId, p) {
  chrome.runtime.sendMessage({ type: 'progress', sessionId, ...p }).catch(() => {});
}

async function transcribe(sessionId, audio) {
  progress(sessionId, { phase: 'loading' });
  const asr = await pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8', device: 'wasm' });
  const WIN = WIN_S * SR, OVER = Math.round(OVER_S * SR), STEP = WIN - OVER;
  const total = Math.max(1, Math.ceil((audio.length - OVER) / STEP));
  const words = [];
  try {
    for (let s = 0, k = 0; ; s += STEP, k++) {
      progress(sessionId, { phase: 'transcribing', done: k, total });
      const e = Math.min(audio.length, s + WIN);
      const first = s === 0, last = e >= audio.length;
      const lo = first ? -1 : s / SR + OVER_S / 2;
      const hi = last ? Infinity : e / SR - OVER_S / 2;
      const out = await asr(audio.subarray(s, e), { return_timestamps: 'word', chunk_length_s: 0, language: 'en', task: 'transcribe' });
      for (const c of out.chunks || []) {
        const [a, b] = c.timestamp;
        if (a == null) continue;
        const start = a + s / SR, end = (b ?? a) + s / SR;
        const mid = (start + end) / 2;
        // Whisper pads every window to 30 s and can put a word in the padding: drop it.
        if (start > e / SR + 0.25) continue;
        if (mid >= lo && mid < hi) words.push({ text: c.text, start, end: Math.min(end, e / SR) });
      }
      if (last) break;
    }
  } finally {
    try { await asr.dispose(); } catch (_) {}
  }
  progress(sessionId, { phase: 'transcribing', done: total, total });
  return words;
}

/** Hovers kept for later matching (amendment 5): not on the element of a click made within
 * REPEAT_CLICK_MS of the rest. Content already drops rests a click interrupted. */
function keepHovers(hovers, marks) {
  const sameEl = (a, b) => a.info?.selector && a.info.selector === b.info?.selector && a.page?.url === b.page?.url;
  return hovers.filter((h) => !marks.some((m) => sameEl(h, m)
    && m.t >= h.t - REPEAT_CLICK_MS && m.t <= (h.until ?? h.t) + REPEAT_CLICK_MS));
}

async function processSession(sessionId) {
  const s = await get('sessions', sessionId);
  if (!s) throw new Error('no such session ' + sessionId);
  const chunks = (await forSession('chunks', sessionId)).sort((a, b) => a.i - b.i);
  const audio = new Float32Array(chunks.reduce((n, c) => n + c.samples.length, 0));
  let o = 0;
  for (const c of chunks) { audio.set(c.samples, o); o += c.samples.length; }
  const t0 = performance.now();
  const words = audio.length >= SR / 2 ? await transcribe(sessionId, audio) : [];
  const transcribeMs = Math.round(performance.now() - t0);
  const marks = (await forSession('marks', sessionId)).sort((a, b) => a.n - b.n);
  const hovers = keepHovers((await forSession('hovers', sessionId)).sort((a, b) => a.h - b.h), marks);
  const audioStart = s.recStartedAt ?? s.startedAt;
  const lines = wordsToLines(wordsFromSeconds(words, audioStart));
  const result = match({ startedAt: s.startedAt, stoppedAt: s.stoppedAt }, marks, lines);
  await put('results', { sessionId, words, lines, result, hovers, audioSeconds: audio.length / SR, transcribeMs });
  await dropSession('chunks', sessionId); // decision 5: keep the text, delete the audio
  log('processed', sessionId, `${(audio.length / SR).toFixed(1)} s of audio in ${transcribeMs} ms,`, words.length, 'words,', result.notes.length, 'notes');
  return { ok: true, transcribeMs, audioSeconds: audio.length / SR, words: words.length, notes: result.notes.length };
}

// ---------- export ----------
const urls = new Set();
function blobUrl(data, type) {
  const u = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  urls.add(u);
  return u;
}

async function exportFiles({ sessionId, phase, dir, zip }) {
  const s = await get('sessions', sessionId);
  const res = await get('results', sessionId);
  if (!s || !res) throw new Error('nothing to export for ' + sessionId);
  const marks = (await forSession('marks', sessionId)).sort((a, b) => a.n - b.n);
  if (phase === 1) {
    // review.json first: it has no paths in it, and its download tells us the folder.
    const data = { session: s, marks, hovers: res.hovers, words: res.words, lines: res.lines, result: res.result,
      audioSeconds: res.audioSeconds, transcribeMs: res.transcribeMs, model: MODEL };
    return { ok: true, files: [{ name: 'review.json', url: blobUrl(JSON.stringify(data, null, 2), 'application/json') }] };
  }
  const review = { session: { title: s.title, startedAt: s.startedAt, stoppedAt: s.stoppedAt }, ...res.result };
  const shots = await forSession('shots', sessionId);
  // Only the images a note shows: a repeat click's shots and hover shots stay in the store,
  // so the download count stays at two per note.
  // Images the notes show: a note that covers two elements shows both.
  const used = new Set(res.result.notes.flatMap((n) => (n.elements || [n]).flatMap((e) => [e.crop, e.full])).filter(Boolean));
  const files = [];
  let md = renderMarkdown(review, { dir });
  if (zip) {
    const enc = await Promise.all(shots.filter((x) => used.has(x.name))
      .map(async (x) => ({ name: x.name, data: new Uint8Array(await x.blob.arrayBuffer()) })));
    files.push({ name: 'shots.zip', url: blobUrl(zipStore(enc), 'application/zip') });
    md = md.replace('\n', `\nScreenshots are in \`${dir}/shots.zip\`. Unzip it into this folder before opening them.\n`);
  } else {
    for (const x of shots) if (used.has(x.name)) files.push({ name: x.name, url: blobUrl(x.blob) });
  }
  files.push({ name: 'review.html', url: blobUrl(renderHtml(review, { dir }), 'text/html') });
  files.push({ name: 'review.md', url: blobUrl(md, 'text/markdown') });
  files.push({ name: 'latest.md', url: blobUrl(md, 'text/markdown'), latest: true });
  return { ok: true, files };
}

// ---------- messages from the service worker ----------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== 'offscreen') return false;
  const run = async () => {
    switch (msg.type) {
      case 'rec-start': return recStart(msg.sessionId);
      case 'rec-stop': return recStop();
      case 'process':
        // Answer now and report later: a minute-long wait could outlive the service worker.
        processSession(msg.sessionId).then(
          (r) => chrome.runtime.sendMessage({ type: 'processed', sessionId: msg.sessionId, ...r }),
          (e) => chrome.runtime.sendMessage({ type: 'processed', sessionId: msg.sessionId, ok: false, error: String((e && e.message) || e) }),
        ).catch(() => {});
        return { ok: true, started: true };
      case 'export-files': return exportFiles(msg);
      case 'revoke': for (const u of urls) URL.revokeObjectURL(u); urls.clear(); return { ok: true };
      case 'ping': return { ok: true, recording: !!rec };
      default: return { ok: false, error: 'unknown offscreen message ' + msg.type };
    }
  };
  run().then(reply, (e) => { log('error', msg.type, e); reply({ ok: false, error: String((e && e.message) || e) }); });
  return true;
});

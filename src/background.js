// Show & Tell (internal name Dyno Review): service worker. Holds the review state, screenshots the tab on each click,
// crops the element and keeps everything in IndexedDB. The offscreen document records the
// microphone; on Stop it transcribes and matches, then this worker downloads the review
// folder: Downloads/Show and Tell/<session>/ plus Show and Tell/latest.md.

import { put, get, updateSession, pruneSessions } from './db.js';
import { consented } from './consent.js';

const CROP_PAD = 24;            // CSS px around the element
const CAPTURE_GAP_MS = 1000;    // Chrome allows 2 captureVisibleTab calls a second; a hover shot waits this long after any capture
const ROOT = 'Show and Tell'; // the Downloads folder; "and", not "&", so paths paste cleanly into a shell
const KEEP_REVIEWS = 10;         // reviews kept in the browser after export; older ones are deleted (their Downloads folders stay)

// ---------- state ----------
async function getState() {
  const { review } = await chrome.storage.session.get('review');
  return review || { active: false };
}
async function setState(review) {
  await chrome.storage.session.set({ review });
  await broadcast(review);
}

async function broadcast(review) {
  const active = !!review.active;
  const icon = active ? 'mic-rec' : 'mic';
  // Paths start with / because this worker lives in dist/ and relative paths resolve from there.
  // The toolbar is cosmetic: a failure here must never stop a review or the setup tab.
  await Promise.all([
    chrome.action.setIcon({ path: { 16: `/icons/${icon}-16.png`, 32: `/icons/${icon}-32.png` } }),
    chrome.action.setTitle({ title: active ? 'Show & Tell: recording' : 'Show & Tell' }),
    chrome.action.setBadgeBackgroundColor({ color: active ? '#dc2626' : '#6b7280' }),
    chrome.action.setBadgeText({ text: active ? String(review.count || '●') : '' }),
  ]).catch((e) => console.warn('[dyno-review] toolbar update failed', e));
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: 'state', active }).catch(() => {});
}

function sessionId(title) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const slug = String(title || 'review').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'review';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${slug}`;
}

// ---------- offscreen document ----------
let creating = null;
async function ensureOffscreen() {
  const url = chrome.runtime.getURL('offscreen.html');
  const have = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (have.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: '/offscreen.html',
      reasons: ['USER_MEDIA', 'WORKERS', 'BLOBS'],
      justification: 'Records the microphone during a review, transcribes it on this computer, and prepares the review files.',
    }).finally(() => { creating = null; });
  }
  await creating;
}
async function toOffscreen(msg) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
}

// ---------- screenshots ----------
function b64ToBlob(dataUrl) {
  const [head, data] = dataUrl.split(',');
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: head.slice(5, head.indexOf(';')) });
}

async function crop(full, rect, viewport) {
  const img = await createImageBitmap(full);
  const scale = img.width / viewport.width;
  const x = Math.max(0, Math.floor((rect.x - CROP_PAD) * scale));
  const y = Math.max(0, Math.floor((rect.y - CROP_PAD) * scale));
  const w = Math.min(img.width - x, Math.ceil((rect.width + CROP_PAD * 2) * scale));
  const h = Math.min(img.height - y, Math.ceil((rect.height + CROP_PAD * 2) * scale));
  if (w < 4 || h < 4) return null;
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').drawImage(img, x, y, w, h, 0, 0, w, h);
  return canvas.convertToBlob({ type: 'image/png' });
}

let lastCaptureAt = 0;
async function capture(windowId) {
  lastCaptureAt = Date.now();
  return b64ToBlob(await chrome.tabs.captureVisibleTab(windowId, { format: 'png' }));
}

async function saveShots(sid, base, windowId, info, page) {
  const full = await capture(windowId);
  let cropped = null;
  if (info.kind === 'element' && info.rect) { try { cropped = await crop(full, info.rect, page.viewport); } catch (_) {} }
  await put('shots', { sessionId: sid, name: `shots/${base}-full.png`, blob: full });
  if (cropped) await put('shots', { sessionId: sid, name: `shots/${base}-crop.png`, blob: cropped });
  return { full: `shots/${base}-full.png`, crop: cropped ? `shots/${base}-crop.png` : null };
}

// ---------- clicks ----------
// One click at a time, so two quick clicks never read the same count.
let markQueue = Promise.resolve();
let markBusy = 0;
function mark(msg, sender) {
  markBusy++;
  const run = markQueue.then(() => saveMark(msg, sender)).finally(() => { markBusy--; });
  markQueue = run.catch(() => {});
  return run;
}

async function saveMark(msg, sender) {
  const state = await getState();
  if (!state.active) return { ok: false, error: 'No review is running.' };
  const n = (state.count || 0) + 1;
  const base = String(n).padStart(3, '0');
  let shots;
  try {
    shots = await saveShots(state.sessionId, base, sender.tab.windowId, msg.info, msg.page);
  } catch (e) {
    // Most likely the 2-a-second capture cap, hit by a hover shot just before: retry once.
    await new Promise((r) => setTimeout(r, 500));
    try { shots = await saveShots(state.sessionId, base, sender.tab.windowId, msg.info, msg.page); }
    catch (e2) { console.warn('[dyno-review] screenshot failed', e2); return { ok: false, error: 'Could not capture the page. Try the click again.' }; }
  }
  await put('marks', { sessionId: state.sessionId, n, t: msg.t, info: msg.info, page: msg.page, ...shots });
  await setState({ ...(await getState()), count: n });
  return { ok: true, n };
}

// ---------- hovers (amendment 5): silent, never in the way of a click ----------
const hoverShots = new Map(); // rest start -> the shot in flight, so a rest ending mid-shot keeps its images

function hoverShot(msg, sender) {
  const run = takeHoverShot(msg, sender).finally(() => setTimeout(() => hoverShots.delete(msg.t), 5000));
  hoverShots.set(msg.t, run);
  return run;
}

async function takeHoverShot(msg, sender) {
  const state = await getState();
  if (!state.active) return { ok: false };
  if (markBusy > 0 || Date.now() - lastCaptureAt < CAPTURE_GAP_MS) return { ok: false, skipped: true };
  try {
    const shots = await saveShots(state.sessionId, `hover-${msg.t}`, sender.tab.windowId, msg.info, msg.page);
    return { ok: true, ...shots };
  } catch (_) {
    return { ok: false, skipped: true };
  }
}

async function saveHover(msg) {
  const state = await getState();
  if (!state.active) return { ok: false };
  const shot = await (hoverShots.get(msg.t) || Promise.resolve(null));
  const h = (state.hovers || 0) + 1;
  await put('hovers', {
    sessionId: state.sessionId, h, t: msg.t, until: msg.until, hovered: true, info: msg.info, page: msg.page,
    full: shot?.full || null, crop: shot?.crop || null,
  });
  await chrome.storage.session.set({ review: { ...(await getState()), hovers: h } });
  return { ok: true, h };
}

// ---------- start and stop ----------
async function injectAll() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*', 'file:///*'] });
  await Promise.all(tabs.map(async (tab) => {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['main.js'], world: 'MAIN' });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    } catch (_) { /* store pages, PDFs and other tabs we can't touch */ }
  }));
}

async function openSetup() {
  const url = chrome.runtime.getURL('onboarding.html');
  const [tab] = await chrome.tabs.query({ url });
  if (tab) await chrome.tabs.update(tab.id, { active: true });
  else await chrome.tabs.create({ url });
}

async function start(title) {
  const state = await getState();
  if (state.active) return { ok: true, already: true, ...state };
  const { consent, mic } = await chrome.storage.local.get(['consent', 'mic']);
  if (!consented(consent) || !mic) { await openSetup(); return { ok: false, needsSetup: true, error: 'Finish setup first: agree to voice recording and allow the microphone in Chrome.' }; }
  const id = sessionId(title);
  const startedAt = Date.now();
  await put('sessions', { id, title: title || 'Review', startedAt, status: 'recording' });
  const rec = await toOffscreen({ type: 'rec-start', sessionId: id });
  if (!rec || !rec.ok) {
    await updateSession(id, { status: 'failed', error: rec?.error || 'recorder did not answer' });
    const blocked = /permission|denied|notallowed/i.test(rec?.error || '');
    if (blocked) { await chrome.storage.local.remove('mic'); await openSetup(); }
    return { ok: false, error: blocked ? 'Chrome is blocking the microphone for Show & Tell. Allow it on the setup page.' : 'Recording did not start. Try again.' };
  }
  await injectAll();
  const review = { active: true, sessionId: id, title: title || 'Review', count: 0, hovers: 0, startedAt };
  await setState(review);
  await chrome.storage.local.set({ last: id });
  return { ok: true, ...review };
}

async function stop() {
  const state = await getState();
  if (!state.active) return { ok: true, already: true };
  await setState({ active: false });
  const rec = await toOffscreen({ type: 'rec-stop' }).catch((e) => ({ ok: false, error: String(e) }));
  await updateSession(state.sessionId, { stoppedAt: Date.now(), status: 'transcribing', count: state.count, hoverCount: state.hovers || 0 });
  if (!(await chrome.storage.local.get('noAutoOpen')).noAutoOpen) {
    chrome.tabs.create({ url: chrome.runtime.getURL(`review.html?id=${encodeURIComponent(state.sessionId)}`) }).catch(() => {});
  }
  await process(state.sessionId);
  return { ok: true, sessionId: state.sessionId, count: state.count, recorded: rec };
}

// Transcription runs in the offscreen document, which sends 'processed' when it is done.
async function process(id) {
  const p = await toOffscreen({ type: 'process', sessionId: id }).catch((e) => ({ ok: false, error: String(e) }));
  if (!p?.ok) await failed(id, p?.error || 'the recorder did not answer');
}

async function processed(msg) {
  const id = msg.sessionId;
  if (!msg.ok) return failed(id, msg.error || 'transcription failed');
  await updateSession(id, { status: 'exporting', transcribeMs: msg.transcribeMs, audioSeconds: msg.audioSeconds });
  return exportAndFinish(id);
}

async function exportAndFinish(id) {
  try {
    notify(id, { phase: 'exporting' });
    const exported = await exportSession(id);
    await updateSession(id, { status: 'done', exported, error: null });
    notify(id, { phase: 'done', exported });
    pruneSessions(KEEP_REVIEWS).catch((e) => console.warn('prune failed', e));
  } catch (e) {
    await failed(id, String(e.message || e));
  }
}

async function failed(id, error) {
  await updateSession(id, { status: 'failed', error });
  notify(id, { phase: 'failed', error });
}

async function retry(id) {
  const res = await get('results', id);
  if (res) return exportAndFinish(id);
  await updateSession(id, { status: 'transcribing', error: null });
  return process(id);
}

function notify(sessionId, p) {
  chrome.runtime.sendMessage({ type: 'progress', sessionId, ...p }).catch(() => {});
}

// ---------- export ----------
function waitForDownload(id) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { chrome.downloads.onChanged.removeListener(on); reject(new Error('download timed out')); }, 60000);
    const done = async () => {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(on);
      const [item] = await chrome.downloads.search({ id });
      if (item && item.state === 'complete') resolve(item);
      else reject(new Error(`download ${item?.state || 'missing'}${item?.error ? ': ' + item.error : ''}`));
    };
    const on = (d) => { if (d.id === id && d.state && d.state.current !== 'in_progress') done(); };
    chrome.downloads.onChanged.addListener(on);
    chrome.downloads.search({ id }).then(([item]) => { if (item && item.state !== 'in_progress') done(); });
  });
}

async function download(url, filename, conflictAction = 'uniquify') {
  const id = await chrome.downloads.download({ url, filename, conflictAction, saveAs: false });
  return waitForDownload(id);
}

async function exportSession(id) {
  const folder = `${ROOT}/${id}`;
  const first = await toOffscreen({ type: 'export-files', sessionId: id, phase: 1 });
  if (!first?.ok) throw new Error(first?.error || 'export failed');
  const json = await download(first.files[0].url, `${folder}/review.json`);
  // The real absolute folder, read back from the finished download (no guessing at ~/Downloads).
  const sep = Math.max(json.filename.lastIndexOf('/'), json.filename.lastIndexOf('\\'));
  const dir = json.filename.slice(0, sep);
  const { exportZip } = await chrome.storage.local.get('exportZip');
  const rest = await toOffscreen({ type: 'export-files', sessionId: id, phase: 2, dir, zip: !!exportZip });
  if (!rest?.ok) throw new Error(rest?.error || 'export failed');
  const out = { dir, files: [json.filename] };
  for (const f of rest.files) {
    const item = f.latest
      ? await download(f.url, `${ROOT}/latest.md`, 'overwrite')
      : await download(f.url, `${folder}/${f.name}`);
    out.files.push(item.filename);
    if (f.name === 'review.md') out.review = item.filename;
    if (f.latest) out.latest = item.filename;
  }
  await toOffscreen({ type: 'revoke' });
  return out;
}

// ---------- messages ----------
async function status() {
  const review = await getState();
  const { last, consent, mic, exportZip } = await chrome.storage.local.get(['last', 'consent', 'mic', 'exportZip']);
  const lastSession = last ? await get('sessions', last) : null;
  return { ...review, consent: consented(consent), mic: !!mic, exportZip: !!exportZip, lastSession };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen' || msg.type === 'progress') return false;
  if (msg.type === 'processed') { processed(msg); return false; }
  const run = async () => {
    switch (msg.type) {
      case 'getState': return status();
      case 'start': return start(msg.title);
      case 'stop': return stop();
      case 'mark': return mark(msg, sender);
      case 'hoverShot': return hoverShot(msg, sender);
      case 'hover': return saveHover(msg);
      case 'openSetup': await openSetup(); return { ok: true };
      case 'setExportZip': await chrome.storage.local.set({ exportZip: !!msg.value }); return { ok: true };
      case 'retry': retry(msg.sessionId); return { ok: true };
      default: return { ok: false, error: 'unknown message ' + msg.type };
    }
  };
  run().then(reply, (e) => reply({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

// Progress from the offscreen document is kept on the session, so a page opened later sees it.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'progress' && msg.sessionId && (msg.phase === 'loading' || msg.phase === 'transcribing')) {
    updateSession(msg.sessionId, { progress: { phase: msg.phase, done: msg.done ?? 0, total: msg.total ?? 0 } }).catch(() => {});
  }
  return false;
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (command === 'toggle-review') {
    const state = await getState();
    if (state.active) await stop();
    else await start(tab ? tab.title : 'Review');
  } else if (command === 'mark-view' && tab) {
    chrome.tabs.sendMessage(tab.id, { type: 'markView' }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(async () => broadcast(await getState()));
chrome.runtime.onInstalled.addListener(async (details) => {
  broadcast(await getState());
  if (details.reason === 'install') {
    const { consent } = await chrome.storage.local.get('consent');
    if (!consented(consent)) await openSetup();
  }
});

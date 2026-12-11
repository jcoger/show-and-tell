// Popup: setup gate, Start and Stop, the note count, and the last review's progress.
import { copyText, handoff, progressFraction, statusLine } from './progress.js';
import { shortcut } from './shortcuts.js';

const $ = (id) => document.getElementById(id);
let state = {};

function render() {
  const on = !!state.active;
  const ready = state.consent && state.mic;
  $('dot').classList.toggle('on', on);
  $('heading').textContent = on ? 'Recording review' : 'Show & Tell';
  $('setup').hidden = ready || on;
  $('main').hidden = !ready && !on;
  $('idle').hidden = on;
  $('running').hidden = !on;
  $('count').textContent = `${state.count || 0} note${state.count === 1 ? '' : 's'} · ${state.title || ''}`;
  $('go').textContent = on ? 'Stop review' : 'Start review';
  $('go').classList.toggle('stop', on);
  $('zip').checked = !!state.exportZip;

  const s = !on && state.lastSession;
  const busy = s && ['transcribing', 'exporting'].includes(s.status);
  $('last').hidden = !s || s.status === 'recording';
  if (s) {
    $('lastTitle').textContent = s.title;
    $('lastStatus').textContent = statusLine(s);
    $('bar').hidden = !busy;
    $('barFill').style.width = `${Math.round(progressFraction(s) * 100)}%`;
    $('open').hidden = !s.id;
    $('copy').hidden = s.status !== 'done';
    $('retry').hidden = s.status !== 'failed';
  }
}

/** The hint under Start. Shortcuts are whatever Chrome has bound; an unbound one drops its sentence. */
async function renderHint() {
  const [toggle, mark] = await Promise.all([shortcut('toggle-review'), shortcut('mark-view')]);
  const hint = $('hint');
  const key = (text) => { const k = document.createElement('kbd'); k.textContent = text; return k; };
  const parts = ['Talk through the page. Hold ', key('Control'), ' and click each thing you mean; every click saves a note.'];
  if (mark.words) parts.push(' ', key(mark.words), ' saves a note about everything on screen.');
  if (toggle.words) parts.push(' ', key(toggle.words), ' starts or stops.');
  hint.replaceChildren(...parts.map((p) => (typeof p === 'string' ? document.createTextNode(p) : p)));
}

function showError(msg) {
  $('err').hidden = !msg;
  $('err').textContent = msg || '';
}

async function refresh() {
  state = await chrome.runtime.sendMessage({ type: 'getState' });
  render();
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  $('title').value = tab && tab.title ? tab.title.slice(0, 80) : '';
  // No address means Chrome keeps extensions off this tab (its own pages, the Web Store, PDFs).
  $('offLimits').hidden = !!(tab && tab.url && /^(https?|file):/.test(tab.url));
  renderHint();
  await refresh();
}

$('go').addEventListener('click', async () => {
  $('go').disabled = true;
  showError('');
  const res = state.active
    ? await chrome.runtime.sendMessage({ type: 'stop' })
    : await chrome.runtime.sendMessage({ type: 'start', title: $('title').value.trim() || 'Review' });
  $('go').disabled = false;
  if (!res.ok) showError(res.error || 'Something went wrong.');
  await refresh();
  // Close on Start so keys and clicks go to the page, not this popup. Opened as a tab
  // (the e2e test does that), there is a current tab, so it stays open.
  if (res.ok && state.active && !(await chrome.tabs.getCurrent())) window.close();
});

$('setupBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openSetup' }));
$('zip').addEventListener('change', (e) => chrome.runtime.sendMessage({ type: 'setExportZip', value: e.target.checked }));
$('open').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL(`review.html?id=${encodeURIComponent(state.lastSession.id)}`) });
});
$('copy').addEventListener('click', async () => {
  await copyText(handoff(state.lastSession));
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy for your agent'; }, 1500);
});
$('retry').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'retry', sessionId: state.lastSession.id });
  await refresh();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'progress') refresh();
});
chrome.storage.onChanged.addListener(() => refresh());

init();

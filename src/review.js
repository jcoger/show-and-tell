// Review page: progress while the speech is turned into text, then the review itself,
// drawn by the same renderer as review.html, with screenshots from the local store.
import { renderHtml } from './render.js';
import { forSession, get } from './db.js';
import { copyText, handoff, progressFraction, statusLine } from './progress.js';
import { shortcut } from './shortcuts.js';

const id = new URLSearchParams(location.search).get('id');
const $ = (sel) => document.querySelector(sel);
const urls = [];
let shown = false;
const onMac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');

/** While recording, this tab says how to stop: the popup's button or the bound shortcut. */
async function recordingLine() {
  const { words } = await shortcut('toggle-review');
  return `You're recording. To stop, click the Show & Tell icon, then Stop review${words ? `, or press ${words}` : ''}.`;
}

async function draw() {
  const s = id && (await get('sessions', id));
  if (!s) { $('#status').textContent = 'This review is no longer here. Start a new one from the Show & Tell icon in the toolbar.'; return; }
  document.title = `Review: ${s.title}`;
  $('#title').textContent = s.title;
  const busy = ['recording', 'transcribing', 'exporting'].includes(s.status);
  $('#status').textContent = s.status === 'recording' ? await recordingLine() : statusLine(s);
  $('#bar').hidden = !busy || s.status === 'recording';
  $('#barFill').style.width = `${Math.round(progressFraction(s) * 100)}%`;
  $('#retry').hidden = s.status !== 'failed';
  $('#progress').hidden = s.status === 'done';

  const res = await get('results', id);
  if (!res) return;
  if (shown && s.status !== 'done') return;
  const dir = s.exported && s.exported.dir;
  const html = renderHtml({ session: { title: s.title, startedAt: s.startedAt, stoppedAt: s.stoppedAt }, ...res.result }, { dir });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (!$('style[data-review]')) {
    const style = doc.querySelector('style');
    style.dataset.review = '';
    document.head.append(style);
  }
  const main = doc.querySelector('main');
  main.querySelector('h1')?.remove(); // the page heading already shows the title

  const blobs = new Map((await forSession('shots', id)).map((x) => [x.name, x.blob]));
  for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  const local = (name) => {
    const blob = blobs.get(name);
    if (!blob) return '';
    const u = URL.createObjectURL(blob);
    urls.push(u);
    return u;
  };
  for (const a of main.querySelectorAll('a.shot')) {
    const img = a.querySelector('img');
    img.src = local(img.getAttribute('src'));
    a.href = local(a.getAttribute('href')) || img.src;
    a.target = '_blank';
  }

  // The file links in review.html are relative to its folder; here they become actions.
  const mdLink = main.querySelector('.meta a[href="review.md"]');
  const copy = main.querySelector('.copy');
  if (s.status === 'done' && s.exported) {
    const show = Object.assign(document.createElement('button'), { className: 'btn secondary', textContent: onMac ? 'Show in Finder' : 'Show in folder' });
    show.addEventListener('click', async () => {
      const [item] = await chrome.downloads.search({ filenameRegex: `${escapeRe(s.exported.review)}$` });
      if (item) chrome.downloads.show(item.id);
      else alert(`The file has moved or was deleted. It was saved to:\n${s.exported.review}`);
    });
    mdLink?.replaceWith(show);
    copy.addEventListener('click', async () => {
      await copyText(handoff(s));
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy for your agent'; }, 1500);
    });
  } else {
    mdLink?.remove();
    copy?.remove();
  }
  $('#review').replaceChildren(...main.childNodes);
  shown = true;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

$('#retry').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'retry', sessionId: id }));
chrome.runtime.onMessage.addListener((msg) => { if (msg.type === 'progress' && msg.sessionId === id) draw(); });
setInterval(() => { if (!shown || $('#progress').hidden === false) draw(); }, 1500);
draw();

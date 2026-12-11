// Setup: the consent click, then the one-time microphone grant. The offscreen recorder
// cannot show Chrome's permission prompt, so the grant happens here, in a visible tab.
// When both are done the page collapses to two checked lines and teaches the loop.
import { shortcut } from './shortcuts.js';
import { CONSENT_TEXT, CONSENT_VERSION, consented } from './consent.js';

const MSG_BLOCKED = "Chrome is blocking the microphone for Show & Tell, so it won't ask again. "
  + 'Click the icon at the right of the address bar, allow the microphone, then click Ask Chrome again.';
const MSG_NO_MIC = "Chrome couldn't find a microphone, or couldn't turn it on. "
  + 'Check that one is connected and close any other app using it, then click Ask Chrome again.';

const byId = (id) => document.getElementById(id);
let micProblem = null; // null | 'blocked' | 'nomic'

function showMicProblem(kind) {
  micProblem = kind;
  byId('micErr').hidden = !kind;
  byId('micErrText').textContent = kind === 'blocked' ? MSG_BLOCKED : kind === 'nomic' ? MSG_NO_MIC : '';
  // Blocked: Chrome no longer asks, so "Chrome will ask" would be wrong. Hide that line.
  byId('micText').hidden = kind === 'blocked';
}

async function renderHow() {
  const [start, mark] = await Promise.all([shortcut('toggle-review'), shortcut('mark-view')]);
  byId('how1').textContent = 'Open the page you want to talk through. Click the Show & Tell icon, then Start review.'
    + (start.words ? ' Or press ' + start.words + '.' : '');
  byId('how2').textContent = "Say what you think as you go. When you're talking about one part of the page, hold Control and click it. "
    + "That part gets a note with your words. The click won't open links or menus."
    + (mark.words ? ' Press ' + mark.words + ' for a note about everything on screen.' : '');
  byId('how3').textContent = 'Click the Show & Tell icon, then Stop review.'
    + (start.words ? ' Or press ' + start.words + ' again.' : '')
    + ' Your words turn into text on this computer, and the review opens in a new tab.';
  byId('startKeys').hidden = !start.keys;
  byId('startKeys').textContent = start.keys;
}

// The pin line shows only while the icon is not on the toolbar. getUserSettings is Chrome 91+;
// onUserSettingsChanged is Chrome 130+, so it is called with ?. (the build targets Chrome 116).
async function renderPin() {
  let pinned = true; // unknown: leave the line out
  try { pinned = !!(await chrome.action.getUserSettings()).isOnToolbar; } catch (_) { /* older Chrome */ }
  byId('pinLine').hidden = pinned;
}

async function render() {
  const { consent, mic } = await chrome.storage.local.get(['consent', 'mic']);
  // Agreed to an older text counts as not agreed: the new text gets its own click.
  const agreed = consented(consent);
  const ready = agreed && !!mic;
  byId('consentText').textContent = CONSENT_TEXT;

  byId('title').textContent = ready ? "You're all set" : 'Set up Show & Tell';
  byId('lede').textContent = ready
    ? "Here's how a review works. Try it on any website, including localhost."
    : 'Talk through a web page, Control-click what you mean, and hand the notes and screenshots to your coding agent. First, two quick steps you only do once.';
  byId('setup').hidden = ready;
  byId('ready').hidden = !ready;
  byId('how').hidden = !ready;
  byId('foot').hidden = !ready;
  byId('macLine').hidden = !/Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');

  byId('step1').dataset.state = agreed ? 'done' : 'active';
  byId('step2').dataset.state = mic ? 'done' : agreed ? 'active' : 'waiting';
  byId('micBtn').disabled = !agreed;
  if (mic || !agreed) showMicProblem(null);
  if (ready) { renderHow(); renderPin(); }
}

byId('agree').addEventListener('click', async () => {
  await chrome.storage.local.set({ consent: { at: Date.now(), version: CONSENT_VERSION, text: CONSENT_TEXT } });
  render();
});

byId('micBtn').addEventListener('click', async () => {
  showMicProblem(null);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    await chrome.storage.local.set({ mic: true });
  } catch (e) {
    showMicProblem(e && e.name === 'NotAllowedError' ? 'blocked' : 'nomic');
  }
  render();
});

// If Chrome already says blocked, show the fix before the click.
(async () => {
  try {
    const p = await navigator.permissions.query({ name: 'microphone' });
    const check = () => { if (p.state === 'denied') showMicProblem('blocked'); else if (micProblem === 'blocked') showMicProblem(null); };
    check();
    p.addEventListener('change', check);
  } catch (_) { /* no Permissions API for the microphone */ }
})();

chrome.storage.onChanged.addListener(render);
chrome.action.onUserSettingsChanged?.addListener(renderPin);
render();

// One line of status for a session, shared by the popup and the review page.
export function statusLine(s) {
  if (!s) return '';
  const p = s.progress || {};
  switch (s.status) {
    case 'recording': return 'Recording.';
    case 'transcribing':
      if (p.phase === 'transcribing' && p.total) return `Turning your voice into text: part ${Math.min(p.done + 1, p.total)} of ${p.total}.`;
      return 'Getting ready to turn your voice into text.';
    case 'exporting': return 'Saving the review to Downloads.';
    case 'done': return 'Saved to Downloads/Show and Tell.';
    case 'failed': return failedLine(s.error);
    default: return '';
  }
}

// A failed review names what to do next, in words a person can act on. The raw error stays in
// the session record and the console for bug reports.
function failedLine(error) {
  const e = String(error || '').toLowerCase();
  if (e.includes('download')) return 'Could not save to Downloads. Check that Chrome is allowed to download files, then press Try again.';
  if (e.includes('microphone') || e.includes('recorder')) return 'The microphone stopped answering. Press Try again.';
  if (e.includes('transcri') || e.includes('model')) return 'Could not turn your voice into text. Press Try again.';
  return 'Could not finish the review. Press Try again.';
}

export function progressFraction(s) {
  const p = (s && s.progress) || {};
  if (!s) return 0;
  if (s.status === 'done' || s.status === 'exporting') return 1;
  if (s.status === 'transcribing' && p.total) return Math.min(1, p.done / p.total);
  return 0;
}

export function handoff(s) {
  const review = s && s.exported && s.exported.review;
  return review ? `Work through my Show & Tell notes on ${s.title}: ${review}` : '';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
}

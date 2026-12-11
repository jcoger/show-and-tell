// render.js: review.md (for the coding agent) and index.html (for the reviewer) from a
// match() result. Port of review.py's render(). Pure: returns strings, writes nothing.
//
//   renderMarkdown(review, { dir }) -> string
//   renderHtml(review, { dir })     -> string
//   review: { session: { title, startedAt | started_at_ms }, recording?: { id }, ...match() }
//   dir:    the session folder, used for image paths and the hand-off line

import { FORWARD_MS } from './match.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const startedAt = (s) => s.startedAt ?? s.started_at_ms;
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const join = (dir, file) => (dir ? `${String(dir).replace(/\/+$/, '')}/${file}` : file);

export function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

export function fmtStyles(st) {
  if (!st) return '';
  const font = `${st['font-size'] ?? ''}/${st['line-height'] ?? ''} ${st['font-weight'] ?? ''} ${(st['font-family'] ?? '').split(',')[0]}`.trim();
  const parts = [`font ${font}`, `color ${st.color}`];
  for (const k of ['background-color', 'padding', 'margin', 'gap', 'border-radius', 'letter-spacing', 'box-shadow']) {
    const v = st[k];
    if (v && !['0px', 'normal', 'none', 'rgba(0, 0, 0, 0)', 'auto'].includes(v)) parts.push(`${k} ${v}`);
  }
  return parts.join('; ');
}

export function noteTitle(n) {
  if (n.elements && n.elements.length > 1) return n.elements.map(noteTitle).join(' + ');
  const info = n.info || {};
  return info.label || (info.kind === 'view' ? 'Whole view' : 'Note');
}

/** React component names worth showing: framework internals such as
 * __next_root_layout_boundary__ say nothing about the clicked element. */
export function reactNames(react) {
  return ((react && react.components) || []).filter((c) => !String(c).startsWith('__'));
}

/** The clicked elements of a note: one, or several when a line pointed at them together. */
const elementsOf = (n) => (n.elements && n.elements.length > 1 ? n.elements : [n]);

function pagesOf(notes) {
  const pages = [];
  for (const n of notes) {
    const u = (n.page || {}).url;
    if (u && !pages.includes(u)) pages.push(u);
  }
  return pages;
}

/** Timeline lines and marks in time order; at the same moment a mark comes first. */
function events(r) {
  const ev = [
    ...(r.timeline || []).map((x) => ({ at: x.at, kind: 'say', x })),
    ...r.notes.flatMap((x) => elementsOf(x).map((el, k) => ({ at: el.t, kind: 'mark', x, el, k }))),
  ];
  return ev.sort((a, b) => a.at - b.at || (a.kind === 'say') - (b.kind === 'say'));
}

/** Detail lines for one clicked element, without the list marker. */
function elementLines(el, dir) {
  const info = el.info || {};
  const out = [];
  if ((el.clicks ?? 1) > 1) out.push(`Clicked ${el.clicks} times in a row; images are from the first click.`);
  if (info.selector) out.push(`Element: \`${info.selector}\``);
  const react = info.react || {};
  const names = reactNames(react);
  const sources = (react.sources || []).slice(0, 2);
  if (names.length || sources.length) {
    out.push(`React: ${[names.join(' < '), sources.length ? `(${sources.join(', ')})` : ''].filter(Boolean).join(' ')}`);
  }
  if (info.styles) out.push(`Styles: ${fmtStyles(info.styles)}`);
  if (info.text && info.kind === 'element') out.push(`Text: "${info.text.slice(0, 160)}"`);
  const shots = [el.crop ? `crop \`${join(dir, el.crop)}\`` : null, el.full ? `full \`${join(dir, el.full)}\`` : null];
  out.push(`Images: ${shots.filter(Boolean).join(' · ')}`);
  return out;
}

export function renderMarkdown(r, { dir } = {}) {
  const s = r.session;
  const d = new Date(startedAt(s));
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const rec = r.recording && r.recording.id ? ` · recording \`${r.recording.id}\`` : '';
  const md = [`# Review: ${s.title}`, '', `${stamp} · ${count(r.notes.length, 'note')}${rec} · speech from: ${r.sources}`];
  if (dir) md.push(`Session folder: \`${dir}\``);
  md.push('');
  const pages = pagesOf(r.notes);
  if (pages.length) md.push('Pages:', ...pages.map((u) => `- ${u}`), '');
  md.push('How to read this: each note is a clicked element and the words said about it. The words are the reviewer\'s, verbatim from the microphone. '
    + `A line goes to the click made while it was said or within ${FORWARD_MS / 1000} s after; otherwise to the click before it. `
    + 'A line that runs on from the one before stays with that line\'s note. Repeat clicks on one element are one note. '
    + 'A line that points at two clicked elements together ("these two", "both") makes one note with both elements and both images. '
    + 'Lines about the page as a whole are listed again under "About the whole page"; each one also stays in its note. '
    + '"This" or "here" means the clicked element. Open the crop before acting on a note. '
    + 'If a note\'s words look like they belong to a neighbour, check the timeline at the end.', '');
  if (r.warning) md.push(`**Warning:** ${r.warning}`, '');
  if (r.wholePage && r.wholePage.length) {
    md.push('## About the whole page', '');
    for (const w of r.wholePage) md.push(`- \`${secs(w.at - startedAt(s))}\` ${w.text} (${whereSaid(w)})`);
    md.push('');
  }
  if (r.intro) md.push('## Before the first note', '', `> ${r.intro}`, '');
  let prevUrl = null;
  for (const n of r.notes) {
    const info = n.info || {};
    const page = n.page || {};
    md.push(`## ${n.n}. ${noteTitle(n)}`, '');
    if (page.url && page.url !== prevUrl) {
      const vp = page.viewport || {};
      md.push(`Page: ${page.url} (${vp.width}×${vp.height})`, '');
      prevUrl = page.url;
    }
    md.push(n.words ? `> ${n.words}` : '> (no words near this click)', '');
    const els = elementsOf(n);
    if (els.length === 1) md.push(...elementLines(n, dir).map((l) => `- ${l}`), '');
    else {
      md.push(`- ${els.length} elements in one note: the words point at them together ("${n.pointer}").`);
      els.forEach((el, k) => {
        md.push(`- Element ${k + 1} (click ${el.marks.join(', ')}): ${noteTitle(el)}`, ...elementLines(el, dir).map((l) => `  - ${l}`));
      });
      md.push('');
    }
  }
  if (r.timeline && r.timeline.length) {
    const t0 = startedAt(s);
    md.push('## Timeline', '', 'Everything that was heard, with clicks inline. Times are from the start of the review.', '');
    for (const { at, kind, x, el, k } of events(r)) {
      const t = `${(Math.max(0, at - t0) / 1000).toFixed(1).padStart(6)}s`;
      if (kind === 'mark') md.push(`- \`${t}\` **▸ note ${x.n}${elementsOf(x).length > 1 ? `, element ${k + 1}` : ''}: ${noteTitle(el)}**`);
      else md.push(`- \`${t}\` ${x.text}${x.source === 'microphone' ? '' : ` _(${x.source})_`}`);
    }
    md.push('');
  }
  return md.join('\n');
}

const secs = (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
/** Where a whole-page line also appears: its note(s), or before the first one. */
function whereSaid(w) {
  const ns = (w.notes || []).filter((n) => n > 0);
  if (!ns.length) return 'said before the first note';
  return `also in note${ns.length > 1 ? 's' : ''} ${ns.join(' and ')}`;
}

/** "Dec 10 at 10:45 AM": the exported page is opened later, so no "Today". */
function metaDate(ms) {
  const d = new Date(ms);
  const h = d.getHours() % 12 || 12;
  return `${MONTHS[d.getMonth()]} ${d.getDate()} at ${h}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** m:ss from the start of the review. */
const clock = (ms) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(t / 60)}:${pad(t % 60)}`;
};

const host = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; }
};
/** A page as a short label: host with its port, and the path. */
const pageLabel = (url) => {
  try { const u = new URL(url); return `${u.host.replace(/^www\./, '')}${u.pathname}`; } catch (_) { return url; }
};
const cut = (text, max) => (text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, '')}…` : text);

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201C', rdquo: '\u201D', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013' };
/** HTML entities to text in one pass, so "&amp;quot;" stays "&quot;". The result is escaped again on output. */
const decodeEntities = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ref) => {
  if (ref[0] === '#') {
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all;
  }
  return NAMED[ref.toLowerCase()] ?? all;
});

/** The first heading inside a clicked element's saved HTML: a card's title, not its body. */
function headingIn(html) {
  const m = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(String(html || ''));
  if (!m) return '';
  return decodeEntities(m[2].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** rgb(43, 43, 43) to #2B2B2B; anything else (or a see-through color) as given. */
function hex(color) {
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(String(color || '').trim());
  if (!m || (m[4] !== undefined && Number(m[4]) < 1)) return color || '';
  return `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** The title of a clicked element on the review page: its own words, without the tag. */
export function displayTitle(n) {
  if (n.elements && n.elements.length > 1) return n.elements.map((el) => cut(displayTitle(el), 40)).join(' + ');
  const info = n.info || {};
  if (info.kind === 'view') return 'Whole view';
  const heading = /^h[1-6]$/i.test(info.tag || '') ? '' : headingIn(info.html);
  if (heading) return cut(heading, 90);
  const text = String(info.text || '').replace(/\s+/g, ' ').trim();
  if (text) return cut(text, 90);
  const label = String(info.label || '');
  const m = /^[\w-]+: "(.*)"$/.exec(label);
  return (m ? m[1] : label) || 'Note';
}

/** One mono line under a note's words: what was clicked, in the terms a developer checks. */
function specLine(el) {
  const info = el.info || {};
  const vp = (el.page || {}).viewport || {};
  const parts = [];
  if (info.kind === 'view') parts.push(`everything on screen${vp.width ? `, ${vp.width} × ${vp.height}` : ''}`);
  else {
    const tag = info.tag || String(info.label || '').split(/[:.#\s]/)[0];
    if (tag) parts.push(tag);
    const st = info.styles || {};
    const family = String(st['font-family'] || '').split(',')[0].replace(/["']/g, '').trim();
    const font = [family, st['font-size']].filter(Boolean).join(' ');
    if (font) parts.push(`font: ${font}`);
    if (st.color) parts.push(`color: ${hex(st.color)}`);
  }
  if ((el.clicks ?? 1) > 1) parts.push(`clicked ${el.clicks} times`);
  return parts;
}

// The note picture: one 4:3 box cut from the full screenshot at display time, zoomed so the
// clicked words fill it (up to ZOOM_MAX), with the words outlined. The box is BOX_W x BOX_H
// units; positions are written as percentages so it can shrink on a narrow window.
const BOX_W = 480;
const BOX_H = 360;
const BOX_ROOM = 32;   // space kept around the clicked words, each side
const ZOOM_MAX = 1.25; // more than this cut hard through the next line of the page
const RING_OUT = 4;    // the outline sits this far outside the words
const pct = (v, of) => `${+((v / of) * 100).toFixed(3)}%`;

/** Where the screenshot and the outline sit in the box, or null when the click carries no
 * size (then the saved crop is shown whole). Uses the clicked text's own bounds when the
 * extension saved them (textRect), else the element's box. */
export function noteBox(el) {
  const info = el.info || {};
  const vp = (el.page || {}).viewport || {};
  const vw = vp.width;
  const vh = vp.height;
  if (!vw || !vh || !el.full) return null;
  const fit = () => {
    const s = Math.min(BOX_W / vw, BOX_H / vh);
    return { s, ring: null };
  };
  let place = fit();
  const r = info.kind === 'view' ? null : (info.textRect || info.rect);
  if (r) {
    const x = Math.max(0, r.x);
    const y = Math.max(0, r.y);
    const w = Math.min(vw, r.x + r.width) - x;
    const h = Math.min(vh, r.y + r.height) - y;
    if (w > 0 && h > 0) {
      const s = Math.min(BOX_W / (w + BOX_ROOM * 2), BOX_H / (h + BOX_ROOM * 2), ZOOM_MAX);
      place = { s, ring: { x, y, w, h }, cx: x + w / 2, cy: y + h / 2 };
    }
  }
  const iw = vw * place.s;
  const ih = vh * place.s;
  const axis = (size, box, centre) => (size <= box ? (box - size) / 2
    : Math.min(0, Math.max(box - size, box / 2 - centre * place.s)));
  const left = axis(iw, BOX_W, place.cx ?? vw / 2);
  const top = axis(ih, BOX_H, place.cy ?? vh / 2);
  const out = {
    img: `left:${pct(left, BOX_W)};top:${pct(top, BOX_H)};width:${pct(iw, BOX_W)};height:${pct(ih, BOX_H)}`,
    ring: null,
  };
  if (place.ring) {
    const { x, y, w, h } = place.ring;
    out.ring = `left:${pct(x * place.s + left - RING_OUT, BOX_W)};top:${pct(y * place.s + top - RING_OUT, BOX_H)};`
      + `width:${pct(w * place.s + RING_OUT * 2, BOX_W)};height:${pct(h * place.s + RING_OUT * 2, BOX_H)}`;
  }
  return out;
}

export function renderHtml(r, { dir } = {}) {
  const e = escapeHtml;
  const s = r.session;
  const t0 = startedAt(s);
  const stopped = s.stoppedAt ?? s.stopped_at_ms;
  const pages = pagesOf(r.notes);
  const pin = (n, href = true) => (href ? `<a class=pin href="#note-${n}">${n}</a>` : `<span class=pin>${n}</span>`);

  // Everything said, with a numbered pin where each click fell. It opens the page, because a
  // note's words are matched by time and a person can check that match here at a glance.
  const said = [];
  const times = [];
  if (r.timeline && r.timeline.length) {
    const evs = events(r).filter((v) => v.kind === 'mark' || (v.x.source ?? 'microphone') === 'microphone');
    for (const v of evs) {
      if (v.kind === 'mark') {
        said.push(pin(v.x.n));
        times.push(`${pin(v.x.n, false)} ${clock(v.at - t0)}`);
      } else said.push(e(v.x.text));
    }
    const spoken = r.timeline.filter((x) => (x.source ?? 'microphone') === 'microphone');
    if (spoken.length) times.unshift(`${clock(spoken[0].at - t0)} to ${clock(spoken[spoken.length - 1].at - t0)}`);
  }
  const saidBlock = said.some((x) => !x.startsWith('<a class=pin'))
    ? `<section class=said><h2>Everything you said, with your clicks</h2><p class=run>${said.join(' ')}</p><p class=times>${times.join(' · ')}</p></section>`
    : '';

  let prevUrl = null;
  const cards = r.notes.map((n) => {
    const page = n.page || {};
    const els = elementsOf(n);
    const pageLine = pages.length > 1 && page.url && page.url !== prevUrl
      ? `<p class=page>${e(pageLabel(page.url))}</p>` : '';
    if (page.url) prevUrl = page.url;
    const boxes = els.map((el) => {
      const b = noteBox(el);
      if (!b) return `<a class="shot whole" href="${e(el.full || el.crop || '')}"><img src="${e(el.crop || el.full || '')}" alt=""></a>`;
      return `<a class=shot href="${e(el.full)}"><img src="${e(el.full)}" alt="" style="${b.img}">${b.ring ? `<span class=ring style="${b.ring}"></span>` : ''}</a>`;
    }).join('');
    const details = [];
    els.forEach((el, k) => {
      const info = el.info || {};
      const react = info.react || {};
      const label = els.length > 1 ? `Element ${k + 1}` : 'Element';
      if (info.selector) details.push(`<dt>${label}</dt><dd><code>${e(info.selector)}</code></dd>`);
      const names = reactNames(react);
      if (names.length || (react.sources && react.sources.length)) {
        details.push(`<dt>React</dt><dd>${e(names.join(' < '))}`
          + (react.sources && react.sources.length ? `<br><code>${e(react.sources.slice(0, 2).join(', '))}</code>` : '') + '</dd>');
      }
      if (info.styles) details.push(`<dt>Styles</dt><dd>${e(fmtStyles(info.styles))}</dd>`);
    });
    if (page.url) details.push(`<dt>Page</dt><dd><a href="${e(page.url)}">${e(page.url)}</a></dd>`);
    const words = n.words ? `<p class=words>${e(n.words)}</p>` : '<p class="words none">Nothing was said near this click.</p>';
    // Each part stays on one line ("color: #2B2B2B" never breaks after the colon).
    // Two clicked elements with the same tag, font and color share one line.
    const specs = [...new Set(els.map((el) => specLine(el).join('\u0000')))].filter(Boolean)
      .map((x) => x.split('\u0000').map((part) => `<span>${e(part)}</span>`).join(' · '));
    const spec = specs.length === 1 && els.length > 1 ? `${specs[0]} · <span>${els.length === 2 ? "both elements" : `all ${els.length} elements`}</span>`
      : specs.join(' + ');
    const more = details.length
      ? `<details class=el><summary>${spec ? `<span class=spec>${spec}</span>` : ''}<span class=more>Details</span></summary><dl>${details.join('')}</dl></details>`
      : (spec ? `<p class=el><span class=spec>${spec}</span></p>` : '');
    return `${pageLine}
<article class=note id=note-${n.n}>
  <header><span class=n>${n.n}</span><h2>${e(displayTitle(n))}</h2><time>${clock(n.t - t0)}</time></header>
  <div class=boxes>${boxes}</div>
  ${words}
  ${more}
</article>`;
  });

  const warn = r.warning ? `<p class=warn>${e(r.warning)}</p>` : '';
  const whole = r.wholePage && r.wholePage.length
    ? `<section class=whole><h2>About the whole page</h2><ul>${r.wholePage.map((w) => `<li><code>${clock(w.at - t0)}</code> ${e(w.text)} <span class=muted>(${e(whereSaid(w))})</span></li>`).join('')}</ul></section>`
    : '';
  const facts = [
    pages.length > 1 ? `${host(pages[0])} · ${pages.length} pages` : host(pages[0] || ''),
    count(r.notes.length, 'note'),
    stopped ? clock(stopped - t0) : '',
    metaDate(t0),
  ].filter(Boolean).join(' · ');
  const handoff = `Work through my Show & Tell notes on ${s.title}: ${join(dir, 'review.md')}`;
  return `<!doctype html>
<html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Review: ${e(s.title)}</title>
<style>
:root{color-scheme:light dark;--nt-color-window:#FFFFFF;--nt-color-fill:#F5F5F4;--nt-color-separator:#E3E3E1;--nt-color-label:#1D1D1F;--nt-color-secondary:#6E6E73;--inl-pencil:#2D68B0;--sans:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,monospace}
@media (prefers-color-scheme:dark){:root{--nt-color-window:#1C1C1E;--nt-color-fill:#2C2C2E;--nt-color-separator:#3A3A3C;--nt-color-label:#F5F5F7;--nt-color-secondary:#98989D;--inl-pencil:#6AA0E0}}
body{margin:0;background:var(--nt-color-window);color:var(--nt-color-label);font:15px/1.5 var(--sans)}
main{max-width:720px;margin:0 auto;padding:48px 24px 96px}
h1{font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.01em;margin:0 0 8px}
.meta{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:24px;margin-bottom:32px;border-bottom:1px solid var(--nt-color-separator)}
.facts{font-size:13px;line-height:18px;color:var(--nt-color-secondary);margin-right:auto}
.btn{display:inline-block;font:600 13px/18px var(--sans);padding:7px 12px;border:0;border-radius:8px;cursor:pointer;text-decoration:none}
.btn.secondary{background:var(--nt-color-fill);color:var(--nt-color-label)} .btn.secondary:hover{background:var(--nt-color-separator)}
.btn.copy{background:var(--nt-color-label);color:var(--nt-color-window)} .btn.copy:hover{background:color-mix(in srgb,var(--nt-color-label) 82%,var(--nt-color-window))}
a:focus-visible,button:focus-visible,summary:focus-visible{outline:2px solid var(--inl-pencil);outline-offset:2px;border-radius:4px}
.said{padding-bottom:32px;margin-bottom:40px;border-bottom:1px solid var(--nt-color-separator)}
.said h2,.whole h2{font-size:15px;line-height:22px;font-weight:600;margin:0 0 10px}
.run{font-size:17px;line-height:30px;max-width:620px;margin:0 0 10px}
.pin{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:19px;height:19px;padding:0 4px;margin:0 1px;border:1.5px solid var(--inl-pencil);border-radius:10px;color:var(--inl-pencil);font:600 11px/1 var(--sans);vertical-align:2px;text-decoration:none}
a.pin:hover{background:var(--inl-pencil);color:var(--nt-color-window)}
.times{font:12px/20px var(--mono);color:var(--nt-color-secondary);margin:0} .times .pin{min-width:16px;height:16px;font-size:10px;vertical-align:1px}
.warn{background:var(--nt-color-fill);border-radius:10px;padding:12px 16px;margin:0 0 32px;max-width:620px}
.whole{margin-bottom:40px} .whole ul{list-style:none;padding:0;margin:0;max-width:620px} .whole li{padding:3px 0}
.whole code,.note time{font:13px/24px var(--mono);color:var(--nt-color-secondary)} .whole code{display:inline-block;min-width:44px;font-size:12px}
.muted{color:var(--nt-color-secondary)}
.page{font-size:13px;line-height:18px;color:var(--nt-color-secondary);margin:0 0 20px;overflow-wrap:anywhere}
.note{margin:0 0 56px;scroll-margin-top:24px}
.note header{display:flex;align-items:baseline;gap:12px;margin-bottom:12px}
.n{flex-shrink:0;width:24px;margin-left:-36px;font:13px/24px var(--mono);color:var(--nt-color-secondary)}
.note h2{flex:1;min-width:0;font-size:17px;line-height:24px;font-weight:600;margin:0;overflow-wrap:anywhere}
.boxes{display:grid;gap:12px;margin-bottom:14px}
.shot{position:relative;display:block;width:100%;max-width:480px;aspect-ratio:4/3;overflow:hidden;box-sizing:border-box;border:1px solid var(--nt-color-separator);border-radius:10px;background:var(--nt-color-window)}
.shot img{position:absolute;display:block;max-width:none}
.shot.whole img{position:static;width:100%;height:100%;object-fit:contain}
.ring{position:absolute;box-sizing:border-box;border:2px solid var(--inl-pencil);border-radius:4px;pointer-events:none}
.words{font-size:17px;line-height:26px;max-width:620px;margin:0 0 10px} .words.none{color:var(--nt-color-secondary)}
.el{font-size:13px;line-height:18px;color:var(--nt-color-secondary);margin:0}
.el summary{cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px} .el summary::-webkit-details-marker{display:none}
.spec{font:12px/18px var(--mono)} .spec span{white-space:nowrap}
.more{font-weight:500;white-space:nowrap} .more::before{content:"";display:inline-block;width:5px;height:5px;margin:0 7px 1px 0;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg)}
.el[open] .more::before{transform:rotate(45deg);margin-bottom:3px}
dl{display:grid;grid-template-columns:72px 1fr;gap:6px 12px;margin:12px 0 0;max-width:620px} dt{font-weight:600} dd{margin:0;overflow-wrap:anywhere}
code{font:12px var(--mono)} dd a{color:inherit}
@media (max-width:800px){.n{margin-left:0}}
</style></head>
<body><main>
<h1>${e(s.title)}</h1>
<div class=meta><span class=facts>${e(facts)}</span><a class="btn secondary" href="review.md">Open review.md</a>
<button class="btn copy" data-text="${e(handoff)}">Copy for your agent</button></div>
${warn}
${saidBlock}
${whole}
${cards.join('')}
</main>
<script>
// One click puts the hand-off line on the clipboard: paste it into any coding agent on this computer.
document.querySelector('.copy').addEventListener('click', async ev => {
  const b = ev.currentTarget, text = b.dataset.text;
  try { await navigator.clipboard.writeText(text); }
  catch (_) {
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy for your agent'; }, 1500);
});
</script>
</body></html>`;
}

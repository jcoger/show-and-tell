// match.js: which spoken words belong to which click. Port of review.py's matcher
// (group_repeat_clicks, spoken_end, runs_on, match), plus a word-aware path for
// transcribers that give word times (in-browser Whisper).
//
// Pure: no browser, Node or I/O APIs, so the same file runs in the extension and,
// through JavaScriptCore, in the Mac app. Times are epoch ms on one clock.
//
//   match(session, marks, lines) -> { intro, introSpeech, notes, timeline, wholePage, warning, sources, matcher, linesUsed }
//   session: { startedAt, stoppedAt }   (started_at_ms / stopped_at_ms also accepted)
//   marks:   [{ n, t, info, page }]     t = epoch ms of the click
//   lines:   [{ at, until, text, source?, words?: [{ at, until, text }] }]
//   notes:   [{ ...first mark, n, marks: [n...], clicks, words, speech, elements? }]
//            elements: the clicked elements when one line points at two ("these two")
//
// Lines without `words` take the line path (Hex-shaped, pause-cut lines; the rules in
// review.py, unchanged). Lines from wordsToLines() carry `words` and take the word path.

export const FORWARD_MS = 3000;        // a line ending this soon before a click belongs to that click
export const REPEAT_CLICK_MS = 10000;  // same element clicked again this soon: one note, not two
export const RUN_ON_GAP_MS = 1500;     // a continuing line starting this soon after the last one runs on from it
const DEICTIC = /\b(this|here|these|those)\b/i;
// A line about the page as a whole: it says "page" and no pointing word ties it to the
// clicked element. "This page", "this whole page" and "this is ... page" point at the page.
const PAGE = /\bpages?\b/i;
const POINTS_AT_ELEMENT = /\b(?:here|(?:these|those)\b(?!\s+(?:\w+\s+){0,2}pages?\b)|this\b(?!\s+(?:\w+\s+){0,2}pages?\b|\s+(?:is|was|feels?|looks?|seems?|just|really|probably)\b|'s\b))/i;

// Word path. Tuned by replaying real recorded reviews, which are kept private.
export const PAUSE_MS = 700;           // cut a line at a pause this long (600 to 900 score the same)
export const WORD_MAX_MS = 600;        // Whisper gives a word the pause after it; count at most this much (400 to 800 the same; 1000 loses "pink")
export const MAX_LINE_WORDS = 0;       // cut after this many words; 0 = off (8, amendment 2's default, cost three heart lines)
export const MAX_LINE_MS = 0;          // cut when a line reaches this long; 0 = off (3000, the parked knob, cost two)
export const RUN_ON_GUARD_MS = 1000;   // a line ending this close before its click is never pulled back as a run-on
export const PLURAL_BEFORE_MS = 1500;  // "these two ..." said this soon after a click also covers that click
export const BRIDGE_MS = 3000;        // "Look [click] ... at all of that": a lowercase line this soon after a click-split fragment finishes it
const PLURAL = new Set(['these', 'those', 'both']);
const SENTENCE_END = /[.?!]['")\]]*$/;
const CLAUSE_END = /[,;:]['")\]]*$/;            // a finished clause: "The header feels heavy,"
const NEW_CLAUSE = /^(and|but|or|so|then|also|plus)\b/i; // a line that starts its own clause

const words = (text) => text.split(/\s+/).filter(Boolean);
const startsLower = (text) => {
  const c = text.charAt(0);
  return c !== c.toUpperCase() && c === c.toLowerCase();
};
const isMic = (e) => (e.source ?? 'microphone') === 'microphone';
const joinText = (es) => es.map((e) => e.text.trim()).join(' ').trim();

function sessionTimes(s) {
  return {
    startedAt: s.startedAt ?? s.started_at_ms,
    stoppedAt: s.stoppedAt ?? s.stopped_at_ms ?? null,
  };
}

/** Merge back-to-back clicks on one element (same selector and URL, within
 * REPEAT_CLICK_MS) into one note. People click again when they're not sure the first
 * one took. */
export function groupRepeatClicks(marks) {
  const groups = [];
  for (const m of marks) {
    const info = m.info || {};
    const page = m.page || {};
    const key = info.kind === 'element' ? `${info.selector}\u0000${page.url}` : null;
    const g = groups[groups.length - 1];
    if (g && key && g.key === key && m.t - g.times[g.times.length - 1] <= REPEAT_CLICK_MS) {
      g.times.push(m.t);
      g.members.push(m);
    } else {
      groups.push({ key, times: [m.t], members: [m], mark: m });
    }
  }
  return groups;
}

/** When the words in a line likely ended. Word lines: the last word's start plus at most
 * WORD_MAX_MS (already in `until`). Hex lines: ~0.45 s a word plus a beat, capped at
 * Hex's end, because Hex pads a line's end with the silence after it. */
/** True when a line talks about the page as a whole ("this page still feels
 * unfinished", "this is the weakest page so far") rather than the clicked element. */
export function aboutWholePage(text) {
  const t = String(text).replace(/[’‘]/g, "'");
  return PAGE.test(t) && !POINTS_AT_ELEMENT.test(t);
}

export function spokenEnd(e) {
  if (e.words && e.words.length) return e.until;
  return Math.min(e.until, e.at + 500 + 450 * words(e.text).length);
}

/** Line path: true when line e continues prev's sentence: starts lowercase, follows
 * closely, and doesn't point at something new. */
export function runsOn(prev, e) {
  const text = e.text.trim();
  return Boolean(text) && startsLower(text) && e.at - prev.until <= RUN_ON_GAP_MS && !DEICTIC.test(text);
}

/** Word path: the same, and the line before has no sentence end. Whisper punctuates,
 * so a lowercase start after a full stop is a transcriber slip, not a run-on. */
export function runsOnWords(prev, e) {
  return runsOn(prev, e) && !SENTENCE_END.test(prev.text.trim());
}

const wordEnd = (w, wordMaxMs = WORD_MAX_MS) => Math.min(w.until, w.at + wordMaxMs);

/** Words to lines. words: [{ at, until, text }] in epoch ms, in order. Cut a line at a
 * pause of PAUSE_MS or more, after a sentence end, and at the optional word and length
 * caps. A word's end counts at most WORD_MAX_MS after its start, because Whisper gives
 * the silence after a word to that word, which hides the pause. */
export function wordsToLines(input, opts = {}) {
  const pauseMs = opts.pauseMs ?? PAUSE_MS;
  const wordMaxMs = opts.wordMaxMs ?? WORD_MAX_MS;
  const maxWords = opts.maxWords ?? MAX_LINE_WORDS;
  const maxMs = opts.maxMs ?? MAX_LINE_MS;
  const lines = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    const last = cur[cur.length - 1];
    lines.push({ at: cur[0].at, until: wordEnd(last, wordMaxMs), text: joinText(cur), words: cur });
    cur = [];
  };
  for (const raw of input) {
    const text = String(raw.text ?? '').trim();
    if (!text) continue;
    const w = { at: raw.at, until: raw.until, text };
    if (cur.length) {
      const last = cur[cur.length - 1];
      if (w.at - wordEnd(last, wordMaxMs) >= pauseMs || SENTENCE_END.test(last.text)
          || (maxWords && cur.length >= maxWords) || (maxMs && w.at - cur[0].at >= maxMs)) flush();
    }
    cur.push(w);
  }
  flush();
  return lines;
}

/** Transcriber word times in seconds from the start of the audio, to epoch ms.
 * words: [{ text, start, end }] (transformers.js `chunks` mapped to start and end). */
export function wordsFromSeconds(input, audioStartMs) {
  return input.map((w) => ({
    at: Math.round(audioStartMs + w.start * 1000),
    until: Math.round(audioStartMs + w.end * 1000),
    text: w.text,
  }));
}

/** Hex transcript (meeting.timestamp_ms plus entries with start_ms, end_ms, source) to
 * lines on the session clock. */
export function hexLines(session, transcript) {
  const base = transcript.meeting.timestamp_ms + Math.trunc(Number(session.clock_offset_ms ?? session.clockOffsetMs ?? 0) || 0);
  return (transcript.entries || []).map((e) => ({
    at: base + e.start_ms, until: base + e.end_ms, text: e.text, source: e.source,
  }));
}

function firstClickIn(groups, lo, hi) {
  const i = groups.findIndex((g) => g.times.some((t) => lo <= t && t <= hi));
  return i < 0 ? null : i;
}

const firstTimeFrom = (g, at) => Math.min(...g.times.filter((t) => t >= at));

function lastEarlier(groups, at) {
  let owner = null;
  groups.forEach((g, i) => { if (g.times[0] < at) owner = i; });
  return owner;
}

/** Line path: review.py match(), rule for rule. */
function assignLines(mic, groups) {
  const owners = [];
  let prev = null;
  for (const e of mic) {
    let owner = firstClickIn(groups, e.at, e.until + FORWARD_MS);
    const forward = owner !== null && firstTimeFrom(groups[owner], e.at) > spokenEnd(e);
    if (owner === null) owner = lastEarlier(groups, e.at);
    // A run-on line ("...the caption is" / "a bit too small.") stays with its sentence when
    // the click it was heading for lands clearly after the words.
    if (prev !== null && forward && owner !== owners[owners.length - 1] && runsOn(prev, e)) {
      owner = owners[owners.length - 1];
    }
    owners.push(owner);
    prev = e;
  }
  return { pieces: mic, owners };
}

/** Split each line at every click that lands inside it (a word starts before the click
 * and another at or after it). The piece before a click records the click as `cut`. */
function splitAtClicks(lines, times) {
  const out = [];
  for (const line of lines) {
    let rest = line.words;
    for (const t of times) {
      if (!(rest[0].at < t && rest[rest.length - 1].at >= t)) continue;
      const head = rest.filter((w) => w.at < t);
      out.push(piece(line, head, t));
      rest = rest.filter((w) => w.at >= t);
    }
    out.push(piece(line, rest, null));
  }
  return out;
}

function piece(line, ws, cut) {
  return {
    at: ws[0].at, until: wordEnd(ws[ws.length - 1]), text: joinText(ws), words: ws,
    source: line.source, cut,
  };
}

const bare = (text) => String(text).toLowerCase().replace(/[^a-z]/g, '');

/** Word path. A line that points at two things ("these two sections", "both", "those")
 * covers two clicks: the first click made while it is said, and the click made at most
 * PLURAL_BEFORE_MS before it starts. The two become one note, the way repeat clicks do.
 * The pointing word has to come before the click inside the line, so "this is heavy
 * [click] and these ..." stays with the one click. Words already said for the earlier
 * click join the note: even an "okay" said just before it would otherwise block the
 * merge. Measured on a real review: "These two sections ..." started 0.6 s after one
 * click, the next click came 1 s in, and the first click was left with no words. */
export function mergePlural(mic, groups) {
  const out = [...groups];
  const groupAt = (t) => out.findIndex((g) => g.times.includes(t));
  const times = () => out.flatMap((g) => g.times).sort((a, b) => a - b);
  for (const line of mic) {
    const ptr = line.words.find((w) => PLURAL.has(bare(w.text)));
    if (!ptr) continue;
    const ts = times();
    const inside = ts.find((t) => line.at <= t && t <= line.until);
    const before = ts.filter((t) => t < line.at).pop();
    if (inside === undefined || before === undefined || ptr.at > inside || line.at - before > PLURAL_BEFORE_MS) continue;
    const i = groupAt(before);
    const j = groupAt(inside);
    if (i < 0 || j !== i + 1) continue;
    const [a, b] = [out[i], out[j]];
    out.splice(i, 2, {
      key: null,
      times: [...a.times, ...b.times],
      members: [...a.members, ...b.members],
      mark: a.mark,
      parts: [...(a.parts || [a]), ...(b.parts || [b])],
      pointer: a.pointer || pointerText(line.words, ptr),
    });
  }
  return out;
}

/** The pointing words as said: "These two", "both". */
function pointerText(words, ptr) {
  const next = words[words.indexOf(ptr) + 1];
  const count = next && ['two', 'three', 'four'].includes(bare(next.text));
  return (count ? `${ptr.text.trim()} ${next.text.trim()}` : ptr.text.trim()).replace(/[.,!?;:]+$/, '');
}

/** One clicked element of a note that covers several. */
function elementOf(g) {
  const { n, t, info, page, crop, full } = g.mark;
  return { n, t, info, page, crop, full, marks: g.members.map((m) => m.n), clicks: g.times.length };
}

/** Word path: line e finishes the sentence fragment p before it across a click. A click
 * sits between them, it is the latest click before e and p's own, e starts lowercase
 * with no pointing word, and p has no sentence end. A fragment that ends a clause (comma,
 * semicolon, colon) or a line that opens one (and, but, so...) is two thoughts, not one. */
function bridged(p, e, times, groups, prevOwner) {
  return prevOwner !== undefined && prevOwner !== null && startsLower(e.text) && !DEICTIC.test(e.text)
    && !SENTENCE_END.test(p.text.trim()) && !CLAUSE_END.test(p.text.trim()) && !NEW_CLAUSE.test(e.text.trim())
    && e.at - p.until <= BRIDGE_MS
    && times.some((t) => p.at < t && t < e.at) && prevOwner === lastEarlier(groups, e.at);
}

/** Word path. The line rules, with five changes measured on real reviews:
 * 1. A click that lands inside a line splits it; each piece is matched on its own.
 * 2. A line only follows a click forward when that click lands in the pause after it,
 *    or inside a later line it runs on into. A click made while a new thought is being
 *    said belongs to that thought, not to the words before it.
 * 3. A line that ends within RUN_ON_GUARD_MS of its click is never pulled back as a run-on.
 * 4. Click, then talk. A line that follows the click before it more closely than it
 *    leads into the click after it (and ends more than RUN_ON_GUARD_MS before that
 *    click) is commentary on the click before. FORWARD_MS alone sent a three-word aside to
 *    a click 1.45 s after it, though the click before it came 0.37 s earlier.
 * 5. A lowercase line with no pointing word, up to BRIDGE_MS after a fragment with no
 *    sentence end, finishes that fragment when a click sits between them, that click is
 *    the fragment's and the latest before the line, and neither piece is cut by a click.
 *    The 1.5 s run-on gap missed "Look [click] ... at all of that." by 0.3 s, and the
 *    click that came right after "that." pulled the words onto the next click. Not when
 *    the fragment ends a clause or the line opens one: "The header feels heavy, [click]
 *    and the navigation is cramped [click]" is talk-then-click, two notes (review 2026-12-10).
 *
 * Measured 2026-12-10 by replaying six private recorded reviews, A to F (F was recorded in
 * the click-then-talk pattern). Wrong lines at the measured clock, before and after: F 2 and 0,
 * the others unchanged (A 2, B 0, C 0, D 0, E 0); A 6 of 6
 * phrases. Notes for the five older reviews are word for word the same, so the rules
 * never change them. Clock shifted -500 to +500 ms: E stays 0 to 1 and A 2 to 2 with
 * 6 of 6 at 21 of 21 offsets; F is 0 wrong from -500 to +400 (it was 2 from -300 to +400).
 * Without the RUN_ON_GUARD_MS floor on rule 4, E goes to 0 to 2 (a line that ends
 * 50 ms before its click, 30 ms after the click before it, tipped to the click before). */
function assignWords(mic, groups) {
  const times = groups.flatMap((g) => g.times).sort((a, b) => a - b);
  const pieces = splitAtClicks(mic, times);
  const cont = pieces.map((p, i) => i > 0 && runsOnWords(pieces[i - 1], p));
  const owners = [];
  for (let i = 0; i < pieces.length; i++) {
    const e = pieces[i];
    // Click, then talk: "Look [click] ... at all of that." The line before has no
    // sentence end and a click sits in the pause, so this line finishes that sentence.
    if (i > 0 && !pieces[i - 1].cut && !e.cut && bridged(pieces[i - 1], e, times, groups, owners[i - 1])) {
      owners.push(owners[i - 1]);
      continue;
    }
    let owner = firstClickIn(groups, e.at, e.until + FORWARD_MS);
    let clickT = owner === null ? null : firstTimeFrom(groups[owner], e.at);
    if (owner !== null && clickT > e.until) {
      // Is the click made while a later line is said? Then it's that line's click.
      const j = pieces.findIndex((p, k) => k > i && (p.cut === clickT || (p.at <= clickT && clickT <= p.until)));
      if (j > i && !cont.slice(i + 1, j + 1).every(Boolean)) owner = clickT = null;
    }
    const forward = owner !== null && clickT > spokenEnd(e);
    // Click, then talk: a line that starts nearer the click before it than it ends from
    // the click after it is commentary on the click before.
    if (forward) {
      const prevT = times.filter((t) => t < e.at).pop();
      if (prevT !== undefined && e.at - prevT < clickT - e.until && clickT - e.until > RUN_ON_GUARD_MS) owner = groups.findIndex((g) => g.times.includes(prevT));
    }
    if (owner === null) owner = lastEarlier(groups, e.at);
    if (i > 0 && forward && owner !== owners[i - 1] && cont[i] && clickT - spokenEnd(e) > RUN_ON_GUARD_MS) {
      owner = owners[i - 1];
    }
    owners.push(owner);
  }
  return { pieces, owners };
}

/** Give each line of speech to a click.
 *
 * A line belongs to the first click that lands while it's said or within FORWARD_MS
 * after it ends ("ok so this card is heavy" ... click). Otherwise it belongs to the most
 * recent earlier click (commentary after clicking). Lines before any click are the
 * intro. A run-on line stays with its sentence instead of jumping ahead to the next
 * click, and repeat clicks on one element are one note.
 *
 * Only microphone lines are matched; other sources stay in the timeline. */
export function match(session, marks, lines) {
  const { startedAt, stoppedAt } = sessionTimes(session);
  const lo = startedAt - 2000;
  const hi = (stoppedAt ?? 1e15) + 2000;
  const entries = lines.filter((e) => lo <= e.at && e.at <= hi).sort((a, b) => a.at - b.at);
  const mic = entries.filter(isMic);
  const sorted = [...marks].sort((a, b) => a.t - b.t);
  const timeline = entries.map((e) => ({ at: e.at, text: e.text.trim(), source: e.source ?? 'microphone' }));
  let groups = groupRepeatClicks(sorted);
  const noteOf = (g, i, extra) => ({
    ...g.mark, n: i + 1, marks: g.members.map((m) => m.n), clicks: g.times.length,
    ...(g.parts ? { elements: g.parts.map(elementOf), pointer: g.pointer } : {}), ...extra,
  });
  if (!mic.length) {
    return {
      intro: '',
      introSpeech: [],
      notes: groups.map((g, i) => noteOf(g, i, { words: '', speech: [] })),
      sources: 'none', matcher: null, linesUsed: 0, timeline, wholePage: [],
      warning: 'No speech was heard from the microphone in this session, so there are no words to match to clicks. '
        + 'If you talked, check which microphone is selected and record again.'
        + (entries.length ? ' Other audio was recorded; it is in the timeline below, unmatched.' : ''),
    };
  }
  const wordPath = mic.every((e) => Array.isArray(e.words) && e.words.length > 0);
  if (wordPath) groups = mergePlural(mic, groups);
  const { pieces, owners } = wordPath ? assignWords(mic, groups) : assignLines(mic, groups);
  const intro = [];
  const buckets = groups.map(() => []);
  pieces.forEach((e, i) => (owners[i] === null ? intro : buckets[owners[i]]).push(e));
  const speech = (es) => es.map((e) => ({
    at: e.at, until: e.until, text: e.text, source: e.source ?? 'microphone', ...(e.words ? { words: e.words } : {}),
  }));
  const notes = groups.map((g, i) => noteOf(g, i, { words: joinText(buckets[i]), speech: speech(buckets[i]) }));
  // Whole-page remarks are repeated in their own list; each stays in its note too.
  const wholePage = mic.filter((e) => aboutWholePage(e.text)).map((e) => ({
    at: e.at, text: e.text.trim(),
    notes: [...new Set(pieces.flatMap((p, i) => (p === e || (p.words && e.words && e.words.includes(p.words[0]))
      ? [owners[i] === null ? 0 : owners[i] + 1] : [])))],
  }));
  return {
    intro: joinText(intro), introSpeech: speech(intro), notes, sources: 'microphone', warning: null, timeline, wholePage,
    matcher: wordPath ? 'words' : 'lines', linesUsed: mic.length,
  };
}

// Checks on render.js output. No browser, no fixtures.
//   node test/render.test.mjs
import { renderHtml, renderMarkdown, displayTitle, noteBox } from '../src/render.js';

const fails = [];
let passed = 0;
const check = (label, ok, got) => { if (ok) passed += 1; else fails.push(`${label}\n  got ${JSON.stringify(got)}`); };

const el = (n, t, extra = {}) => ({
  n, t, info: { kind: 'element', selector: `div.e${n}`, label: `div: "element ${n}"`, react: { components: ['__next_root_layout_boundary__'], sources: [] }, ...extra },
  page: { url: 'https://x.test/', viewport: { width: 1200, height: 800 } }, crop: `shots/00${n}-crop.png`, full: `shots/00${n}-full.png`,
});
const review = (notes, more = {}) => ({ session: { title: 'Test page', startedAt: 0 }, sources: 'microphone', timeline: [], intro: '', notes, ...more });
const lines = (md, needle) => md.split('\n').filter((l) => l.includes(needle));

// React: framework internals say nothing about the element.
{
  const md = renderMarkdown(review([{ ...el(1, 1000), marks: [1], clicks: 1, words: 'too heavy', speech: [] }]));
  const html = renderHtml(review([{ ...el(1, 1000), marks: [1], clicks: 1, words: 'too heavy', speech: [] }]));
  check('no React line when every name is a framework internal (markdown)', !lines(md, 'React').length, lines(md, 'React'));
  check('no React row when every name is a framework internal (html)', !html.includes('<dt>React'), html.match(/<dt>React.*?<\/dd>/));
  const mixed = el(1, 1000, { react: { components: ['__next_root_layout_boundary__', 'Hero'], sources: ['app/hero.tsx:12'] } });
  const md2 = renderMarkdown(review([{ ...mixed, marks: [1], clicks: 1, words: 'x', speech: [] }]));
  check('real component names stay, internals dropped', lines(md2, 'React:')[0] === '- React: Hero (app/hero.tsx:12)', lines(md2, 'React:'));
  const srcOnly = el(1, 1000, { react: { components: ['__next_root_layout_boundary__'], sources: ['app/page.tsx:4'] } });
  const md3 = renderMarkdown(review([{ ...srcOnly, marks: [1], clicks: 1, words: 'x', speech: [] }]));
  check('a source file alone keeps the line', lines(md3, 'React:')[0] === '- React: (app/page.tsx:4)', lines(md3, 'React:'));
}

// A note that covers two elements shows both, with both images.
{
  const a = el(1, 1000);
  const b = el(2, 2600);
  const note = { ...a, marks: [1, 2], clicks: 2, pointer: 'These two', words: 'These two cards feel crowded.', speech: [],
    elements: [{ ...a, marks: [1], clicks: 1 }, { ...b, marks: [2], clicks: 1 }] };
  const r = review([note], { timeline: [{ at: 1600, text: 'These two cards feel crowded.', source: 'microphone' }] });
  const md = renderMarkdown(r, { dir: '/d' });
  const html = renderHtml(r, { dir: '/d' });
  check('both elements listed', md.includes('`div.e1`') && md.includes('`div.e2`'), lines(md, 'Element'));
  check('both crops listed', md.includes('/d/shots/001-crop.png') && md.includes('/d/shots/002-crop.png'), lines(md, 'Images'));
  check('no "clicked 2 times in a row" for two different elements', !md.includes('times in a row'), lines(md, 'times in a row'));
  check('both clicks in the timeline', lines(md, '▸').length === 2, lines(md, '▸'));
  check('both images on the review page', (html.match(/class=shot /g) || []).length === 2, (html.match(/class=shot /g) || []).length);
}

// Whole-page remarks: their own list near the top, and still in their note.
{
  const line = { at: 39800, text: 'this page still feels unfinished overall.', source: 'microphone' };
  const note = { ...el(1, 30000), marks: [1], clicks: 1, words: 'The banner is loud. this page still feels unfinished overall.', speech: [] };
  const r = review([note], { timeline: [line], wholePage: [{ at: line.at, text: line.text, notes: [1] }] });
  const md = renderMarkdown(r);
  const html = renderHtml(r);
  const top = md.indexOf('## About the whole page');
  check('whole-page section comes before the first note', top > 0 && top < md.indexOf('## 1.'), top);
  check('the line is listed with its time and note', md.includes('- `39.8s` this page still feels unfinished overall. (also in note 1)'), lines(md, '39.8s'));
  check('the line stays in its note', md.includes('> The banner is loud. this page still feels unfinished overall.'), lines(md, '> '));
  check('the review page shows the section', html.includes('About the whole page') && html.includes('also in note 1'), null);
  const none = renderMarkdown(review([note], { timeline: [line], wholePage: [] }));
  check('no section when there are no whole-page lines', !none.includes('## About the whole page'), null);
}

// Decision 28: "note" on screen; "click" only for the act; "mark" never.
{
  const solo = { ...el(1, 1000), marks: [1], clicks: 2, words: '', speech: [] };
  const a = el(2, 5000);
  const b = el(3, 6000);
  const pair = { ...a, n: 2, marks: [2, 3], clicks: 2, pointer: 'both', words: 'both feel heavy', speech: [],
    elements: [{ ...a, marks: [2], clicks: 1 }, { ...b, marks: [3], clicks: 1 }] };
  const r = review([solo, { ...pair, info: { ...pair.info, label: '' } }], {
    intro: 'okay here we go', timeline: [{ at: 500, text: 'okay here we go', source: 'microphone' }],
    wholePage: [{ at: 500, text: 'this page is fine', notes: [0] }],
  });
  const md = renderMarkdown(r, { dir: '/d' });
  const html = renderHtml(r, { dir: '/d' });
  const strip = (h) => h.replace(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  check('review.md never says "mark"', !/\bmarks?\b/i.test(md), md.split('\n').filter((l) => /\bmarks?\b/i.test(l)));
  check('the review page never says "mark"', !/\bmarks?\b/i.test(strip(html)), strip(html).match(/.{0,40}\bmarks?\b.{0,40}/gi));
  check('the header counts notes', md.split('\n')[2].includes(' · 2 notes · '), md.split('\n')[2]);
  check('one note is "1 note"', renderMarkdown(review([solo])).split('\n')[2].includes(' · 1 note · '), renderMarkdown(review([solo])).split('\n')[2]);
  check('timeline rows say note', lines(md, '▸').every((l) => l.includes('▸ note ')), lines(md, '▸'));
  check('intro heading says note', md.includes('## Before the first note'), lines(md, 'Before'));
}

// 0.2.0 note boxes and titles.
{
  const card = el(1, 1000, { tag: 'article', text: 'Fired twice A bisque firing, then a glaze firing at 2,232 degrees.',
    html: '<article><h3>Fired twice</h3><p>A bisque firing</p></article>' });
  check('a clicked card is titled by its first heading', displayTitle(card) === 'Fired twice', displayTitle(card));
  const ent = el(1, 1000, { tag: 'div', html: '<div><h2>Don&#8217;t use &lt;div&gt; &amp;amp;</h2></div>' });
  check('heading entities decode once', displayTitle(ent) === 'Don\u2019t use <div> &amp;', displayTitle(ent));
  const pct = (b) => Boolean(b) && [b.img, b.ring].filter(Boolean).join(';').split(';').every((d) => /^[a-z]+:-?\d+(\.\d+)?%$/.test(d)) && !/NaN|Infinity/.test(JSON.stringify(b));
  const box = (rect, viewport = { width: 1200, height: 800 }) => noteBox({ ...el(1, 1000, { rect }), page: { url: 'https://x.test/', viewport } });
  check('note box: a normal rect gives percentages', pct(box({ x: 100, y: 100, width: 300, height: 40 })), box({ x: 100, y: 100, width: 300, height: 40 }));
  check('note box: a zero-size rect gives no NaN', pct(box({ x: 100, y: 100, width: 0, height: 0 })), box({ x: 100, y: 100, width: 0, height: 0 }));
  check('note box: a rect off screen fits the whole shot', pct(box({ x: 5000, y: 5000, width: 50, height: 50 })), box({ x: 5000, y: 5000, width: 50, height: 50 }));
  check('note box: no viewport falls back to the saved crop', box({ x: 1, y: 1, width: 5, height: 5 }, null) === null, 'not null');
  const art = el(1, 1000, { tag: 'article', styles: { 'font-family': 'Inter', 'font-size': '16px', color: 'rgb(0, 0, 0)' } });
  const two = { ...art, marks: [1, 2], clicks: 2, words: 'x', speech: [], elements: [art, { ...art, n: 2 }] };
  check('two alike elements share one spec line', (renderHtml(review([two])).match(/both elements/g) || []).length === 1, renderHtml(review([two])).match(/<span class=spec>.*?<span class=more>/));
  const old = { ...el(1, 1000), marks: [1], clicks: 1, words: 'x', speech: [] };
  delete old.page.viewport;
  const oldHtml = renderHtml(review([old]));
  check('a 0.1.0 note with no viewport or text bounds renders without NaN or undefined', !/NaN|undefined/.test(oldHtml), oldHtml.match(/.{0,40}(NaN|undefined).{0,40}/));
}

if (fails.length) {
  console.log(fails.join('\n\n'));
  console.log(`\nFAIL: ${fails.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`PASS: ${passed} render checks`);

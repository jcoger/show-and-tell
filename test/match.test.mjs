// Runs test/match-cases.json against match.js. No browser, no fixtures.
//   node test/match.test.mjs
// Line-path cases are the 17 checks ported from test/test_match.py; word-path cases pin
// the word-aware matcher. Exit code 1 on any failure.
import { readFileSync } from 'node:fs';
import { hexLines, match, wordsToLines } from '../src/match.js';

const { cases } = JSON.parse(readFileSync(new URL('./match-cases.json', import.meta.url), 'utf8'));

/** Dotted path with numeric indexes, `*` maps over an array, `length` works on arrays. */
function get(obj, path) {
  let cur = [obj];
  let many = false;
  for (const key of path.split('.')) {
    if (key === '*') { cur = cur.flat(); many = true; continue; }
    cur = cur.map((x) => (x == null ? undefined : x[key]));
  }
  return many ? cur : cur[0];
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (a, sub) => a != null && Object.entries(sub).every(([k, v]) => same(a[k], v));

const fails = [];
const passed = { lines: 0, words: 0 };
for (const c of cases) {
  const path = c.words ? 'words' : 'lines';
  const lines = c.words ? wordsToLines(c.words) : hexLines(c.session, c.transcript);
  const result = { ...match(c.session, c.marks, lines), lines };
  for (const chk of c.checks) {
    const got = get(result, chk.path);
    const ok = 'equals' in chk ? same(got, chk.equals)
      : 'has' in chk ? has(got, chk.has)
        : 'truthy' in chk ? Boolean(got) === chk.truthy : false;
    if (ok) passed[path] += 1;
    else fails.push(`${c.name}\n  ${chk.label}\n  got ${JSON.stringify(got)}\n  want ${JSON.stringify(chk.equals ?? chk.has ?? chk.truthy)}`);
  }
}

if (fails.length) {
  console.log(fails.join('\n\n'));
  console.log(`\nFAIL: ${fails.length} failed, ${passed.lines} line-path and ${passed.words} word-path checks passed`);
  process.exit(1);
}
console.log(`PASS: ${passed.lines} line-path checks (test_match.py), ${passed.words} word-path checks`);

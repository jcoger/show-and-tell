// Shortcuts come from Chrome, not from the copy: the user can rebind them at
// chrome://extensions/shortcuts, and Chrome keeps only one owner per combination.
//
//   const { words, keys } = await shortcut('toggle-review');   // or 'mark-view'
//
// Mac Chrome returns glyphs ("⌃⇧R"): words = "Control+Shift+R", keys = "⌃ ⇧ R".
// Elsewhere Chrome returns text ("Alt+Shift+R"): words and keys are both that text.
// A command with no shortcut returns { words: '', keys: '' }, so the caller drops the
// sentence that names it. Sentences use `words`; pictures of keys use `keys`.
const GLYPHS = { '⌃': 'Control', '⌥': 'Option', '⇧': 'Shift', '⌘': 'Command' };

export function describeShortcut(raw) {
  const s = String(raw || '').trim();
  if (!s) return { words: '', keys: '' };
  const chars = [...s];
  const mods = [];
  while (chars.length && GLYPHS[chars[0]]) mods.push(chars.shift());
  if (!mods.length) return { words: s, keys: s };
  const key = chars.join('');
  return {
    words: [...mods.map((g) => GLYPHS[g]), key].filter(Boolean).join('+'),
    keys: [...mods, key].filter(Boolean).join(' '),
  };
}

export async function shortcut(name) {
  let raw = '';
  try {
    const all = await chrome.commands.getAll();
    raw = (all.find((c) => c.name === name) || {}).shortcut || '';
  } catch (_) { /* no commands API: treat as unbound */ }
  return describeShortcut(raw);
}

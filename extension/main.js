// Show & Tell (internal name Dyno Review): page-world helper. Reads React's fiber on the picked element and answers
// through a DOM attribute, so the isolated content script can get component names and
// source hints. Names are only real in dev builds; production builds minify them.
(() => {
  if (window.__dynoReviewMain) return;
  window.__dynoReviewMain = true;

  const FILE_RE = /((?:webpack-internal:\/\/\/|\[project\]\/|file:\/\/|https?:\/\/[^\s)]*?\/)?[^\s()]*?\.(?:tsx|jsx|ts|js|mjs))(?::(\d+))?(?::\d+)?/;

  function fiberOf(el) {
    for (let n = el; n; n = n.parentElement) {
      const key = Object.keys(n).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (key) return n[key];
    }
    return null;
  }

  function nameOf(type) {
    if (!type) return null;
    if (typeof type === 'function') return type.displayName || type.name || null;
    if (typeof type === 'object') return type.displayName || (type.render && (type.render.displayName || type.render.name)) || (type.type && nameOf(type.type)) || null;
    return null;
  }

  function sourceOf(fiber) {
    const src = fiber._debugSource;
    if (src && src.fileName) return `${src.fileName}:${src.lineNumber || ''}`;
    const stack = fiber._debugStack && fiber._debugStack.stack;
    if (typeof stack === 'string') {
      for (const line of stack.split('\n').slice(1)) {
        if (/node_modules|react-dom|react-server|next\/dist/.test(line)) continue;
        const m = line.match(FILE_RE);
        if (m) return m[1].replace(/\?.*$/, '') + (m[2] ? ':' + m[2] : '');
      }
    }
    return null;
  }

  window.addEventListener('dyno-review:inspect', () => {
    const el = document.querySelector('[data-dyno-review-pick]');
    if (!el) return;
    let fiber = fiberOf(el);
    if (!fiber) return;
    const components = [];
    const sources = [];
    for (let f = fiber, i = 0; f && i < 60 && components.length < 4; f = f.return, i++) {
      const n = nameOf(f.type);
      if (n && n.length > 2 && !/^(Fragment|Suspense|Provider|Consumer|Context)$/.test(n)) {
        components.push(n);
        const s = sourceOf(f);
        if (s && !sources.includes(s)) sources.push(s);
      }
    }
    try {
      el.setAttribute('data-dyno-review-react', JSON.stringify({ components, sources }));
    } catch (_) {}
  });
})();

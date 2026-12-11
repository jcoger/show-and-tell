// Show & Tell (internal name Dyno Review): content script (isolated world).
// While a review is running: hold Control to see what you'll pick, Control-click to note it.
// Each click records the element (selector, text, key styles, React component hints),
// the time, and asks the background worker to screenshot the tab.
// A rest with Control held and no click can be saved silently as a hover (brief amendment 5);
// SAVE_HOVERS keeps that off in the store build.

(() => {
  if (window.__dynoReview) return;
  window.__dynoReview = true;

  let active = false;
  let ctrlDown = false;
  let hoverEl = null;
  let busy = false;

  // Hover rests: Control held, the pointer on one element, no click. Saved silently.
  const DWELL_MS = 800;       // a rest this long gets a screenshot
  const HOVER_FLOOR_MS = 300; // every rest this long is saved, so the dwell can be tuned later
  // Off in the store build: nothing reads hovers yet (they wait for a later matcher), and a
  // silent screenshot on a rest is more than the listing and the consent step describe.
  // The outline under the pointer still shows. Turn on together with a matcher and new copy.
  const SAVE_HOVERS = false;
  let rest = null;            // { el, t, info, page, clicked, timer }

  // ---------- overlay (outline + toast), in a shadow root so page CSS can't touch it ----------
  let host, outline, toast;
  function ensureOverlay() {
    if (host) return;
    host = document.createElement('dyno-review-overlay');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .o{position:fixed;pointer-events:none;border:2px solid #2D68B0;background:rgba(45,104,176,.08);border-radius:2px;display:none;box-sizing:border-box}
        .o.hit{border-color:#16a34a;background:rgba(22,163,74,.12)}
        .t{position:fixed;right:16px;bottom:16px;font:500 13px/1.3 -apple-system,system-ui,sans-serif;color:#fff;background:#111;padding:8px 12px;border-radius:8px;opacity:0;transition:opacity .15s}
        .t.on{opacity:1}
      </style>
      <div class="o"></div><div class="t"></div>`;
    outline = root.querySelector('.o');
    toast = root.querySelector('.t');
    (document.documentElement || document).appendChild(host);
  }

  function showOutline(el, hit = false) {
    ensureOverlay();
    if (!el) { outline.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(outline.style, {
      display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px',
    });
    outline.classList.toggle('hit', hit);
  }

  let toastTimer;
  function showToast(text, ms = 1400) {
    ensureOverlay();
    toast.textContent = text;
    toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('on'), ms);
    console.debug('[dyno-review] toast', text);
  }

  // Shown when a review starts and on each page load while one runs, so it's clear marking
  // works on this tab. No toast means the tab has no content script.
  const START_NOTE = 'You\'re recording. Talk through the page, and hold Control and click what you mean.';

  function hideOverlayForCapture() {
    if (host) host.style.display = 'none';
  }
  function restoreOverlay() {
    if (host) host.style.display = '';
  }

  // ---------- element description ----------
  const STYLE_KEYS = [
    'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color',
    'background-color', 'padding', 'margin', 'gap', 'border', 'border-radius', 'box-shadow',
    'width', 'height', 'display', 'opacity', 'text-align', 'text-transform',
  ];

  function cssEscape(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function selectorFor(el) {
    if (!(el instanceof Element)) return '';
    if (el.id && document.querySelectorAll('#' + cssEscape(el.id)).length === 1) return '#' + cssEscape(el.id);
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id && document.querySelectorAll('#' + cssEscape(node.id)).length === 1) {
        parts.unshift('#' + cssEscape(node.id));
        break;
      }
      const classes = [...node.classList].filter(c => c.length < 40 && !/^\d/.test(c)).slice(0, 2);
      if (classes.length) part += '.' + classes.map(cssEscape).join('.');
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter(c => c.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      const sel = parts.join(' > ');
      try { if (document.querySelectorAll(sel).length === 1) return sel; } catch (_) {}
      node = parent;
    }
    return parts.join(' > ');
  }

  function shortName(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  }

  function labelFor(el) {
    const aria = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title');
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const what = aria || text;
    const tag = el.tagName.toLowerCase();
    return what ? `${tag}: "${what.slice(0, 60)}${what.length > 60 ? '…' : ''}"` : shortName(el);
  }

  // React component names and source hints live on page-world expandos, which this isolated
  // world can't see. main.js (MAIN world) answers through a DOM attribute, synchronously.
  function reactInfo(el) {
    try {
      el.setAttribute('data-dyno-review-pick', '1');
      window.dispatchEvent(new CustomEvent('dyno-review:inspect'));
      const raw = el.getAttribute('data-dyno-review-react');
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    } finally {
      el.removeAttribute('data-dyno-review-pick');
      el.removeAttribute('data-dyno-review-react');
    }
  }

  /** Bounds of the element's own words, in viewport CSS px (the space of info.rect), or null.
   * A paragraph or heading reports a full-width box; the words may fill a small part of it.
   * Range over the contents, cut to the element's box so scrolled-out text can't spill. */
  function textBounds(el, r) {
    if (!(el.innerText || '').trim()) return null;
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const t = range.getBoundingClientRect();
      const x1 = Math.max(t.left, r.left), y1 = Math.max(t.top, r.top);
      const x2 = Math.min(t.right, r.right), y2 = Math.min(t.bottom, r.bottom);
      if (!(x2 - x1 > 0) || !(y2 - y1 > 0)) return null;
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    } catch (_) { return null; }
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    const textRect = textBounds(el, r);
    const cs = getComputedStyle(el);
    const styles = {};
    for (const k of STYLE_KEYS) styles[k] = cs.getPropertyValue(k);
    const ancestors = [];
    for (let p = el.parentElement; p && p !== document.body && ancestors.length < 5; p = p.parentElement) ancestors.push(shortName(p));
    const data = {};
    for (const a of el.attributes) if (a.name.startsWith('data-') && !a.name.startsWith('data-dyno-')) data[a.name] = a.value.slice(0, 120);
    return {
      kind: 'element',
      label: labelFor(el),
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      ...(textRect ? { textRect } : {}),
      styles,
      ancestors,
      data,
      html: el.outerHTML.slice(0, 800),
      react: reactInfo(el),
    };
  }

  function pageInfo() {
    return {
      url: location.href,
      title: document.title,
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      scroll: { x: scrollX, y: scrollY },
    };
  }

  // ---------- marking ----------
  // Clicks queue up instead of being dropped while one is saving. The click time and the
  // element description are taken at the click; only the screenshot waits its turn.
  let queue = Promise.resolve();
  function mark(info) {
    const t = Date.now();
    queue = queue.then(() => saveMark(info, t)).catch(() => {});
  }

  async function saveMark(info, t) {
    busy = true;
    hideOverlayForCapture();
    // Two frames so the overlay is gone from the composited frame before the screenshot.
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'mark', t, info, page: pageInfo() });
    } catch (e) {
      res = { ok: false, error: String(e) };
    }
    restoreOverlay();
    busy = false;
    console.debug('[dyno-review] mark result', JSON.stringify(res));
    if (res && res.ok) {
      if (info.kind === 'element' && hoverEl) showOutline(hoverEl, true);
      showToast(`Note ${res.n} saved`);
      setTimeout(() => showOutline(ctrlDown && active ? hoverEl : null), 500);
    } else {
      showToast((res && res.error) || 'Could not save that note. Try the click again.');
    }
  }

  // ---------- hover rests ----------
  // A rest starts when the pointer reaches an element with Control held, or when Control goes
  // down over it. It ends on another element, Control up, blur, or the review stopping. A
  // click during the rest discards it. Nothing changes on screen.
  function restStart(el) {
    restEnd();
    if (!SAVE_HOVERS || !active || !ctrlDown || !el || el === host) return;
    const r = { el, t: Date.now(), info: null, page: null, clicked: false, timer: null };
    r.timer = setTimeout(() => restShoot(r), DWELL_MS);
    rest = r;
  }

  function restShoot(r) {
    if (rest !== r || !r.el.isConnected) return;
    r.info = describe(r.el);
    r.page = pageInfo();
    chrome.runtime.sendMessage({ type: 'hoverShot', t: r.t, info: r.info, page: r.page }).catch(() => {});
  }

  function restEnd() {
    const r = rest;
    if (!r) return;
    rest = null;
    clearTimeout(r.timer);
    const until = Date.now();
    if (r.clicked || until - r.t < HOVER_FLOOR_MS || !r.el.isConnected) return;
    const info = r.info || describe(r.el);
    chrome.runtime.sendMessage({ type: 'hover', t: r.t, until, info, page: r.page || pageInfo() }).catch(() => {});
    console.debug('[dyno-review] hover', info.label, until - r.t);
  }

  // ---------- events ----------
  // The pointer position is kept even without Control, so pressing Control outlines the
  // element under a still mouse. Before any move, fall back to the page's :hover chain.
  let lastPos = null;
  function elementUnderPointer() {
    let el = lastPos ? document.elementFromPoint(lastPos.x, lastPos.y) : null;
    if (!el) el = [...document.querySelectorAll(':hover')].pop() || null;
    return el && el !== host && el !== document.documentElement ? el : null;
  }

  function outlineUnderPointer() {
    const el = elementUnderPointer();
    if (!el) return;
    hoverEl = el;
    showOutline(el);
    console.debug('[dyno-review] outline', labelFor(el));
  }

  function onMove(e) {
    lastPos = { x: e.clientX, y: e.clientY };
    if (!active || !e.ctrlKey) return;
    ctrlDown = true;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== host) {
      if (el !== hoverEl || !rest) restStart(el);
      hoverEl = el;
      showOutline(el);
    }
  }

  function swallow(e) {
    if (!active || !e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  // Pick on pointerdown: it fires first for a Control-click on every platform. Cancelling it
  // also stops the mousedown/mouseup that would follow; swallow() blocks the rest (macOS
  // turns Control-click into a contextmenu event).
  function onPick(e) {
    if (e.ctrlKey) console.debug('[dyno-review] ctrl pointerdown', JSON.stringify({ active, busy, button: e.button }));
    if (!active || !e.ctrlKey || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === host) return;
    if (rest) { rest.clicked = true; restEnd(); }
    hoverEl = el;
    mark(describe(el));
  }

  window.addEventListener('keydown', e => {
    if (e.key !== 'Control' || e.repeat) return;
    ctrlDown = true;
    if (active) { outlineUnderPointer(); restStart(hoverEl); }
  }, true);
  window.addEventListener('keyup', e => {
    if (e.key === 'Control') { ctrlDown = false; restEnd(); showOutline(null); }
  }, true);
  window.addEventListener('blur', () => { ctrlDown = false; restEnd(); showOutline(null); });
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('pointerdown', onPick, true);
  for (const type of ['mousedown', 'mouseup', 'pointerup', 'click', 'auxclick', 'dblclick', 'contextmenu']) {
    window.addEventListener(type, swallow, true);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'state') {
      const was = active;
      active = !!msg.active;
      if (!active) { restEnd(); showOutline(null); }
      else if (!was) showToast(START_NOTE, 3500);
    } else if (msg.type === 'markView') {
      if (active) mark({ kind: 'view', label: 'Whole view' });
    } else if (msg.type === 'ping') {
      reply({ ok: true });
    }
  });

  chrome.runtime.sendMessage({ type: 'getState' }).then(s => {
    const was = active;
    active = !!(s && s.active);
    if (active && !was) showToast(START_NOTE, 3500);
  }).catch(() => {});
})();

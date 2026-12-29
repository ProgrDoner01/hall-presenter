// Small view helpers: escaped templates, icons, and an update that keeps existing nodes (focus, scroll, video).
class Raw { constructor(s) { this.s = s; } }
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = v => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : v == null || v === false || v === true ? '' : esc(v));
export const html = (s, ...v) => new Raw(s.reduce((a, x, i) => a + part(v[i - 1]) + x));

const P = { plus: 'M12 5v14M5 12h14', down: 'M6 9l6 6 6-6', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', prev: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6', screen: 'M3 5h18v11H3zM9 20h6M12 16v4', square: 'M4 5h16v14H4z', star: 'M12 4l2.4 5 5.6.7-4.1 3.8 1 5.5-4.9-2.7L7.1 19l1-5.5L4 9.7 9.6 9z', pause: 'M8 5v14M16 5v14', clock: 'M12 7v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18', check: 'M5 12.5l4.5 4.5L19 7.5', up: 'M12 19V5M6 11l6-6 6 6', dn: 'M12 5v14M6 13l6 6 6-6', trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', play: 'M8 5l11 7-11 7z', key: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M8 14h8', palette: 'M4 4h7v7H4zM13 13h7v7h-7zM13 4h7v7h-7zM4 13h7v7H4z', file: 'M6 3h8l4 4v14H6zM14 3v4h4', globe: 'M12 3a9 9 0 100 18 9 9 0 000-18M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18', shield: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z', vol: 'M4 9v6h4l5 4V5L8 9zM17 9c1.5 2 1.5 4 0 6', back: 'M19 12H5M11 6l-6 6 6 6', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3', find: 'M11 4a7 7 0 100 14 7 7 0 000-14M16 16l4 4', x: 'M6 6l12 12M18 6L6 18', warn: 'M12 4l9 16H3zM12 10v4M12 17h.01', lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3', again: 'M5 5v5h5M5.5 10A7.5 7.5 0 1112 19.5', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4' };
export const icon = k => new Raw(`<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[k]}"/></svg>`);

const keyOf = n => (n.nodeType === 1 ? n.getAttribute('data-key') : null);
function attrs(a, b) {
  for (const { name } of [...a.attributes]) if (name !== 'style' && !b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  if (a.localName === 'input' && a !== document.activeElement) {
    const v = b.getAttribute('value') ?? '';
    if (a.value !== v) a.value = v;
  }
}
function kids(a, b) {
  const byKey = new Map();
  for (const n of a.childNodes) { const k = keyOf(n); if (k) byKey.set(k, n); }
  let cur = a.firstChild;
  for (const want of [...b.childNodes]) {
    const k = keyOf(want);
    let have = k ? byKey.get(k) : cur && !keyOf(cur) && cur.nodeType === want.nodeType && cur.nodeName === want.nodeName ? cur : null;
    if (have) {
      if (have === cur) cur = cur.nextSibling; else a.insertBefore(have, cur);
      if (have.nodeType === 1) {
        attrs(have, want);
        if (!have.hasAttribute('data-keep')) kids(have, want);
      } else if (have.data !== want.data) have.data = want.data;
    } else a.insertBefore(want, cur);
  }
  while (cur) { const n = cur.nextSibling; cur.remove(); cur = n; }
}
/** Make `el`'s content match the template. Nodes with data-key are matched by key; data-keep content is never touched. */
export function draw(el, tpl) {
  const s = part(tpl);
  if (el._last === s) return;
  el._last = s;
  const box = document.createElement('template');
  box.innerHTML = s;
  kids(el, box.content);
  // Values are set from script so a strict content policy (no inline styles) still works.
  for (const n of el.querySelectorAll('[data-css]')) if (n._css !== n.dataset.css) { n._css = n.dataset.css; n.style.cssText = n._css; }
}

// Thumbnails load only when they scroll into view and are kept as small canvases, never as full pages.
let active = 0;
const queue = [];
const pump = () => {
  while (active < 3 && queue.length) {
    const el = queue.shift();
    if (!el.isConnected) continue;
    active++;
    const src = el.dataset.src, img = new Image();
    img.decoding = 'async';
    const done = ok => {
      active--;
      if (el.isConnected && el.dataset.src === src) {
        if (ok) {
          const k = Math.min(1, 480 / img.naturalWidth), c = document.createElement('canvas');
          c.width = Math.max(1, img.naturalWidth * k); c.height = Math.max(1, img.naturalHeight * k);
          const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
          el.replaceChildren(c);
        } else el.classList.add('bad');
      }
      img.removeAttribute('src'); pump();
    };
    img.onload = () => done(true); img.onerror = () => done(false); img.src = src;
  }
};
const seen = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); queue.push(e.target); }
  pump();
}, { rootMargin: '200px' });
export function loadThumbs(root) {
  for (const el of root.querySelectorAll('[data-src]')) if (el._src !== el.dataset.src) { el._src = el.dataset.src; el.classList.remove('bad'); seen.unobserve(el); seen.observe(el); }
}

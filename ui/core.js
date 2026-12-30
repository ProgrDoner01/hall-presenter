// Pure rules of the program: no DOM, no Tauri. Covered by tests/core.test.mjs.

export const DEFAULT_OPTIONS = { fit: 'contain', transition: 'fade', advance: 0, end: 'hold' };
export const DEFAULT_SHORTCUTS = {
  next: ['ArrowRight', 'PageDown', 'Space'],
  back: ['ArrowLeft', 'PageUp'],
  show: ['Enter'],
  black: ['KeyB', 'Period'],
  logo: ['KeyL'],
  freeze: ['KeyF'],
};
export const ACTIONS = Object.keys(DEFAULT_SHORTCUTS);
export const DEFAULT_SETTINGS = {
  theme: 'dark', textSize: 100, language: 'en', monitor: -1, monitorName: '', background: '#000000',
  autoUpdate: true, keepAwake: true, reconnect: true, logo: '', quality: 2560, converter: 'auto', soundDevice: '',
  startingVolume: 70, defaults: DEFAULT_OPTIONS, shortcuts: DEFAULT_SHORTCUTS, lockPin: '', playlistName: '',
};
export const DEFAULT_LIVE = {
  itemId: null, page: 0, mode: 'content', frozen: false, volume: 70, timerEnd: null, timerVisible: false,
  timerLeft: null, // ms left while the countdown is paused
  rev: 0,          // grows every time something is sent to the hall
  paused: false, position: 0, seek: { n: 0, t: 0 },
  pending: null,   // {itemId,page} waiting behind a freeze
  ended: false,    // black because a file finished
  prep: null,      // {itemId,page} previewed page, so the hall can load it early
};

const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const num = (v, lo, hi, d) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const str = (v, d = '') => (typeof v === 'string' ? v : d);
const percent = (v, d) => (typeof v === 'number' && v > 0 && v < 1 ? Math.round(v * 100) : Math.round(num(v, 0, 100, d)));

export function normOptions(o, d = DEFAULT_OPTIONS) {
  o = o || {};
  return {
    fit: oneOf(o.fit, ['contain', 'cover', 'none'], d.fit),
    transition: oneOf(o.transition, ['none', 'fade', 'slide'], d.transition),
    advance: oneOf(Number(o.advance), [0, 5, 10, 30, 60], d.advance),
    end: oneOf(o.end, ['hold', 'repeat', 'next', 'black'], d.end),
  };
}

export function normSettings(s) {
  s = s || {};
  const D = DEFAULT_SETTINGS, keys = {};
  for (const a of ACTIONS) {
    const v = s.shortcuts?.[a];
    const list = (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : DEFAULT_SHORTCUTS[a]).map(toCode).filter(Boolean);
    keys[a] = [...new Set(list)];
  }
  let size = num(s.textSize, 0, 200, 100);
  if (size < 40) size = Math.round((size || 14) / 14 * 100); // a pixel size
  return {
    ...D, ...s,
    theme: oneOf(s.theme, ['dark', 'light', 'system'], D.theme),
    language: oneOf(s.language, ['en', 'uz', 'ru'], D.language),
    textSize: Math.min(130, Math.max(90, size)),
    monitor: Number.isInteger(s.monitor) ? s.monitor : D.monitor,
    monitorName: str(s.monitorName), background: /^#[0-9a-f]{6}$/i.test(s.background) ? s.background : D.background,
    autoUpdate: s.autoUpdate !== false, keepAwake: s.keepAwake !== false, reconnect: s.reconnect !== false,
    logo: str(s.logo), quality: oneOf(s.quality, [1920, 2560, 3840], D.quality),
    converter: oneOf(s.converter, ['auto', 'powerpoint', 'libreoffice'], D.converter),
    soundDevice: s.soundDevice === 'default' ? '' : str(s.soundDevice),
    startingVolume: percent(s.startingVolume, D.startingVolume),
    defaults: normOptions(s.defaults), shortcuts: keys, lockPin: str(s.lockPin), playlistName: str(s.playlistName),
  };
}

export function normItem(i, defaults) {
  const pages = Array.isArray(i.pages) ? i.pages.filter(p => typeof p === 'string') : [];
  return { ...i, id: String(i.id), name: str(i.name, 'File'), path: str(i.path), kind: oneOf(i.kind, ['image', 'document', 'video', 'audio'], 'image'),
    pages, pageThumbnails: Array.isArray(i.pageThumbnails) ? i.pageThumbnails : [], thumbnail: str(i.thumbnail), options: normOptions(i.options, defaults), error: i.error || undefined };
}

export function normLive(l, items) {
  l = { ...DEFAULT_LIVE, ...(l || {}) };
  const item = items.find(i => i.id === l.itemId);
  const at = p => (p && items.some(i => i.id === p.itemId) ? p : null);
  return {
    ...l, itemId: item ? item.id : null,
    page: item ? Math.max(0, Math.min(pageCount(item) - 1, l.page | 0)) : 0,
    mode: oneOf(l.mode, ['content', 'black', 'logo'], 'content'), frozen: !!l.frozen && !!item,
    volume: percent(l.volume, 70), timerEnd: num(l.timerEnd, 0, Infinity, null), timerVisible: !!l.timerVisible,
    timerLeft: num(l.timerLeft, 0, Infinity, null), rev: l.rev | 0, position: num(l.position, 0, Infinity, 0),
    seek: l.seek && typeof l.seek === 'object' ? { n: l.seek.n | 0, t: Number(l.seek.t) || 0 } : { n: 0, t: 0 },
    pending: at(l.pending), prep: at(l.prep), paused: !!l.paused, ended: !!l.ended,
  };
}

export const isMedia = i => i.kind === 'video' || i.kind === 'audio';
export const pageCount = i => (i.kind === 'document' ? i.pages.length : 1);
export const sourceOf = (i, page = 0) => i.pages[isMedia(i) ? 0 : page] || (i.kind === 'document' ? '' : i.path);
export const usable = i => !!i && !i.error && pageCount(i) > 0;
export const isSlides = i => /\.pptx?$/i.test(i.name) || /\.pptx?$/i.test(i.path || '');

/** What Next/Back (or a finished file, auto=true) should do: {show:{itemId,page}} | {black:true} | null (stay). */
export function step(items, at, dir, auto = false) {
  const idx = items.findIndex(i => i.id === at.itemId);
  const neighbour = d => {
    for (let k = idx + d; k >= 0 && k < items.length; k += d) if (usable(items[k])) return items[k];
    return null;
  };
  const go = (i, page = 0) => (i ? { show: { itemId: i.id, page } } : null);
  if (idx < 0) return auto || dir < 0 ? null : go(items.find(usable));
  const item = items[idx], n = pageCount(item);
  if (at.mode === 'black' && at.ended) return dir > 0 ? go(neighbour(1)) : go(item, Math.max(0, n - 1));
  const p = at.page + dir;
  if (p >= 0 && p < n) return go(item, p);
  if (dir < 0) {
    const prev = neighbour(-1);
    return prev && (n === 1 || prev.options.end === 'next') ? go(prev, pageCount(prev) - 1) : null;
  }
  // A manual Next on a single picture or film always moves on; "hold" is for what happens by itself.
  if (!auto && n === 1) return go(neighbour(1));
  switch (item.options.end) {
    case 'repeat': return n > 1 ? go(item, 0) : null;
    case 'next': return go(neighbour(1));
    case 'black': return { black: true };
    default: return null;
  }
}

/** Move the given ids so they sit, in order, before index `to` of the original list. */
export function moveTo(items, ids, to) {
  const set = new Set(ids);
  const before = items.slice(0, to).filter(i => !set.has(i.id));
  return [...before, ...items.filter(i => set.has(i.id)), ...items.slice(to).filter(i => !set.has(i.id))];
}
export function moveBy(items, ids, where) {
  if (where === 'top') return moveTo(items, ids, 0);
  if (where === 'bottom') return moveTo(items, ids, items.length);
  const at = items.map((i, k) => (ids.includes(i.id) ? k : -1)).filter(k => k >= 0);
  if (!at.length) return items;
  return where === 'up' ? moveTo(items, ids, Math.max(0, at[0] - 1)) : moveTo(items, ids, Math.min(items.length, at.at(-1) + 2));
}
export function duplicate(items, ids, newId) {
  const out = [];
  for (const i of items) {
    out.push(i);
    if (ids.includes(i.id)) out.push({ ...i, id: newId(), options: { ...i.options } });
  }
  return out;
}
export function rangeIds(items, a, b) {
  let x = items.findIndex(i => i.id === a), y = items.findIndex(i => i.id === b);
  if (x < 0) x = y;
  if (x > y) [x, y] = [y, x];
  return items.slice(x, y + 1).map(i => i.id);
}

export function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  const p = v => String(v).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}
/** ms left on the countdown, or null when there is none. Negative once the time is over. */
export const timeLeft = (live, now = Date.now()) => (live.timerLeft != null ? live.timerLeft : live.timerEnd != null ? live.timerEnd - now : null);

// Keys are stored by physical position (KeyB), so they keep working on a Russian layout.
export function toCode(k) {
  if (typeof k !== 'string') return '';
  if (k === ' ') return 'Space';
  if (k === '.') return 'Period';
  if (/^[a-z]$/i.test(k)) return 'Key' + k.toUpperCase();
  if (/^\d$/.test(k)) return 'Digit' + k;
  return k;
}
export const eventCode = e => (e.code && e.code !== 'Unidentified' ? (e.code === 'NumpadEnter' ? 'Enter' : e.code) : toCode(e.key));
export function keyName(c) {
  const names = { ArrowRight: '→', ArrowLeft: '←', ArrowUp: '↑', ArrowDown: '↓', PageDown: 'Page Down', PageUp: 'Page Up', Period: '.', Comma: ',', Escape: 'Esc', Slash: '/', Minus: '-', Equal: '=', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`' };
  return names[c] || c.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
}
export const actionFor = (shortcuts, code) => ACTIONS.find(a => shortcuts[a].includes(code)) || null;
/** Give a key to one action, taking it from any other. */
export function bindKey(shortcuts, action, code) {
  const out = {};
  for (const a of ACTIONS) out[a] = shortcuts[a].filter(c => c !== code);
  out[action] = [...out[action], code];
  return out;
}

export function pickHall(monitors, settings, controlIndex) {
  if (settings.monitorName) {
    const same = monitors.filter(m => m.name === settings.monitorName);
    return same.find(m => m.index === settings.monitor) || same[0] || null;
  }
  const chosen = monitors.find(m => m.index === settings.monitor && m.index !== controlIndex);
  return chosen || monitors.find(m => m.index !== controlIndex) || null;
}

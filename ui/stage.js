// Draws what the audience sees. The hall window and the Live and Preview boxes all use this class,
// so the operator sees the same picture, fit and transition as the hall.
import { isMedia, pageCount, sourceOf, usable, step, timeLeft, clock } from './core.js';

const T = window.__TAURI__;
const urls = new Map();
export function url(path) {
  if (!path) return '';
  if (/^(https?|data|blob|asset|tauri):/i.test(path)) return path;
  if (urls.size > 5000) urls.clear();
  if (!urls.has(path)) urls.set(path, T.core.convertFileSrc(path));
  return urls.get(path);
}
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const div = cls => Object.assign(document.createElement('div'), { className: cls });

export class Stage {
  /** role: 'hall' | 'mirror' | 'preview'. hallWidth(): real pixel width of the hall screen. */
  constructor(root, { role, hallWidth, onDue = () => {}, onError = () => {}, onMeta = () => {} }) {
    Object.assign(this, { root, role, hallWidth, onDue, onError, onMeta });
    this.box = div('st-c'); this.logo = div('st-l'); this.black = div('st-k'); this.clock = div('st-t');
    this.logoImg = new Image(); this.logoImg.alt = ''; this.logoImg.hidden = true; this.logo.append(this.logoImg);
    root.classList.add('st');
    root.append(this.box, this.logo, this.clock, this.black);
    this.layer = null; this.key = null; this.gen = 0; this.cache = new Map(); this.muted = role !== 'hall';
    this.logoImg.onerror = () => { this.logoImg.hidden = true; if (role === 'hall') this.onError(null, 0); };
    new ResizeObserver(() => this.fit()).observe(root);
  }

  update(state) {
    this.state = state;
    const { items, settings, live } = state;
    const found = live.itemId && items.find(i => i.id === live.itemId);
    const item = usable(found) ? found : null;
    this.item = item;
    this.root.style.setProperty('--bg', settings.background);
    if (this.logoPath !== settings.logo) {
      this.logoPath = settings.logo; this.logoImg.hidden = !settings.logo;
      if (settings.logo) this.logoImg.src = url(settings.logo); else this.logoImg.removeAttribute('src');
    }
    const key = !item ? '' : isMedia(item) ? `${item.id}|${live.rev}` : `${item.id}|${live.page}|${sourceOf(item, live.page)}`;
    if (key !== this.key) {
      const first = this.key === null;
      this.key = key; this.loading = true;
      this.load(item, live, first);
    } else if (!this.loading) this.settle();
    // Covering is immediate. Uncovering waits for the new picture, so an old one never flashes.
    if (live.mode !== 'content' || !this.loading) this.cover();
    this.fit(); this.media(); this.tick();
  }

  async load(item, live, first) {
    const gen = ++this.gen, layer = div('st-p');
    layer.item = item; layer.page = live.page;
    clearTimeout(this.due); this.dueKey = null;
    try {
      if (item && isMedia(item)) await this.openMedia(layer, item, live, () => gen !== this.gen);
      else if (item) {
        const src = url(sourceOf(item, live.page));
        let img = await this.take(src);
        await img.decode().catch(() => {});
        img.className = 'st-i'; layer.append(img); layer.pic = img;
      }
      if (gen !== this.gen) return drop(layer);
      this.swap(layer, first || this.covered ? 'none' : item ? item.options.transition : 'fade');
    } catch {
      drop(layer);
      if (gen !== this.gen) return;
      if (this.covered || !this.layer) this.swap(div('st-p'), 'none'); // otherwise keep the last good picture
      this.onError(item, live.page);
    }
    this.loading = false;
    this.settle(); this.cover(); this.media();
  }

  take(src) {
    const hit = this.cache.get(src);
    this.cache.delete(src);
    return hit || fetchImage(src);
  }

  openMedia(layer, item, live, stale) {
    const v = document.createElement(item.kind);
    layer.av = v; layer.rev = live.rev; layer.seek = live.seek?.n || 0;
    v.preload = 'auto'; v.playsInline = true; v.disablePictureInPicture = true;
    if (item.kind === 'video') { v.className = 'st-i'; layer.pic = v; layer.append(v); }
    else {
      layer.classList.add('st-a');
      if (this.state.settings.logo && this.role !== 'preview') {
        const l = new Image(); l.alt = ''; l.src = url(this.state.settings.logo); l.onerror = () => l.remove(); layer.append(l);
      }
    }
    v.muted = this.muted; v.volume = this.state.live.volume / 100;
    v.onended = () => { if (this.layer === layer && this.role !== 'preview') this.onDue(layer.rev); };
    v.ondurationchange = () => { if (isFinite(v.duration)) this.onMeta(item, v.duration); };
    const src = url(sourceOf(item));
    return new Promise((ok, no) => {
      let retried = false;
      const start = this.role === 'preview' ? 0 : live.position || 0;
      v.onloadeddata = () => { if (start > 0.5 && !layer.ready) v.currentTime = Math.min(start, (v.duration || start) - 0.2); layer.ready = true; ok(); };
      v.onerror = async () => {
        // Some Linux web views cannot stream local files; in the hall, retry once from memory.
        if (!retried && !layer.ready && this.role === 'hall' && !/^(blob|data):/.test(src)) {
          retried = true;
          try {
            const r = await fetch(src);
            if (r.ok && Number(r.headers.get('content-length') || 0) < 6e8) {
              const b = await r.blob();
              if (stale()) return no();
              layer.blob = URL.createObjectURL(b); v.src = layer.blob; return;
            }
          } catch { /* fall through */ }
        }
        if (layer.ready) { if (this.layer === layer) this.onError(item, 0); } else no();
      };
      v.src = src; v.load();
    });
  }

  swap(layer, how) {
    const old = this.layer;
    for (const l of [...this.box.children]) if (l !== old) drop(l); // fast paging: never keep more than two
    this.box.append(layer);
    this.layer = layer;
    if (old?.av) { old.av.onended = null; old.av.pause(); }
    const clean = () => { for (const l of [...this.box.children]) if (l !== this.layer) drop(l); };
    this.fit();
    if (!old || how === 'none' || calm() || !layer.animate || this.role === 'preview') return clean();
    let a;
    if (how === 'slide') {
      const d = old.item?.id === layer.item?.id && old.page > layer.page ? -1 : 1, o = { duration: 380, easing: 'cubic-bezier(.22,.8,.3,1)', fill: 'both' };
      a = layer.animate([{ transform: `translateX(${100 * d}%)` }, { transform: 'none' }], o);
      old.animate([{ transform: 'none' }, { transform: `translateX(${-100 * d}%)` }], o);
    } else a = layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: 'ease-in-out', fill: 'both' });
    // A covered window may never finish an animation, so a timer cleans up as well.
    const finish = () => { clearTimeout(timer); if (this.layer === layer) clean(); a.cancel(); };
    const timer = setTimeout(finish, 900);
    a.onfinish = finish;
  }

  /** After the picture is up: start the page timer and load the pages that may come next. */
  settle() {
    if (this.role === 'preview' || !this.state) return;
    const { items, live } = this.state, item = this.item;
    const wait = item && !isMedia(item) && live.mode === 'content' && !live.frozen ? item.options.advance : 0;
    const k = `${live.rev}|${wait}|${item?.options.end}`;
    if (k !== this.dueKey) {
      this.dueKey = k; clearTimeout(this.due);
      if (wait) this.due = setTimeout(() => this.onDue(live.rev), wait * 1000);
    }
    const want = new Set();
    for (const t of [step(items, live, 1)?.show, live.prep, step(items, live, -1)?.show]) {
      const i = t && items.find(x => x.id === t.itemId);
      if (usable(i) && !isMedia(i) && t.page < pageCount(i) && !(i === item && t.page === live.page)) want.add(url(sourceOf(i, t.page)));
    }
    if (this.role === 'mirror') return; // small box, only the hall must be instant
    for (const s of [...this.cache.keys()]) if (!want.has(s)) this.cache.delete(s);
    for (const s of want) if (!this.cache.has(s)) { const p = fetchImage(s); p.catch(() => this.cache.delete(s)); this.cache.set(s, p); }
  }

  cover() {
    const m = this.state.live.mode;
    this.covered = m !== 'content';
    this.black.classList.toggle('on', m === 'black');
    this.logo.classList.toggle('on', m === 'logo');
  }

  fit() {
    const l = this.layer, p = l?.pic;
    if (!p) return;
    const item = this.state.items.find(i => i.id === l.item.id) || l.item, f = item.options.fit;
    if (f === 'none') {
      const w = p.naturalWidth || p.videoWidth, h = p.naturalHeight || p.videoHeight;
      const s = this.role === 'hall' ? 1 / devicePixelRatio : this.root.clientWidth / (this.hallWidth?.() || 1920);
      p.style.cssText = `object-fit:fill;width:${w * s}px;height:${h * s}px`;
    } else p.style.cssText = `object-fit:${f};width:100%;height:100%`;
    if (l.frozenPicture) l.frozenPicture.style.cssText = p.style.cssText;
  }

  media() {
    const l = this.layer, v = l?.av;
    if (l?.pic?.tagName === 'IMG' && /\.gif$/i.test(l.item?.path || l.item?.name || '')) {
      if (this.state.live.frozen && !l.frozenPicture) {
        const c = document.createElement('canvas');
        c.width = l.pic.naturalWidth; c.height = l.pic.naturalHeight;
        c.getContext('2d').drawImage(l.pic, 0, 0);
        c.className = 'st-i'; c.style.cssText = l.pic.style.cssText;
        l.append(c); l.frozenPicture = c;
      } else if (!this.state.live.frozen && l.frozenPicture) {
        l.frozenPicture.remove(); l.frozenPicture = null;
      }
    }
    if (!v || !this.state) return;
    if (l.rev !== this.state.live.rev && this.role !== 'preview') return;
    const { settings, live } = this.state;
    v.muted = this.muted; v.volume = live.volume / 100;
    v.loop = this.role !== 'preview' && this.item?.options.end === 'repeat';
    if (!this.muted && v.setSinkId && (v.sinkId || '') !== settings.soundDevice && l.sink !== settings.soundDevice) {
      l.sink = settings.soundDevice;
      v.setSinkId(settings.soundDevice).catch(() => this.onError(null, 0, 'sound'));
    }
    if (live.seek && live.seek.n !== l.seek) { l.seek = live.seek.n; v.currentTime = live.seek.t; }
    const hide = l.item.kind === 'video' && (live.mode !== 'content' || live.frozen);
    const stop = this.role === 'preview' ? !this.playing : live.paused || hide;
    if (stop) v.pause();
    else if (v.paused && !v.ended) v.play().catch(e => { if (e.name === 'NotAllowedError') this.onError(l.item, 0, 'autoplay'); });
  }

  status() {
    const v = this.layer?.av;
    return v ? { rev: this.layer.rev, t: v.currentTime, d: isFinite(v.duration) ? v.duration : 0, paused: v.paused } : { rev: this.state?.live.rev ?? 0 };
  }
  /** Keep the small Live picture in step with the hall. */
  follow(s) {
    const v = this.layer?.av;
    if (v && s.t != null && s.rev === this.layer.rev && Math.abs(v.currentTime - s.t) > 0.8) v.currentTime = s.t;
  }

  tick() {
    if (!this.state) return;
    const { live } = this.state, left = timeLeft(live), on = this.role !== 'preview' && live.timerVisible && left != null;
    this.clock.classList.toggle('on', on);
    if (on) { const s = clock(left); if (this.clock.textContent !== s) this.clock.textContent = s; this.clock.classList.toggle('over', left <= 0); }
  }
}

function fetchImage(src) {
  return new Promise((ok, no) => {
    const i = new Image(); i.alt = ''; i.decoding = 'async';
    i.onload = () => i.decode().then(() => ok(i), () => ok(i));
    i.onerror = no; i.src = src;
  });
}
function drop(l) {
  if (l.av) { l.av.onended = l.av.onerror = l.av.ondurationchange = null; l.av.pause(); l.av.removeAttribute('src'); l.av.load(); }
  if (l.blob) URL.revokeObjectURL(l.blob);
  l.remove();
}

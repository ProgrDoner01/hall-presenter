// Runs the real files in a browser with a fake Tauri: control and hall pages talk over a BroadcastChannel.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url));
export const ROOT = here + '../../ui', MEDIA = here + 'media', OUT = here + '../../test-output/browser';
mkdirSync(OUT, { recursive: true });
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', png: 'image/png', jpg: 'image/jpeg', webm: 'video/webm', wav: 'audio/wav', gif: 'image/gif' };
const srv = createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]), f = u.startsWith('/media/') ? MEDIA + u.slice(6) : ROOT + (u === '/' ? '/index.html' : u);
  if (!existsSync(f)) { r.writeHead(404); return r.end(); }
  const b = readFileSync(f), h = { 'content-type': types[f.split('.').pop()] || '', 'accept-ranges': 'bytes', 'content-security-policy': "default-src 'self' blob: data:; style-src 'self'; script-src 'self'" };
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || '');
  if (m) { const a = +m[1], z = m[2] ? +m[2] : b.length - 1; r.writeHead(206, { ...h, 'content-range': `bytes ${a}-${z}/${b.length}` }); return r.end(b.subarray(a, z + 1)); }
  r.writeHead(200, h); r.end(b);
}).listen(0);
const BASE = `http://localhost:${srv.address().port}/`;
export const o = (x = {}) => ({ fit: 'contain', transition: 'fade', advance: 0, end: 'hold', ...x });
const S = [1, 2, 3, 4, 5, 5, 4, 3, 2, 5, 4, 3, 2, 6, 1, 2, 3, 4, 5, 6, 3, 4, 5, 6].map(n => `s${n}.png`);
const doc = (id, name, n, k = 0) => ({ id, name, path: '/f/' + name, kind: 'document', pages: S.slice(k, k + n), pageThumbnails: S.slice(k, k + n), thumbnail: S[k], options: o() });
const pic = (id, name, f) => ({ id, name, path: f, kind: 'image', pages: [f], thumbnail: f, options: o() });
export const seed = () => ({
  items: [doc('a', 'Opening.pptx', 24), pic('b', 'Welcome photo.jpg', 'photo.jpg'), { ...pic('c', 'Partner film.mp4', 'film.webm'), kind: 'video', thumbnail: 'photo.jpg', options: o({ end: 'next' }) }, doc('d', 'Annual report.pdf', 12, 4), doc('e', 'Panel speakers.pptx', 9, 3), { ...pic('f', 'Break music.mp3', 'tone.wav'), kind: 'audio', thumbnail: '' }, pic('g', 'Forum logo.png', 's6.png')],
  settings: { playlistName: 'Regional Energy Forum' }, live: { itemId: 'a', page: 2 },
});
const MON = [{ index: 0, name: 'A', x: 0, y: 0, width: 1920, height: 1080, scale: 1 }, { index: 1, name: 'B', x: 1920, y: 0, width: 3840, height: 2160, scale: 1 }];
function fake({ state, mon, hall, listenDelay }) {
  const ch = new BroadcastChannel('tauri'), ls = {}, fire = (n, p) => (ls[n] || []).forEach(f => f({ payload: p }));
  ch.onmessage = e => { if (e.data.to && (e.data.to === 'hall') !== hall) return; fire(e.data.n, e.data.p); };
  const M = window.__M = { calls: [], mon, state, pick: [], fire, saved: null, fail: {} };
  if (hall) ch.addEventListener('message', e => { if (e.data.n === 'hall-state') window.__M.state = e.data.p; });
  window.__TAURI__ = {
    core: { convertFileSrc: p => '/media/' + p, invoke: async (n, a) => {
      M.calls.push([n, a && JSON.parse(JSON.stringify(a))]);
      if (M.fail[n]) throw M.fail[n];
      if (n === 'bootstrap') return { ...structuredClone(M.state), monitors: M.mon, dependencies: { libreoffice: true, pdftoppm: true, ffmpeg: false } };
      if (n === 'get_monitors') return M.mon;
      if (n === 'hall_window' && M.slowHall) { await new Promise(r => setTimeout(r, M.slowHall)); return null; }
      if (n === 'save_session') { M.saved = structuredClone(a.session); return; }
      if (n === 'choose_files') return M.pick;
      if (n === 'import_files') { await new Promise(r => setTimeout(r, M.slow || 50)); const p = a.paths[0]; if (/bad/.test(p)) throw 'File is damaged'; return [{ id: 'n' + Math.random(), name: p.split('/').pop(), path: p, kind: 'image', pages: ['photo.jpg'], thumbnail: 'photo.jpg', options: {} }]; }
      if (n === 'media_error') ch.postMessage({ n: 'operator-error', p: a.message });
      if (n === 'choose_logo') return 's6.png';
      if (n === 'export_playlist') return 'C:\\\\Users\\\\x\\\\forum.hall';
      return null;
    } },
    event: { listen: async (n, f) => { if (listenDelay) await new Promise(r=>setTimeout(r,listenDelay)); (ls[n] ||= []).push(f); return () => {}; }, emit: async (n, p) => { fire(n, p); ch.postMessage({ n, p }); }, emitTo: async (to, n, p) => ch.postMessage({ to, n, p: JSON.parse(JSON.stringify(p)) }) },
    window: { currentMonitor: async () => ({ name: 'A', position: { x: 0, y: 0 } }), getCurrentWindow: () => ({ onDragDropEvent: async f => { M.drop = f; }, onCloseRequested: async f => { M.close = f; } }) },
  };
}
export async function open(b, { state = seed(), mon = MON, w = 1600, h = 1000, hall = true, listenDelay = 0, beforeReady = async () => {} } = {}) {
  const cx = await b.newContext({ viewport: { width: w, height: h } }), errs = [];
  const mk = async isHall => { const p = await cx.newPage(); p.setDefaultTimeout(4000); if (isHall) await p.setViewportSize({ width: 1280, height: 720 }); p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && !/404/.test(m.text()) && errs.push(m.text())); await p.addInitScript(fake, { state, mon, hall: isHall, listenDelay }); await p.goto(BASE + (isHall ? '?hall=1' : '')); return p; };
  const p = await mk(false); await beforeReady(p); await p.waitForSelector('#control,.boot h1'); const H = hall ? await mk(true) : null; await p.waitForTimeout(500); await p.bringToFront();
  return { cx, p, H, errs, shot: n => p.screenshot({ path: `${OUT}/${n}.png` }), saved: async () => { await p.waitForTimeout(550); return p.evaluate(() => window.__M.saved); } };
}
export const launch = () => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
export const done = async b => { await b.close(); srv.close(); };

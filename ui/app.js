import * as C from './core.js';
import { html, icon, draw, loadThumbs } from './dom.js';
import { t, count, setLanguage, LANGS, TEXT } from './i18n.js';

const T = window.__TAURI__;
const hallView = new URLSearchParams(location.search).get('hall') === '1';
if (!T) document.body.textContent = 'Open this page inside Hall Presenter.';
else if (hallView) import('./hall.js').then(m => m.startHall());
else import('./stage.js').then(m => operator(m.Stage, m.url));

async function operator(Stage, url) {
  const call = (name, args) => T.core.invoke(name, args);
  const $ = (s, r = document) => r.querySelector(s);
  const say = e => (typeof e === 'string' ? e : e?.message || String(e));

  // ---- state -----------------------------------------------------------------------------------
  let items = [], settings = C.normSettings({}), live = C.normLive({}, []), monitors = [], deps = {};
  const ui = {
    phase: 'loading', view: 'control', tab: 'screens', sel: null, page: 0, checked: new Set(), anchor: null, search: '',
    jobs: [], save: 'saved', control: 0, hallOpen: false, hallLost: false, beat: 0, outputs: [], capture: null, test: false, tests: [],
    locked: false, media: null, over: false, toasts: [], pop: null, busy: '',
  };
  let update = { version: '0.1.3', state: 'idle', ready: false };
  async function updateStatus() { try { update = await call('updater_status'); if (ui.view === 'settings') render(); } catch {} }
  const undo = [];
  let stages = null;

  document.body.innerHTML = '<div id="app"></div><div id="pop"></div><div id="toasts" role="status" aria-live="polite"></div><div id="lock" hidden></div><dialog id="dlg"></dialog>';
  const app = $('#app');

  const byId = id => items.find(i => i.id === id);
  const sel = () => byId(ui.sel);
  const shown = () => { const q = ui.search.trim().toLowerCase(); return q ? items.filter(i => i.name.toLowerCase().includes(q)) : items; };
  const hallScreen = () => C.pickHall(monitors, settings, ui.control);
  const alive = () => ui.hallOpen && Date.now() - ui.beat < 5000;
  const ratio = () => { const m = hallScreen(); return m && m.width > 0 && m.height > 0 ? m.width / m.height : 16 / 9; };

  // ---- saving and sending ----------------------------------------------------------------------
  let saveTimer = 0, saving = Promise.resolve(), saveFailed = false;
  const session = () => ({ items, settings, live });
  function save(wait = 400) { ui.save = 'saving'; clearTimeout(saveTimer); saveTimer = setTimeout(flush, wait); }
  function flush() {
    clearTimeout(saveTimer); saveTimer = 0;
    saving = saving.then(() => call('save_session', { session: session() })).then(() => { saveFailed = false; if (!saveTimer) ui.save = 'saved'; }, e => {
      ui.save = 'notSaved';
      if (!saveFailed) toast(t('errSave', { e: say(e) }), { bad: true });
      saveFailed = true; saveTimer = setTimeout(flush, 5000);
    }).then(render);
    return saving;
  }
  let pushing = false;
  function push() {
    call('updater_activity', { active: !!(live.itemId && ui.hallOpen) }).catch(() => {});
    if (pushing) return; pushing = true;
    queueMicrotask(() => { pushing = false; T.event.emitTo('hall', 'hall-state', session()).catch(() => {}); });
  }
  /** Call after any change to items, settings or live. */
  function changed() { save(); push(); render(); mirror(); }

  function remember() { undo.push({ items, name: settings.playlistName }); if (undo.length > 60) undo.shift(); }
  function doUndo() {
    const u = undo.pop(); if (!u) return;
    items = u.items; settings = { ...settings, playlistName: u.name };
    live = C.normLive(live, items);
    fixSelection(); changed(); toast(t('undone'));
  }
  function setItems(next) { remember(); items = next; fixSelection(); changed(); }
  function patchItem(id, patch) { items = items.map(i => (i.id === id ? { ...i, ...patch } : i)); }
  function fixSelection() {
    for (const id of ui.checked) if (!byId(id)) ui.checked.delete(id);
    if (!sel()) { ui.sel = items[0]?.id ?? null; ui.page = 0; }
    else ui.page = Math.min(ui.page, Math.max(0, C.pageCount(sel()) - 1));
  }

  // ---- the hall --------------------------------------------------------------------------------
  let openingHall = null;
  function openHall() {
    // Repeated Show presses during startup share one native window creation.
    if (!openingHall) openingHall = openHallOnce().finally(() => { openingHall = null; });
    return openingHall;
  }
  async function openHallOnce() {
    const m = hallScreen();
    if (!m) { toast(t('connectHelp'), { bad: true }); return false; }
    try {
      await flush();
      await call('hall_window', { monitor: m.index, open: true });
      ui.hallOpen = true; ui.hallLost = false; ui.beat = Date.now();
      settings = { ...settings, monitor: m.index, monitorName: m.name || '', hallOn: true };
      changed(); return true;
    } catch (e) { ui.hallOpen = false; toast(t('errHall', { e: say(e) }), { bad: true }); render(); return false; }
  }
  async function closeHall() {
    try { await call('hall_window', { monitor: hallScreen()?.index ?? settings.monitor, open: false }); } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); return; }
    ui.hallOpen = false; ui.hallLost = false; settings = { ...settings, hallOn: false }; changed();
  }
  function hallGone() { if (ui.hallLost || !ui.hallOpen) return; ui.hallOpen = false; ui.hallLost = true; toast(settings.reconnect ? t('hallLostText') : t('hallLost'), { bad: true }); render(); mirror(); }
  let returning = false;
  async function hallReturned() {
    if (!ui.hallLost || returning) return;
    if (!settings.reconnect) { ui.hallLost = false; return render(); }
    returning = true;
    if (await openHall()) toast(t('hallBack')); else ui.hallLost = false;
    returning = false;
  }
  let looking = false;
  async function watchScreens() {
    if (looking) return; looking = true;
    try {
      const now = await call('get_monitors');
      if (JSON.stringify(now) !== JSON.stringify(monitors)) { monitors = now; await findControl(); render(); mirror(); }
      const h = hallScreen();
      if (ui.hallOpen && !h) hallGone(); else if (ui.hallLost && h) await hallReturned();
    } catch { /* next round */ }
    looking = false;
  }
  async function findControl() {
    try {
      const m = await T.window.currentMonitor(), k = monitors.find(x => x.x === m.position.x && x.y === m.position.y);
      ui.control = k ? k.index : monitors[0]?.index ?? 0;
    } catch { ui.control = monitors[0]?.index ?? 0; }
  }

  function setLive(at) {
    live = { ...live, itemId: at.itemId, page: at.page, mode: 'content', ended: false, pending: null, paused: false, position: 0, rev: live.rev + 1 };
    ui.media = null;
  }
  function show() {
    const i = sel(); if (!C.usable(i)) return;
    if (!ui.hallOpen && hallScreen()) openHall();
    const at = { itemId: i.id, page: ui.page };
    if (live.frozen) live = { ...live, pending: at }; else setLive(at);
    ui.page = Math.min(ui.page + 1, C.pageCount(i) - 1);
    prep(); changed(); seePage();
  }
  function go(dir, auto = false) {
    const from = live.frozen && live.pending ? { ...live, ...live.pending } : live;
    const r = C.step(items, from, dir, auto);
    if (!r) { if (!auto && live.mode !== 'content' && !live.ended && live.itemId) { live = { ...live, mode: 'content' }; changed(); } return; }
    if (r.black) { if (!live.frozen) { live = { ...live, mode: 'black', ended: true }; changed(); } return; }
    const follow = !ui.sel || ui.sel === from.itemId;
    if (live.frozen) live = { ...live, pending: r.show }; else setLive(r.show);
    if (follow) { ui.sel = r.show.itemId; ui.page = Math.min(r.show.page + 1, C.pageCount(sel()) - 1); }
    prep(); changed(); if (follow) { seePage(); seeRow(); }
  }
  function mode(m) {
    live = { ...live, mode: live.mode === m ? 'content' : m, ended: false }; changed();
  }
  function freeze() {
    if (!live.itemId) return;
    if (live.frozen) { const p = live.pending; live = { ...live, frozen: false, pending: null }; if (p && C.usable(byId(p.itemId))) setLive(p); }
    else live = { ...live, frozen: true };
    changed();
  }
  const prep = () => { live = { ...live, prep: C.usable(sel()) ? { itemId: ui.sel, page: ui.page } : null }; };
  // A page timer or a film ended. The hall reports it; this window only steps in when the hall is silent.
  function due(rev) { if (rev === live.rev && live.mode === 'content' && !live.frozen) go(1, true); }

  function mirror() {
    if (!stages) return;
    stages.live.muted = alive();
    stages.live.update({ items, settings, live });
    stages.preview.update({ items, settings, live: { ...C.DEFAULT_LIVE, itemId: ui.sel, page: ui.page, rev: 0 } });
  }
  const pick = { next: () => go(1), back: () => go(-1), show, black: () => mode('black'), logo: () => mode('logo'), freeze };

  function seek(s) { live = { ...live, position: s, seek: { n: live.seek.n + 1, t: s } }; if (ui.media) ui.media.t = s; changed(); }
  function playPause() {
    const m = ui.media, over = m && m.d && m.t >= m.d - 0.3;
    if (over) { live = { ...live, paused: false }; return seek(0); }
    live = { ...live, paused: !live.paused }; changed();
  }

  // ---- playlist --------------------------------------------------------------------------------
  function choose(id, e) {
    if (e?.shiftKey) { const list = shown(); ui.checked = new Set(C.rangeIds(list, ui.anchor ?? ui.sel ?? id, id)); }
    else if (e?.ctrlKey || e?.metaKey) {
      if (!ui.checked.size && ui.sel && ui.sel !== id) ui.checked.add(ui.sel);
      ui.checked.has(id) ? ui.checked.delete(id) : ui.checked.add(id); ui.anchor = id;
    } else { ui.checked.clear(); ui.anchor = id; }
    if (ui.sel !== id) { ui.sel = id; ui.page = live.itemId === id ? live.page : 0; if (stages) stages.preview.playing = false; prep(); push(); }
    render(); mirror(); seePage(); seeRow();
  }
  function tick(id, e) {
    if (e.shiftKey && ui.anchor) for (const x of C.rangeIds(shown(), ui.anchor, id)) ui.checked.add(x);
    else ui.checked.has(id) ? ui.checked.delete(id) : ui.checked.add(id);
    ui.anchor = id; render();
  }
  const targets = () => (ui.checked.size ? items.filter(i => ui.checked.has(i.id)).map(i => i.id) : ui.sel ? [ui.sel] : []);
  async function removeFiles(ids) {
    if (!ids.length) return;
    if (live.itemId && ids.includes(live.itemId) && !await ask({ title: t('removeLiveTitle'), text: t('removeLiveText'), ok: t('remove'), danger: true })) return;
    const at = items.findIndex(i => i.id === ui.sel);
    remember();
    const wasLive = ids.includes(live.itemId);
    items = items.filter(i => !ids.includes(i.id));
    if (wasLive) live = { ...live, itemId: null, page: 0, mode: 'black', frozen: false, pending: null, ended: false, rev: live.rev + 1 };
    live = C.normLive(live, items);
    ui.checked.clear();
    if (!sel()) { ui.sel = (items[at] || items.at(-1))?.id ?? null; ui.page = 0; }
    changed(); toast(count('nRemoved', ids.length), { act: 'undo', label: t('undo') });
  }
  const copyFiles = ids => ids.length && setItems(C.duplicate(items, ids, () => crypto.randomUUID()));
  const moveFiles = (ids, where) => { if (ids.length) { setItems(C.moveBy(items, ids, where)); seeRow(); } };

  const baseName = p => p.split(/[\\/]/).pop();
  function addPaths(paths) {
    for (const path of paths) ui.jobs.push({ id: crypto.randomUUID(), path, name: baseName(path), state: 'wait', msg: '' });
    if (paths.length) { ui.search = ''; render(); const l = $('.rows'); if (l) l.scrollTop = l.scrollHeight; }
    runJobs();
  }
  let working = false;
  async function runJobs() {
    if (working) return; working = true;
    for (let j; (j = ui.jobs.find(x => x.state === 'wait'));) {
      j.state = 'work'; render();
      try {
        await flush(); // the importer reads quality and converter from the saved settings
        const got = await call('import_files', { paths: [j.path] });
        if (!got?.length) throw t('cannotOpen');
        const fresh = got.map(i => {
          i = C.normItem(i, settings.defaults);
          if (byId(i.id)) i.id = crypto.randomUUID();
          i.options = { ...settings.defaults };
          return i;
        });
        ui.jobs = ui.jobs.filter(x => x !== j);
        const first = !items.length;
        items = [...items, ...fresh];
        if (first || !ui.sel) { ui.sel = fresh[0].id; ui.page = 0; prep(); }
        changed(); probe();
      } catch (e) { j.state = 'error'; j.msg = say(e); render(); }
    }
    working = false;
  }
  /** Convert files again (new quality, or after an error). Order, options and copies stay. */
  async function prepareAgain(ids) {
    const paths = [...new Set(items.filter(i => ids.includes(i.id)).map(i => i.path))];
    await flush();
    for (const path of paths) {
      ui.busy = path; render();
      try {
        const n = (await call('import_files', { paths: [path] }))[0]; if (!n) continue;
        const x = C.normItem(n, settings.defaults);
        items = items.map(i => (i.path === path ? { ...i, kind: x.kind, pages: x.pages, pageThumbnails: x.pageThumbnails, thumbnail: x.thumbnail, rasterVersion: x.rasterVersion, error: x.error } : i));
        live = C.normLive(live, items); fixSelection(); changed();
      } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); }
    }
    ui.busy = ''; render();
  }
  // Read the length of films and sound, one at a time.
  let probing = false;
  async function probe() {
    if (probing) return; probing = true;
    const tried = new Set();
    for (let i; (i = items.find(x => C.isMedia(x) && C.usable(x) && !x.duration && !tried.has(x.id)));) {
      tried.add(i.id);
      const v = document.createElement(i.kind); v.preload = 'metadata'; v.muted = true;
      const d = await new Promise(r => { v.onloadedmetadata = () => r(v.duration); v.onerror = () => r(0); setTimeout(r, 8000, 0); v.src = url(C.sourceOf(i)); });
      v.removeAttribute('src'); v.load();
      if (d && isFinite(d)) { patchItem(i.id, { duration: d }); save(); render(); }
    }
    probing = false;
  }

  async function importPlaylist() {
    if (items.length && !await ask({ title: t('importTitle'), text: t('importText'), ok: t('replace') })) return;
    try {
      const s = await call('import_playlist'); if (!s) return;
      remember();
      items = (s.items || []).map(i => C.normItem(i, settings.defaults));
      settings = { ...settings, playlistName: s.settings?.playlistName || '' };
      const kept = byId(live.itemId);
      live = C.normLive(kept || !live.itemId ? live : { ...live, mode: 'black', rev: live.rev + 1 }, items);
      ui.sel = null; ui.checked.clear(); fixSelection(); prep(); changed(); probe(); toast(t('imported'));
    } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); }
  }
  async function exportPlaylist() {
    try { await flush(); const p = await call('export_playlist'); if (p) toast(t('exported', { name: baseName(p) })); } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); }
  }
  async function newPlaylist() {
    if (items.length && !await ask({ title: t('newTitle'), text: t('newText'), ok: t('start') })) return;
    remember(); items = []; settings = { ...settings, playlistName: '' };
    live = C.normLive({ ...live, mode: live.itemId ? 'black' : live.mode, rev: live.rev + 1 }, []);
    ui.sel = null; ui.checked.clear(); changed();
  }
  async function rename() {
    const v = await ask({ title: t('renameTitle'), input: { value: settings.playlistName, label: t('renameTitle'), max: 80 }, ok: t('save') });
    if (typeof v === 'string') { remember(); setSet({ playlistName: v.trim() }); }
  }

  // ---- settings --------------------------------------------------------------------------------
  function setSet(patch) {
    settings = { ...settings, ...patch }; look();
    if ('keepAwake' in patch) call('set_awake', { enabled: settings.keepAwake }).catch(e => toast(t('errAny', { e: say(e) }), { bad: true }));
    changed();
  }
  function look() {
    setLanguage(settings.language);
    const root = document.documentElement;
    root.lang = settings.language;
    root.dataset.theme = settings.theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : settings.theme;
    root.style.fontSize = 16 * settings.textSize / 100 + 'px';
    root.style.setProperty('--ar', ratio());
  }
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', look);
  async function chooseLogo() { try { const p = await call('choose_logo'); if (p) setSet({ logo: p }); } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); } }
  async function findOutputs() {
    try { ui.outputs = 'setSinkId' in HTMLMediaElement.prototype ? (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications') : []; } catch { ui.outputs = []; }
    render();
  }
  navigator.mediaDevices?.addEventListener?.('devicechange', findOutputs);
  async function tone() {
    const rate = 24000, n = rate * 0.7, b = new DataView(new ArrayBuffer(44 + n * 2)), w = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, 'data'); b.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.sin(i / rate * 2 * Math.PI * (i < n / 2 ? 523 : 659)) * 14000 * Math.min(1, i / 600, (n - i) / 4000), true);
    const u = URL.createObjectURL(new Blob([b], { type: 'audio/wav' })), a = new Audio(u);
    a.volume = live.volume / 100; a.onended = () => URL.revokeObjectURL(u);
    try { if (settings.soundDevice && a.setSinkId) await a.setSinkId(settings.soundDevice); await a.play(); } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); }
  }

  // ---- menus -----------------------------------------------------------------------------------
  const opts = () => sel()?.options || settings.defaults;
  const setOpt = p => { const i = sel(); if (!i) return; remember(); patchItem(i.id, { options: { ...i.options, ...p } }); changed(); };
  const setDef = p => setSet({ defaults: { ...settings.defaults, ...p } });
  const FIT = ['contain', 'cover', 'none'], TR = ['none', 'fade', 'slide'], ADV = [0, 5, 10, 30, 60], END = ['hold', 'repeat', 'next', 'black'];
  const advText = (v, image) => (image ? (v ? t('stayN', { n: v }) : t('stay0')) : v ? t('advN', { n: v }) : t('adv0'));
  const list = (vals, label, get, set) => ({ value: get, label: () => label(get()), items: () => vals.map(v => ({ v, label: label(v), on: v === get() })), set });
  const fours = (get, set, image) => ({
    fit: list(FIT, v => t('fit_' + v), () => get().fit, v => set({ fit: v })),
    transition: list(TR, v => t('tr_' + v), () => get().transition, v => set({ transition: v })),
    advance: list(ADV, v => advText(v, image()), () => get().advance, v => set({ advance: v })),
    end: list(END, v => t('end_' + v), () => get().end, v => set({ end: v })),
  });
  const I = fours(opts, setOpt, () => sel()?.kind === 'image'), D = fours(() => settings.defaults, setDef, () => false);
  const size = m => `${m.width} × ${m.height}`, outName = (d, k) => d.label || t('speakerN', { n: k + 1 });
  const MENU = {
    i_fit: I.fit, i_transition: I.transition, i_advance: I.advance, i_end: I.end,
    d_fit: D.fit, d_transition: D.transition, d_advance: D.advance, d_end: D.end,
    monitor: {
      label: () => { const m = hallScreen(); return m ? t('screenN', { n: m.index + 1, size: size(m) }) : t('notConnected'); },
      items: () => monitors.map(m => ({ v: m.index, label: t('screenN', { n: m.index + 1, size: size(m) }), sub: m.index === ui.control ? t('usedControl') : m.name || t('extended'), on: m === hallScreen(), off: m.index === ui.control })),
      set: v => { const m = monitors.find(x => x.index === v); settings = { ...settings, monitor: v, monitorName: m?.name || '' }; look(); changed(); openHall(); },
    },
    converter: list(['auto', 'powerpoint', 'libreoffice'], v => ({ auto: t('conv_auto'), powerpoint: 'Microsoft PowerPoint', libreoffice: 'LibreOffice' }[v]), () => settings.converter, v => setSet({ converter: v })),
    quality: list([1920, 2560, 3840], v => t('q' + v), () => settings.quality, v => setSet({ quality: v })),
    sound: {
      label: () => { const k = ui.outputs.findIndex(d => d.deviceId === settings.soundDevice); return k < 0 ? t('systemSound') : outName(ui.outputs[k], k); },
      items: () => [{ v: '', label: t('systemSound'), on: !settings.soundDevice }, ...ui.outputs.map((d, k) => ({ v: d.deviceId, label: outName(d, k), on: d.deviceId === settings.soundDevice }))],
      set: v => setSet({ soundDevice: v }),
    },
    title: { items: () => [{ v: rename, label: t('rename') }, { v: newPlaylist, label: t('newPlaylist') }, { v: importPlaylist, label: t('importPl') }, { v: exportPlaylist, label: t('exportPl') }], set: f => f() },
    move: { items: () => [['top', 'moveTop'], ['up', 'moveUp'], ['down', 'moveDown'], ['bottom', 'moveBottom']].map(([v, l]) => ({ v, label: t(l) })), set: v => moveFiles(targets(), v) },
    hall: {
      items: () => [hallScreen() && (ui.hallOpen ? { v: closeHall, label: t('turnOff') } : { v: openHall, label: t('turnOn') }), { v: () => openTab('screens'), label: t('chooseScreen') }, { v: identify, label: t('findB') }].filter(Boolean),
      set: f => f(),
    },
  };
  const identify = () => call('identify_screens').catch(e => toast(t('errAny', { e: say(e) }), { bad: true }));

  function openPop(anchor, id, kind = 'menu') {
    if (ui.pop?.id === id) return closePop();
    ui.pop = { id, kind, anchor }; paint(); placePop();
    const p = $('#pop');
    (p.querySelector('[aria-selected=true]:not([disabled])') || p.querySelector('button:not([disabled]),input'))?.focus({ preventScroll: true });
    p.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }
  function placePop() {
    const p = $('#pop'), a = ui.pop.anchor.getBoundingClientRect(), w = Math.max(a.width, ui.pop.kind === 'timer' ? 300 : 190);
    p.style.cssText = `min-width:${w}px;max-height:${innerHeight - 24}px`;
    const r = p.getBoundingClientRect(), below = a.bottom + 6 + r.height <= innerHeight - 8;
    p.style.left = Math.max(8, Math.min(a.left, innerWidth - r.width - 8)) + 'px';
    p.style.top = Math.max(8, below ? a.bottom + 6 : a.top - 6 - r.height) + 'px';
  }
  function closePop(refocus) { const p = ui.pop; if (!p) return; ui.pop = null; render(); if (refocus) p.anchor.focus(); }
  addEventListener('resize', () => { closePop(); });

  // ---- dialog, toasts --------------------------------------------------------------------------
  const dlg = $('#dlg');
  function ask({ title, text, ok, danger, input }) {
    if (dlg.open) return Promise.resolve(false);
    closePop();
    dlg._last = null;
    draw(dlg, html`<form method="dialog"><h2>${title}</h2>${text && html`<p class="m">${text}</p>`}
      ${input && html`<input class="in" name="v" aria-label="${input.label}" maxlength="${input.max}" ${input.code ? html`inputmode="numeric" autocomplete="off"` : ''}><p class="err" role="alert"></p>`}
      <div class="r end"><button class="b" type="button" data-no>${t('cancel')}</button><button class="b ${danger ? 'danger' : 'w'}" value="ok">${ok}</button></div></form>`);
    const f = $('input', dlg);
    if (f) f.value = input.value || '';
    dlg.showModal(); (f || $('[data-no]', dlg)).focus(); f?.select();
    return new Promise(done => {
      const end = v => { dlg.close(); dlg.replaceChildren(); done(v); };
      $('[data-no]', dlg).onclick = () => end(false);
      dlg.oncancel = e => { e.preventDefault(); end(false); };
      $('form', dlg).onsubmit = e => { e.preventDefault(); const bad = f && input.check?.(f.value); if (bad) { $('.err', dlg).textContent = bad; f.focus(); } else end(f ? f.value : true); };
    });
  }
  function toast(text, { bad, act, label } = {}) {
    const same = ui.toasts.find(x => x.text === text);
    if (same) { clearTimeout(same.timer); same.timer = setTimeout(gone, bad ? 9000 : 5000, same.id); return; }
    const x = { id: crypto.randomUUID(), text, bad, act, label };
    x.timer = setTimeout(gone, bad ? 9000 : 5000, x.id);
    ui.toasts = [...ui.toasts, x].slice(-3); render();
  }
  function gone(id) { ui.toasts = ui.toasts.filter(x => x.id !== id); render(); }

  // ---- drawing ---------------------------------------------------------------------------------
  const tog = (act, on, label) => html`<button class="tg" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${label}" data-act="${act}"></button>`;
  const menuB = (id, label) => html`<button class="sel" data-act="menu" data-menu="${id}" aria-haspopup="listbox" aria-expanded="${ui.pop?.id === id ? 'true' : 'false'}" aria-label="${label}: ${MENU[id].label()}"><span>${MENU[id].label()}</span>${icon('down')}</button>`;
  const field = (id, label) => html`<div class="f"><div class="fl">${label}</div>${menuB(id, label)}</div>`;
  const slider = (act, v, label, max = 100, step = 1, min = 0) => html`<input type="range" data-act="${act}" min="${min}" max="${max}" step="${step}" value="${v}" aria-label="${label}" data-css="--v:${max > min ? (v - min) / (max - min) * 100 : 0}%">`;
  const thumb = i => {
    const src = !i.error && (i.thumbnail || (i.kind === 'document' ? i.pageThumbnails[0] || i.pages[0] : i.kind === 'image' ? C.sourceOf(i) : ''));
    return html`<span class="th ${i.kind}">${icon(i.error ? 'warn' : i.kind === 'video' ? 'play' : i.kind === 'audio' ? 'vol' : i.kind === 'document' ? 'file' : 'image')}${src && html`<span class="im" data-keep data-key="${src}" data-src="${url(src)}"></span>`}</span>`;
  };
  const about = i => i.error ? t('cannotOpen') : i.path === ui.busy ? t('preparing') : i.kind === 'document' ? count(C.isSlides(i) ? 'nSlides' : 'nPages', i.pages.length)
    : [t(i.kind), i.duration && C.clock(i.duration * 1000)].filter(Boolean).join(', ');
  const where = (i, p, of) => !i ? '' : i.kind === 'document' ? t((C.isSlides(i) ? 'slide' : 'page') + (of ? 'Of' : 'N'), { n: p + 1, of: i.pages.length }) : t(i.kind);

  function timerText() {
    const left = C.timeLeft(live);
    return left == null ? t('timer') : live.timerLeft != null ? t('tPaused', { t: C.clock(left) }) : left > 0 ? t('tLeft', { t: C.clock(left) }) : t('tOver', { t: C.clock(-left) });
  }
  function hallStatus() {
    const m = hallScreen();
    return ui.hallLost ? ['bad', t('hallLost')] : !m ? ['', t(settings.monitorName && monitors.length ? 'hallLost' : 'hallNone')] : ui.hallOpen ? ['', t('hallOn', { size: size(m) })] : ['', t('hallOff')];
  }

  function vTop() {
    const [cls, text] = hallStatus(), left = C.timeLeft(live);
    return html`<button class="title" data-act="menu" data-menu="title" aria-haspopup="menu"><b>${settings.playlistName || t('untitled')}</b>${icon('down')}</button>
      <span class="d save ${ui.save === 'notSaved' ? 'badt' : ''}">${t(ui.save)}</span><span class="sp"></span>
      <button class="b ghost status ${cls}" data-act="menu" data-menu="hall" aria-haspopup="menu" title="${text}">${icon(cls ? 'warn' : 'screen')}<span>${text}</span></button>
      <button class="b n ${left != null && left <= 0 && live.timerLeft == null ? 'over' : ''}" data-act="timer" aria-haspopup="dialog">${icon('clock')}<span id="tm">${timerText()}</span></button>
      ${settings.lockPin && html`<button class="b sq" data-act="lock" aria-label="${t('lockNow')}" title="${t('lockNow')}">${icon('lock')}</button>`}
      <button class="b" data-act="settings">${icon('gear')}<span>${t('settings')}</span></button>`;
  }
  function vList() {
    const rows = shown(), many = ui.checked.size;
    return html`<div class="ph r"><h2>${t('playlist')}</h2><span class="sp"></span>
        <button class="b sq ghost" data-act="undo" aria-label="${t('undo')}" title="${t('undo')} (Ctrl+Z)" ${undo.length ? '' : 'disabled'}>${icon('undo')}</button>
        <button class="b w" data-act="add">${icon('plus')}${t('addFiles')}</button></div>
      ${items.length > 0 && html`<label class="find">${icon('find')}<input id="find" type="text" placeholder="${t('search')}" aria-label="${t('search')}" value="${ui.search}" data-act="search">${ui.search && html`<button data-act="unsearch" aria-label="${t('clearSearch')}">${icon('x')}</button>`}</label>`}
      <ul class="rows">
        ${rows.map(i => html`<li class="row ${i.id === ui.sel ? 'cur' : ''} ${ui.checked.has(i.id) ? 'chk' : ''} ${i.error ? 'broken' : ''}" data-key="${i.id}" data-id="${i.id}">
          <button class="ck" role="checkbox" aria-checked="${ui.checked.has(i.id) ? 'true' : 'false'}" aria-label="${t('selectFile', { name: i.name })}" data-act="tick">${ui.checked.has(i.id) && icon('check')}</button>
          <button class="main" data-act="choose" aria-current="${i.id === ui.sel ? 'true' : 'false'}" title="${i.name}">${thumb(i)}<span class="nm"><span>${i.name}</span><small class="n">${about(i)}</small></span></button>
          ${i.id === live.itemId && html`<span class="tag ${ui.hallOpen ? '' : 'off'}">${t('live')}</span>`}</li>`)}
        ${ui.search && !rows.length && html`<li class="none m" data-key="none">${t('noMatch')}</li>`}
        ${ui.jobs.map(j => html`<li class="row job ${j.state === 'error' ? 'broken' : ''}" data-key="${j.id}" data-id="${j.id}"><span class="th">${j.state === 'work' ? html`<i class="spin"></i>` : icon(j.state === 'error' ? 'warn' : 'file')}</span>
          <span class="nm"><span title="${j.name}">${j.name}</span><small title="${j.msg}">${j.state === 'error' ? j.msg || t('cannotOpen') : t(j.state === 'work' ? 'preparing' : 'waiting')}</small></span>
          ${j.state === 'error' && KNOWN.test(j.path) && html`<button class="mini" data-act="job-retry" aria-label="${t('retry')}" title="${t('retry')}">${icon('again')}</button>`}
          ${j.state !== 'work' && html`<button class="mini" data-act="job-drop" aria-label="${t('dismiss')}" title="${t('dismiss')}">${icon('x')}</button>`}</li>`)}
        <li class="drop d" data-key="drop" aria-hidden="true"><span>${t('dropHere')}</span></li>
      </ul>
      ${many > 0 && html`<div class="bulk r"><span class="n">${t('nSelected', { n: many })}</span><span class="sp"></span>
        <button class="b ghost sq" data-act="menu" data-menu="move" aria-haspopup="menu" aria-label="${t('move')}" title="${t('move')}">${icon('up')}</button>
        <button class="b ghost sq" data-act="copy" aria-label="${t('duplicate')}" title="${t('duplicate')} (Ctrl+D)">${icon('copy')}</button>
        <button class="b ghost rm" data-act="remove" aria-label="${t('remove')}" title="${t('remove')} (Delete)">${icon('trash')}<span>${t('remove')}</span></button></div>`}`;
  }
  function vStages() {
    const s = sel(), l = byId(live.itemId), on = ui.hallOpen;
    const head = !on ? t('notInHall') : live.frozen && live.mode === 'content' ? t('frozenInHall') : t('liveInHall');
    const what = live.mode === 'black' ? t('black') : live.mode === 'logo' ? t('logo') : l ? where(l, live.page, true) : '';
    return html`<section class="pv"><div class="r sh"><h2>${t('preview')}</h2><span class="sp"></span><span class="m n">${where(s, ui.page)}</span></div>
        <div class="frame"><div id="preview" class="st" data-keep></div>${!s && html`<div class="blank m">${t('noPreview')}</div>`}${s?.error && html`<div class="blank m">${icon('warn')}${t('cannotOpen')}</div>`}
        ${s?.kind === 'audio' && !s.error && html`<div class="blank m">${icon('vol')}</div>`}
        ${s?.kind === 'video' && !s.error && html`<button class="pp" data-act="pv-play" aria-label="${t('previewPlay')}" title="${t('previewPlay')}">${icon(stages?.preview.playing ? 'pause' : 'play')}</button>`}</div></section>
      <section class="lv ${on ? 'on' : ''}"><div class="r sh"><h2>${head}</h2><span class="sp"></span><span class="n">${what}</span></div>
        <div class="frame"><div id="live" class="st" data-keep></div>${!l && live.mode === 'content' && html`<div class="blank m">${t('nothingLive')}</div>`}
        ${l?.kind === 'audio' && live.mode === 'content' && !settings.logo && html`<div class="blank lt">${icon('vol')}</div>`}</div></section>`;
  }
  function vBar() {
    const s = sel(), ok = C.usable(s);
    const label = !ok ? t('showNone') : s.kind === 'document' ? t(C.isSlides(s) ? 'showSlide' : 'showPage', { n: ui.page + 1 }) : t({ image: 'showImage', video: 'showVideo', audio: 'showAudio' }[s.kind]);
    const p = live.frozen && live.pending, pi = p && byId(p.itemId);
    return html`<button class="b big side" data-act="back" ${items.length ? '' : 'disabled'}>${icon('prev')}${t('back')}</button>
      <button class="b big l" data-act="show" ${ok ? '' : 'disabled'}>${label}</button>
      <button class="b big side" data-act="next" ${items.length ? '' : 'disabled'}>${t('next')}${icon('next')}</button>
      ${pi && html`<p class="hint" data-key="hint">${t('readyAfterFreeze', { what: pi.name + (pi.kind === 'document' ? ', ' + where(pi, p.page) : '') })}</p>`}`;
  }
  function vMedia() {
    const l = byId(live.itemId); if (!l || !C.isMedia(l)) return '';
    const m = ui.media || { t: live.position, d: l.duration || 0 }, stopped = live.paused || (m.d && m.t >= m.d - 0.3 && l.options.end !== 'repeat');
    return html`<button class="b sq" data-act="playpause" aria-label="${t(stopped ? 'play' : 'pause')}" title="${t(stopped ? 'play' : 'pause')}">${icon(stopped ? 'play' : 'pause')}</button>
      <button class="b sq" data-act="restart" aria-label="${t('restart')}" title="${t('restart')}">${icon('again')}</button>
      ${slider('seek', Math.round(m.t * 10) / 10, t('position'), Math.max(1, Math.round((m.d || l.duration || 1) * 10) / 10), 0.1)}<span class="n m">${C.clock(m.t * 1000)} / ${C.clock((m.d || l.duration || 0) * 1000)}</span>`;
  }
  function vPages() {
    const s = sel();
    if (!s) return html`<div class="empty"><h2>${t('emptyTitle')}</h2><p class="m">${t('emptyText')}</p><button class="b w" data-act="add">${icon('plus')}${t('addFiles')}</button></div>`;
    if (s.error) return html`<div class="empty">${icon('warn')}<h2>${s.name}</h2><p class="m">${t('brokenText')}</p><p class="d">${s.error}</p><button class="b" data-act="fix">${icon('again')}${t('retry')}</button></div>`;
    if (C.isMedia(s)) return html`<div class="empty">${icon(s.kind === 'video' ? 'play' : 'vol')}<h2>${s.name}</h2><p class="n m">${about(s)}</p><p class="m">${t('mediaHint')}</p></div>`;
    const slides = C.isSlides(s), n = C.pageCount(s), one = s.kind === 'image';
    return html`<div class="r gh"><h2>${one ? s.name : t(slides ? 'slidesIn' : 'pagesIn', { name: s.name })}</h2><span class="sp"></span>
        ${n > 1 && html`<label class="m r">${t(slides ? 'goSlide' : 'goPage')}<input class="in num n" id="goto" type="number" min="1" max="${n}" value="${ui.page + 1}" data-act="goto"></label>`}</div>
      <div class="grid" id="grid">${Array.from({ length: n }, (_, p) => {
        const src = one ? s.thumbnail || C.sourceOf(s) : s.pageThumbnails[p] || s.pages[p], isLive = s.id === live.itemId && p === live.page && live.mode === 'content';
        return html`<button class="pg ${isLive && ui.hallOpen ? 'live' : ''} ${p === ui.page ? 'cur' : ''}" data-key="${s.id}/${p}" data-act="page" data-p="${p}" tabindex="${p === ui.page ? 0 : -1}" aria-label="${where(s, p)}${isLive ? ', ' + t('live') : ''}" ${p === ui.page ? 'aria-current="true"' : ''}><span class="im" data-keep data-src="${url(src)}"></span><span class="n">${p + 1}</span></button>`; })}</div>`;
  }
  function vSide() {
    const s = sel(), q = (act, ic, on) => html`<button class="b q ${on ? 'on' : ''}" data-act="${act}" aria-pressed="${on ? 'true' : 'false'}" ${act === 'freeze' && !live.itemId ? 'disabled' : ''}>${icon(ic)}<span>${t(act)}</span><span class="sp"></span>${settings.shortcuts[act][0] && html`<span class="k">${C.keyName(settings.shortcuts[act][0])}</span>`}</button>`;
    const doc = s?.kind === 'document', sl = s && C.isSlides(s);
    return html`<section class="card opt"><h2 title="${s?.name}">${s ? s.name : t('options')}</h2>
        ${!s && html`<p class="m">${t('noFileOptions')}</p>`}
        ${s && s.kind !== 'audio' && html`${field('i_fit', t('fit'))}${field('i_transition', t('transition'))}`}
        ${s && !C.isMedia(s) && field('i_advance', t(doc ? (sl ? 'nextSlide' : 'nextPage') : 'stay'))}
        ${s && field('i_end', t(doc ? (sl ? 'afterSlide' : 'afterPage') : 'afterFile'))}
        <div class="r tr"><span>${t('timerHall')}</span><span class="sp"></span>${tog('timer-hall', live.timerVisible, t('timerHall'))}</div></section>
      <section class="card qs"><h2>${t('quick')}</h2><div class="qq">${q('black', 'square', live.mode === 'black')}${q('logo', 'star', live.mode === 'logo')}${q('freeze', 'pause', live.frozen)}</div></section>
      <section class="card vol"><div class="r"><h2>${t('hallVolume')}</h2><span class="sp"></span><span class="m n">${live.volume}%</span></div>${slider('volume', live.volume, t('hallVolume'))}
        ${field('sound', t('playThrough'))}</section>`;
  }

  const row = (a, b, c, cls = '') => html`<div class="sr ${cls}"><div class="st1"><div>${a}</div><div class="m">${b}</div></div><div class="sc">${c}</div></div>`;
  const seg = (act, vals, cur, label) => html`<div class="seg" role="radiogroup" aria-label="${label}">${vals.map(([v, l]) => html`<button role="radio" aria-checked="${v === cur ? 'true' : 'false'}" data-act="${act}" data-v="${v}">${l}</button>`)}</div>`;
  const TABS = [['screens', 'screen'], ['look', 'palette'], ['playback', 'play'], ['docs', 'file'], ['sound', 'vol'], ['keys', 'key'], ['lang', 'globe'], ['safety', 'shield']];
  const BG = [['#000000', 'c_black'], ['#f3f1ea', 'c_white'], ['#17352c', 'c_green'], ['#6e5a4c', 'c_brown']];
  const TAB = {
    screens() {
      const h = hallScreen(), big = Math.max(1, ...monitors.map(m => m.width)), own = !BG.some(b => b[0] === settings.background.toLowerCase());
      return html`<div class="mons">${monitors.map(m => {
          const w = 12 + 4 * Math.min(1, m.width / big), hall = m === h, ctl = m.index === ui.control;
          return html`<button class="mon ${hall ? 'hallm' : ''}" data-act="use-mon" data-v="${m.index}" ${ctl ? 'disabled' : ''} data-css="width:${w * (hall ? 1 : 0.75)}rem"><span class="box" data-css="aspect-ratio:${m.width}/${m.height}">${m.index + 1}</span><span>${t(hall ? 'hallMon' : ctl ? 'controlMon' : 'otherMon')}</span></button>`; })}
          ${monitors.length < 2 && html`<p class="m">${t('connectHelp')}</p>`}</div>
        ${row(t('hallMon'), t('hallMonD'), menuB('monitor', t('hallMon')))}
        ${row(t('find'), t('findD'), html`<button class="b" data-act="identify">${t('findB')}</button>`)}
        ${row(t('fit'), t('fitD'), menuB('d_fit', t('fit')))}
        ${row(t('unplug'), t('unplugD'), tog('reconnect', settings.reconnect, t('unplug')))}
        ${row(t('around'), t('aroundD'), html`<div class="r sw" role="radiogroup" aria-label="${t('around')}">${BG.map(([c, n]) => html`<button role="radio" aria-checked="${settings.background.toLowerCase() === c ? 'true' : 'false'}" aria-label="${t(n)}" title="${t(n)}" data-act="bg" data-v="${c}" data-css="background:${c}"></button>`)}
          <label class="own ${own ? 'on' : ''}" title="${t('c_own')}" data-css="${own ? 'background:' + settings.background : ''}">${!own && icon('plus')}<input type="color" value="${settings.background}" data-act="bgown" aria-label="${t('c_own')}"></label></div>`)}
        ${row(t('awake'), t('awakeD'), tog('awake', settings.keepAwake, t('awake')))}`;
    },
    look: () => html`${row(t('theme'), t('themeD'), seg('theme', ['dark', 'light', 'system'].map(v => [v, t('th_' + v)]), settings.theme, t('theme')))}
      ${row(t('textSize'), t('textSizeD'), seg('textsize', [90, 100, 115, 130].map(v => [v, v + '%']), settings.textSize, t('textSize')))}
      ${row(t('hallLogo'), t('hallLogoD'), html`<div class="r lg">${settings.logo && html`<span class="lp" data-css="background:${settings.background}"><img alt="" src="${url(settings.logo)}"></span>`}<button class="b" data-act="choose-logo">${t(settings.logo ? 'change' : 'chooseLogo')}</button>${settings.logo && html`<button class="b ghost" data-act="drop-logo">${t('remove')}</button>`}</div>`)}`,
    playback: () => html`${row(t('fit'), t('fitD'), menuB('d_fit', t('fit')))}${row(t('transition'), '', menuB('d_transition', t('transition')))}
      ${row(t('nextPage'), '', menuB('d_advance', t('nextPage')))}${row(t('afterFile'), '', menuB('d_end', t('afterFile')))}
      ${row(t('applyAll'), t('applyAllD'), html`<button class="b" data-act="apply-all" ${items.length ? '' : 'disabled'}>${t('apply')}</button>`)}`,
    docs() {
      const has = (k, name, d) => html`<div class="r dep"><div><div>${name}</div><div class="m">${d}</div></div><span class="sp"></span><span class="${deps[k] ? 'm' : 'badt'} r">${icon(deps[k] ? 'check' : 'warn')}${t(deps[k] ? 'ready' : 'missing')}</span></div>`;
      const docs = items.some(i => i.kind === 'document');
      return html`${row(t('converter'), t('converterD'), menuB('converter', t('converter')))}${row(t('quality'), t('qualityD'), menuB('quality', t('quality')))}
        ${row(t('redo'), t('redoD'), html`<button class="b" data-act="redo" ${docs && !ui.busy ? '' : 'disabled'}>${ui.busy && html`<i class="spin"></i>`}${t(ui.busy ? 'preparing' : 'redoB')}</button>`)}
        ${row(t('cache'), t('cacheD'), html`<button class="b" data-act="cache">${t('clear')}</button>`)}
        <h3>${t('helpers')}</h3>${'powerpoint' in deps && has('powerpoint', 'Microsoft PowerPoint', t('libreD'))}${has('libreoffice', 'LibreOffice', t('libreD'))}${has('pdftoppm', t('pdfTool'), t('popplerD'))}${has('ffmpeg', t('videoTool'), t('ffmpegD'))}`;
    },
    sound: () => html`${row(t('playThrough'), ui.outputs.length ? t('outD') : t('outNo'), ui.outputs.length ? menuB('sound', t('playThrough')) : html`<span class="m">${t('systemSound')}</span>`)}
      ${row(t('hallVolume'), '', html`<div class="r vs">${slider('volume', live.volume, t('hallVolume'))}<span class="n m">${live.volume}%</span></div>`)}
      ${row(t('startVol'), t('startVolD'), html`<div class="r vs">${slider('startvol', settings.startingVolume, t('startVol'))}<span class="n m">${settings.startingVolume}%</span></div>`)}
      ${row(t('testSound'), t('testSoundD'), html`<button class="b" data-act="tone">${icon('vol')}${t('playTone')}</button>`)}`,
    keys: () => html`${C.ACTIONS.map(a => row(t('k_' + a), '', html`<div class="r keys">${settings.shortcuts[a].map(c => html`<span class="kc">${C.keyName(c)}<button data-act="unbind" data-a="${a}" data-v="${c}" aria-label="${t('removeKey', { key: C.keyName(c) })}">${icon('x')}</button></span>`)}
        ${!settings.shortcuts[a].length && ui.capture !== a && html`<span class="m">${t('noKey')}</span>`}<button class="b sm ${ui.capture === a ? 'cap' : ''}" data-act="capture" data-a="${a}">${ui.capture === a ? t('pressKey') : t('addKey')}</button></div>`, 'tight'))}
      <div class="r rk"><button class="b" data-act="reset-keys">${t('resetKeys')}</button></div>
      <div class="tester ${ui.test ? 'on' : ''}"><div class="r"><div><h3>${t('test')}</h3><div class="m">${t('testD')}</div></div><span class="sp"></span><button class="b ${ui.test ? 'w' : ''}" data-act="test">${t(ui.test ? 'testStop' : 'testStart')}</button></div>
        ${ui.test && html`<div class="pad" aria-live="polite">${ui.tests.length ? ui.tests.map((x, k) => html`<div class="${k ? 'm' : 'now'}"><span class="k">${C.keyName(x.code)}</span> ${x.a ? t('k_' + x.a) : t('testNone', { key: C.keyName(x.code) })}</div>`) : html`<div class="m">${t('testWait')}</div>`}</div>`}</div>`,
    lang: () => html`<div class="langs" role="radiogroup" aria-label="${t('s_lang')}">${[['en', 'English'], ['uz', 'O‘zbekcha'], ['ru', 'Русский']].map(([v, l], k) => html`<button role="radio" lang="${v}" aria-checked="${v === settings.language ? 'true' : 'false'}" data-act="lang" data-v="${v}"><span><span>${l}</span><small class="m">${TEXT.d_lang[k]}</small></span><span class="sp"></span>${v === settings.language && icon('check')}</button>`)}</div>`,
    safety: () => html`${row(t('lock'), t('lockD'), html`<div class="r wrap">${settings.lockPin ? html`<button class="b ghost" data-act="uncode">${t('removeCode')}</button><button class="b" data-act="code">${t('changeCode')}</button><button class="b w" data-act="lock">${icon('lock')}${t('lockNow')}</button>` : html`<button class="b" data-act="code">${t('setCode')}</button>`}</div>`)}
      ${row(t('backup'), t('backupD'), html`<div class="r wrap"><button class="b" data-act="import">${t('open')}</button><button class="b" data-act="export" ${items.length ? '' : 'disabled'}>${t('save')}</button></div>`)}
      ${row(t('updates'), t('updateHelp'), html`<div><p>Hall Presenter ${update.version} · ${t('update_' + (update.state || 'idle'))}</p><div class="r">${tog('auto-update', settings.autoUpdate, t('updates'))}${update.ready && html`<button class="b" data-act="install-update" ${live.itemId && ui.hallOpen ? 'disabled' : ''}>${t('updateNow')}</button>`}</div></div>`)}
      ${row(t('reset'), t('resetD'), html`<button class="b" data-act="reset">${t('resetB')}</button>`)}`,
  };
  const vSettings = () => html`<header class="top"><button class="b ghost" data-act="control">${icon('back')}${t('backToControl')}</button><span class="sp"></span><span class="m ${ui.save === 'notSaved' ? 'badt' : ''}">${ui.save === 'notSaved' ? t('notSaved') : t('autosave')}</span></header>
    <div class="sets"><nav aria-label="${t('settings')}"><h1>${t('settings')}</h1>${TABS.map(([k, ic]) => html`<button data-act="tab" data-v="${k}" aria-current="${k === ui.tab ? 'page' : 'false'}">${icon(ic)}<span>${t('s_' + k)}</span></button>`)}</nav>
      <main class="card panel" data-key="tab-${ui.tab}"><div class="inner"><h2>${t('s_' + ui.tab)}</h2><p class="m lead">${t('d_' + ui.tab)}</p>${TAB[ui.tab]()}</div></main></div>`;

  function vTimer() {
    const left = C.timeLeft(live);
    return html`<div class="tp" role="dialog" aria-label="${t('timer')}"><div class="bigt n" id="tb">${left == null ? '0:00' : (left < 0 ? '−' : '') + C.clock(Math.abs(left))}</div>
      <div class="chips">${[5, 10, 15, 20, 30, 45].map(n => html`<button class="b sm n" data-act="t-start" data-v="${n}">${t('minutes', { n })}</button>`)}</div>
      <div class="r"><input class="in n" id="tmin" type="number" min="1" max="600" placeholder="${t('customMin')}" aria-label="${t('customMin')}"><button class="b w" data-act="t-custom">${t('start')}</button></div>
      ${left != null && html`<div class="r four"><button class="b n" data-act="t-add" data-v="-1" aria-label="−1 ${t('customMin')}">−1</button><button class="b n" data-act="t-add" data-v="1" aria-label="+1 ${t('customMin')}">+1</button><button class="b" data-act="t-pause">${t(live.timerLeft != null ? 'play' : 'pause')}</button><button class="b" data-act="t-stop">${t('stop')}</button></div>`}
      <div class="r"><span>${t('showTimer')}</span><span class="sp"></span>${tog('timer-hall', live.timerVisible, t('showTimer'))}</div></div>`;
  }
  const vMenu = () => { const its = MENU[ui.pop.id].items(), pickOne = its.some(i => 'on' in i); return html`<div role="${pickOne ? 'listbox' : 'menu'}">${its.map((i, k) => html`<button role="${pickOne ? 'option' : 'menuitem'}" ${pickOne ? html`aria-selected="${i.on ? 'true' : 'false'}"` : ''} data-act="pick" data-k="${k}" ${i.off ? 'disabled' : ''}><span><span>${i.label}</span>${i.sub && html`<small>${i.sub}</small>`}</span>${i.on && icon('check')}</button>`)}</div>`; };

  let queued = false;
  function render() { if (queued) return; queued = true; queueMicrotask(() => { queued = false; paint(); }); }
  function paint() {
    if (ui.phase !== 'ready') {
      return draw(app, html`<div class="boot" data-key="boot" role="status" aria-live="polite">${ui.phase === 'loading' ? html`<i class="spin"></i><p>${t('loading')}</p>` : html`${icon('warn')}<h1>${t('startFail')}</h1><p class="m">${ui.bootError}</p><button class="b w" data-act="boot">${t('retry')}</button>`}</div>`);
    }
    if (!stages) {
      app._last = null;
      draw(app, html`<div id="control" data-key="control" data-keep></div><div id="settings" data-key="settings" data-keep hidden></div><div id="over" data-key="over" hidden><p></p></div>`);
      $('#control').innerHTML = '<header class="top"></header><div class="cols"><aside class="card list"></aside><main class="mid"><div class="stages"></div><div class="bar"></div><div class="tran"></div><section class="card pages"></section></main><aside class="right"></aside></div>';
      draw($('.stages'), vStages());
      stages = {
        live: new Stage($('#live'), { role: 'mirror', hallWidth: () => hallScreen()?.width, onDue: rev => setTimeout(due, alive() ? 1500 : 0, rev), onMeta: meta, onError: (i, p) => { if (!alive() && i) toast(t('errOpen', { name: i.name, page: p + 1 }), { bad: true }); } }),
        preview: new Stage($('#preview'), { role: 'preview', hallWidth: () => hallScreen()?.width, onMeta: meta }),
      };
    }
    const inSet = ui.view === 'settings';
    $('#control').hidden = inSet; $('#settings').hidden = !inSet;
    if (inSet) draw($('#settings'), vSettings());
    else {
      const rows = $('.rows'), was = new Map(rows ? [...rows.children].map(r => [r.dataset.key, r.offsetTop]) : []);
      draw($('#control > .top'), vTop()); draw($('.list'), vList()); draw($('.stages'), vStages()); draw($('.bar'), vBar()); draw($('.tran'), vMedia()); draw($('.pages'), vPages()); draw($('.right'), vSide());
      if (rows && rows.children.length < 150 && !matchMedia('(prefers-reduced-motion: reduce)').matches) for (const r of rows.children) { const d = was.get(r.dataset.key) - r.offsetTop; if (d && r.dataset.key !== 'drop') r.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' }); }
      loadThumbs($('#control'));
    }
    $('#over').hidden = !ui.over; $('#over p').textContent = t('dropNow');
    const pop = $('#pop'); pop.classList.toggle('on', !!ui.pop); draw(pop, ui.pop ? (ui.pop.kind === 'timer' ? vTimer() : vMenu()) : '');
    draw($('#toasts'), ui.toasts.map(x => html`<div class="toast ${x.bad ? 'bad' : ''}" data-key="${x.id}">${x.bad && icon('warn')}<span>${x.text}</span>${x.act && html`<button class="b sm" data-act="toast" data-a="${x.act}" data-v="${x.id}">${x.label}</button>`}<button class="mini" data-act="toast-x" data-v="${x.id}" aria-label="${t('dismiss')}">${icon('x')}</button></div>`));
    const lock = $('#lock');
    app.inert = ui.locked; pop.inert = ui.locked; lock.hidden = !ui.locked;
    draw(lock, ui.locked ? html`<form class="lockc">${icon('lock')}<h1>${t('locked')}</h1><p class="m">${t('lockedText')}</p><input class="in n" type="password" id="pin" maxlength="8" inputmode="numeric" autocomplete="off" aria-label="${t('code')}" placeholder="${t('code')}"><p class="err" role="alert"></p><button class="b w">${t('unlock')}</button></form>` : '');
  }
  function meta(i, d) { const x = byId(i.id); if (x && Math.abs((x.duration || 0) - d) > 0.5) { patchItem(i.id, { duration: d }); save(); render(); } }
  const seePage = () => queueMicrotask(() => { const g = $('#grid'), p = g?.querySelector('.pg.cur'); if (p) { const a = p.offsetTop, b = a + p.offsetHeight; if (a < g.scrollTop) g.scrollTop = a - 8; else if (b > g.scrollTop + g.clientHeight) g.scrollTop = b - g.clientHeight + 8; } });
  const seeRow = () => queueMicrotask(() => $('.row.cur')?.scrollIntoView({ block: 'nearest' }));
  const toPage = p => { const s = sel(); if (!s) return; ui.page = Math.max(0, Math.min(C.pageCount(s) - 1, p)); prep(); push(); render(); mirror(); seePage(); };
  function openTab(k) { ui.tab = k; ui.view = 'settings'; ui.capture = null; ui.test = false; closePop(); render(); if (k === 'sound') findOutputs(); }

  function startTimer(min) { if (!(min > 0)) return; live = { ...live, timerEnd: Date.now() + min * 60000, timerLeft: null }; changed(); }
  function lock() { if (!settings.lockPin) return openTab('safety'); closePop(); ui.locked = true; render(); queueMicrotask(() => $('#pin')?.focus()); }
  $('#lock').addEventListener('submit', e => {
    e.preventDefault(); const p = $('#pin');
    if (p.value === settings.lockPin) { ui.locked = false; render(); } else { $('#lock .err').textContent = t('codeWrong'); p.value = ''; p.focus(); }
  });

  // ---- actions ---------------------------------------------------------------------------------
  const act = {
    'auto-update': () => { setSet({ autoUpdate: !settings.autoUpdate }); updateStatus(); },
    'install-update': async () => { if (!update.ready || (live.itemId && ui.hallOpen)) return; await flush(); try { await call('updater_install'); } catch (e) { toast(say(e), { bad: true }); } },
    ...pick,
    menu: b => openPop(b, b.dataset.menu), timer: b => openPop(b, 'timer', 'timer'),
    pick: b => { const m = MENU[ui.pop.id], v = m.items()[b.dataset.k].v; closePop(true); m.set(v); },
    settings: () => openTab(ui.tab), control: () => { ui.view = 'control'; ui.capture = null; ui.test = false; render(); mirror(); }, tab: b => openTab(b.dataset.v),
    add: async () => { try { addPaths(await call('choose_files') || []); } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); } },
    undo: doUndo, unsearch: () => { ui.search = ''; const f = $('#find'); f.value = ''; render(); f.focus(); },
    choose: (b, e) => choose(b.closest('.row').dataset.id, e), tick: (b, e) => tick(b.closest('.row').dataset.id, e),
    copy: () => copyFiles(targets()), remove: () => removeFiles(targets()),
    'job-retry': b => { const j = ui.jobs.find(x => x.id === b.closest('.row').dataset.id); j.state = 'wait'; render(); runJobs(); },
    'job-drop': b => { ui.jobs = ui.jobs.filter(x => x.id !== b.closest('.row').dataset.id); render(); },
    fix: () => prepareAgain([ui.sel]), page: b => toPage(+b.dataset.p),
    'pv-play': () => { stages.preview.playing = !stages.preview.playing; mirror(); render(); },
    playpause: playPause, restart: () => { live = { ...live, paused: false }; seek(0); },
    'timer-hall': () => { live = { ...live, timerVisible: !live.timerVisible }; changed(); if (live.timerVisible && C.timeLeft(live) == null && !ui.pop) queueMicrotask(() => openPop($('[data-act=timer]'), 'timer', 'timer')); },
    't-start': b => startTimer(+b.dataset.v), 't-custom': () => startTimer(+$('#tmin').value),
    't-add': b => { const d = b.dataset.v * 60000; live = live.timerLeft != null ? { ...live, timerLeft: Math.max(0, live.timerLeft + d) } : { ...live, timerEnd: Math.max(Date.now(), live.timerEnd) + d }; changed(); },
    't-pause': () => { const left = Math.max(0, C.timeLeft(live)); live = live.timerLeft != null ? { ...live, timerEnd: Date.now() + live.timerLeft, timerLeft: null } : { ...live, timerLeft: left }; changed(); },
    't-stop': () => { live = { ...live, timerEnd: null, timerLeft: null }; changed(); },
    toast: b => { gone(b.dataset.v); act[b.dataset.a](b); }, 'toast-x': b => gone(b.dataset.v),
    'use-mon': b => MENU.monitor.set(+b.dataset.v), identify, reconnect: () => setSet({ reconnect: !settings.reconnect }), awake: () => setSet({ keepAwake: !settings.keepAwake }),
    bg: b => setSet({ background: b.dataset.v }), theme: b => setSet({ theme: b.dataset.v }), textsize: b => setSet({ textSize: +b.dataset.v }), lang: b => setSet({ language: b.dataset.v }),
    'choose-logo': chooseLogo, 'drop-logo': () => setSet({ logo: '' }),
    'apply-all': () => { setItems(items.map(i => ({ ...i, options: { ...settings.defaults } }))); toast(t('applied'), { act: 'undo', label: t('undo') }); },
    redo: async () => { await prepareAgain(items.filter(i => i.kind === 'document').map(i => i.id)); toast(t('redone')); },
    cache: async () => { try { await flush(); await call('clear_cache'); toast(t('cleared')); } catch (e) { toast(t('errAny', { e: say(e) }), { bad: true }); } },
    tone, capture: b => { ui.test = false; ui.capture = ui.capture === b.dataset.a ? null : b.dataset.a; render(); },
    unbind: b => setSet({ shortcuts: { ...settings.shortcuts, [b.dataset.a]: settings.shortcuts[b.dataset.a].filter(c => c !== b.dataset.v) } }),
    'reset-keys': () => setSet({ shortcuts: C.normSettings({}).shortcuts }), test: () => { ui.test = !ui.test; ui.tests = []; ui.capture = null; render(); },
    lock, uncode: () => setSet({ lockPin: '' }),
    code: async () => { const v = await ask({ title: t('codeTitle'), text: t('codeText'), ok: t('save'), input: { label: t('code'), max: 8, code: true, check: x => (/^\d{4,8}$/.test(x) ? '' : t('codeBad')) } }); if (v) setSet({ lockPin: v }); },
    import: importPlaylist, export: exportPlaylist,
    reset: async () => {
      if (!await ask({ title: t('resetTitle'), text: t('resetText'), ok: t('resetB'), danger: true })) return;
      setSet({ ...C.normSettings({}), language: settings.language, playlistName: settings.playlistName, hallOn: settings.hallOn }); toast(t('resetDone'));
      if (ui.hallOpen) openHall();
    },
    boot,
  };
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (ui.pop && !e.target.closest('#pop') && !(b?.dataset.act === 'menu' || b?.dataset.act === 'timer')) closePop();
    if (!b || b.localName === 'input' || b.disabled) return;
    act[b.dataset.act]?.(b, e);
    // A mouse click must not leave a button holding the keyboard, or the clicker would press it again.
    if (e.detail > 0 && !e.target.closest('#pop') && !dlg.open) queueMicrotask(() => document.activeElement?.localName === 'button' && !ui.pop && document.activeElement.blur());
  });
  document.addEventListener('input', e => {
    const b = e.target, v = b.value;
    switch (b.dataset?.act) {
      case 'search': ui.search = v; render(); break;
      case 'volume': live = { ...live, volume: +v }; b.style.setProperty('--v', v + '%'); changed(); break;
      case 'startvol': setSet({ startingVolume: +v }); break;
      case 'seek': b.style.setProperty('--v', v / b.max * 100 + '%'); seek(+v); break;
      case 'bgown': setSet({ background: v }); break;
    }
  });
  document.addEventListener('change', e => { if (e.target.dataset?.act === 'goto' && e.target.value) { toPage(+e.target.value - 1); } if (e.target.type === 'range') e.target.blur(); });

  // ---- keyboard and clicker ----------------------------------------------------------------------
  const PLAIN = /^(Shift|Control|Alt|Meta|OS)|^(Escape|Tab|CapsLock)$/;
  function special(code) { // key capture and the clicker test swallow every key
    if (ui.capture && code !== 'Escape') {
      if (PLAIN.test(code)) { if (code === 'Tab') toast(t('keyReserved')); return true; }
      const a = ui.capture, old = C.actionFor(settings.shortcuts, code);
      ui.capture = null; setSet({ shortcuts: C.bindKey(settings.shortcuts, a, code) });
      if (old && old !== a) toast(t('keyMoved', { key: C.keyName(code), old: t('k_' + old), now: t('k_' + a) }));
      return true;
    }
    if (ui.test && code !== 'Escape' && code !== 'Tab') { if (!/^(Shift|Control|Alt|Meta)/.test(code)) { ui.tests = [{ code, a: C.actionFor(settings.shortcuts, code) }, ...ui.tests].slice(0, 4); render(); } return true; }
    return false;
  }
  addEventListener('keydown', e => {
    const code = C.eventCode(e), el = e.target, typing = el.matches?.('input:not([type=range]):not([type=color])'), mod = e.ctrlKey || e.metaKey;
    if (ui.phase !== 'ready') return;
    if (code === 'F5' || code === 'F7' || (mod && ['KeyR', 'KeyP', 'KeyJ', 'KeyU', 'KeyS'].includes(code)) || (code === 'Backspace' && !typing)) e.preventDefault();
    if (!mod && !e.altKey && special(code)) { e.preventDefault(); return; }
    const a = !mod && !e.altKey ? C.actionFor(settings.shortcuts, code) : null, run = () => { e.preventDefault(); if (!e.repeat) pick[a](); };
    const paging = code === 'PageDown' || code === 'PageUp';
    if (ui.locked) { if ((a === 'next' || a === 'back') && (!typing || !/^(Digit|Numpad|Key|Enter|Backspace)/.test(code))) run(); return; }
    if (dlg.open) { if (a && paging) run(); return; }
    if (ui.pop) {
      if (code === 'Escape') { e.preventDefault(); return closePop(true); }
      if (code === 'Tab' && ui.pop.kind === 'menu') { e.preventDefault(); return closePop(true); }
      const bs = [...document.querySelectorAll('#pop [role=option]:not([disabled]),#pop [role=menuitem]:not([disabled])')], k = bs.indexOf(document.activeElement);
      const to = { ArrowDown: k + 1, ArrowUp: k - 1 + (k < 0 ? 1 : 0), Home: 0, End: bs.length - 1 }[code];
      if (to != null && bs.length) { e.preventDefault(); bs[(to + bs.length) % bs.length].focus(); return; }
      if (code === 'Enter' && el.id === 'tmin') { e.preventDefault(); return act['t-custom'](); }
      if (a && (paging || (!typing && !el.closest('#pop')))) run();
      return;
    }
    if (code === 'Escape') {
      if (ui.capture || ui.test) { ui.capture = null; ui.test = false; return render(); }
      if (drag) return endDrag(false);
      if (ui.view === 'settings') return act.control();
      if (ui.search) { ui.search = ''; if (el.id === 'find') el.value = ''; el.blur(); return render(); }
      ui.checked.clear(); el.blur?.(); return render();
    }
    if (typing) {
      if (code === 'Enter' && el.id === 'goto') { e.preventDefault(); toPage(+el.value - 1); el.blur(); return; }
      if (code === 'Enter' && el.id === 'find') { e.preventDefault(); const f = shown()[0]; el.blur(); if (f) choose(f.id); return; }
      if (a && paging) run();
      return;
    }
    const ctl = ui.view === 'control';
    if (mod) {
      const f = { KeyZ: doUndo, KeyO: act.add, KeyF: () => { $('#find')?.focus(); $('#find')?.select(); }, KeyD: act.copy, KeyA: () => { ui.checked = new Set(shown().map(i => i.id)); render(); }, Comma: act.settings }[code];
      if (f && (ctl || code === 'Comma')) { e.preventDefault(); if (!e.repeat || code === 'KeyZ') f(); }
      return;
    }
    if (e.altKey) { if (ctl && (code === 'ArrowUp' || code === 'ArrowDown')) { e.preventDefault(); moveFiles(targets(), code === 'ArrowUp' ? 'up' : 'down'); } return; }
    if (el.type === 'range' && /^(Arrow|Home|End)/.test(code)) return;
    const keyFocus = el.localName === 'button' && el.matches(':focus-visible');
    if (keyFocus && (code === 'Space' || code === 'Enter')) return;
    if (keyFocus && el.matches('.pg') && /^(Arrow|Home|End)/.test(code)) {
      e.preventDefault(); const g = $('#grid'), per = getComputedStyle(g).gridTemplateColumns.split(' ').length;
      toPage({ ArrowLeft: ui.page - 1, ArrowRight: ui.page + 1, ArrowUp: ui.page - per, ArrowDown: ui.page + per, Home: 0, End: 1e9 }[code]); queueMicrotask(() => $('.pg.cur')?.focus()); return;
    }
    if (keyFocus && el.getAttribute('role') === 'radio' && /^Arrow/.test(code)) { e.preventDefault(); const g = [...el.parentElement.querySelectorAll('[role=radio]')]; g[(g.indexOf(el) + (/Right|Down/.test(code) ? 1 : -1) + g.length) % g.length].focus(); return; }
    if (a) return run();
    if (ctl && (code === 'ArrowUp' || code === 'ArrowDown')) {
      e.preventDefault(); const l = shown(), k = l.findIndex(i => i.id === ui.sel), n = l[Math.max(0, Math.min(l.length - 1, k + (code === 'ArrowDown' ? 1 : -1)))];
      if (n) { if (e.shiftKey) { ui.anchor ??= ui.sel; choose(n.id, { shiftKey: true }); } else choose(n.id); if (keyFocus && el.matches('.main')) queueMicrotask(() => $('.row.cur .main')?.focus()); }
      return;
    }
    if (ctl && code === 'Delete') { e.preventDefault(); removeFiles(targets()); }
  });
  addEventListener('contextmenu', e => { if (!e.target.matches('input')) e.preventDefault(); });

  // ---- dragging rows (pointer based: the program's own file drop turns HTML dragging off) ---------
  let drag = null, press = null;
  document.addEventListener('pointerdown', e => {
    const r = e.target.closest('.row:not(.job)');
    if (e.button === 0 && r && !e.target.closest('.ck') && !ui.search && items.length > 1) press = { id: r.dataset.id, x: e.clientX, y: e.clientY };
  });
  document.addEventListener('pointermove', e => {
    if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) {
      const ids = ui.checked.has(press.id) ? targets() : [press.id], ghost = document.createElement('div');
      ghost.className = 'dragbox'; ghost.textContent = ids.length > 1 ? t('nSelected', { n: ids.length }) : byId(press.id).name;
      const line = document.createElement('div'); line.className = 'line';
      document.body.append(ghost, line); drag = { ids, ghost, line, to: null }; document.documentElement.classList.add('dragging');
      drag.roll = setInterval(() => { const b = $('.rows').getBoundingClientRect(); if (drag.y < b.top + 36) $('.rows').scrollTop -= 8; else if (drag.y > b.bottom - 36) $('.rows').scrollTop += 8; }, 16);
    }
    if (!drag) return;
    drag.y = e.clientY;
    drag.ghost.style.transform = `translate(${e.clientX + 12}px,${e.clientY + 8}px)`;
    const rows = [...document.querySelectorAll('.row:not(.job)')], box = $('.rows').getBoundingClientRect();
    let to = rows.findIndex(r => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (to < 0) to = rows.length;
    drag.to = e.clientX < box.right + 60 ? to : null;
    const edge = to < rows.length ? rows[to].getBoundingClientRect().top - 2 : rows.at(-1).getBoundingClientRect().bottom + 2;
    drag.line.hidden = drag.to == null;
    drag.line.style.cssText = `left:${box.left + 4}px;width:${box.width - 12}px;top:${Math.max(box.top, Math.min(box.bottom, edge)) - 1}px`;
  });
  function endDrag(drop) {
    press = null; if (!drag) return;
    const d = drag; drag = null; clearInterval(d.roll); d.ghost.remove(); d.line.remove(); document.documentElement.classList.remove('dragging');
    addEventListener('click', stopClick, { capture: true, once: true }); setTimeout(() => removeEventListener('click', stopClick, true), 0);
    if (drop && d.to != null) { const n = C.moveTo(items, d.ids, d.to); if (n.some((x, k) => x !== items[k])) setItems(n); }
  }
  const stopClick = e => { e.stopPropagation(); e.preventDefault(); };
  document.addEventListener('pointerup', () => endDrag(true));
  document.addEventListener('pointercancel', () => endDrag(false));

  // ---- start -----------------------------------------------------------------------------------
  // Paint loading before the first awaited native listener or window hook.
  look(); render();
  const on = (name, f) => T.event.listen(name, e => f(e.payload || {}));
  await Promise.all([
    on('hall-ready', () => { ui.beat = Date.now(); push(); }),
    on('hall-status', s => {
      const was = alive(); ui.beat = Date.now();
      if (!was) mirror();
      if (s.rev !== live.rev || s.t == null) return;
      stages?.live.follow(s); media(s);
    }),
    on('hall-due', p => due(p.rev)),
    on('hall-key', k => { if (ui.phase !== 'ready' || k.ctrl || special(k.code)) return; const a = C.actionFor(settings.shortcuts, k.code); if (a && (!ui.locked || a === 'next' || a === 'back')) pick[a](); }),
    on('hall-disconnected', hallGone), on('hall-reconnected', () => watchScreens()),
    on('operator-error', p => toast(typeof p === 'string' ? p : p.message || String(p), { bad: true })),
  ]).catch(e => console.error(e));
  let lastSave = 0;
  function media(s) {
    if (s.t == null || document.activeElement?.dataset?.act === 'seek') return;
    ui.media = { t: s.t, d: s.d }; live.position = s.t; // the hall already knows this; no need to send it back
    if (!s.paused && Date.now() - lastSave > 10000) { lastSave = Date.now(); if (!saveTimer) save(0); }
    render();
  }
  const win = (() => { try { return T.window.getCurrentWindow(); } catch { return null; } })();
  try {
    await win?.onDragDropEvent?.(e => {
      const p = e.payload; if (ui.phase !== 'ready' || ui.locked) return;
      if (p.type === 'enter' || p.type === 'over') { if (!ui.over && (p.type === 'over' || p.paths?.length)) { ui.over = true; render(); } }
      else { ui.over = false; render(); if (p.type === 'drop' && p.paths?.length) { ui.view = 'control'; addPaths(p.paths); } }
    });
    await win?.onCloseRequested?.(async e => {
      if (ui.phase !== 'ready') return;
      if (ui.locked) return e.preventDefault();
      if (live.itemId && ui.hallOpen && !await ask({ title: t('closeTitle'), text: t('closeText'), ok: t('close') })) return e.preventDefault();
      // A normal close ends the show. After a crash this never runs, so the page comes back.
      live = { ...live, itemId: null, page: 0, mode: 'black', frozen: false, pending: null, prep: null, timerEnd: null, timerLeft: null, timerVisible: false, ended: false };
      await Promise.race([flush(), new Promise(r => setTimeout(r, 1500))]);
    });
  } catch (e) { console.error(e); }

  async function boot() {
    ui.phase = 'loading'; render();
    try {
      const b = await call('bootstrap');
      settings = C.normSettings(b.settings); items = (b.items || []).map(i => C.normItem(i, settings.defaults)); live = C.normLive(b.live, items);
      monitors = b.monitors || []; deps = b.dependencies || {};
      if (!live.itemId) { live.volume = settings.startingVolume; live.mode = 'content'; }
      await findControl(); look();
      ui.sel = live.itemId || items[0]?.id || null; ui.page = live.page; prep();
      ui.phase = 'ready'; render(); await Promise.resolve(); mirror(); seePage(); seeRow();
      call('set_awake', { enabled: settings.keepAwake }).catch(() => {});
      findOutputs(); probe();
      if (hallScreen() && settings.hallOn !== false) openHall(); else push();
    } catch (e) { console.error(e); ui.phase = 'failed'; ui.bootError = say(e); render(); }
  }
  look(); await boot();
  const checkUpdate = () => { if (ui.phase === 'ready' && settings.autoUpdate && !(live.itemId && ui.hallOpen)) call('updater_check').catch(() => {}); };
  setTimeout(checkUpdate, 20000);
  setInterval(checkUpdate, 300000);
  setInterval(updateStatus, 5000);
  setInterval(watchScreens, 2500);
  let wasAlive = false;
  setInterval(() => {
    if (ui.phase !== 'ready') return;
    const a = $('#tm'), b = $('#tb'), left = C.timeLeft(live);
    if (left != null) { const s = timerText(); if (a && a.textContent !== s) a.textContent = s; if (b) b.textContent = (left < 0 ? '−' : '') + C.clock(Math.abs(left)); a?.closest('.b').classList.toggle('over', left <= 0 && live.timerLeft == null); }
    stages?.live.tick();
    if (alive() !== wasAlive) { wasAlive = alive(); mirror(); }
    if (!alive() && stages) { const s = stages.live.status(); if (s.t != null && (!s.paused || !ui.media)) media(s); }
  }, 250);
}

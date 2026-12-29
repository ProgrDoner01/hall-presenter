// The audience window: one Stage and nothing else. Problems go to the operator, never on this screen.
import { normItem, normLive, normSettings, eventCode } from './core.js';
import { Stage } from './stage.js';
import { setLanguage, t } from './i18n.js';

const { core, event } = window.__TAURI__;

export async function startHall() {
  document.documentElement.classList.add('hall');
  const root = document.createElement('div');
  document.body.append(root);
  const report = message => core.invoke('media_error', { message }).catch(() => {});
  const stage = new Stage(root, {
    role: 'hall',
    onDue: rev => event.emit('hall-due', { rev }),
    onError: (item, page, why) => report(why === 'sound' ? t('errDevice') : why === 'autoplay' ? t('errAutoplay', { name: item.name })
      : item ? t('errOpen', { name: item.name, page: page + 1 }) : t('errLogo')),
  });
  const apply = s => {
    const settings = normSettings(s.settings), items = (s.items || []).map(i => normItem(i, settings.defaults));
    setLanguage(settings.language);
    stage.update({ items, settings, live: normLive(s.live, items) });
  };
  let heard = false;
  await event.listen('hall-state', e => { heard = true; apply(e.payload); });
  addEventListener('keydown', e => {
    e.preventDefault();
    if (!e.repeat) event.emit('hall-key', { code: eventCode(e), ctrl: e.ctrlKey || e.metaKey || e.altKey });
  });
  for (const n of ['contextmenu', 'dragover', 'drop', 'selectstart']) addEventListener(n, e => e.preventDefault());
  addEventListener('wheel', e => e.preventDefault(), { passive: false });
  addEventListener('error', e => report(String(e.message)));
  addEventListener('unhandledrejection', e => report(String(e.reason?.message || e.reason)));
  setInterval(() => event.emit('hall-status', stage.status()), 1000);
  setInterval(() => stage.tick(), 250);
  event.emit('hall-ready', {});
  try { const b = await core.invoke('bootstrap'); if (!heard) apply(b); } catch (e) { report(String(e)); }
}

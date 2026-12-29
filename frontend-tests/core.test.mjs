import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../ui/core.js';
import { TEXT, LANGS, setLanguage, count, t } from '../ui/i18n.js';
import { readFileSync } from 'node:fs';

const mk = (id, kind, n = 1, end = 'hold', x = {}) => ({ id, name: id, path: '/' + id, kind, pages: Array.from({ length: n }, (_, i) => `${id}${i}`), options: { ...C.DEFAULT_OPTIONS, end }, ...x });
const at = (itemId, page = 0, x = {}) => ({ itemId, page, mode: 'content', ...x });
const L = [mk('a', 'document', 3), mk('p', 'image'), mk('bad', 'image', 1, 'hold', { error: 'x' }), mk('v', 'video', 1, 'black'), mk('n', 'document', 2, 'next'), mk('r', 'document', 2, 'repeat')];

test('next and back inside a document', () => {
  assert.deepEqual(C.step(L, at('a', 0), 1), { show: { itemId: 'a', page: 1 } });
  assert.deepEqual(C.step(L, at('a', 1), -1), { show: { itemId: 'a', page: 0 } });
  assert.equal(C.step(L, at('a', 0), -1), null);
});
test('every end mode', () => {
  assert.equal(C.step(L, at('a', 2), 1), null);
  assert.deepEqual(C.step(L, at('n', 1), 1, true), { show: { itemId: 'r', page: 0 } });
  assert.deepEqual(C.step(L, at('r', 1), 1), { show: { itemId: 'r', page: 0 } });
  assert.deepEqual(C.step(L, at('v'), 1, true), { black: true });
});
test('manual next leaves a picture and skips a broken file; auto hold stays', () => {
  assert.deepEqual(C.step(L, at('p'), 1), { show: { itemId: 'v', page: 0 } });
  assert.equal(C.step(L, at('p'), 1, true), null);
});
test('next after an automatic black goes on; back returns to the file', () => {
  const b = at('v', 0, { mode: 'black', ended: true });
  assert.deepEqual(C.step(L, b, 1), { show: { itemId: 'n', page: 0 } });
  assert.deepEqual(C.step(L, b, -1), { show: { itemId: 'v', page: 0 } });
});
test('nothing live: next starts the first good file', () => assert.deepEqual(C.step(L, at(null), 1), { show: { itemId: 'a', page: 0 } }));
test('group move, duplicate, range', () => {
  const ids = x => x.map(i => i.id).join('');
  const s = ['a', 'b', 'c', 'd', 'e'].map(i => mk(i, 'image'));
  assert.equal(ids(C.moveTo(s, ['b', 'd'], 5)), 'acebd');
  assert.equal(ids(C.moveTo(s, ['b', 'd'], 0)), 'bdace');
  assert.equal(ids(C.moveBy(s, ['b', 'c'], 'up')), 'bcade');
  assert.equal(ids(C.moveBy(s, ['b', 'c'], 'down')), 'adbce');
  assert.equal(ids(C.moveBy(s, ['e'], 'down')), 'abcde');
  assert.equal(ids(C.duplicate(s, ['b'], () => 'X')), 'abXcde');
  assert.deepEqual(C.rangeIds(s, 'd', 'b'), ['b', 'c', 'd']);
});
test('damaged saved data becomes safe values', () => {
  const s = C.normSettings({ theme: 'pink', textSize: 14, startingVolume: 0.7, shortcuts: { next: 'b', back: null }, quality: 5, background: 'red' });
  assert.equal(s.theme, 'dark'); assert.equal(s.textSize, 100); assert.equal(s.startingVolume, 70); assert.deepEqual(s.shortcuts.next, ['KeyB']); assert.equal(s.quality, 2560); assert.equal(s.background, '#000000');
  assert.equal(C.normLive({ itemId: 'gone', page: 9 }, L).itemId, null);
  assert.equal(C.normLive({ itemId: 'a', page: 9 }, L).page, 2);
  assert.equal(C.normLive({ volume: 1 }, L).volume, 1);
});
test('one key does one thing', () => {
  const k = C.bindKey(C.DEFAULT_SHORTCUTS, 'next', 'KeyB');
  assert.equal(C.actionFor(k, 'KeyB'), 'next'); assert.ok(!k.black.includes('KeyB'));
});
test('hall screen is never the control screen by default, and a missing chosen screen is not replaced', () => {
  const m = [{ index: 0, name: 'A' }, { index: 1, name: 'B' }, { index: 2, name: 'C' }];
  assert.equal(C.pickHall(m, { monitor: -1, monitorName: '' }, 0).index, 1);
  assert.equal(C.pickHall(m.slice(0, 2), { monitor: 2, monitorName: 'C' }, 0), null);
  assert.equal(C.pickHall([{ index: 0, name: 'A' }], { monitor: 0, monitorName: '' }, 0), null);
});
test('clock and timer', () => {
  assert.equal(C.clock(760000), '12:40'); assert.equal(C.clock(3600000), '1:00:00');
  assert.equal(C.timeLeft({ timerEnd: 5000, timerLeft: null }, 2000), 3000); assert.equal(C.timeLeft({ timerEnd: null, timerLeft: null }), null);
});
test('every text exists in three languages with the same placeholders, and every used key exists', () => {
  for (const [k, v] of Object.entries(TEXT)) {
    assert.equal(v.length, 3, k); assert.ok(v.every(Boolean), k);
    const ph = s => [...new Set(s.match(/\{\w+\}/g) || [])].sort().join();
    assert.ok(v.every(s => ph(s) === ph(v[0])), k);
  }
  for (const f of ['app.js', 'hall.js']) for (const m of readFileSync(new URL('../ui/' + f, import.meta.url), 'utf8').matchAll(/\b(?:t|count)\('(\w+)'[,)]/g)) assert.ok(TEXT[m[1]], m[1]);
  setLanguage('ru'); assert.equal(count('nSlides', 3), '3 слайда'); assert.equal(count('nSlides', 24), '24 слайда'); assert.equal(count('nSlides', 11), '11 слайдов');
  setLanguage('en'); assert.equal(count('nSlides', 1), '1 slide'); assert.equal(t('screenN', { n: 1, size: 'x' }), 'Screen 1, x');
  assert.equal(LANGS.length, 3);
});

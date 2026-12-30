import { open, launch, done, seed, o, OUT } from './e2e.mjs';
import assert from 'node:assert/strict';
const b = await launch(); let bad = 0;
const live = async x => { const s = await x.p.evaluate(() => 0).then(() => x.saved()); return s?.live; };
const hallSrc = x => x.H.evaluate(() => { const l = document.querySelector('.st-c').lastElementChild, m = l?.querySelector('img,video'); return m ? m.src.split('/').pop() : null; });
const tests = {
  async 'identify screen page renders its real numeric label'() {
    const x=await open(b);
    const id=await x.cx.newPage();
    await id.goto(new URL('identify.html?number=2',x.p.url()).href);
    assert.equal((await id.locator('body').innerText()).trim(),'2');
    await id.close();return x;
  },
  async 'repeated Show during hall startup shares one native creation'() {
    const s=seed();s.settings.hallOn=false;
    const x=await open(b,{state:s,hall:false});
    await x.p.evaluate(()=>{window.__M.slowHall=600;window.__M.calls.length=0;
      for(let n=0;n<8;n++)document.querySelector('[data-act=show]').click();});
    await x.p.waitForTimeout(1400);
    assert.equal(await x.p.evaluate(()=>window.__M.calls.filter(([n,a])=>n==='hall_window'&&a.open).length),1);
    return x;
  },
  async 'loading stays visible while native event subscriptions are delayed'() {
    let seen=false;
    const x=await open(b,{hall:false,listenDelay:1200,beforeReady:async p=>{
      await p.waitForSelector('.boot[role=status]');
      assert.ok((await p.textContent('.boot')).trim().length>5);
      assert.equal(await p.locator('#control').count(),0);
      await p.screenshot({path:OUT+'/startup-loading.png'});
      seen=true;
    }});
    assert.ok(seen);assert.equal(await x.p.locator('#control').count(),1);return x;
  },
  async 'layout survives repeated saves and redraws'() {
    const x = await open(b); for (let i = 0; i < 4; i++) { await x.p.click(`.pg[data-p="${i}"]`); await x.p.click('[data-act=show]'); await x.p.waitForTimeout(550); }
    const r = await x.p.evaluate(() => { const q = s => document.querySelector(s), box = s => { const c = q(s).getBoundingClientRect(); return [c.x, c.y, c.width, c.height].map(Math.round); }; return { cards: document.querySelectorAll('.right > .card').length, back: q('[data-act=back]').textContent.trim(), st: q('#live').className, live: box('#live'), pic: box('#live .st-p:last-child'), frame: box('.lv .frame'), bg: q('#live').style.getPropertyValue('--bg') }; });
    assert.equal(r.cards, 3); assert.equal(r.back, 'Back'); assert.match(r.st, /\bst\b/); assert.deepEqual(r.live, r.frame); assert.deepEqual(r.pic, r.frame); assert.equal(r.bg, '#000000'); return x;
  },
  async 'preview never changes hall; show does; next/back move hall'() {
    const x = await open(b); await x.p.click('.pg[data-p="1"]'); await x.p.waitForTimeout(500); assert.equal(await hallSrc(x), 's3.png');
    await x.p.click('[data-act=show]'); await x.p.waitForTimeout(700); assert.equal(await hallSrc(x), 's2.png');
    const t = await x.H.evaluate(() => document.querySelectorAll('.st-p').length); assert.equal(t, 1);
    await x.p.keyboard.press('PageDown'); await x.p.waitForTimeout(700); assert.equal(await hallSrc(x), 's3.png'); await x.H.keyboard.press('PageUp'); await x.p.waitForTimeout(700); assert.equal(await hallSrc(x), 's2.png');
    assert.equal((await live(x)).page, 1); return x;
  },
  async 'speed: prepared page in the hall under 100 ms'() {
    const s = seed(); s.items[0].options.transition = 'none'; const x = await open(b, { state: s }); const ms = [];
    for (let i = 0; i < 6; i++) { await x.p.waitForTimeout(500); const w = x.H.evaluate(() => new Promise(r => { const m = new MutationObserver(() => { m.disconnect(); r(performance.timeOrigin + performance.now()); }); m.observe(document.querySelector('.st-c'), { childList: true }); })); await x.p.waitForTimeout(80); const a = await x.p.evaluate(() => { document.querySelector('[data-act=next]').click(); return performance.timeOrigin + performance.now(); }); ms.push(Math.round(await w - a)); }
    console.log('   hall swap ms', ms.join(' ')); assert.ok(Math.max(...ms) < 100); return x;
  },
  async 'black, logo, freeze'() {
    const x = await open(b); const cls = s => x.H.evaluate(q => document.querySelector(q).classList.contains('on'), s);
    await x.p.keyboard.press('b'); await x.p.waitForTimeout(300); assert.ok(await cls('.st-k')); await x.p.keyboard.press('b'); await x.p.waitForTimeout(300); assert.ok(!await cls('.st-k'));
    await x.p.keyboard.press('l'); await x.p.click('.toast [data-act=toast]'); await x.p.waitForTimeout(200); await x.p.click('[data-act=logo]'); await x.p.waitForTimeout(300); assert.ok(await cls('.st-l')); await x.p.keyboard.press('l');
    await x.p.keyboard.press('f'); await x.p.keyboard.press('ArrowRight'); await x.p.keyboard.press('ArrowRight'); await x.p.waitForTimeout(700); assert.equal(await hallSrc(x), 's3.png'); await x.shot('frozen');
    await x.p.keyboard.press('f'); await x.p.waitForTimeout(700); assert.equal(await hallSrc(x), 's5.png'); return x;
  },
  async 'freeze captures an animated GIF frame'() {
    const s=seed(); s.items[0]={...s.items[1],id:'a',name:'Animation.gif',path:'animation.gif',pages:['animation.gif']};s.live={itemId:'a',page:0};
    const x=await open(b,{state:s});await x.p.keyboard.press('f');
    await x.H.waitForFunction(()=>document.querySelectorAll('.st-c canvas').length===1,{},{timeout:1000});
    assert.equal(await x.H.locator('.st-c canvas').count(),1);
    const a=await x.H.evaluate(()=>document.querySelector('.st-c canvas').toDataURL());
    await x.p.waitForTimeout(500);assert.equal(await x.H.evaluate(()=>document.querySelector('.st-c canvas').toDataURL()),a);
    await x.p.keyboard.press('f');await x.H.waitForFunction(()=>document.querySelectorAll('.st-c canvas').length===0,{},{timeout:1000});assert.equal(await x.H.locator('.st-c canvas').count(),0);return x;
  },
  async 'select, group drag, duplicate, remove, undo, search'() {
    const x = await open(b); const ids = () => x.p.$$eval('.row[data-id]', r => r.map(e => e.dataset.id[0]).join(''));
    await x.p.click('[data-id=b] .main'); await x.p.click('[data-id=c] .main', { modifiers: ['Control'] }); assert.equal(await x.p.locator('.row.chk').count(), 2);
    await x.p.click('[data-id=e] .main', { modifiers: ['Shift'] }); assert.equal(await x.p.locator('.row.chk').count(), 3); await x.p.keyboard.press('Escape');
    await x.p.click('[data-id=b] .ck'); await x.p.click('[data-id=c] .ck');
    const A = await x.p.locator('[data-id=c] .nm').boundingBox(), Z = await x.p.locator('[data-id=g]').boundingBox();
    await x.p.mouse.move(A.x + 5, A.y + 5); await x.p.mouse.down(); await x.p.mouse.move(A.x + 20, A.y + 60, { steps: 4 }); await x.p.mouse.move(Z.x + 80, Z.y + Z.height - 4, { steps: 6 }); await x.shot('drag'); await x.p.mouse.up();
    await x.p.waitForTimeout(250); assert.equal(await ids(), 'adefgbc'); await x.p.keyboard.press('Control+z'); await x.p.waitForTimeout(250); assert.equal(await ids(), 'abcdefg');
    await x.p.click('[data-act=copy]'); await x.p.waitForTimeout(100); assert.equal((await ids()).length, 9); await x.p.keyboard.press('Control+z');
    await x.p.keyboard.press('Delete'); await x.p.waitForTimeout(100); assert.equal(await ids(), 'adefg'); await x.p.click('.toast [data-act=toast]'); await x.p.waitForTimeout(250); assert.equal(await ids(), 'abcdefg');
    await x.p.fill('#find', 'pptx'); assert.equal(await ids(), 'ae'); await x.p.keyboard.press('Escape'); await x.p.waitForTimeout(50); assert.equal(await ids(), 'abcdefg');
    await x.p.keyboard.press('Escape'); await x.p.click('[data-id=a] .main'); await x.p.keyboard.press('Delete'); await x.p.waitForSelector('dialog[open]'); await x.p.waitForTimeout(200); await x.shot('confirm'); await x.p.click('[data-no]'); assert.equal((await ids()).length, 7);
    await x.p.keyboard.press('Delete'); await x.p.click('dialog [value=ok]'); await x.p.waitForTimeout(400); assert.ok(await x.H.evaluate(() => document.querySelector('.st-k').classList.contains('on'))); return x;
  },
  async 'after a mouse click, clicker keys drive the hall and not the clicked button'() {
    const x = await open(b); await x.p.click('[data-act=black]'); await x.p.click('[data-act=black]'); await x.p.keyboard.press('Space'); await x.p.waitForTimeout(100);
    const l = await live(x); assert.equal(l.mode, 'content'); assert.equal(l.page, 3); return x;
  },
  async 'menus: pick an option by keyboard, saved on the file'() {
    const x = await open(b); await x.p.focus('[data-menu=i_fit]'); await x.p.keyboard.press('Enter'); await x.p.waitForTimeout(150); await x.shot('menu'); await x.p.keyboard.press('ArrowDown'); await x.p.keyboard.press('Enter');
    assert.equal((await x.saved()).items[0].options.fit, 'cover'); assert.equal(await x.p.evaluate(() => document.activeElement.dataset.menu), 'i_fit'); return x;
  },
  async 'film plays, reports time, pauses, seeks, goes to next file once'() {
    const x = await open(b); await x.p.click('[data-id=c] .main'); await x.p.waitForTimeout(400); await x.p.click('[data-act=show]'); await x.p.waitForTimeout(1800);
    const v = () => x.H.evaluate(() => { const v = document.querySelector('video'); return v && { t: v.currentTime, p: v.paused, m: v.muted, vol: v.volume }; }); let s = await v(); assert.ok(s.t > 0.3 && !s.m, JSON.stringify(s)); await x.shot('film');
    await x.p.click('[data-act=playpause]'); await x.p.waitForTimeout(150); assert.ok((await v()).p); await x.p.click('[data-act=playpause]'); await x.p.waitForTimeout(150); assert.ok(!(await v()).p);
    await x.H.evaluate(() => { document.querySelector('video')._same = 1; }); await x.p.locator('[data-act=volume]').fill('30'); await x.p.click('[data-id=e] .main'); await x.p.waitForTimeout(100); s = await v(); assert.equal(s.vol, 0.3); assert.ok(await x.H.evaluate(() => document.querySelector('video')._same));
    await x.p.waitForTimeout(6500); assert.equal((await live(x)).itemId, 'd'); assert.equal((await live(x)).page, 0); return x;
  },
  async 'timed pages, then black at the end'() {
    const s = seed(); s.items[0].options = o({ advance: 5, end: 'black' }); s.live.page = 22; const x = await open(b, { state: s }); await x.p.waitForTimeout(5300); assert.equal((await live(x)).page, 23); await x.p.waitForTimeout(5300); assert.equal((await live(x)).mode, 'black'); return x;
  },
  async 'unplug and return to the same page'() {
    const x = await open(b); await x.p.evaluate(() => { window.__M.all = window.__M.mon; window.__M.mon = [window.__M.mon[0]]; }); await x.p.waitForTimeout(2800); await x.shot('unplugged'); assert.match(await x.p.textContent('.status'), /disconnected/);
    await x.p.evaluate(() => { window.__M.calls.length = 0; window.__M.mon = window.__M.all; }); await x.p.waitForTimeout(3200); assert.ok(await x.p.evaluate(() => window.__M.calls.some(c => c[0] === 'hall_window' && c[1].open && c[1].monitor === 1))); assert.equal((await live(x)).page, 2); assert.match(await x.p.textContent('.status'), /connected, 3840/); return x;
  },
  async 'broken page: hall keeps the picture and says nothing, operator is told'() {
    const s = seed(); s.items[0].pages[3] = 'gone.png'; const x = await open(b, { state: s }); await x.p.keyboard.press('PageDown'); await x.p.waitForTimeout(800); assert.equal(await hallSrc(x), 's3.png'); assert.equal((await x.H.evaluate(() => document.body.innerText)).trim(), ''); assert.match(await x.p.textContent('#toasts'), /Opening.pptx: page 4/); await x.shot('broken'); return x;
  },
  async 'add files: progress, failure with retry, unsupported type, window drop'() {
    const x = await open(b); await x.p.evaluate(() => { window.__M.slow = 700; window.__M.pick = ['C:/x/one.jpg', 'C:/x/bad.pdf', 'C:/x/notes.txt']; }); await x.p.click('[data-act=add]'); await x.p.waitForTimeout(300); await x.shot('adding'); await x.p.waitForTimeout(1500);
    assert.equal(await x.p.locator('.job.broken').count(), 2); assert.equal((await x.saved()).items.length, 8); await x.shot('addfail');
    await x.p.evaluate(() => window.__M.drop({ payload: { type: 'over' } })); await x.p.waitForTimeout(80); await x.shot('drop'); await x.p.evaluate(() => { window.__M.slow = 20; window.__M.drop({ payload: { type: 'drop', paths: ['C:/x/two.png'] } }); }); await x.p.waitForTimeout(300); assert.equal((await x.saved()).items.length, 9); return x;
  },
  async 'timer in the hall'() {
    const x = await open(b); await x.p.click('[data-act=timer]'); await x.p.click('[data-act=t-start][data-v="10"]'); await x.p.click('#pop [data-act=timer-hall]'); await x.p.waitForTimeout(500); assert.match(await x.H.textContent('.st-t.on'), /^(10:00|9:59)$/); await x.shot('timer'); await x.H.screenshot({ path: OUT + '/hall-timer.png' });
    await x.p.click('[data-act=t-pause]'); await x.p.waitForTimeout(100); assert.ok((await live(x)).timerLeft > 0); await x.p.click('[data-act=t-stop]'); assert.equal((await live(x)).timerLeft, null); return x;
  },
  async 'shortcuts: add key, move key, clicker test is silent'() {
    const x = await open(b); await x.p.click('[data-act=settings]'); await x.p.click('[data-v=keys]'); await x.p.click('[data-act=capture][data-a=next]'); await x.p.keyboard.press('b'); let s = await x.saved(); assert.ok(s.settings.shortcuts.next.includes('KeyB') && !s.settings.shortcuts.black.includes('KeyB')); assert.equal(s.live.page, 2);
    await x.p.click('[data-act=test]'); await x.p.keyboard.press('PageDown'); await x.H.keyboard.press('PageUp'); await x.p.waitForTimeout(100); assert.equal(await x.p.locator('.pad > div').count(), 2); await x.shot('keys'); assert.equal((await live(x)).page, 2);
    await x.p.click('[data-act=test]'); await x.p.keyboard.press('b'); assert.equal((await live(x)).page, 3); return x;
  },
  async 'lock: code needed, clicker still works, close blocked'() {
    const x = await open(b); await x.p.click('[data-act=settings]'); await x.p.click('[data-v=safety]'); await x.p.click('[data-act=code]'); await x.p.fill('dialog input', '12'); await x.p.click('dialog [value=ok]'); assert.ok(await x.p.isVisible('dialog')); await x.p.fill('dialog input', '1234'); await x.p.click('dialog [value=ok]'); await x.p.waitForTimeout(80); await x.shot('safety');
    await x.p.click('.panel [data-act=lock]'); await x.p.waitForTimeout(80); await x.shot('lock'); await x.p.keyboard.press('PageDown'); await x.p.keyboard.press('b'); let l = await live(x); assert.equal(l.page, 3); assert.equal(l.mode, 'content');
    assert.ok(await x.p.evaluate(async () => { let no = false; await window.__M.close({ preventDefault: () => { no = true; } }); return no; }));
    await x.p.fill('#pin', '9999'); await x.p.keyboard.press('Enter'); assert.ok(await x.p.isVisible('#lock')); await x.p.fill('#pin', '1234'); await x.p.keyboard.press('Enter'); await x.p.waitForTimeout(60); assert.ok(!await x.p.isVisible('#lock')); return x;
  },
  async 'every settings page in every language, light theme, large text: no overflow'() {
    const x = await open(b, { w: 1024, h: 768 }), over = [];
    const check = async n => { const r = await x.p.evaluate(() => { const out = []; for (const e of document.querySelectorAll('#app button,#app h2,#app .st1,#app .sc,#app .card,#app .top')) { const c = e.getBoundingClientRect(); if (!c.width) continue; const p = e.parentElement.getBoundingClientRect(); if (c.right > innerWidth + 1 || c.right > p.right + 2 || (e.matches('button.b,.seg button') && e.scrollWidth > e.clientWidth + 1)) out.push(e.className + ':' + e.textContent.slice(0, 24)); } return out; }); if (r.length) over.push(n + ' ' + r.join(' | ')); };
    await x.p.click('[data-id=b] .ck');
    for (const lang of ['en', 'uz', 'ru']) { await x.p.click('[data-act=settings]'); await x.p.click('nav [data-v=lang]'); await x.p.click(`[data-act=lang][data-v=${lang}]`);
      for (const k of ['screens', 'look', 'playback', 'docs', 'sound', 'keys', 'lang', 'safety']) { await x.p.click(`nav [data-v=${k}]`); await x.p.waitForTimeout(60); await check(lang + '/' + k); if (lang === 'ru') await x.shot('ru-' + k); } await x.p.click('[data-act=control]'); await x.p.waitForTimeout(100); await check(lang + '/control'); await x.shot('small-' + lang); }
    await x.p.setViewportSize({ width: 1366, height: 768 }); await x.p.click('[data-act=settings]'); await x.p.click('nav [data-v=look]'); await x.p.click('[data-v=light]'); await x.p.click('[data-v="115"]'); await x.p.waitForTimeout(150); await x.shot('look-light'); await x.p.click('[data-act=control]'); await x.p.waitForTimeout(200); await check('ru/1366/115'); await x.shot('light-1366');
    if (over.length) console.log('   ' + over.join('\n   ')); assert.equal(over.length, 0); return x;
  },
  async 'empty start, one screen, failed start'() {
    const x = await open(b, { state: { items: [], settings: {}, live: { mode: 'black' } }, mon: [{ index: 0, name: 'A', x: 0, y: 0, width: 1920, height: 1080, scale: 1 }], hall: false }); await x.shot('empty'); assert.match(await x.p.textContent('.status'), /No hall screen/); assert.ok(!await x.p.evaluate(() => window.__M.calls.some(c => c[0] === 'hall_window'))); return x;
  },
  async '200 pages: thumbnails load only when seen; quick paging keeps memory flat'() {
    const s = seed(); s.items[0].pages = Array.from({ length: 200 }, (_, i) => `s${i % 6 + 1}.png?${i}`); s.items[0].pageThumbnails = []; const x = await open(b, { state: s }); assert.ok(await x.p.locator('.pg canvas').count() < 60);
    for (let i = 0; i < 190; i++) { await x.p.keyboard.press('PageDown'); if (i % 10 === 0) await x.p.waitForTimeout(60); } await x.p.waitForTimeout(1200); assert.equal((await live(x)).page, 192); assert.equal(await x.H.evaluate(() => document.querySelectorAll('.st-p').length), 1); assert.ok(await x.H.evaluate(() => document.querySelectorAll('*').length) < 40); return x;
  },
};
const only = process.argv[2], jobs = Object.entries(tests).filter(([n]) => !only || n.includes(only));
const run = async j => { try { const x = await j[1](); assert.deepEqual(x.errs, []); await x.cx.close(); console.log('ok   ' + j[0]); } catch (e) { bad++; console.log('FAIL ' + j[0] + '\n   ' + String(e.message + e.stack).split('\n').filter(l => /Error|flow.mjs|Expected|actual|^\+|^-|^\d+ !==|!==|intercept|waiting|resolved/i.test(l)).slice(0, 14).join('\n   ')); } };
// Measure the unchanged strict latency limit without three unrelated simulated
// app instances competing for the runner's CPU. Functional scenarios stay parallel.
const speed = jobs.findIndex(([name]) => name.startsWith('speed:'));
if (speed >= 0) await run(jobs.splice(speed, 1)[0]);
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift());) await run(j); }));
await done(b); process.exit(bad ? 1 : 0);

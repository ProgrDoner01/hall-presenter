import { open, launch, done, OUT } from './e2e.mjs';
const b = await launch(), all = [];
await Promise.all([[1600,1000],[1366,768],[1024,768]].map(async ([w,h]) => {
  const x = await open(b, { w, h }); all.push(x.errs);
  await x.p.click('.pg[data-p="3"]'); await x.p.click('[data-id=b] .ck'); await x.p.click('[data-id=c] .ck'); await x.p.waitForTimeout(400);
  await x.shot('control-'+w); if (w===1600) await x.H.screenshot({ path: OUT + '/hall.png' });
  await x.p.click('[data-act=settings]'); await x.p.waitForTimeout(200); await x.shot('settings-'+w);
}));
console.log(JSON.stringify(all)); await done(b);

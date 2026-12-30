// Installed native Windows/WebView2 regression. No fake Tauri or synthetic monitor.
// A one-monitor runner uses the explicit diagnostic CLI flag only to bypass the
// normal control-screen safety check; it still invokes the real hall command.
import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const [exe, prepared, out] = process.argv.slice(2);
if (!exe || !prepared || !out) throw Error('Usage: node windows-hall-regression.mjs EXE PREPARED_JSON OUTPUT');
fs.mkdirSync(out,{recursive:true});
const sessionDir=path.join(process.env.APPDATA,'org.hallpresenter.desktop');
fs.mkdirSync(sessionDir,{recursive:true});
const sessionPath=path.join(sessionDir,'session.json');
const backup=fs.existsSync(sessionPath)?fs.readFileSync(sessionPath):null;
const input=JSON.parse(fs.readFileSync(prepared,'utf8').replace(/^\uFEFF/,''));
const items=Array.isArray(input)?input:[input];
assert.ok(items[0].pages.length>=2);
items[0].options={fit:'contain',transition:'none',advance:0,end:'hold'};
const seed={items,settings:{hallOn:true,keepAwake:false,playlistName:'Windows hall regression'},live:{itemId:items[0].id,page:0,mode:'content',volume:0}};
const proof={platform:'Windows native WebView2; installed setup executable',checks:[],screenshots:[]};
let app,browser;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const deadline=setTimeout(()=>{ app?.kill(); console.error('Native hall regression timed out'); process.exit(1); },180000);
const check=(name,detail={})=>{proof.checks.push({name,...detail});console.log('PASS',name,detail)};
async function start(){
  fs.writeFileSync(sessionPath,JSON.stringify(seed));
  app=spawn(exe,['--diagnostic-allow-control-screen'],{env:{...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`${process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS||''} --remote-debugging-port=9223`,
    WEBVIEW2_USER_DATA_FOLDER:path.join(out,'webview-profile')
  },stdio:'ignore'});
  app.on('error',e=>{throw e});
  let endpoint;
  for(let i=0;i<200;i++){
    try{const r=await fetch('http://127.0.0.1:9223/json/version');endpoint=(await r.json()).webSocketDebuggerUrl;if(endpoint)break}catch{}
    await sleep(100);
  }
  assert.ok(endpoint,'WebView2 debugging endpoint did not start');
  browser=await chromium.connectOverCDP(endpoint);
  let main;
  for(let i=0;i<200;i++){
    main=browser.contexts().flatMap(c=>c.pages()).find(p=>!p.url().includes('hall=1')&&!p.url().startsWith('devtools:'));
    if(main)break;await sleep(100);
  }
  assert.ok(main,'Native operator target missing');
  main.setDefaultTimeout(15000);
  await main.waitForSelector('[data-act=add]');
  return main;
}
const invoke=(p,name,args={})=>p.evaluate(({name,args})=>Promise.race([
  window.__TAURI__.core.invoke(name,args),
  new Promise((_,no)=>setTimeout(()=>no(Error(`${name} did not answer within 10 s`)),10000))
]),{name,args});
async function stop(){
  if(app){app.kill();await Promise.race([new Promise(r=>app.once('exit',r)),sleep(5000)]);app=null}
  if(browser){await browser.close().catch(()=>{});browser=null}
  await sleep(500);
}
async function hallTarget(){
  for(let i=0;i<150;i++){
    const h=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('hall=1'));
    if(h){h.setDefaultTimeout(10000);await h.waitForSelector('.st-c');return h}
    await sleep(100);
  }throw Error('Native hall WebView target never appeared');
}
async function picture(h,n){
  await h.waitForFunction(src=>{
    const i=document.querySelector('.st-c img');return i&&i.naturalWidth>0&&decodeURIComponent(i.currentSrc||i.src).endsWith(src);
  },items[0].pages[n]);
  assert.equal((await h.locator('body').innerText()).trim(),'');
}
async function responsive(p){
  const s=await invoke(p,'load_session');
  assert.ok(Array.isArray(s.items));return s;
}
try{
  let p=await start();
  const monitors=await invoke(p,'get_monitors');
  proof.monitors=monitors;
  proof.physicalSecondDisplay=monitors.length>=2;
  proof.topology=monitors.length>=2?'Windows extended displays':'Single physical runner display; overlapping native hall and control windows in explicit diagnostic mode. NOT two-screen hardware proof.';
  const target=monitors.find(m=>m.index!==0)||monitors[0];
  const clock=Date.now();
  await invoke(p,'hall_window',{monitor:target.index,open:true});
  await responsive(p);
  check('hall_window returns and Rust IPC remains responsive',{milliseconds:Date.now()-clock});
  let h=await hallTarget();await picture(h,0);
  await p.locator('[data-act=next]').click();await picture(h,1);
  await p.locator('[data-act=back]').click();await picture(h,0);
  await p.locator('.pg[data-p="1"]').click();await picture(h,0);
  await p.locator('[data-act=show]').click();await picture(h,1);
  check('Next, Back, preview isolation and Show change the actual native hall pixels');
  await p.locator('[data-act=black]').click();
  await h.waitForSelector('.st-k.on');
  execFileSync('pwsh.exe',['-NoProfile','-File',path.join(import.meta.dirname,'windows-hall-desktop.ps1'),'-AppPid',String(app.pid),'-OutputDir',out],{stdio:'inherit'});
  check('Native hall remains edge-to-edge black after operator/taskbar focus; topmost style verified (see desktop proof for available shell checks)');
  await p.locator('[data-act=black]').click();
  await h.waitForSelector('.st-k:not(.on)');await picture(h,1);
  check('Black toggles in actual native hall');
  await invoke(p,'identify_screens');await responsive(p);
  const ids=browser.contexts().flatMap(c=>c.pages()).filter(p=>p.url().startsWith('data:text/html'));
  assert.equal(ids.length,monitors.length,'Actual identify WebViews must exist for every detected screen');
  for(let k=0;k<ids.length;k++){await ids[k].waitForFunction(()=>/^\d+$/.test(document.body.innerText.trim()));await ids[k].screenshot({path:path.join(out,`windows-identify-${k}.png`)});}
  check('Find my screens draws numbered native windows and Rust IPC remains responsive');
  await p.screenshot({path:path.join(out,'windows-control-with-hall.png')});
  await h.screenshot({path:path.join(out,'windows-hall-page.png')});
  proof.screenshots=['windows-control-with-hall.png','windows-hall-page.png'];
  const closed=h.waitForEvent('close');
  await invoke(p,'hall_window',{monitor:target.index,open:false});
  await closed;await responsive(p);
  await invoke(p,'hall_window',{monitor:target.index,open:true});
  h=await hallTarget();await picture(h,1);await responsive(p);
  check('Close and reopen native hall without deadlock');
  await sleep(600);
  const saved=await responsive(p);
  saved.settings.hallOn=true;saved.settings.monitor=target.index;saved.settings.monitorName=target.name;
  await invoke(p,'save_session',{session:saved});
  Object.assign(seed,saved);
  await stop();p=await start();await responsive(p);
  if(monitors.length>=2){h=await hallTarget();await picture(h,1);check('Restart automatically reopens saved hall on second display')}
  else{
    check('Restart with hallOn saved remains responsive with no eligible second display');
    await invoke(p,'hall_window',{monitor:target.index,open:true});
    h=await hallTarget();await picture(h,1);await responsive(p);
    check('Restart can create native hall again through the same command');
    proof.unverified=['Automatic hall restore with an actual second Windows display'];
  }
  proof.result='passed';
}catch(e){proof.result='failed';proof.error=String(e.stack||e);throw e}
finally{
  clearTimeout(deadline);
  fs.writeFileSync(path.join(out,'windows-hall-regression.json'),JSON.stringify(proof,null,2));
  await stop();
  if(backup)fs.writeFileSync(sessionPath,backup);else fs.rmSync(sessionPath,{force:true});
}

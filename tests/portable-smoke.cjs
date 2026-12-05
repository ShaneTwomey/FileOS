/* Windows portable acceptance test. Run in a scratch directory with playwright-core
 * installed or on NODE_PATH. Arguments: absolute FileOS.exe and an optional scratch parent.
 * Uses an isolated profile, loopback-only CDP, one generated local folder and a PNG.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), net = require('node:net');
const {spawn,execFile} = require('node:child_process'), {promisify} = require('node:util');
const {randomUUID} = require('node:crypto'), zlib = require('node:zlib');
const {chromium} = require('playwright-core');
const run = promisify(execFile), delay = n => new Promise(r=>setTimeout(r,n));
const exe = path.resolve(process.argv[2]), root = fs.mkdtempSync(path.join(path.resolve(process.argv[3]||process.cwd()),'fileos-portable-'));
const fixture = path.join(root,'Generated sample'), profile = path.join(root,'test profile');
const png = path.join(fixture,'FileOS-proof-'+randomUUID()+'.png');
const ps = path.join(__dirname,'portable-windows.ps1'), preliminary = process.argv.includes('--preliminary');
const native = async (...args) => (await run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',ps,...args],{windowsHide:true,timeout:25000})).stdout.trim();
const checks=[];const passed = text=>{checks.push(text);console.log('PASS '+text);};
let wrapper, page, browser, childPid, viewerBaseline = [],shellDispatched=false,closedPhoto=false;
const pageErrors = [];
function imageFile() {
  const width=140,height=100,scan=Buffer.alloc((width*3+1)*height),header=Buffer.alloc(13);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=y*(width*3+1)+1+x*3;scan[i]=70+x;scan[i+1]=60+y;scan[i+2]=160;}
  header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  function chunk(type,bytes){const name=Buffer.from(type),out=Buffer.alloc(12+bytes.length);out.writeUInt32BE(bytes.length);name.copy(out,4);bytes.copy(out,8);let crc=0xffffffff;
    for(const b of Buffer.concat([name,bytes])){crc^=b;for(let j=0;j<8;j++)crc=crc&1?0xedb88320^(crc>>>1):crc>>>1;}
    out.writeUInt32BE((crc^0xffffffff)>>>0,bytes.length+8);return out;}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}
async function port() {const server=net.createServer();await new Promise((r,j)=>server.listen(0,'127.0.0.1',r).once('error',j));const value=server.address().port;await new Promise(r=>server.close(r));return value;}
async function until(fn,reason,timeout=45000) {
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e;}await delay(150);}
  throw Error(reason+(last?' ('+last.message+')':''));
}
async function shut() {
  if(page&&!page.isClosed())await page.close().catch(()=>{});
  await browser?.close().catch(()=>{});
  if(wrapper)await until(()=>wrapper.exitCode!==null||wrapper.signalCode,'Portable launcher failed to close normally',20000);
}
async function main(){
  assert(fs.statSync(exe).isFile());fs.mkdirSync(fixture);fs.writeFileSync(png,imageFile());
  const debugPort=await port(),origin='http://127.0.0.1:'+debugPort,env={...process.env,FILEOS_PROFILE:profile};
  delete env.ELECTRON_RUN_AS_NODE;
  wrapper=spawn(exe,['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debugPort],{env,windowsHide:true,stdio:'ignore'});
  wrapper.on('error',e=>console.error('Launcher: '+e.message));
  await until(async()=>{if(wrapper.exitCode!==null)throw Error('Launcher exited '+wrapper.exitCode);return(await fetch(origin+'/json/version',{signal:AbortSignal.timeout(700)})).ok;},'Portable Chrome endpoint did not start');
  const listen=(await run('netstat.exe',['-ano','-p','TCP'],{windowsHide:true})).stdout.split(/\r?\n/).map(s=>s.trim().split(/\s+/)).filter(r=>r[1]?.endsWith(':'+debugPort)&&r[2]==='0.0.0.0:0');
  assert.equal(listen.length,1);assert.equal(listen[0][1],'127.0.0.1:'+debugPort);childPid=Number(listen[0].at(-1));passed('Test-only debugging bound to loopback');
  browser=await chromium.connectOverCDP(origin);page=await until(()=>browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('renderer/index.html')),'FileOS page missing');
  page.on('pageerror',e=>pageErrors.push(e.message));await page.getByRole('heading',{name:'Workspace overview',exact:true}).waitFor();
  const device=await page.evaluate(()=>window.fileOS.device());assert.equal(path.resolve(device.profile),path.resolve(profile));assert.match(page.url(),/app\.asar\/renderer\/index\.html/);passed('Portable executable opened the packaged dashboard in the isolated profile');
  const info=JSON.parse(await native('-Operation','inventory','-RootProcess',String(wrapper.pid)));
  const child=info.processes.find(p=>p.ProcessId===childPid&&p.Name.toLowerCase()==='fileos.exe'),worker=info.processes.find(p=>p.ParentProcessId===childPid&&p.Name.toLowerCase()==='python.exe');
  assert(child&&child.ProcessId!==wrapper.pid);assert(worker);assert.match(child.ExecutablePath,/FileOS\.exe$/i);assert.match(worker.ExecutablePath,/resources\\runtime\\python\.exe$/i);passed('Portable launcher spawned the extracted native FileOS process and bundled Python service');
  const state=await page.evaluate(async()=>({roots:await fileOS.api('roots'),drives:await fileOS.api('drives'),status:await fileOS.api('status')}));
  assert.deepEqual(state.roots,[]);assert.equal(state.status.state,'idle');assert.deepEqual(state.drives.map(d=>d.path).sort(),info.drives.sort());assert(state.drives.length>0);
  console.log('Windows fixed/removable drives: '+info.drives.join(', '));passed('Drive inventory matches Windows; first-use index is empty and idle');
  await page.locator('[data-page="graph"]').first().click();await page.locator('.vf-canvas').waitFor();
  if(!preliminary){
    await page.waitForFunction(n=>document.querySelector('.vf-foot')?.innerText.includes(n+' available drive'),state.drives.length);
    await page.getByRole('button',{name:'Node list',exact:true}).click();assert.equal(await page.locator('.vf-node-row').count(),state.drives.length);
    for(const d of state.drives)assert.equal(await page.locator('.vf-node-row').getByRole('button',{name:d.path,exact:true}).count(),1);
    assert.equal(await page.locator('.vf-node-row').getByText('Unindexed drive',{exact:true}).count(),state.drives.length);
    await page.getByRole('button',{name:'Close',exact:true}).click();assert.deepEqual(await page.evaluate(()=>fileOS.api('roots')),[]);assert.equal((await page.evaluate(()=>fileOS.api('status'))).state,'idle');
    await page.screenshot({path:path.join(root,'first-use-graph.png')});passed('Global graph renders every actual drive as unindexed with no scan request');
  }
  const selection=page.evaluate(()=>fileOS.pick());
  await native('-Operation','pick-folder','-RootProcess',String(childPid),'-FixturePath',fixture);
  assert.equal((await selection).path,fixture);
  await until(async()=>(await page.evaluate(()=>fileOS.api('status'))).state==='complete','Generated folder scan did not complete',20000);
  const detail=await page.evaluate(p=>fileOS.api('detail',{path:p}),png);
  assert.equal(detail.size,fs.statSync(png).size);assert.equal(detail.kind,'file');passed('Native folder chooser indexed only the generated test image');
  viewerBaseline=JSON.parse(await native('-Operation','photo-windows'));
  await page.evaluate(p=>fileOS.open(p),png);shellDispatched=true;passed('Windows accepted the real default-application open request for the generated PNG');
  const deadline=Date.now()+8500;let matchedHandle;
  do {
    const result=JSON.parse(await native('-Operation','close-photo','-FixturePath',png,'-ExistingWindows',JSON.stringify(viewerBaseline)));
    closedPhoto=result.identifiedAndClosed;matchedHandle=result.matchedHandle;if(!closedPhoto)await delay(250);
  } while(!closedPhoto&&Date.now()<deadline);
  if(closedPhoto){await until(async()=>!JSON.parse(await native('-Operation','photo-windows')).includes(matchedHandle),'Generated-image window remained open',12000);
    passed('Identified the new Photos window by the unique PNG name and verified that only the targeted window was closed');}
  else console.log('NOTE Shell dispatch verified; no newly created Photos window with the unique filename could be identified. Existing windows were left alone.');
  assert.deepEqual(pageErrors,[]);passed('No uncaught renderer errors');
  await shut();passed('Portable launcher exited after closing the isolated window');
  const remains=JSON.parse(await native('-Operation','inventory','-RootProcess',String(wrapper.pid),'-KnownProcessIds',JSON.stringify([wrapper.pid,childPid,worker.ProcessId])));
  assert.deepEqual(remains.survivors,[]);
  passed('Test launcher, extracted application and backend processes exited');
  console.log('Evidence: '+root);fs.writeFileSync(path.join(root,'results.json'),JSON.stringify({exe,drives:info.drives,checks,shellDispatched,closedPhoto},null,2));
}
main().catch(async e=>{console.error(e);process.exitCode=1;try{await shut();}catch(close){console.error(close.message);}});

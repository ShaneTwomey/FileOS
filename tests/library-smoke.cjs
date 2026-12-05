/* UI integration test with a real temporary SQLite service and headless Chromium.
   From source, set FILEOS_PLAYWRIGHT to the installed playwright-core module,
   FILEOS_TEST_WORK to a local scratch directory, and FILEOS_BROWSER to Chrome. */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawn,execFileSync} = require('node:child_process');
const {createInterface} = require('node:readline');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {chromium} = require(process.env.FILEOS_PLAYWRIGHT || 'playwright-core');
const source = path.resolve(__dirname,'..');

(async()=>{
  const work = await fsp.mkdtemp(path.join(process.env.FILEOS_TEST_WORK || process.cwd(),'fileos-library-'));
  const folder = path.join(work,'Synthetic');
  await fsp.mkdir(folder);
  await fsp.mkdir(path.join(folder,'Nested'));
  await fsp.mkdir(path.join(folder,'Windows'));
  await fsp.mkdir(path.join(folder,'Known empty'));
  const skip = path.join(folder,'Skipped folder');
  const skippedFile = path.join(folder,'Skipped.txt');
  const denied = path.join(folder,'Locked.txt');
  const offline = path.join(folder,'Offline.txt');
  const linked = path.join(folder,'Linked folder');
  await fsp.mkdir(skip);
  await fsp.writeFile(skippedFile,'fixture');
  await fsp.writeFile(denied,'locked fixture');
  await fsp.writeFile(offline,'offline fixture');
  await fsp.symlink(path.join(folder,'Nested'), linked, 'junction');
  await fsp.writeFile(path.join(folder,'Windows','indexed.txt'),'readable');
  await Promise.all([['One.txt','same'],['Two.txt','same'],['Report.md','report'],['Nested/deep.txt','deep']]
    .map(([name,data])=>fsp.writeFile(path.join(folder,name),data)));
  const worker = spawn(path.join(source,'runtime','python.exe'),['-B','-u',path.join(source,'backend','service.py'),
    '--db',path.join(work,'state','db.sqlite')],{windowsHide:true});
  let seq=0,browser;
  const pending=new Map();
  let workerError;
  let stderr='';
  worker.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-3000)});
  worker.on('exit',code=>{
    workerError=Error('FileOS backend exited ('+code+'). '+stderr);
    for(const job of pending.values()) job.reject(workerError);
    pending.clear();
  });
  const lines=createInterface({input:worker.stdout});
  lines.on('line',line=>{const r=JSON.parse(line),job=pending.get(r.id);if(!job)return;
    pending.delete(r.id);r.error?job.reject(Error(r.error)):job.resolve(r.result);});
  const rpc=(method,args={})=>new Promise((resolve,reject)=>{
    if(workerError){reject(workerError);return;}
    const id=++seq;pending.set(id,{resolve,reject});worker.stdin.write(JSON.stringify({id,method,args})+'\n');
  });
  try{
    execFileSync('icacls',[denied,'/deny','*S-1-1-0:(RD)'],{windowsHide:true});
    execFileSync('attrib',['+O',offline],{windowsHide:true});
    await rpc('exclusions',{values:[skip,skippedFile]});
    await rpc('start',{path:folder});
    for(let i=0;i<200;i++){const st=await rpc('status');if(st.state==='complete')break;
      if(st.state==='error')throw Error(st.message);await new Promise(r=>setTimeout(r,20));}
    await rpc('overlay',{path:path.join(folder,'One.txt'),bookmarked:true,tags:['Reference']});
    const fixture=path.join(work,'fixture.html');
    const moduleUrl=pathToFileURL(path.join(source,'renderer','library.js')).href;
    const inspectorUrl=pathToFileURL(path.join(source,'renderer','inspector.js')).href;
    const html='<!doctype html><meta charset="utf-8"><main></main><aside></aside><script type="module">import {mountLibrary} from "'+moduleUrl+
      '";import {showEntry} from "'+inspectorUrl+'";window.inspect=path=>showEntry(document.querySelector("aside"),path,{api:rpc,current:()=>true});'+
      'let cleanup;window.last="";window.mount=async(page,folder=null)=>{cleanup?.();cleanup=await mountLibrary(document.querySelector("main"),'+
      '{page,folder,state:{},roots:await rpc("roots"),api:rpc,selected:null,select:p=>window.last="select "+p,open:p=>window.last="open "+p,'+
      'navigate:p=>window.last="navigate "+p,view:p=>window.last="view "+p,toast:p=>window.last="toast "+p,index:()=>{}})};</script>';
    await fsp.writeFile(fixture,html);
    browser=await chromium.launch({headless:true,executablePath:process.env.FILEOS_BROWSER ||
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',args:['--allow-file-access-from-files','--disable-background-networking']});
    const p=await browser.newPage();
    const crashes=[];
    p.on('pageerror',e=>crashes.push(e.message));
    await p.exposeFunction('rpc',rpc);
    await p.goto(pathToFileURL(fixture).href);
    await p.waitForFunction(()=>typeof window.mount==='function');
    const show=(name,folder)=>p.evaluate(([n,f])=>window.mount(n,f),[name,folder]);
    await show('explorer',folder);
    await p.waitForSelector('tr[data-file-entry]');
    assert.equal(await p.locator('tr[data-file-entry]').count(),10);
    const excludedRow=p.getByRole('row').filter({hasText:'Skipped folder'});
    assert.match(await excludedRow.innerText(),/Excluded/);
    assert.equal(await excludedRow.getByRole('cell').nth(2).innerText(),'Unknown');
    for (const [name,label] of [['Skipped.txt','Excluded'],['Locked.txt','Unreadable'],['Offline.txt','Offline'],['Linked folder','Metadata-only link']]) {
      const row=p.getByRole('row').filter({hasText:name});
      assert.match(await row.getByRole('cell').nth(1).innerText(),new RegExp(label));
      assert.equal(await row.getByRole('cell').nth(2).innerText(),'Unknown');
      await p.evaluate(path=>window.inspect(path),path.join(folder,name));
      assert.equal(await p.locator('aside [data-ia=open],aside [data-ia=containing],aside [data-ia=preview]').count(),0);
    }
    assert.equal(await p.getByRole('row').filter({hasText:'Windows'}).count(),0);
    await p.getByRole('row').filter({hasText:'Offline.txt'}).dblclick();
    assert.equal(await p.evaluate(()=>window.last),'select '+offline);
    await p.evaluate(path=>window.inspect(path),path.join(folder,'One.txt'));
    assert.equal(await p.locator('aside [data-ia=open],aside [data-ia=preview]').count(),2);
    const emptyRow=p.getByRole('row').filter({hasText:'Known empty'});
    assert.equal(await emptyRow.getByRole('cell').nth(2).innerText(),'0 B');
    await p.locator('tr').filter({hasText:'One.txt'}).click();
    assert.equal(await p.evaluate(()=>window.last),'select '+path.join(folder,'One.txt'));
    await p.locator('tr').filter({hasText:'Nested'}).dblclick();
    assert.equal(await p.evaluate(()=>window.last),'navigate '+path.join(folder,'Nested'));
    await p.getByRole('button',{name:'Grid view',exact:true}).click();
    await p.waitForSelector('.tile');
    assert.equal(await p.locator('.tile').count(),10);
    const excludedTile=p.locator('.tile').filter({hasText:'Skipped folder'});
    assert.match(await excludedTile.innerText(),/Excluded/);
    assert.match(await excludedTile.innerText(),/Unknown/);
    await p.getByRole('button',{name:'Filters',exact:true}).click();
    await p.getByLabel('Extensions',{exact:true}).fill('md');
    await p.getByRole('button',{name:'Apply filters'}).click();
    await p.waitForFunction(()=>document.querySelectorAll('.tile').length===1);
    assert.match(await p.locator('.tile').innerText(),/Report.md/);
    await show('explorer',linked);
    await p.getByRole('heading',{name:'Metadata-only link'}).waitFor();
    assert.equal(await p.locator('[data-file-entry]').count(),0);
    await show('explorer',skip);
    await p.getByRole('heading',{name:'Excluded folder'}).waitFor();
    assert.equal(await p.locator('[data-file-entry]').count(),0);
    await show('search');
    await p.locator('[data-search]').fill('deep');
    await p.waitForFunction(()=>document.querySelectorAll('tr[data-file-entry]').length===1&&document.querySelector('tbody')?.textContent.includes('deep.txt'));
    await show('bookmarks');await p.waitForSelector('tr[data-file-entry]');
    assert.equal(await p.locator('tr[data-file-entry]').count(),1);
    await show('timeline');await p.waitForSelector('.lib-time-section tr[data-file-entry]');
    assert.equal(await p.locator('tr[data-file-entry]').count(),7);
    await show('collections');
    await p.getByPlaceholder('Collection name').fill('Reading');
    await p.getByRole('button',{name:'Create collection'}).click();
    await p.waitForSelector('[data-collection="Reading"]');
    await rpc('overlay',{path:path.join(folder,'Report.md'),collections:['Reading']});
    await show('collections');await p.waitForSelector('tr[data-file-entry]');
    assert.match(await p.locator('tbody').innerText(),/Report.md/);
    await show('duplicates');
    await p.getByRole('button',{name:'Verify duplicates'}).click();
    try { await p.waitForSelector('.dupe-group',{timeout:8000}); }
    catch (err) { throw new Error('Duplicate view: '+await p.locator('main').innerText()+'; service '+JSON.stringify(await rpc('duplicates')),{cause:err}); }
    assert.equal(await p.locator('.lib-dupe-path').count(),2);
    assert.deepEqual(crashes,[]);
    console.log('PASS: default and explicit exclusions, unknown sizes, real zeroes, metadata-only links and offline file actions. Inspect/navigate, filters, search, bookmarks, timeline, collections and confirmed duplicates passed.');
  }finally{
    execFileSync('attrib',['-O',offline],{windowsHide:true});
    execFileSync('icacls',[denied,'/remove:d','*S-1-1-0'],{windowsHide:true});
    if(browser)await browser.close();
    if(worker.exitCode===null && worker.signalCode===null){const stopped=once(worker,'exit');worker.stdin.end();await stopped;}
    // mkdtemp generated the directory and all test artifacts beneath this root.
    const boundary=path.resolve(process.env.FILEOS_TEST_WORK || process.cwd());
    assert.equal(path.dirname(work),boundary);assert.ok(path.basename(work).startsWith('fileos-library-'));
    await fsp.rm(work,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});

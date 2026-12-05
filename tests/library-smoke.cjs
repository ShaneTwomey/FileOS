/* UI integration test with a real temporary SQLite service and headless Chromium.
   From source, set FILEOS_PLAYWRIGHT to the installed playwright-core module,
   FILEOS_TEST_WORK to a local scratch directory, and FILEOS_BROWSER to Chrome. */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawn} = require('node:child_process');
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
  await Promise.all([['One.txt','same'],['Two.txt','same'],['Report.md','report'],['Nested/deep.txt','deep']]
    .map(([name,data])=>fsp.writeFile(path.join(folder,name),data)));
  const worker = spawn(path.join(source,'runtime','python.exe'),['-B','-u',path.join(source,'backend','service.py'),
    '--db',path.join(work,'state','db.sqlite')],{windowsHide:true});
  let seq=0,browser;
  const pending=new Map();
  const lines=createInterface({input:worker.stdout});
  lines.on('line',line=>{const r=JSON.parse(line),job=pending.get(r.id);if(!job)return;
    pending.delete(r.id);r.error?job.reject(Error(r.error)):job.resolve(r.result);});
  const rpc=(method,args={})=>new Promise((resolve,reject)=>{
    const id=++seq;pending.set(id,{resolve,reject});worker.stdin.write(JSON.stringify({id,method,args})+'\n');
  });
  try{
    await rpc('start',{path:folder});
    for(let i=0;i<200;i++){const st=await rpc('status');if(st.state==='complete')break;
      if(st.state==='error')throw Error(st.message);await new Promise(r=>setTimeout(r,20));}
    await rpc('overlay',{path:path.join(folder,'One.txt'),bookmarked:true,tags:['Reference']});
    const fixture=path.join(work,'fixture.html');
    const moduleUrl=pathToFileURL(path.join(source,'renderer','library.js')).href;
    const html='<!doctype html><meta charset="utf-8"><main></main><script type="module">import {mountLibrary} from "'+moduleUrl+
      '";let cleanup;window.last="";window.mount=async(page,folder=null)=>{cleanup?.();cleanup=await mountLibrary(document.querySelector("main"),'+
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
    assert.equal(await p.locator('tr[data-file-entry]').count(),4);
    await p.locator('tr').filter({hasText:'One.txt'}).click();
    assert.equal(await p.evaluate(()=>window.last),'select '+path.join(folder,'One.txt'));
    await p.locator('tr').filter({hasText:'Nested'}).dblclick();
    assert.equal(await p.evaluate(()=>window.last),'navigate '+path.join(folder,'Nested'));
    await p.getByRole('button',{name:'Grid view',exact:true}).click();
    await p.waitForSelector('.tile');
    assert.equal(await p.locator('.tile').count(),4);
    await p.getByRole('button',{name:'Filters',exact:true}).click();
    await p.getByLabel('Extensions',{exact:true}).fill('md');
    await p.getByRole('button',{name:'Apply filters'}).click();
    await p.waitForFunction(()=>document.querySelectorAll('.tile').length===1);
    assert.match(await p.locator('.tile').innerText(),/Report.md/);
    await show('search');
    await p.locator('[data-search]').fill('deep');
    await p.waitForFunction(()=>document.querySelectorAll('tr[data-file-entry]').length===1&&document.querySelector('tbody')?.textContent.includes('deep.txt'));
    await show('bookmarks');await p.waitForSelector('tr[data-file-entry]');
    assert.equal(await p.locator('tr[data-file-entry]').count(),1);
    await show('timeline');await p.waitForSelector('.lib-time-section tr[data-file-entry]');
    assert.equal(await p.locator('tr[data-file-entry]').count(),4);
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
    console.log('PASS: explorer four rows, inspect/navigate, grid, compound filter, global search, bookmarks, timeline, create/browse collection, real confirmed duplicate UI. No renderer exceptions.');
  }finally{
    if(browser)await browser.close();const stopped=once(worker,'exit');worker.stdin.end();await stopped;
    // mkdtemp generated the directory and all test artifacts beneath this root.
    const boundary=path.resolve(process.env.FILEOS_TEST_WORK || process.cwd());
    assert.equal(path.dirname(work),boundary);assert.ok(path.basename(work).startsWith('fileos-library-'));
    await fsp.rm(work,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});

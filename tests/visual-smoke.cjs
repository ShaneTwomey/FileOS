/* Node 22+ renderer interaction test using freshly generated files and their metadata.
 * Run: node tests/visual-smoke.cjs
 * FILEOS_TEST_WORK sets the scratch parent; FILEOS_PLAYWRIGHT overrides playwright-core;
 * FILEOS_CHROME optionally selects a Chromium-family browser executable.
 */
const {chromium}=require(process.env.FILEOS_PLAYWRIGHT||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const dir=path.resolve(__dirname,'../renderer'),scratch=path.resolve(process.env.FILEOS_TEST_WORK||require('node:os').tmpdir());
fs.mkdirSync(scratch,{recursive:true});
const run=fs.mkdtempSync(path.join(scratch,'fileos-visual-')),fixture=path.join(run,'Sample library');fs.mkdirSync(fixture);
for(const [folder,contents] of Object.entries({University:['Lecture.md','Reading.pdf'],Projects:['Main.js','Photo.png','Plan.docx'],Archives:['Backup.zip']})){
  fs.mkdirSync(path.join(fixture,folder));for(const [i,f] of contents.entries())fs.writeFileSync(path.join(fixture,folder,f),f.repeat(110*i+81));}
fs.writeFileSync(path.join(fixture,'Index.txt'),'Synthetic notes');
for(let i=0;i<45;i++)fs.writeFileSync(path.join(fixture,'Archives','Page-'+String(i).padStart(2,'0')+'.txt'),'unit');
function meta(p,parent=null){const s=fs.statSync(p),folder=s.isDirectory(),kids=folder?fs.readdirSync(p).map(n=>meta(path.join(p,n),p)):[];return {path:p,parent,name:path.basename(p),kind:folder?'folder':'file',ext:path.extname(p).slice(1),size:folder?0:s.size,total_size:folder?kids.reduce((n,k)=>n+(k.total_size||k.size),0):s.size,modified:s.mtimeMs/1000,created:s.birthtimeMs/1000,child_files:kids.filter(k=>k.kind==='file').length,child_folders:kids.filter(k=>k.kind==='folder').length,tags:[],links:[],kids};}
const primaryDrive=path.parse(fixture).root.toUpperCase(), secondaryDrive=primaryDrive==='D:\\'?'E:\\':'D:\\';
const data=meta(fixture);let errors=[];let browser;
const server=http.createServer((req,res)=>{if(req.url==='/'){res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="visuals.css"><div id="scene" style="width:850px;height:580px"></div><script src="vendor/d3.min.js"></script>');return;}
  const f=path.join(dir,decodeURIComponent(req.url.slice(1)));if(!f.startsWith(dir+path.sep)||!fs.existsSync(f)){res.writeHead(404).end();return;}res.setHeader('content-type',f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(f).pipe(res);});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const executablePath=process.env.FILEOS_CHROME||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p));
  browser=await chromium.launch({executablePath,headless:true});
  const page=await browser.newPage({viewport:{width:850,height:580}});page.on('pageerror',err=>errors.push(err.message));
  await page.goto('http://127.0.0.1:'+server.address().port);await page.evaluate(async ({root,primaryDrive,secondaryDrive})=>{
    const vs=await import('./visuals.js'),all=[];function read(n){all.push(n);for(const k of n.kids)read(k);}read(root);
    const f=all.find(i=>i.name==='Plan.docx'),t=all.find(i=>i.name==='Photo.png');f.links=[t.path];t.links=[f.path];f.tags=['Career'];
    window.events=[];const settings={};const api=async(m,a)=>{
      if(m==='settings'){if('value' in a)settings[a.key]=a.value;return settings[a.key]??null;}
      if(m==='detail')return all.find(x=>x.path===a.path)??null;
      if(m==='list'){let rows=all.filter(x=>x.parent===a.parent&&(!a.kind||x.kind===a.kind));if(a.ext)rows=rows.filter(x=>x.kind==='folder'||x.ext===a.ext);rows.sort((a,b)=>a.name.localeCompare(b.name));return {items:rows.slice(a.offset||0,(a.offset||0)+(a.limit||100)),total:rows.length};}
      if(m==='storage'){const rows=a.group==='type'?[{name:'pdf',size:123,kind:'type'}]:a.path?all.filter(x=>x.parent===a.path):[root];return {items:rows.map(x=>({...x,size:x.total_size??x.size})),total:rows.length,otherBytes:0};}
      throw Error('unexpected '+m);
    };
    const ctx={api,roots:[root],folder:root.path,select:p=>events.push(['selected',p]),navigate:p=>events.push(['navigate',p]),open:p=>events.push(['open',p]),toast:m=>events.push(['toast',m])};
    window.launch=(name,focus=root.path)=>{window.unmount?.();ctx.folder=focus;window.unmount=vs[name](document.querySelector('#scene'),ctx);};
    window.drivesOnly=(withRoots=false)=>{window.unmount?.();const dc={...ctx,folder:null,roots:withRoots?[root]:[],drives:[{path:primaryDrive,name:primaryDrive.slice(0,2),type:'fixed',total:8000000000,free:4000000000},{path:secondaryDrive,name:secondaryDrive.slice(0,2),type:'removable',total:1000000000,free:900000000}],rescan:p=>events.push(['scan requested',p]),index:()=>events.push(['folder pick'])};window.unmount=vs.mountGraph(document.querySelector('#scene'),dc);};launch('mountGraph');
  },{root:data,primaryDrive,secondaryDrive});
  const foot=page.locator('.vf-foot').first(),nodeList=page.getByRole('button',{name:'Node list',exact:true}),close=page.getByRole('button',{name:'Close',exact:true});
  await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('5 nodes'));console.log('PASS graph indexes one folder + four direct children');
  await nodeList.click();await page.getByRole('button',{name:'Expand Projects',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('1 manual link'));console.log('PASS folder branch expansion and manual link');
  await page.getByRole('button',{name:'Plan.docx',exact:true}).click();assert((await page.evaluate(()=>events.at(-1)))[1].endsWith('Plan.docx'));console.log('PASS inspect focused file');
  await page.getByRole('button',{name:'Collapse Projects',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('5 nodes'));console.log('PASS collapse');
  await page.getByRole('button',{name:'Expand Archives',exact:true}).click();await page.getByRole('button',{name:'Next 18 of 28',exact:true}).click();await page.getByRole('button',{name:'Next 10 of 10',exact:true}).click();await page.getByRole('button',{name:'Page-44.txt',exact:true}).waitFor();await page.getByRole('button',{name:'Previous 18',exact:true}).click();await page.getByRole('button',{name:'Next 10 of 10',exact:true}).waitFor();await page.getByRole('button',{name:'Collapse Archives',exact:true}).click();console.log('PASS aggregated branches page to the last child and back');
  await close.click();await page.getByRole('button',{name:'Hierarchy',exact:true}).click();await page.getByRole('button',{name:'Zoom in',exact:true}).click();await page.getByRole('button',{name:'Fit graph',exact:true}).click();
  await page.getByRole('button',{name:'Controls',exact:true}).click();await page.getByLabel('Automatic depth').selectOption('2');await page.getByLabel('Color by').selectOption('tag');await page.getByLabel('Extensions',{exact:true}).fill('pdf');await page.getByRole('button',{name:'Apply controls'}).click();
  await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('5 nodes'));await nodeList.click();assert.equal(await page.getByRole('button',{name:'Reading.pdf',exact:true}).count(),1);await close.click();console.log('PASS depth, file extension filter, hierarchy layout, tag coloring, zoom and fit');
  await page.getByRole('button',{name:'Saved views',exact:true}).click();await page.getByLabel('View name').fill('Study');await page.getByRole('button',{name:'Save',exact:true}).click();await page.getByRole('button',{name:'Study',exact:true}).waitFor();await close.click();
  await page.getByRole('searchbox',{name:'Find in graph'}).fill('Reading');await page.getByRole('searchbox',{name:'Find in graph'}).press('Enter');assert((await page.evaluate(()=>events.at(-1)))[1].endsWith('Reading.pdf'));console.log('PASS graph search selects matching file');
  await page.evaluate(()=>launch('mountGraph',null));await nodeList.click();await page.getByRole('button',{name:primaryDrive,exact:true}).waitFor();await close.click();console.log('PASS drive root with physical path ancestors');
  await page.getByRole('button',{name:'Saved views',exact:true}).click();await page.getByRole('button',{name:'Study',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('5 nodes'));console.log('PASS graph views persist after remount');
  await page.evaluate(()=>launch('mountGraph'));await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('5 nodes'));
  await nodeList.click();await page.getByRole('button',{name:'Expand Projects',exact:true}).click();await close.click();await page.getByRole('button',{name:'Fit graph',exact:true}).click();
  await page.screenshot({path:path.join(run,'graph-verification.png')});
  await page.evaluate(()=>launch('mountStorage'));await page.locator('.vf-tile').first().waitFor();await page.locator('.vf-tile').filter({hasText:'Projects'}).click();await page.waitForFunction(()=>document.querySelector('.vf-place')?.innerText.endsWith('Projects'));assert.equal(await page.locator('.vf-tile').count(),3);await page.getByRole('button',{name:'Back one level'}).click();await page.waitForFunction(()=>document.querySelectorAll('.vf-tile').length===4);console.log('PASS weighted treemap drilldown and history');
  await page.getByLabel('Group storage by').selectOption('type');await page.waitForFunction(()=>document.querySelectorAll('.vf-tile').length===1);assert((await page.locator('.vf-tile').getAttribute('aria-label')).startsWith('pdf'));console.log('PASS file type storage grouping');
  await page.evaluate(()=>launch('mountTree'));await page.getByRole('button',{name:'Expand Projects',exact:true}).click();const file=page.getByRole('treeitem',{name:/Plan.docx/});await file.click();await file.press('Enter');assert((await page.evaluate(()=>events.at(-1)))[1].endsWith('Plan.docx'));await page.getByRole('button',{name:'Collapse Projects',exact:true}).click();assert.equal(await file.count(),0);console.log('PASS hierarchical browse, inspect, keyboard open, collapse');
  await page.evaluate(()=>drivesOnly());await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('2 available drives'));await nodeList.click();assert.equal(await page.getByText('Unindexed drive',{exact:true}).count(),2);await page.getByRole('button',{name:secondaryDrive,exact:true}).click();await page.locator('.vf-node-menu').getByText(/free of/).waitFor();assert.equal((await page.evaluate(()=>events)).filter(e=>e[0]==='scan requested').length,0);await page.getByRole('button',{name:'Index drive…',exact:true}).click();assert.deepEqual(await page.evaluate(()=>events.at(-1)),['scan requested',secondaryDrive]);console.log('PASS first-use drive nodes, capacity, and explicit-only scan handoff');
  await page.evaluate(()=>drivesOnly(true));await page.waitForFunction(()=>document.querySelector('.vf-foot').innerText.includes('1 unindexed drive'));await nodeList.click();await page.getByText('Partially indexed',{exact:true}).waitFor();await page.getByText('Path ancestor',{exact:true}).first().waitFor();console.log('PASS partial drive and unindexed drive coexist with indexed hierarchy');
  assert.deepEqual(errors,[]);console.log('PASS zero uncaught renderer exceptions');console.log('Evidence: '+run);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await browser?.close();server.close();});

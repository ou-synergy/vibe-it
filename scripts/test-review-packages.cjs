'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');const fsp=require('node:fs/promises');const os=require('node:os');const path=require('node:path');
const {execFileSync}=require('node:child_process');
const Module=require('node:module');
const {parseDrafts,assessReview,buildReviewMarkdown,detectPossibleSensitiveText}=require('../out/publish/reviewPackageCore.js');
const {readGitContext}=require('../out/publish/GitReadOnly.js');
const hex=n=>n.repeat(64);
const draft={id:'example-123',title:'Fix heap',purpose:'Support deleteMax()',constraints:'Preserve insert()',annotationIds:['one','two'],recordedHashes:{one:hex('a'),two:hex('b')},createdAt:'2026-11-18T10:00:00Z',updatedAt:'2026-11-18T10:00:00Z'};
const sample=(id,details={})=>({id,file:`${id}.cpp`,tool:'Claude',model:'Claude',provenance:'verified-by-adapter',verificationStatus:'Untested',needsRelink:false,promptCount:1,prompts:['Implement heap code'],contentHash:hex('a'),evidence:[],reviewReasons:[],...details});
const a=sample('one',{evidence:[{outcome:'passed',taskName:'test',contentHash:hex('a'),coverage:'not-established'}]});
const b=sample('two',{contentHash:hex('c'),needsRelink:true,provenance:'unknown',reviewReasons:['Untested'],evidence:[{outcome:'passed',taskName:'test',contentHash:hex('b'),coverage:'not-established'}]});
const result=assessReview(draft,[a,b]);
assert.equal(result.selected.length,2);
assert.deepEqual(result.changedSinceDraft,['two']);
assert.equal(result.unverified,1);
assert.equal(result.currentTaskPasses,1);
assert.ok(result.findings.some(f=>f.id==='changed'));
assert.ok(result.findings.some(f=>f.id==='relink:two'));
assert.ok(result.findings.some(f=>f.id==='provenance:two'));
assert.ok(result.findings.some(f=>f.id==='tests:two'));
assert.ok(result.findings.some(f=>f.id==='review:two'));
const defaultReport=buildReviewMarkdown(draft,result);
assert.ok(defaultReport.includes('Fix heap'));
assert.ok(defaultReport.includes('test coverage')||defaultReport.includes('Test coverage'));
assert.ok(!defaultReport.includes('Implement heap code'),'summary must NOT leak raw prompts');
assert.ok(!defaultReport.includes('some code source'));
assert.ok(buildReviewMarkdown({...draft,title:'<script>alert(1)</script>'},result).includes('&lt;script&gt;'),'HTML-like markup must be escaped');
const detailed=buildReviewMarkdown(draft,result,'prompts');
assert.ok(detailed.includes('Implement heap code'));
assert.ok(detailed.includes('Developer-selected recorded prompts'));
assert.deepEqual({...parseDrafts([draft])[0].recordedHashes},{one:hex('a'),two:hex('b')});
assert.equal(parseDrafts(null).length,0);
assert.equal(parseDrafts([{id:'bad',annotationIds:[]}]).length,0);
assert.equal(parseDrafts([{...draft,annotationIds:['one','one',123],recordedHashes:{one:'bad'}}])[0].annotationIds.length,1);
assert.deepEqual(detectPossibleSensitiveText('username@example.org'),['Email address']);
assert.deepEqual(detectPossibleSensitiveText('hello friend'),[]);
// Missing annotation must stay visible, never silently removed from saved package.
const missing=assessReview(draft,[a]);assert.deepEqual(missing.missing,['two']);
assert.ok(missing.findings.some(f=>f.id==='missing'));

async function run(){
  // Store concurrency and reload; emulate only VS Code's persistence API.
  class Emitter{listeners=[];event=(fn)=>{this.listeners.push(fn);return {dispose(){}};};fire(){for(const l of this.listeners)l();}dispose(){}}
  const original=Module._load;
  Module._load=function(name,...args){if(name==='vscode')return {EventEmitter:Emitter};return original.call(this,name,...args);};
  const {ReviewPackageStore}=require('../out/publish/ReviewPackageStore.js');
  const memory=new Map();const ctx={workspaceState:{get:(key,fallback)=>memory.has(key)?memory.get(key):fallback,update:async(key,value)=>{await Promise.resolve();memory.set(key,value);}}};
  const store=new ReviewPackageStore(ctx);
  const [id1,id2]=await Promise.all([
    store.save({title:'One',purpose:'first',constraints:'',annotationIds:['one'],recordedHashes:{one:hex('a')}}),
    store.save({title:'Two',purpose:'second',constraints:'',annotationIds:['two'],recordedHashes:{two:hex('b')}})
  ]);
  assert.equal(store.list().length,2,'concurrent writes must not overwrite each other');
  assert.ok(store.list().find(d=>d.id===id1));
  assert.ok(store.list().find(d=>d.id===id2));
  await store.save({id:id1,title:'One renamed',purpose:'updated',constraints:'',annotationIds:['one'],recordedHashes:{one:hex('b')}});
  assert.equal(store.list().find(d=>d.id===id1).recordedHashes.one,hex('a'),'saving metadata MUST NOT erase staleness');
  await store.updateBaselines(id1,{one:hex('b')});
  assert.equal(store.list().find(d=>d.id===id1).recordedHashes.one,hex('b'),'explicit baseline update supported');
  await store.linkCommit(id1,'a'.repeat(40));
  assert.equal(new ReviewPackageStore(ctx).list().find(d=>d.id===id1).linkedCommit,'a'.repeat(40),'link persists');
  await store.remove(id2);
  assert.equal(store.list().length,1);
  await assert.rejects(()=>store.save({id:'missing',title:'Oops',purpose:'',constraints:'',annotationIds:['one'],recordedHashes:{one:hex('a')}}));
  store.dispose();Module._load=original;
  // Git discovery uses local read-only commands, and works without a Git repository.
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'vibeit-review-test-'));
  try {
    assert.equal((await readGitContext(root)).available,false);
    execFileSync('git',['init','-q',root]);
    await fsp.writeFile(path.join(root,'sample.ts'),'const n=3;');
    const git=await readGitContext(root);
    assert.equal(git.available,true);
    assert.ok(git.changedFiles.some(x=>x.includes('sample.ts')));
  } finally {await fsp.rm(root,{recursive:true,force:true});}
  console.log('Review Package tests passed: privacy defaults, draft parsing, evidence, staleness, missing records, local store, concurrency, optional Git inspection.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});

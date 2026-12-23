'use strict';
// Exercise the real Git workflow against a disposable local bare remote.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const cp=require('node:child_process');
const {preparePublishAll,executePublishAll,formatPublishAllPreview}=require('../out/git/PublishAllService.js');
const {listLocalCapsules,CAPSULE_NOTES_REF}=require('../out/git/GitCapsuleService.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-publish-all-'));
const g=(dir,...args)=>cp.execFileSync('git',['-C',dir,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const opts={prompts:false,revisionCode:false};
function setup(name){
 const remote=path.join(root,name+'-remote.git'),repo=path.join(root,name);fs.mkdirSync(remote);fs.mkdirSync(repo);
 g(remote,'init','--bare');g(repo,'init','-b','main');g(repo,'config','user.name','Test');g(repo,'config','user.email','test@example.invalid');g(repo,'config','commit.gpgsign','false');
 fs.writeFileSync(path.join(repo,'a.txt'),'old\n');fs.writeFileSync(path.join(repo,'unrelated.txt'),'keep\n');g(repo,'add','.');g(repo,'commit','-m','base');g(repo,'remote','add','origin',remote);g(repo,'push','origin','main');
 return {repo,remote,head:g(repo,'rev-parse','HEAD')};
}
function annotation(repo,file,text,id){const source={tool:'Codex',model:'',prompt:'PRIVATE TEST PROMPT',provenanceStatus:'verified-by-adapter'};const range={start:{line:0,character:0},end:{line:0,character:text.length}};return {id,uri:'file://'+path.join(repo,file),range,ranges:[range],fullText:text,source,verificationStatus:'Untested',versions:[{version:1,recordedAt:new Date('2026-01-01'),fullText:text,source}]};}
function snapshot(repo,entries){const annotations=entries.map(([file,text,id])=>annotation(repo,file,text,id));return {annotations,filePaths:Object.fromEntries(entries.map(([f,,id])=>[id,path.join(repo,f)]))};}
function remoteRef(repo,name){return g(repo,'show-ref','--verify','--hash',name);}
(async()=>{
 try{
  const {repo,remote,head}=setup('normal');
  fs.writeFileSync(path.join(repo,'a.txt'),'updated\nmanual tail\n');fs.writeFileSync(path.join(repo,'[new].txt'),'new\n');fs.writeFileSync(path.join(repo,'unrelated.txt'),'dirty\n');
  let data=snapshot(repo,[['a.txt','updated','a'],['[new].txt','new','b']]);
  let plan=await preparePublishAll(repo,'origin',data,opts);
  assert.equal(g(repo,'rev-parse','HEAD'),head);assert.equal(g(repo,'diff','--cached','--name-only'),'');assert.deepEqual(plan.changedPaths,['[new].txt','a.txt']);
  assert(formatPublishAllPreview(plan).includes('manual tail'));assert(!formatPublishAllPreview(plan).includes('PRIVATE TEST PROMPT'));
  fs.writeFileSync(path.join(repo,'a.txt'),'updated\nchanged after preview\n');
  await assert.rejects(()=>executePublishAll(plan,()=>data),/changed after preview/);assert.equal(g(repo,'rev-parse','HEAD'),head);assert.equal(g(repo,'diff','--cached','--name-only'),'');
  fs.writeFileSync(path.join(repo,'a.txt'),'updated\nmanual tail\n');
  plan=await preparePublishAll(repo,'origin',data,opts);
  const r=await executePublishAll(plan,()=>data);assert(r.codeCommitted);assert.equal(remoteRef(remote,'refs/heads/main'),r.commit);assert.equal(remoteRef(remote,CAPSULE_NOTES_REF),remoteRef(repo,CAPSULE_NOTES_REF));
  assert.equal(g(repo,'show','HEAD:a.txt'),'updated\nmanual tail');assert.equal(g(repo,'show','HEAD:[new].txt'),'new');assert.equal(g(repo,'show','HEAD:unrelated.txt'),'keep');assert.equal(g(repo,'status','--porcelain'),'M unrelated.txt');
  const caps=await listLocalCapsules(repo,r.commit);assert.equal(caps.length,1);assert.equal(caps[0].contributions.length,2);assert(!caps[0].contributions.some(c=>c.prompts||c.revisions));
  // Same code, changed annotation metadata: new Git notes commit, no source commit.
  data.annotations[0].source.model='new-model';
  plan=await preparePublishAll(repo,'origin',data,{prompts:true,revisionCode:true});assert.equal(plan.changedPaths.length,0);assert(formatPublishAllPreview(plan).includes('PRIVATE TEST PROMPT'));
  const r2=await executePublishAll(plan,()=>data);assert(!r2.codeCommitted);assert.equal(r2.commit,r.commit);assert.equal((await listLocalCapsules(repo,r.commit)).length,2);
  await assert.rejects(()=>preparePublishAll(repo,'origin',data,{prompts:true,revisionCode:true}),/identical capsule/);
  // Existing staged changes block even if they are outside the annotated paths.
  g(repo,'add','unrelated.txt');await assert.rejects(()=>preparePublishAll(repo,'origin',data,opts),/staged changes/);assert.equal(g(repo,'diff','--cached','--name-only'),'unrelated.txt');g(repo,'reset','--','unrelated.txt');
  const stale=snapshot(repo,[['a.txt','not in file','x']]);await assert.rejects(()=>preparePublishAll(repo,'origin',stale,opts),/do not match/);
  await assert.rejects(()=>preparePublishAll(repo,'origin',{annotations:[],filePaths:{}},opts),/No annotations/);
  const outside=snapshot(repo,[['a.txt','updated','x']]);outside.filePaths.x=path.join(root,'outside.txt');await assert.rejects(()=>preparePublishAll(repo,'origin',outside,opts),/outside/);
  const unresolved=snapshot(repo,[['a.txt','updated','x']]);unresolved.annotations[0].rangeTrackingStatus='needs-relink';await assert.rejects(()=>preparePublishAll(repo,'origin',unresolved,opts),/relinking/);
  const duplicate=snapshot(repo,[['a.txt','updated','x'],['a.txt','updated','x']]);await assert.rejects(()=>preparePublishAll(repo,'origin',duplicate,opts),/Duplicate/);
  const staleMeta=await preparePublishAll(repo,'origin',data,opts);data.annotations[0].source.model='changed-after-preview';await assert.rejects(()=>executePublishAll(staleMeta,()=>data),/changed after preview/);assert.equal(g(repo,'rev-parse','HEAD'),r.commit);
  g(repo,'checkout','--detach');await assert.rejects(()=>preparePublishAll(repo,'origin',data,opts),/named branch/);g(repo,'checkout','main');
  // Existing unpublished notes must never be silently included in a bulk push.
  const notesOnly=setup('notes');const nd=snapshot(notesOnly.repo,[['a.txt','old','a']]);const np=await preparePublishAll(notesOnly.repo,'origin',nd,opts);
  await require('../out/git/GitCapsuleService.js').saveCapsuleLocally(notesOnly.repo,np.capsule);
  await assert.rejects(()=>preparePublishAll(notesOnly.repo,'origin',nd,opts),/notes differ/);
  // Branch advance on the remote after preview blocks publication before mutation.
  const race=setup('race');fs.writeFileSync(path.join(race.repo,'a.txt'),'changed\n');const sd=snapshot(race.repo,[['a.txt','changed','a']]);
  const p=await preparePublishAll(race.repo,'origin',sd,opts);
  const second=path.join(root,'other');g(root,'clone','-b','main',race.remote,second);g(second,'config','user.name','Other');g(second,'config','user.email','other@example.invalid');fs.writeFileSync(path.join(second,'other.txt'),'other');g(second,'add','other.txt');g(second,'commit','-m','advance');g(second,'push','origin','main');
  await assert.rejects(()=>executePublishAll(p,()=>sd),/remote branch must already exist/);assert.equal(g(race.repo,'rev-parse','HEAD'),race.head);
  // Reject a notes update at the server: atomic push must not advance the branch.
  const blocked=setup('blocked');fs.writeFileSync(path.join(blocked.repo,'a.txt'),'changed\n');const bd=snapshot(blocked.repo,[['a.txt','changed','a']]);const bp=await preparePublishAll(blocked.repo,'origin',bd,opts);
  const hook=path.join(blocked.remote,'hooks','update');fs.writeFileSync(hook,'#!/bin/sh\ncase "$1" in refs/notes/vibeit) exit 1;; esac\nexit 0\n',{mode:0o755});
  await assert.rejects(()=>executePublishAll(bp,()=>bd),/atomic push/);assert.equal(remoteRef(blocked.remote,'refs/heads/main'),blocked.head);assert.notEqual(g(blocked.repo,'rev-parse','HEAD'),blocked.head);assert(remoteRef(blocked.repo,CAPSULE_NOTES_REF));
  // Fail closed after a local note was saved but not published.
  await assert.rejects(()=>preparePublishAll(blocked.repo,'origin',bd,opts),/remote branch must already exist/);
  console.log('PASS publish all: real Git, whole-file commit, literal pathspec, unrelated edits, stale approval, notes-only, optional details, staged/outside/stale refusals, remote race, atomic rejection and local recovery.');
 } finally {fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});

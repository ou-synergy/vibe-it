'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),{randomUUID}=require('node:crypto');
const service=require('../out/git/GitCapsuleService'),{serializeCapsule,parseCapsules}=require('../out/git/capsuleCore');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vibe-explorer-'));
const git=(...args)=>cp.execFileSync('git',['-C',dir,...args],{encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const cap=commit=>({schema:'vibeit.review-capsule',version:1,id:randomUUID(),packageId:'p',createdAt:new Date().toISOString(),commit,title:'Recorded work',purpose:'review',constraints:'',warning:'not proof',disclosure:{prompts:false,revisionCode:false},contributions:[{id:'a',path:'a.ts',blob:'b'.repeat(40),contentHash:'c'.repeat(64),agent:'Codex',model:null,provenance:'unknown',verificationStatus:'Untested',promptCount:0,revisionCount:1,ranges:[{startLine:0,endLine:0,startCharacter:0,endCharacter:1}]}]});
(async()=>{try{
 git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.com');fs.writeFileSync(path.join(dir,'a.ts'),'a\n');git('add','.');git('commit','-m','first');const first=git('rev-parse','HEAD');
 assert.deepEqual((await service.listCapsuleCommits(dir)).commits,[]);const one=cap(first);await service.saveCapsuleLocally(dir,one);
 fs.writeFileSync(path.join(dir,'a.ts'),'b\n');git('add','.');git('commit','-m','second');const second=git('rev-parse','HEAD');const two=cap(second);await service.saveCapsuleLocally(dir,two);
 const listed=await service.listCapsuleCommits(dir);assert.deepEqual(new Set(listed.commits.map(c=>c.commit)),new Set([first,second]));assert(listed.commits.some(c=>c.subject==='first'));assert.equal(listed.omitted,0);
 assert.equal((await service.inspectCapsulesAtCommit(dir,first))[0].id,one.id);assert.equal((await service.inspectCapsulesAtCommit(dir,second))[0].id,two.id);
 // Simulate an already-fetched ref, without contacting any remote.
 git('update-ref','refs/notes/vibeit-fetched/origin',git('rev-parse','refs/notes/vibeit'));assert.equal((await service.listCapsuleCommits(dir,'origin')).commits.length,2);assert.equal((await service.inspectCapsulesAtCommit(dir,first,'origin'))[0].id,one.id);
 assert.deepEqual((await service.listCapsuleCommits(dir,'other')).commits,[]);await assert.rejects(()=>service.inspectCapsulesAtCommit(dir,'--unsafe'),/Invalid commit/);await assert.rejects(()=>service.listCapsuleCommits(dir,'../invalid'),/Unsupported/);
 // Malformed nested records and prompts that violate declared disclosure fail closed.
 const malformed=structuredClone(one);malformed.contributions[0].ranges=[null];assert.throws(()=>parseCapsules(JSON.stringify(malformed)),/damaged/);malformed.contributions[0].ranges=[];malformed.contributions[0].prompts=['private'];assert.throws(()=>parseCapsules(JSON.stringify(malformed)),/damaged/);
 git('notes','--ref=refs/notes/vibeit','add','-f','-m',serializeCapsule({...one,commit:second}),first);await assert.rejects(()=>service.inspectCapsulesAtCommit(dir,first),/does not match/);
 assert.equal(git('rev-parse','HEAD'),second);assert.equal(git('status','--porcelain'),'');console.log('PASS historical local and fetched capsule exploration, prior commits, empty refs, malformed nested records and mismatched note targets; no source or branch mutation');
}finally{fs.rmSync(dir,{recursive:true,force:true});}})().catch(e=>{console.error(e.stack);process.exitCode=1;});

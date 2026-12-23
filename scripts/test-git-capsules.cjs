/* Integration tests: real Git repositories, no VS Code host and no network. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const service=require('../out/git/GitCapsuleService.js');
const {parseCapsules, serializeCapsule}=require('../out/git/capsuleCore.js');
const g=(dir,...args)=>cp.execFileSync('git',['-C',dir,...args],{encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
function annotation(id,file,code,range){return {id,uri:`file://${file}`,ranges:[range],range,fullText:code,source:{tool:'Claude Code',model:'Unknown',provenanceStatus:'unknown',prompt:'sample'},verificationStatus:'Untested',versions:[{version:1,recordedAt:new Date(),fullText:code,source:{tool:'Claude Code',prompt:'Implement queue',provenanceStatus:'unknown'}}]};}
async function run(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-git-tests-'));
 try{
 const origin=path.join(dir,'origin.git'), first=path.join(dir,'first'), second=path.join(dir,'second');
 fs.mkdirSync(first);g(dir,'init','--bare',origin);g(first,'init','-b','main');g(first,'config','user.name','Test');g(first,'config','user.email','test@example.com');
 fs.mkdirSync(path.join(first,'src'));
 const code='class PriorityQueue {\n  int size = 1;\n}\n';
 fs.writeFileSync(path.join(first,'src','PriorityQueue.java'),code);
 g(first,'add','.');g(first,'commit','-m','initial queue');
 g(first,'remote','add','origin',origin);g(first,'push','-u','origin','main');
 const head=g(first,'rev-parse','HEAD');
 const range={start:{line:0,character:0},end:{line:2,character:1}};
 const a=annotation(randomUUID(),path.join(first,'src','PriorityQueue.java'),'class PriorityQueue {\n  int size = 1;\n}',range);
 const verified=await service.checkAgainstCommit(first,head,[a],{[a.id]:path.join(first,'src','PriorityQueue.java')});
 assert.equal(verified.checks[0].status,'matched',JSON.stringify(verified.checks));
 const base={id:randomUUID(),title:'Priority queue update',purpose:'Implement queue',constraints:'Check ordering'};
 const capsule=service.assembleCapsule(base,verified,[a],{prompts:false,revisionCode:false});
 assert.equal(capsule.contributions.length,1);assert.equal(capsule.contributions[0].prompts,undefined);
 assert.equal(capsule.contributions[0].revisions,undefined);assert(!serializeCapsule(capsule).includes('"prompt"'));
 await service.saveCapsuleLocally(first,capsule);
 const saved=await service.listLocalCapsules(first,head);assert.equal(saved.length,1);assert.equal(saved[0].id,capsule.id);
 const capsule2=service.assembleCapsule(base,verified,[a],{prompts:true,revisionCode:true});
 assert(capsule2.contributions[0].prompts.includes('Implement queue'));
 await service.saveCapsuleLocally(first,capsule2);
 assert.equal((await service.listLocalCapsules(first,head)).length,2);
 assert.equal(parseCapsules(g(first,'notes','--ref=refs/notes/vibeit','show',head)).length,2);
 const pushed=await service.pushCapsules(first,'origin');assert(pushed);
 g(dir,'clone',origin,second);g(second,'checkout','main');g(second,'config','user.name','Test Two');g(second,'config','user.email','test2@example.com');
 const ref=await service.fetchCapsules(second,'origin');assert.equal(ref,'refs/notes/vibeit-fetched/origin');
 const remote=await service.listFetchedCapsules(second,'origin',head);assert.equal(remote.length,2);
 await service.mergeFetchedCapsules(second,'origin');
 assert.equal((await service.listLocalCapsules(second,head)).length,2);
 // A staged or uncommitted change inside a tracked region cannot be shared as HEAD.
 const workFile=path.join(first,'src','PriorityQueue.java');
 fs.writeFileSync(workFile,code.replace('size = 1','size = 9'));
 const workingMismatch=await service.checkAgainstCommit(first,head,[a],{[a.id]:workFile});
 assert.equal(workingMismatch.checks[0].status,'unmatched');
 fs.writeFileSync(workFile,code);
 // Unrelated changes beyond the selected region do not invalidate the exact match.
 fs.appendFileSync(workFile,'// not in selected region\n');
 const unrelated=await service.checkAgainstCommit(first,head,[a],{[a.id]:workFile});
 assert.equal(unrelated.checks[0].status,'matched');
 fs.writeFileSync(workFile,code);
 // LF/CRLF changes can be normalized without guessing content or a new location.
 fs.writeFileSync(workFile,code.replace(/\n/g,'\r\n'));
 const crlf=await service.checkAgainstCommit(first,head,[a],{[a.id]:workFile});
 assert.equal(crlf.checks[0].status,'matched');
 fs.writeFileSync(workFile,code);
 // Invalid serialized notes are rejected; unknown formats are not overwritten.
 assert.throws(()=>parseCapsules('not a capsule'),/not a Vibe-It capsule/);
 assert.throws(()=>serializeCapsule({...capsule,purpose:'x'.repeat(300000)}),/256 KB/);
 assert.equal(parseCapsules(serializeCapsule(capsule)+'\n'+serializeCapsule(capsule)).length,1);
 const stale={...a,fullText:'another implementation'};
 const notMatch=await service.checkAgainstCommit(first,head,[stale],{[a.id]:path.join(first,'src','PriorityQueue.java')});
 assert.equal(notMatch.checks[0].status,'unmatched');
 assert.throws(()=>service.assembleCapsule(base,notMatch,[stale],{prompts:false,revisionCode:false}),/must match/);
 const notInRepo=await service.checkAgainstCommit(first,head,[a],{[a.id]:path.join(dir,'other.java')});
 assert.equal(notInRepo.checks[0].status,'outside-repository');
 // A symlink from the repository into a private external file is never eligible.
 const secretPath=path.join(dir,'private.txt');fs.writeFileSync(secretPath,'do not share');
 const symlink=path.join(first,'linked-secret.txt');
 fs.symlinkSync(secretPath,symlink);
 const symlinkCheck=await service.checkAgainstCommit(first,head,[a],{[a.id]:symlink});
 assert.equal(symlinkCheck.checks[0].status,'outside-repository');
 fs.unlinkSync(symlink);
 // Checks are tied to HEAD: a new commit invalidates an older preview.
 fs.appendFileSync(workFile,'// another commit\n');g(first,'add','.');g(first,'commit','-m','add comment');
 await assert.rejects(()=>service.checkAgainstCommit(first,head,[a],{[a.id]:workFile}),/HEAD changed/);
 g(first,'reset','--hard',head);
 const relocated={...a,rangeTrackingStatus:'needs-relink'};
 const relink=await service.checkAgainstCommit(first,head,[relocated],{[a.id]:path.join(first,'src','PriorityQueue.java')});
 // 0.7.0 can propose an exact unique relink, but never applies it automatically.
 assert.equal(relink.checks[0].status,'relocation-available');
 assert.ok(relink.checks[0].suggestedRange);
 // notes remain separate from source history. HEAD and working tree are unchanged.
 assert.equal(g(first,'rev-parse','HEAD'),head);assert.equal(g(first,'status','--porcelain'),'');
 // A remote user adds a capsule; non-fast-forward pushes must be rejected, never forced.
 const fromSecond=await service.checkAgainstCommit(second,head,[a],{[a.id]:path.join(second,'src','PriorityQueue.java')});
 assert.equal(fromSecond.checks[0].status,'matched');
 const capsule3=service.assembleCapsule(base,fromSecond,[a],{prompts:false,revisionCode:false});
 await service.saveCapsuleLocally(second,capsule3);
 await service.pushCapsules(second,'origin');
 const capsule4=service.assembleCapsule(base,verified,[a],{prompts:false,revisionCode:false});
 await service.saveCapsuleLocally(first,capsule4);
 await assert.rejects(()=>service.pushCapsules(first,'origin'),/rejected|Remote capsules/);
 // Explicit fetch + safe union merge resolves the concurrent note updates.
 await service.fetchCapsules(first,'origin');await service.mergeFetchedCapsules(first,'origin');
 assert.equal((await service.listLocalCapsules(first,head)).length,4);
 await service.pushCapsules(first,'origin');
 console.log('PASS: committed code matching, separate local notes, multiple entries, preview privacy, remote sharing, import/merge, push conflict, unchanged source files, stale/unresolved/outside rejection');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e.stack||e);process.exitCode=1;});

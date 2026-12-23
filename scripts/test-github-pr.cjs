'use strict';
/* Offline GitHub REST contract tests. Every request is intercepted. */
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {parsePullRequestUrl,parseGitHubRemote,sameRepository,renderPullRequestComment,containsCapsuleMarker,isUnmodifiedCapsuleComment}=require('../out/github/prCommentCore.js');
const {GitHubPrService}=require('../out/github/GitHubPrService.js');

const sha='a'.repeat(40);
const id=randomUUID();
const capsule={schema:'vibeit.review-capsule',version:1,id,packageId:randomUUID(),createdAt:new Date().toISOString(),
 commit:sha,title:'Queue update',purpose:'Fix queue ordering',constraints:'Check the bounds',
 disclosure:{prompts:true,revisionCode:true},warning:'',contributions:[
  {id:randomUUID(),path:'src/PriorityQueue.java',blob:'b'.repeat(40),ranges:[],contentHash:'c'.repeat(64),agent:'Claude Code',model:null,
   provenance:'unknown',verificationStatus:'Untested',promptCount:2,revisionCount:3,prompts:['TOP_SECRET_PROMPT'],
   revisions:[{version:1,recordedAt:'2026-01-01T00:00:00Z',source:'Claude',provenance:'unknown',code:'TOP_SECRET_CODE'}]}
 ]};
const prUrl='https://github.com/acme/repo/pull/42';
const remotes=[{owner:'acme',repo:'repo'}];
function backend(){
 const state={userId:99,userLogin:'tester',headSha:sha,changedFiles:['src/PriorityQueue.java'],comments:[],
  calls:[],nextId:100,open:true,headRepo:'acme/repo',baseRepo:'acme/repo',err:null};
 const transport=async(url,init)=>{
  assert(url.startsWith('https://api.github.com/'),'API is host-restricted');
  assert.equal(init.headers.Authorization,'Bearer TEST_TOKEN');
  assert.equal(init.headers['X-GitHub-Api-Version'],'2022-11-28');
  assert(!url.includes('TEST_TOKEN'));
  const u=new URL(url),p=u.pathname,method=init.method;
  state.calls.push({p,method,body:init.body});
  let result,status=200;
  if(state.err){status=state.err;result={message:'token TEST_TOKEN should not be shown'};}
  else if(p==='/user'&&method==='GET')result={id:state.userId,login:state.userLogin};
  else if(p==='/repos/acme/repo/pulls/42'&&method==='GET')result={state:state.open?'open':'closed',title:'Fix queue',head:{sha:state.headSha,repo:{full_name:state.headRepo}},base:{repo:{full_name:state.baseRepo}}};
  else if(p==='/repos/acme/repo/pulls/42/files'&&method==='GET')result=(Number(u.searchParams.get('page'))===1?state.changedFiles.map(filename=>({filename})):[]);
  else if(p==='/repos/acme/repo/issues/42/comments'&&method==='GET')result=(Number(u.searchParams.get('page'))===1?state.comments:[]);
  else if(p==='/repos/acme/repo/issues/42/comments'&&method==='POST'){
   const data=JSON.parse(init.body);
   result={id:state.nextId++,body:data.body,user:{id:state.userId}};state.comments.push(result);
  }
  else if(/^\/repos\/acme\/repo\/issues\/comments\/[0-9]+$/.test(p)&&method==='PATCH'){
   const data=JSON.parse(init.body),old=state.comments.find(c=>c.id===Number(p.split('/').at(-1)));
   assert(old,'Only an existing comment can be updated');old.body=data.body;result={...old};
  }
  else {throw new Error('Unexpected GitHub endpoint: '+method+' '+url);}
  return {ok:status>=200&&status<300,status,text:async()=>JSON.stringify(result)};
 };
 return {state,transport};
}
async function run(){
 assert.deepEqual(parsePullRequestUrl(prUrl),{owner:'acme',repo:'repo',number:42});
 for(const url of [
  'http://github.com/acme/repo/pull/42','https://github.com.evil.org/acme/repo/pull/42',
  'https://user:secret@github.com/acme/repo/pull/42','https://github.com/acme/repo/pull/0',
  'https://github.com/acme/repo/pull/42?token=secret','https://github.com/acme/repo/issues/42',
  'https://github.com/acme/repo/pull/-1','https://github.com:443/acme/repo/pull/42#example'
 ])assert.throws(()=>parsePullRequestUrl(url),url);
 assert.deepEqual(parseGitHubRemote('git@github.com:Acme/repo.git'),{owner:'Acme',repo:'repo'});
 assert.deepEqual(parseGitHubRemote('https://github.com/acme/repo.git'),{owner:'acme',repo:'repo'});
 assert.deepEqual(parseGitHubRemote('ssh://git@github.com/acme/repo.git'),{owner:'acme',repo:'repo'});
 for(const url of ['https://github.com.evil.test/acme/repo.git','https://token@github.com/acme/repo.git','git@evil.test:acme/repo.git'])assert.equal(parseGitHubRemote(url),undefined);
 assert(sameRepository({owner:'AcMe',repo:'REPO'},remotes[0]));
 const body=renderPullRequestComment(capsule,{owner:'acme',repo:'repo',number:42},remotes[0]);
 assert(!body.includes('TOP_SECRET_PROMPT'));
 assert(!body.includes('TOP_SECRET_CODE'));
 assert(!body.includes('Claude Sonnet'));
 assert(body.includes('unknown')&&body.includes('Git notes'));
 assert(containsCapsuleMarker(body,id));assert(isUnmodifiedCapsuleComment(body,id));
 assert(!containsCapsuleMarker('some other text\n'+body,id));
 const b=backend(),service=new GitHubPrService('TEST_TOKEN',b.transport);
 const preview=await service.prepare(prUrl,capsule,remotes);
 assert.equal(preview.action,'create');assert.equal(preview.currentUser,'tester');
 assert.equal(b.state.comments.length,0,'Preview must not publish');
 const published=await service.publish(preview,capsule,remotes);
 assert.equal(published.action,'created');assert.match(published.url,/issuecomment-100/);assert.equal(b.state.comments.length,1);
 const unchanged=await service.prepare(prUrl,capsule,remotes);
 assert.equal(unchanged.action,'unchanged');
 const noChange=await service.publish(unchanged,capsule,remotes);
 assert.equal(noChange.action,'unchanged');assert.equal(b.state.comments.length,1,'Retry must not duplicate comments');
 // A changed selection updates only the signed-in author's marker-tagged comment.
 const revised={...capsule,title:'Queue update after review'};
 const update=await service.prepare(prUrl,revised,remotes);assert.equal(update.action,'update');
 const outcome=await service.publish(update,revised,remotes);
 assert.equal(outcome.action,'updated');assert.equal(b.state.comments.length,1);assert(b.state.comments[0].body.includes('Queue update after review'));
 const evil={...revised,purpose:'Hi @everyone <script>alert(1)</script> [link](https://evil.test)'};
 const escaped=renderPullRequestComment(evil,{owner:'acme',repo:'repo',number:42},remotes[0]);
 assert(!escaped.includes('Hi @everyone <script>'));
 assert(escaped.includes('＠everyone'));
 assert.throws(()=>renderPullRequestComment({...capsule,purpose:'x'.repeat(900)}, {owner:'acme',repo:'repo',number:42},remotes[0]),/too long/);
 // Do not post to a PR for a different source commit, remote, or file set.
 b.state.headSha='d'.repeat(40);
 await assert.rejects(()=>service.prepare(prUrl,capsule,remotes),/PR head commit differs/);
 b.state.headSha=sha;b.state.changedFiles=['unrelated.ts'];
 await assert.rejects(()=>service.prepare(prUrl,capsule,remotes),/not in this PR/);
 b.state.changedFiles=['src/PriorityQueue.java'];
 await assert.rejects(()=>service.prepare(prUrl,capsule,[{owner:'other',repo:'repo'}]),/not linked/);
 b.state.open=false;await assert.rejects(()=>service.prepare(prUrl,capsule,remotes),/Only open/);
 b.state.open=true;
 b.state.comments.push({id:101,body:body,user:{id:500}});
 await assert.rejects(()=>service.prepare(prUrl,capsule,remotes),/another GitHub account/);
 b.state.comments.pop();
 // Detect remote edits after preview; don't overwrite another GitHub comment revision.
 const pre=await service.prepare(prUrl,revised,remotes);
 b.state.comments[0].body=renderPullRequestComment({...revised,title:'Changed while waiting'}, {owner:'acme',repo:'repo',number:42},remotes[0]);
 await assert.rejects(()=>service.publish(pre,revised,remotes),/changed since the preview/);
 assert(!b.state.calls.filter(x=>x.method==='PATCH').at(-1).body.includes('Unrelated manual edit'));
 b.state.comments[0].body=b.state.comments[0].body.replace('Changed while waiting','Manually changed');
 await assert.rejects(()=>service.prepare(prUrl,revised,remotes),/edited outside the extension/);
 b.state.err=403;
 await assert.rejects(()=>service.prepare(prUrl,capsule,remotes),e=>{assert(!e.message.includes('TEST_TOKEN'));return /HTTP 403/.test(e.message);});
 // Failed/suspicious requests must not be redirected to a user-provided host.
 const forks=backend();forks.state.headRepo='contributor/fork';
 const forkService=new GitHubPrService('TEST_TOKEN',forks.transport);
 const forkPlan=await forkService.prepare(prUrl,capsule,[{owner:'contributor',repo:'fork'}]);
 assert.equal(forkPlan.action,'create');assert.equal(forkPlan.headRepository.owner,'contributor');
 console.log('PASS: URL and remote safety, read-only preview, PR commit/changed-file checks, fork support, user-owned idempotent comments, update, recheck races, privacy, escaping, auth failures');
}
run().catch(e=>{console.error(e.stack||e);process.exitCode=1;});

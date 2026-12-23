import * as path from 'node:path';
import * as os from 'node:os';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AIAnnotation } from '../sourcePasteModel';
import { assembleCapsule, CAPSULE_NOTES_REF, checkAgainstCommit, checkAgainstTree, listLocalCapsules, listRemotes, saveCapsuleLocally } from './GitCapsuleService';
import type { CapsuleOptions } from './GitCapsuleService';
import { isGitSha, serializeCapsule } from './capsuleCore';
import type { ReviewCapsule } from './capsuleCore';

const exec=promisify(execFile);
const MAX_PREVIEW=1024*1024;
const MAX_ANNOTATIONS=250;
export interface PublishAllSnapshot {annotations:readonly AIAnnotation[]; filePaths:Record<string,string>;}
export interface PublishAllPlan {
  root:string; remote:string; branchRef:string; head:string; baseTree:string; tree:string;
  notesTip:string; remoteFingerprint:string; destination:string; paths:string[]; changedPaths:string[];
  capsule:ReviewCapsule; patch:string; fingerprint:string; options:CapsuleOptions;
}
export interface PublishAllResult {commit:string; capsuleId:string; codeCommitted:boolean;}

// Use argument arrays rather than a shell. Never force-push or bypass Git hooks.
async function git(root:string,args:string[],index?:string,timeout=15000):Promise<string> {
  const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
  if(index){Object.assign(env,{GIT_INDEX_FILE:index});}
  const result=await exec('git',['-C',root,...args],{encoding:'utf8',windowsHide:true,timeout,maxBuffer:4*1024*1024,env});
  return result.stdout;
}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const lines=(s:string)=>s.split(/\r?\n/).filter(Boolean);
const pathsFrom=(s:string)=>s.split('\0').filter(Boolean);
const sorted=(a:readonly string[])=>[...a].sort();
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
async function ref(root:string,name:string):Promise<string> {
  try {const value=(await git(root,['show-ref','--verify','--hash',name])).trim();if(!isGitSha(value)){throw Error('Invalid ref');}return value;}
  catch(error){
    // show-ref --exists distinguishes missing refs from other repository errors.
    try {await git(root,['show-ref','--exists',name]);}catch(e){if((e as {code?:unknown}).code===2){return '';}}
    // Older Git versions lack --exists. rev-parse --verify --quiet exits 1 for a missing ref.
    try {await git(root,['rev-parse','--verify','--quiet',name]);}catch(e){if((e as {code?:unknown}).code===1){return '';}}
    throw error;
  }
}
function rejectGitEnvironment():void {
  for(const key of ['GIT_INDEX_FILE','GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_NAMESPACE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES']){
    if(process.env[key]){throw Error(`Publish all does not support a custom ${key}. Use Source Control and selective sharing.`);}
  }
}
async function repositoryState(root:string):Promise<{head:string;branchRef:string;baseTree:string;notesTip:string}> {
  rejectGitEnvironment();
  if(await fs.realpath((await git(root,['rev-parse','--show-toplevel'])).trim())!==root){throw Error('Open the repository root before publishing all.');}
  const branchRef=(await git(root,['symbolic-ref','--quiet','HEAD']).catch(()=>'' )).trim();
  if(!branchRef.startsWith('refs/heads/')){throw Error('Check out a named branch before publishing all.');}
  const head=(await git(root,['rev-parse','--verify','HEAD'])).trim();
  const baseTree=(await git(root,['rev-parse','HEAD^{tree}'])).trim();
  if(!isGitSha(head)||!isGitSha(baseTree)){throw Error('An existing commit is required.');}
  for(const name of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer','BISECT_LOG','index.lock']){
    const target=(await git(root,['rev-parse','--path-format=absolute','--git-path',name])).trim();
    if(await fs.lstat(target).then(()=>true,e=>{if((e as NodeJS.ErrnoException).code==='ENOENT'){return false;}throw e;})){throw Error(`Finish the current Git operation (${name}) before publishing all.`);}
  }
  if((await git(root,['diff','--cached','--name-only','-z','HEAD','--'])).length||(await git(root,['write-tree'])).trim()!==baseTree){throw Error('The index contains staged changes. Commit or unstage them yourself first.');}
  return {head,branchRef,baseTree,notesTip:await ref(root,CAPSULE_NOTES_REF)};
}
async function remoteState(root:string,remote:string,branchRef:string):Promise<{head:string;notes:string;fingerprint:string;destination:string}> {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(remote)||!(await listRemotes(root)).includes(remote)){throw Error('Choose a configured Git remote.');}
  const urls=lines(await git(root,['remote','get-url','--push','--all',remote]));
  if(urls.length!==1){throw Error('Publish all requires exactly one push destination.');}
  if(/^ext::/i.test(urls[0])){throw Error('Custom remote command transports are unsupported.');}
  const mirror=(await git(root,['config','--bool','--get',`remote.${remote}.mirror`]).catch(e=>{if((e as {code?:unknown}).code===1){return '';}throw e;})).trim();
  if(mirror==='true'){throw Error('Mirror remotes are unsupported.');}
  // Inspect the push destination, not a potentially different fetch URL. Do not display credentials.
  const result=await git(root,['ls-remote','--refs','--',urls[0],branchRef,CAPSULE_NOTES_REF],undefined,60000).catch(()=>{throw Error('Unable to inspect the remote push destination. Check Git authentication and access.');});
  const refs=new Map<string,string>();
  for(const line of lines(result)){const [sha,name]=line.split('\t');if(!isGitSha(sha)||![branchRef,CAPSULE_NOTES_REF].includes(name)||refs.has(name)){throw Error('Unexpected remote ref listing.');}refs.set(name,sha);}
  let destination=urls[0];
  try {const url=new URL(destination);url.username='';url.password='';url.search='';url.hash='';destination=url.toString();}
  catch {destination=destination.replace(/^[^@/\\]+@(?=[^:]+:)/,'');}
  return {head:refs.get(branchRef)||'',notes:refs.get(CAPSULE_NOTES_REF)||'',fingerprint:digest(urls[0]),destination};
}
async function checkedPaths(root:string,snapshot:PublishAllSnapshot):Promise<string[]> {
  if(!snapshot.annotations.length){throw Error('No annotations to publish.');}
  if(snapshot.annotations.length>MAX_ANNOTATIONS){throw Error('Publish all supports up to 250 annotations per capsule. Use selective packages for larger workspaces.');}
  if(new Set(snapshot.annotations.map(a=>a.id)).size!==snapshot.annotations.length){throw Error('Duplicate annotation IDs. Repair the records first.');}
  const paths=new Set<string>();
  for(const a of snapshot.annotations){
    if(a.rangeTrackingStatus==='needs-relink'){throw Error('An annotation needs relinking. Repair it in Studio before publishing all.');}
    const absolute=snapshot.filePaths[a.id];
    if(!absolute||!path.isAbsolute(absolute)){throw Error('All annotations must refer to local files.');}
    const relative=path.relative(root,absolute);
    if(!relative||path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep)){throw Error('An annotation is outside this repository. Use selective sharing.');}
    const segments=relative.split(path.sep);
    if(segments.some(s=>s.toLowerCase()==='.git'||/[\r\n\0]/.test(s))){throw Error('Unsupported annotation path.');}
    let current=root;
    for(const segment of segments){current=path.join(current,segment);const stat=await fs.lstat(current).catch(()=>undefined);if(!stat||stat.isSymbolicLink()){throw Error(`Missing file or symbolic link: ${relative}`);}}
    const stat=await fs.stat(absolute);
    if(!stat.isFile()||stat.size>1024*1024){throw Error(`Unsupported or oversized annotated file: ${relative}`);}
    if(await fs.realpath(absolute)!==path.join(root,relative)){throw Error('Annotation path does not resolve inside the selected repository.');}
    if(await fs.realpath((await git(path.dirname(absolute),['rev-parse','--show-toplevel'])).trim())!==root){throw Error('Nested repositories and submodules are unsupported.');}
    paths.add(relative.split(path.sep).join('/'));
  }
  return sorted([...paths]);
}
async function addFiles(root:string,paths:string[],index?:string):Promise<void> {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'vibeit-paths-'));
  try {const file=path.join(tmp,'paths');await fs.writeFile(file,paths.join('\0')+'\0',{mode:0o600});
    await git(root,['--literal-pathspecs','add',`--pathspec-from-file=${file}`,'--pathspec-file-nul'],index);
  } finally {await fs.rm(tmp,{recursive:true,force:true});}
}
async function previewTree(root:string,head:string,paths:string[]):Promise<string> {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'vibeit-index-'));
  try {const index=path.join(tmp,'index');await git(root,['read-tree',head],index);await addFiles(root,paths,index);return (await git(root,['write-tree'],index)).trim();}
  finally {await fs.rm(tmp,{recursive:true,force:true});}
}
function checkMatches(checks:readonly {status:string;path:string;explanation:string}[]):void {
  const bad=checks.filter(c=>c.status!=='matched');
  if(bad.length){throw Error(`${bad.length} annotation(s) do not match the proposed code. ${bad.slice(0,3).map(c=>`${c.path}: ${c.explanation}`).join(' ')}`);}
}
function capsuleFingerprint(c:ReviewCapsule):string {
  return digest(JSON.stringify({contributions:c.contributions,disclosure:c.disclosure}));
}
/** Build a complete proposal without staging, committing or uploading anything. Git may write local blob/tree objects. */
export async function preparePublishAll(root:string,remote:string,snapshot:PublishAllSnapshot,options:CapsuleOptions):Promise<PublishAllPlan> {
  root=await fs.realpath(root);
  const state=await repositoryState(root);
  const remoteInfo=await remoteState(root,remote,state.branchRef);
  if(remoteInfo.head!==state.head){throw Error('The remote branch must already exist and match local HEAD. Push existing commits or reconcile the branch manually, then retry.');}
  if(remoteInfo.notes!==state.notesTip){throw Error('Local and remote Vibe-It notes differ. Use the existing fetch, merge and push tools after reviewing their contents, then retry.');}
  const annotations=[...snapshot.annotations].sort((a,b)=>a.id.localeCompare(b.id));
  const paths=await checkedPaths(root,snapshot);
  const tree=await previewTree(root,state.head,paths);
  const changedPaths=sorted(pathsFrom(await git(root,['diff','--no-renames','--name-only','-z',state.head,tree,'--'])));
  if(changedPaths.some(p=>!paths.includes(p))){throw Error('The proposed tree contains unexpected paths. Nothing was staged.');}
  const patch=await git(root,['diff','--no-ext-diff','--no-textconv','--no-color','--binary','--no-renames',state.head,tree,'--']);
  if(Buffer.byteLength(patch)>MAX_PREVIEW){throw Error('The proposed commit exceeds the 1 MB preview limit. Use the manual workflow.');}
  const checked=await checkAgainstTree(root,state.head,tree,annotations,snapshot.filePaths);checkMatches(checked.checks);
  const capsule=assembleCapsule({id:randomUUID(),title:'All annotations',purpose:'Workspace-wide annotation snapshot',constraints:''},checked,annotations,options);
  serializeCapsule(capsule);
  // Check existing note contents and limits before any mutation. Candidate commit may not exist yet.
  const prior=tree===state.baseTree?await listLocalCapsules(root,state.head):[];
  const priorRaw=prior.length?await git(root,['notes',`--ref=${CAPSULE_NOTES_REF}`,'show',state.head]):'';
  if(Buffer.byteLength(priorRaw)+Buffer.byteLength(serializeCapsule(capsule))+2>2*1024*1024){throw Error('The resulting note exceeds the 2 MB safety limit.');}
  const fingerprint=capsuleFingerprint(capsule);
  if(prior.some(c=>capsuleFingerprint(c)===fingerprint)){throw Error('An identical capsule is already present in the synchronized remote notes at HEAD. Nothing needs to be published.');}
  if(!same(await repositoryState(root),state)){throw Error('Git state changed while preparing the preview. Retry.');}
  return {root,remote,...state,remoteFingerprint:remoteInfo.fingerprint,destination:remoteInfo.destination,paths,changedPaths,tree,patch,capsule,fingerprint,options:{...options}};
}
function samePlan(a:PublishAllPlan,b:PublishAllPlan):boolean {
  return same([a.root,a.remote,a.branchRef,a.head,a.baseTree,a.tree,a.notesTip,a.remoteFingerprint,a.paths,a.changedPaths,a.fingerprint,a.patch],
    [b.root,b.remote,b.branchRef,b.head,b.baseTree,b.tree,b.notesTip,b.remoteFingerprint,b.paths,b.changedPaths,b.fingerprint,b.patch]);
}
/** Run only after the caller has shown and obtained approval of the exact plan. */
export async function executePublishAll(plan:PublishAllPlan,readSnapshot:()=>PublishAllSnapshot):Promise<PublishAllResult> {
  const root=plan.root;
  let phase='rechecking preview';
  let commit=plan.head;
  let codeCommitted=false;
  try {
    const fresh=await preparePublishAll(root,plan.remote,readSnapshot(),plan.options);
    if(!samePlan(plan,fresh)){throw Error('Code, annotations or Git destination changed after preview. Review a new plan.');}
    if(!same(await repositoryState(root),{head:plan.head,branchRef:plan.branchRef,baseTree:plan.baseTree,notesTip:plan.notesTip})){throw Error('Git state changed. Retry.');}
    if(plan.tree!==plan.baseTree){
      phase='staging approved files';
      await addFiles(root,plan.changedPaths);
      if((await git(root,['write-tree'])).trim()!==plan.tree||(await git(root,['rev-parse','HEAD'])).trim()!==plan.head||(await git(root,['symbolic-ref','HEAD'])).trim()!==plan.branchRef){throw Error('The staged tree or branch changed. Inspect Source Control before retrying.');}
      phase='committing approved files';
      await git(root,['commit','-m','Vibe-It: publish all annotations'],undefined,120000);
      commit=(await git(root,['rev-parse','HEAD'])).trim();codeCommitted=true;
      const parents=(await git(root,['rev-list','--parents','-n','1',commit])).trim().split(' ');
      if(!same(parents,[commit,plan.head])||(await git(root,['rev-parse',`${commit}^{tree}`])).trim()!==plan.tree||(await git(root,['symbolic-ref','HEAD'])).trim()!==plan.branchRef){throw Error('The actual commit differs from the approved tree or parent. Nothing was pushed.');}
    }
    phase='verifying all annotations at the commit';
    const snapshot=readSnapshot();const annotations=[...snapshot.annotations].sort((a,b)=>a.id.localeCompare(b.id));
    const checked=await checkAgainstCommit(root,commit,annotations,snapshot.filePaths);checkMatches(checked.checks);
    const actual=assembleCapsule(plan.capsule,checked,annotations,plan.options);
    if(capsuleFingerprint(actual)!==plan.fingerprint){throw Error('Annotations changed during publication. Nothing was pushed.');}
    if(await ref(root,CAPSULE_NOTES_REF)!==plan.notesTip){throw Error('Local capsule notes changed. Nothing was pushed.');}
    const capsule={...plan.capsule,commit};
    phase='saving capsule locally';
    await saveCapsuleLocally(root,capsule);
    const noteTip=await ref(root,CAPSULE_NOTES_REF);
    const noteParents=(await git(root,['rev-list','--parents','-n','1',noteTip])).trim().split(' ');
    if(!same(noteParents,plan.notesTip?[noteTip,plan.notesTip]:[noteTip])){throw Error('The notes history changed unexpectedly. Nothing was pushed.');}
    const changedNotePaths=pathsFrom(await git(root,['diff-tree','--root','--no-commit-id','--no-renames','--name-only','-r','-z',noteTip]));
    if(changedNotePaths.length!==1||changedNotePaths[0].replaceAll('/','')!==commit){throw Error('The notes commit changed unexpected paths. Nothing was pushed.');}
    const saved=await listLocalCapsules(root,commit);
    if(!saved.some(c=>same(c,capsule))){throw Error('The approved capsule is not present in the local note. Nothing was pushed.');}
    phase='checking destination before push';
    const remote=await remoteState(root,plan.remote,plan.branchRef);
    if(remote.head!==plan.head||remote.notes!==plan.notesTip||remote.fingerprint!==plan.remoteFingerprint||await ref(root,CAPSULE_NOTES_REF)!==noteTip||(await git(root,['rev-parse','HEAD'])).trim()!==commit||(await git(root,['symbolic-ref','HEAD'])).trim()!==plan.branchRef){throw Error('Git branch, notes or remote changed. Nothing was pushed.');}
    // Recheck after network inspection; do not push a now-stale approved snapshot.
    const latest=readSnapshot();
    const latestAnnotations=[...latest.annotations].sort((a,b)=>a.id.localeCompare(b.id));
    const latestChecks=await checkAgainstCommit(root,commit,latestAnnotations,latest.filePaths);
    checkMatches(latestChecks.checks);
    if(capsuleFingerprint(assembleCapsule(plan.capsule,latestChecks,latestAnnotations,plan.options))!==plan.fingerprint){throw Error('Annotations changed before push. Nothing was pushed.');}
    if(await ref(root,CAPSULE_NOTES_REF)!==noteTip||(await git(root,['symbolic-ref','HEAD'])).trim()!==plan.branchRef||(await git(root,['rev-parse','HEAD'])).trim()!==commit){throw Error('Git state changed before push. Nothing was pushed.');}
    // Explicit immutable source IDs prevent accidentally pushing a newer local branch or note.
    // Atomic push avoids a half-published branch/notes pair; never fall back to a forced or non-atomic push.
    phase='atomic push';
    await git(root,['push','--atomic','--no-follow-tags','--recurse-submodules=no','--porcelain',plan.remote,`${commit}:${plan.branchRef}`,`${noteTip}:${CAPSULE_NOTES_REF}`],undefined,120000).catch(()=>{throw Error('Push failed or could not be confirmed. Inspect the remote and local Git state before retrying. No force push was attempted.');});
    return {commit,capsuleId:capsule.id,codeCommitted};
  }catch(e){throw Error(`Publish all stopped during ${phase}. ${e instanceof Error?e.message:String(e)} Inspect Source Control and local capsules. Any completed local staging, commit or note is retained; no automatic reset or rollback.`);}
}

export function formatPublishAllPreview(plan:PublishAllPlan):string {
  return [
    'Vibe-It — Publish all annotations', '',`Remote: ${plan.remote}`,`Destination: ${plan.destination}`,`Branch: ${plan.branchRef}`,`Current commit: ${plan.head}`,`Proposed tree: ${plan.tree}`,
    `Annotations: ${plan.capsule.contributions.length}`,`Annotated files: ${plan.paths.length}`,`Files to commit: ${plan.changedPaths.length}`, '',
    'The commit contains complete changed files, including any human edits in those files. Unrelated unstaged files are not included.',
    'No PR is created. Code and the Vibe-It notes reference will be pushed atomically after approval. The remote branch and notes must already match the local baseline.',
    'The capsule below is bound to the new commit if a code commit is needed; its displayed commit is the baseline until then.', '',
    'FILES TO COMMIT',...plan.changedPaths,'','PROPOSED CODE DIFF',plan.patch||'(No code changes; only a notes commit is needed.)','','CAPSULE DATA',JSON.stringify(plan.capsule,null,2)
  ].join('\n');
}

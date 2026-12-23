import * as path from 'node:path';
import * as os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import type { AIAnnotation } from '../sourcePasteModel';
import {exactUniqueLocation, samePosition, ExactPosition} from './exactRelinkCore';
import { CapsuleContribution, CapsuleRange, ReviewCapsule, parseCapsules, serializeCapsule, isGitSha } from './capsuleCore';

const exec = promisify(execFile);
export const CAPSULE_NOTES_REF = 'refs/notes/vibeit';
const MAX_FILE = 1024 * 1024;

async function git(root: string, args: string[], timeout = 10000): Promise<string> {
  const { stdout } = await exec('git', ['-C',root,...args], {encoding:'utf8',windowsHide:true,timeout,maxBuffer:3*1024*1024});
  return stdout.trimEnd();
}
function remoteName(name: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name) || name.includes('..') || name.endsWith('.lock')) {
    throw new Error('Unsupported Git remote name.');
  }
  return name;
}
function normalized(value:string):string {return value.replace(/\r\n/g,'\n');}
function lineOffsets(code:string):number[] {
  const offsets=[0];
  for(let i=0;i<code.length;i++){if(code[i]==='\n'){offsets.push(i+1);}}
  return offsets;
}
function selectRanges(source:string,ranges:CapsuleRange[]):string|null {
  const code=normalized(source),offsets=lineOffsets(code),lines=code.split('\n'),selections:string[]=[];
  for(const range of ranges) {
    const {startLine:s,endLine:e,startCharacter:sc,endCharacter:ec}=range;
    if (![s,e,sc,ec].every(Number.isSafeInteger) || s<0 || e<s || e>=lines.length || sc<0 || ec<0 ||
        sc>lines[s].length || ec>lines[e].length || (s===e && ec<sc)) {return null;}
    selections.push(code.slice(offsets[s]+sc,offsets[e]+ec));
  }
  return selections.join('\n\n');
}
export interface GitCheck {
  id:string;
  path:string;
  status:'matched'|'unmatched'|'relocation-available'|'missing'|'outside-repository'|'unresolved'|'file-too-large'|'binary';
  explanation:string;
  blob?:string;
  ranges?:CapsuleRange[];
  suggestedRange?:ExactPosition;
}
export interface GitCheckResult { root:string; commit:string; checks:GitCheck[]; }
function extractRange(a:AIAnnotation):CapsuleRange[] {
  const ranges=a.ranges?.length?a.ranges:[a.range];
  return ranges.map(r=>({startLine:r.start.line,startCharacter:r.start.character,endLine:r.end.line,endCharacter:r.end.character}));
}
/**
 * Conservative association: every selected region must match the exact bytes
 * from the committed file at HEAD (after newline normalization). This is not
 * evidence of authorship or of which commit introduced the code.
 */
export async function checkAgainstCommit(root:string, commit:string,
    annotations: readonly AIAnnotation[], filePaths:Record<string,string>):Promise<GitCheckResult> {
  return checkAgainstSnapshot(root,commit,commit,annotations,filePaths);
}

/** Preview a staged tree without moving HEAD. The result is not a publishable commit check. */
export async function checkAgainstTree(root:string,head:string,tree:string,
    annotations:readonly AIAnnotation[],filePaths:Record<string,string>):Promise<GitCheckResult> {
  if(!isGitSha(tree)||await git(root,['cat-file','-t',tree])!=='tree'){throw new Error('Invalid candidate tree.');}
  return checkAgainstSnapshot(root,head,tree,annotations,filePaths);
}

async function checkAgainstSnapshot(root:string,commit:string,snapshot:string,
    annotations:readonly AIAnnotation[],filePaths:Record<string,string>):Promise<GitCheckResult> {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(commit)) {throw new Error('Invalid commit ID.');}
  const resolvedRoot=await fs.realpath(root);
  const head=await git(root,['rev-parse','HEAD']);
  if (head!==commit) {throw new Error('HEAD changed. Recheck the selected contributions before publishing.');}
  const checks:GitCheck[]=[];
  for(const annotation of annotations) {
    const absolute=filePaths[annotation.id];
    const relative=absolute?path.relative(resolvedRoot,await fs.realpath(absolute).catch(()=>path.resolve(absolute))):'..';
    const posix=relative.split(path.sep).join('/');
    const item:GitCheck={id:annotation.id,path:posix,status:'outside-repository',explanation:'This annotation is not in this Git repository.'};
    checks.push(item);
    if(!absolute || relative==='.' || relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||posix.includes('\0')) {continue;}
    let blob:string;
    try {blob=await git(root,['rev-parse',`${snapshot}:${posix}`]);}
    catch {item.status='missing';item.explanation='This file is absent from the selected commit.';continue;}
    if(!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(blob)) {item.status='missing';item.explanation='The committed file does not have a readable blob ID.';continue;}
    const type=await git(root,['cat-file','-t',blob]);
    if(type!=='blob'){item.status='missing';item.explanation='The committed path is not a regular file.';continue;}
    const size=Number(await git(root,['cat-file','-s',blob]));
    if(!Number.isFinite(size)||size>MAX_FILE){item.status='file-too-large';item.explanation='Committed file exceeds the 1 MB matching limit.';continue;}
    // Do not trim the blob: trailing newlines may belong to an annotation.
    const {stdout:fileText}=await exec('git',['-C',root,'show',`${snapshot}:${posix}`],
      {encoding:'utf8',windowsHide:true,timeout:10000,maxBuffer:3*1024*1024});
    if(fileText.includes('\0')){item.status='binary';item.explanation='Binary files cannot be matched.';continue;}
    const ranges=extractRange(annotation), actual=selectRanges(fileText,ranges);
    const recorded=normalized(annotation.fullText);
    if(annotation.rangeTrackingStatus==='needs-relink'||actual===null||actual!==recorded){
      // Only a single exact, unique fragment can be relinked. Multi-range
      // annotations need manual inspection; splitting on '\n\n' is unsafe.
      const candidate=ranges.length===1?exactUniqueLocation(fileText,recorded):undefined;
      let localMatches=false;
      if(candidate){
        const working=await fs.readFile(absolute,'utf8').catch(()=>undefined);
        const local=working?exactUniqueLocation(working,recorded):undefined;
        localMatches=!!local&&samePosition(candidate,local);
      }
      if(candidate&&localMatches){
        item.status='relocation-available';item.suggestedRange=candidate;
        item.explanation=`The exact recorded text occurs once at HEAD (line ${candidate.startLine+1}). Review and approve the proposed relink; nothing has been changed.`;
      } else if(annotation.rangeTrackingStatus==='needs-relink') {
        item.status='unresolved';item.explanation='Annotation needs manual repair: no unambiguous exact match in HEAD and the working file.';
      } else {
        item.status='unmatched';item.explanation='Recorded text or range does not match HEAD. No safe unique relocation was found; inspect this contribution in Studio.';
      }
      continue;
    }
    // A committed snapshot match is not enough if the same region has been
    // changed locally since the annotation was last recorded.
    let currentText:string;
    try {currentText=await fs.readFile(absolute,'utf8');}
    catch {item.status='unmatched';item.explanation='The file is no longer readable in the workspace.';continue;}
    if(selectRanges(currentText,ranges)!==recorded){item.status='unmatched';item.explanation='HEAD contains the recorded code, but the working file no longer matches that range. Commit or restore changes before sharing.';continue;}
    item.status='matched';item.blob=blob;item.ranges=ranges;
    item.explanation='Selected ranges match the file at HEAD. This does not establish authorship or which commit introduced the changes.';
  }
  return {root:resolvedRoot,commit,checks};
}

export interface CapsuleOptions { prompts:boolean; revisionCode:boolean; }
export function assembleCapsule(draft:{id:string;title:string;purpose:string;constraints:string},
    checked:GitCheckResult, annotations:readonly AIAnnotation[], options:CapsuleOptions):ReviewCapsule {
  const matched=new Map(checked.checks.filter(c=>c.status==='matched').map(c=>[c.id,c]));
  if(!annotations.length||annotations.some(a=>!matched.has(a.id))){throw new Error('Every selected annotation must match the committed code before it can be published.');}
  const contributions:CapsuleContribution[]=annotations.map(a=>{
    const c=matched.get(a.id)!;
    const entry:CapsuleContribution={id:a.id,path:c.path,blob:c.blob!,ranges:c.ranges!,
      contentHash:createHash('sha256').update(a.fullText).digest('hex'),agent:a.source.tool||'Unknown',model:a.source.model||null,
      provenance:a.source.provenanceStatus||'unknown',verificationStatus:a.verificationStatus,
      promptCount:a.versions.filter(v=>!!v.source.prompt).length,revisionCount:a.versions.length};
    if(options.prompts){
      entry.prompts=[...new Set([a.source.prompt,...(a.source.relatedPrompts||[]).map(x=>x.prompt),...a.versions.flatMap(v=>[v.source.prompt,...(v.source.relatedPrompts||[]).map(x=>x.prompt)])])]
        .filter((p):p is string=>typeof p==='string'&&!!p.trim());
    }
    if(options.prompts||options.revisionCode){
      entry.revisions=a.versions.map(v=>({version:v.version,recordedAt:v.recordedAt.toISOString(),
        source:v.source.tool||'Unknown',model:v.source.model,provenance:v.source.provenanceStatus||'unknown',
        ...(options.prompts&&v.source.prompt?{prompt:v.source.prompt}:{}),
        ...(options.revisionCode?{code:v.fullText}:{})}));
    }
    return entry;
  });
  return {schema:'vibeit.review-capsule',version:1,id:randomUUID(),packageId:draft.id,
    createdAt:new Date().toISOString(),commit:checked.commit,title:draft.title,purpose:draft.purpose,
    constraints:draft.constraints,contributions,disclosure:{prompts:options.prompts,revisionCode:options.revisionCode},
    warning:'Git matching confirms selected text exists at a commit; it does not prove AI authorship, tests, or the commit that introduced the change.'};
}

async function withPrivateFile<T>(contents:string, fn:(temp:string)=>Promise<T>):Promise<T> {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vibeit-capsule-'));
  const name=path.join(dir,'record.jsonl');
  try {await fs.writeFile(name,contents+'\n',{encoding:'utf8',mode:0o600});return await fn(name);}
  finally {await fs.rm(dir,{recursive:true,force:true});}
}
async function getNote(root:string,ref:string,commit:string):Promise<string> {
  try {return await git(root,['notes',`--ref=${ref}`,'show',commit]);}
  catch(error) {
    // A missing note is expected. Distinguish it from a malformed repository.
    const exists=await git(root,['show-ref','--verify',ref]).then(()=>true,()=>false);
    if(!exists){return '';}
    const hasNote=await git(root,['notes',`--ref=${ref}`,'list',commit]).then(x=>!!x,()=>false);
    if(!hasNote){return '';}
    throw error;
  }
}
export async function saveCapsuleLocally(root:string,capsule:ReviewCapsule):Promise<void> {
  const current=await git(root,['rev-parse','HEAD']);
  if(current!==capsule.commit){throw new Error('HEAD moved after the capsule was prepared. Verify again.');}
  const old=await getNote(root,CAPSULE_NOTES_REF,capsule.commit);
  const parsed=parseCapsules(old);
  if(parsed.some(x=>x.id===capsule.id)){throw new Error('This capsule is already saved in Git.');}
  const record=serializeCapsule(capsule);
  await withPrivateFile(record,async file=>{
    await git(root,['notes',`--ref=${CAPSULE_NOTES_REF}`,old?'append':'add','-F',file,capsule.commit]);
  });
}
export async function listLocalCapsules(root:string,commit:string):Promise<ReviewCapsule[]> {
  const output=await getNote(root,CAPSULE_NOTES_REF,commit);
  return parseCapsules(output);
}
export async function listRemotes(root:string):Promise<string[]> {
  return (await git(root,['remote'])).split(/\r?\n/).filter(Boolean).map(remoteName);
}
/** A remote is never contacted without a separate explicit UI action. */
export async function pushCapsules(root:string,remote:string):Promise<string> {
  remote=remoteName(remote);
  if(!(await listRemotes(root)).includes(remote)){throw new Error('Remote does not exist.');}
  if(!(await git(root,['show-ref','--verify',CAPSULE_NOTES_REF]).then(()=>true,()=>false))){throw new Error('No local capsules to publish.');}
  try {return await git(root,['push','--porcelain',remote,`${CAPSULE_NOTES_REF}:${CAPSULE_NOTES_REF}`],120000);}
  catch(error){throw new Error('Git rejected the capsule push. Remote capsules may have changed or you may lack permission. Fetch shared capsules and reconcile changes before trying again. Git never force-pushes them. '+String(error));}
}
function remoteRef(remote:string):string{return `refs/notes/vibeit-fetched/${remoteName(remote)}`;}
/** Fetch ONLY the dedicated notes ref into a tool-owned ref; working files stay untouched. */
export async function fetchCapsules(root:string,remote:string):Promise<string> {
  remote=remoteName(remote);
  if(!(await listRemotes(root)).includes(remote)){throw new Error('Remote does not exist.');}
  await git(root,['fetch','--no-tags',remote,`+${CAPSULE_NOTES_REF}:${remoteRef(remote)}`],120000);
  return remoteRef(remote);
}
export async function listFetchedCapsules(root:string,remote:string,commit:string):Promise<ReviewCapsule[]> {
  const note=await getNote(root,remoteRef(remote),commit);
  return parseCapsules(note);
}
/** Merge the explicitly fetched notes into local notes. Git union preserves both lines. */
export async function mergeFetchedCapsules(root:string,remote:string):Promise<void> {
  const ref=remoteRef(remote);
  if(!(await git(root,['show-ref','--verify',ref]).then(()=>true,()=>false))){throw new Error('Fetch shared capsules first.');}
  await git(root,['notes',`--ref=${CAPSULE_NOTES_REF}`,'merge','-s','union',ref]);
}

export interface CapsuleCommit {commit:string;subject?:string;date?:string;}
/** List local note targets only. No fetch, checkout, merge, or remote contact. */
export async function listCapsuleCommits(root:string,remote?:string):Promise<{commits:CapsuleCommit[];omitted:number}> {
  const ref=remote===undefined?CAPSULE_NOTES_REF:remoteRef(remote);
  const listed=await git(root,['notes',`--ref=${ref}`,'list']);
  const hashes=new Set<string>();
  for(const line of listed.split(/\r?\n/).filter(Boolean)){
    const parts=line.split(' ');if(parts.length!==2||!parts.every(isGitSha))throw Error('Unexpected Git notes listing.');hashes.add(parts[1]);
  }
  if(!hashes.size)return {commits:[],omitted:0};
  // Prefer locally reachable commits in Git's traversal order. Other note targets
  // may be from shallow clones or deleted branches; keep their IDs discoverable.
  const log=await git(root,['log','--all','--max-count=2000','--format=%H%x09%cs%x09%s']).catch(()=>'');
  const commits:CapsuleCommit[]=[];
  for(const line of log.split(/\r?\n/)){
    const [commit,date,...subject]=line.split('\t');if(!hashes.delete(commit))continue;
    commits.push({commit,date,subject:subject.join(' ').slice(0,300)});
  }
  for(const commit of hashes)commits.push({commit});
  const limit=500;return {commits:commits.slice(0,limit),omitted:Math.max(0,commits.length-limit)};
}
/** Inspect a chosen historical note. Reject a record claiming another commit. */
export async function inspectCapsulesAtCommit(root:string,commit:string,remote?:string):Promise<ReviewCapsule[]> {
  if(!isGitSha(commit))throw Error('Invalid commit ID.');
  const entries=remote===undefined?await listLocalCapsules(root,commit):await listFetchedCapsules(root,remote,commit);
  if(entries.some(c=>c.commit.toLowerCase()!==commit.toLowerCase()))throw Error('A capsule does not match the selected note target. The note was not modified.');
  return entries;
}

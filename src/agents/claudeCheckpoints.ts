import * as path from 'node:path';
import {AgentEvent,safeWorkspaceFile,validAgentEvent} from './eventSchema';
import {normalizeFileTools} from './fileToolCore';
import {replayClaudeFileOperation} from '../claudeOperationTrace';
export interface VerifiedCheckpoint {id:string;file:string;before:string;after:string;at:number;preAt:number}
const normalize=(s:string)=>s.replace(/\r\n?/g,'\n');
/** A successful native tool is not enough: both independently observed disk
 * snapshots must agree with the exact explicit operation. No shell attribution. */
export function verifiedClaudeCheckpoints(events:readonly AgentEvent[],root:string,consumed:ReadonlySet<string>,since:number,now=Date.now()):VerifiedCheckpoint[]{
 const result:VerifiedCheckpoint[]=[];const ids=new Map<string,string>();const conflicts=new Set<string>();
 for(const event of events){
  if(!validAgentEvent(event)||event.provider!=='claude'||event.kind!=='tool'||!event.checkpoint||event.at<since||now-event.at>180_000||event.at>now+5000||consumed.has(event.id))continue;
  const fingerprint=JSON.stringify({...event,at:0});const prior=ids.get(event.id);if(prior!==undefined){if(prior!==fingerprint)conflicts.add(event.id);continue;}ids.set(event.id,fingerprint);
  const cwdRel=path.relative(path.resolve(root),path.resolve(event.cwd));if(cwdRel==='..'||cwdRel.startsWith('..'+path.sep)||path.isAbsolute(cwdRel))continue;
  const operations=normalizeFileTools(event.tool??'',event.input);if(operations.length!==1)continue;
  const op=operations[0],file=safeWorkspaceFile(root,path.relative(root,path.resolve(event.cwd,op.file)));if(!file)continue;
  const {before,after,preAt}=event.checkpoint;
  if(before===after||replayClaudeFileOperation(before,op.name,op.input)!==normalize(after))continue;
  result.push({id:event.id,file,before,after,at:event.at,preAt});
 }
 return result.filter(x=>!conflicts.has(x.id)).sort((a,b)=>a.at-b.at);
}

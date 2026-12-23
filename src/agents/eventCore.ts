/** Stable compatibility facade and exact session-scoped matching. */
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {matchClaudeOperationTrace,ClaudeFileOperation} from '../claudeOperationTrace';
import {legacyModelSlot,ModelIdentity,validateModelIdentity} from '../providers/modelIdentity';
import {providers,ProviderId} from '../providers/registry';
import {AgentEvent,AgentTrace,validAgentEvent,safeWorkspaceFile} from './eventSchema';
import {adapterFor} from '../providers/adapters';
export {AgentEvent,AgentName,AgentTrace,validAgentEvent,safeWorkspaceFile} from './eventSchema';
export {normalizeFileTool,normalizeFileTools,NormalizedFileTool} from './fileToolCore';
/** The stream is per-workspace. A prompt is only linked to a later successful tool
 * event from the SAME session. A tool is only attributed if its file write/edit
 * deterministically replays onto the exact observed before/after contents. */
export function matchAgentEvents(before: string, after: string, filename: string, workspaceRoot: string, events: readonly AgentEvent[], consumed: ReadonlySet<string>, now = Date.now(), observedAt?:number, conflict?:()=>void): AgentTrace | undefined {
  const target = safeWorkspaceFile(workspaceRoot, path.isAbsolute(filename) ? path.relative(workspaceRoot,filename) : filename);
  const samePath=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
  if (!target || !path.isAbsolute(filename) || !samePath(path.resolve(filename),target)) {return undefined;}
  const prompts = new Map<string,{prompt:string;at:number}>();
  const models = new Map<string,{value:ModelIdentity;at:number}>();
  const candidatesBySession = new Map<string,{provider:ProviderId;ops:ClaudeFileOperation[]}>();
  const seen = new Map<string,AgentEvent>();
  for (const event of events) {
    if (!validAgentEvent(event)) {continue;}
    const cwdRel=path.relative(path.resolve(workspaceRoot),path.resolve(event.cwd));
    if (cwdRel==='..'||cwdRel.startsWith('..'+path.sep)||path.isAbsolute(cwdRel)) {continue;}
    if (event.at > now+5000 || now-event.at > 180_000) {continue;}
    const prior=seen.get(event.id);
    if(prior){
      if(event.provider==='claude'&&JSON.stringify({...prior,at:0})===JSON.stringify({...event,at:0}))continue;
      conflict?.();return undefined;
    }
    seen.set(event.id,event);
    const skey = JSON.stringify([event.provider,event.session,event.turn??null,event.agent??null]);
    if (event.kind==='prompt') {
      // A new prompt starts a new turn; previous-turn model evidence is stale.
      models.delete(skey);
      prompts.delete(skey);
      if (typeof event.prompt==='string' && event.prompt.trim()) {prompts.set(skey,{prompt:event.prompt.slice(0,16000),at:event.at});}
      continue;
    }
    if (event.kind==='model') {
      const model=validateModelIdentity({id:event.model,kind:event.modelKind??'unqualified'});
      if(model && !event.modelFailed && prompts.has(skey) && prompts.get(skey)!.at<=event.at){models.set(skey,{value:model,at:event.at});}else{models.delete(skey);}
      continue;
    }
    if (consumed.has(event.id)||(observedAt!==undefined&&event.at<observedAt-5000)) {continue;}
    const p = prompts.get(skey) ?? ((event.provider==='cursor'||event.provider==='claude') ? {prompt:'',at:event.at} : undefined);
    if (!p || p.at>event.at || event.at-p.at>180_000) {continue;}
    const normalized=adapterFor(event.provider).operations(event);
    const resolved=normalized.map(op=>({op,dest:safeWorkspaceFile(workspaceRoot,path.relative(workspaceRoot,path.resolve(event.cwd,op.file)))}));
    if(resolved.some(x=>!x.dest)||new Set(resolved.map(x=>process.platform==='win32'?x.dest?.toLowerCase():x.dest)).size!==resolved.length)continue;
    const matching=resolved.find(x=>x.dest!==undefined&&samePath(x.dest,target));
    if(!matching)continue;
    const {op}=matching;
    // Preserve old operation IDs for single-file operations. Multi-file events
    // use stable per-target IDs so consuming one file does not consume the others.
    const id=resolved.length>1?'vibeit:multi:'+createHash('sha256').update(JSON.stringify([event.id,path.relative(workspaceRoot,target)])).digest('hex'):event.id;
    if(consumed.has(id))continue;
    const group=candidatesBySession.get(skey) ?? {provider:event.provider,ops:[]};
    const observed=validateModelIdentity({id:event.model,kind:event.modelKind??'unqualified'});
    const previous=models.get(skey);
    const identity=observed??(previous&&previous.at<=event.at?previous.value:undefined);
    group.ops.push({id,timestamp:event.at,prompt:p.prompt,model:legacyModelSlot(identity),modelIdentity:identity,toolName:op.name,input:op.input,checkpoint:event.checkpoint});
    candidatesBySession.set(skey,group);
  }
  const matches: Array<{provider:AgentEvent['provider'];ops:ClaudeFileOperation[]}> = [];
  for (const {provider,ops} of candidatesBySession.values()) {
    let blocked=false;
    const trace = matchClaudeOperationTrace(before,after,ops,6,()=>{blocked=true;});
    if(blocked){conflict?.();return undefined;}
    if(trace){
      const identities=new Set(trace.operations.map(o=>JSON.stringify([o.modelIdentity??null,o.model??null])));
      if(identities.size!==1){conflict?.();return undefined;}
      matches.push({provider,ops:trace.operations});
    }
  }
  // Even two plausible exact replays are ambiguous authorship (parallel agents).
  if (matches.length!==1) {if(matches.length>1)conflict?.();return undefined;}
  const match = matches[0];
  const last = match.ops[match.ops.length-1];
  return {
    tool:providers[match.provider].name, prompt:last.prompt, model:last.model, modelIdentity:last.modelIdentity,
    operationId:last.id, operationIds:match.ops.map(op=>op.id),
    relatedPrompts:match.ops.map(op=>({operationId:op.id,prompt:op.prompt,model:op.model})),
    checkpointVerified:match.ops.every(op=>!!op.checkpoint),
    reason:`Exact ${match.provider} hook operation replay (${match.ops.length} operation(s)) matched the observed before/after file contents.`,
  };
}

import {replayCursorInsertions} from './agents/cursorInsertionReplay';
import type {ClaudeCheckpoint} from './agents/eventSchema';
import type {ModelIdentity} from './providers/modelIdentity';
import {replaySingleFilePatch} from './agents/patchReplay';
/** Replay a bounded chain of Claude file operations against exact file contents.
 * Never infer attribution from timestamps or matching filenames alone.
 */
export interface ClaudeFileOperation {
  id: string;
  timestamp: number;
  prompt: string;
  model?: string;
  modelIdentity?: ModelIdentity;
  toolName: string;
  input: Record<string, unknown>;
  checkpoint?:ClaudeCheckpoint;
}
export interface ClaudeOperationTrace {
  operations: ClaudeFileOperation[];
  intermediateTexts: string[];
}

function normalize(s: string): string { return s.replace(/\r\n?/g, '\n'); }

export function replayClaudeFileOperation(before: string, toolName: string, input: Record<string, unknown>): string | undefined {
  let current = normalize(before);
  if (toolName === 'Patch') {
    return typeof input.patch==='string' ? replaySingleFilePatch(before,input.patch) : undefined;
  }
  if(toolName==='AddFile')return current===''&&typeof input.content==='string'?normalize(input.content):undefined;
  if (toolName === 'Write') {
    if (typeof input.content !== 'string') {return undefined;}
    return normalize(input.content);
  }
  if (toolName !== 'Edit' && toolName !== 'MultiEdit') {return undefined;}
  const edits: unknown[] = toolName === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits : []) : [input];
  if (!edits.length) {return undefined;}
  for (const item of edits) {
    if (!item || typeof item !== 'object') {return undefined;}
    const edit = item as Record<string, unknown>;
    if (typeof edit.old_string !== 'string' || typeof edit.new_string !== 'string' || !edit.old_string) {return undefined;}
    const oldText = normalize(edit.old_string);
    const replacement = normalize(edit.new_string);
    const first = current.indexOf(oldText);
    if (first === -1) {return undefined;}
    // Claude's Edit tool fails on ambiguous old_string without replace_all;
    // avoid making up which occurrence was changed.
    if (edit.replace_all !== true && current.indexOf(oldText, first + 1) !== -1) {return undefined;}
    current = edit.replace_all === true ? current.split(oldText).join(replacement) : current.slice(0, first) + replacement + current.slice(first + oldText.length);
  }
  return current === normalize(before) ? undefined : current;
}

/** Find an unambiguous shortest chain ending at the observed file text.
 * Operations must be in their original transcript order; skipped operations are allowed
 * because a transcript may include failed attempts or operations on other intermediate states.
 * A chain whose source operation IDs differ from another equally valid chain is ambiguous.
 */
export function matchClaudeOperationTrace(before: string, after: string, candidates: readonly ClaudeFileOperation[], maxDepth = 6, onBlocked?:()=>void): ClaudeOperationTrace | undefined {
  const target = normalize(after);
  const start = normalize(before);
  if (target === start) {return undefined;}
  const ordered = [...candidates].sort((a,b)=>a.timestamp-b.timestamp);
  if (ordered.length > 60) {onBlocked?.();return undefined;}
  let visited=0,exhausted=false;
  // Check uniqueness at each depth before exploring a longer chain. The old DFS
  // could reject an unambiguous shorter operation after seeing two long paths.
  for(let depth=1;depth<=Math.min(maxDepth,ordered.length);depth++){
    let found:ClaudeOperationTrace|undefined,ambiguous=false;
    function search(index:number,content:string,ops:ClaudeFileOperation[],texts:string[]):void{
      if(ambiguous||exhausted)return;
      if(++visited>3000){exhausted=true;return;}
      if(content===target&&ops.length){
        if(ops.length!==depth)return;
        if(!found)found={operations:[...ops],intermediateTexts:[...texts]};
        else if(JSON.stringify(ops.map(o=>o.id))!==JSON.stringify(found.operations.map(o=>o.id)))ambiguous=true;
        return;
      }
      if(ops.length===depth)return;
      for(let i=index;i<ordered.length;i++){
        const operation=ordered[i];
        if(operation.checkpoint&&normalize(operation.checkpoint.before)!==content)continue;
        const next=operation.toolName==='CursorInsertions'?replayCursorInsertions(content,target,operation.input):replayClaudeFileOperation(content,operation.toolName,operation.input);
        if(next===undefined||next===content||(operation.checkpoint&&normalize(operation.checkpoint.after)!==next))continue;
        search(i+1,next,[...ops,operation],[...texts,next]);
        if(ambiguous||exhausted)return;
      }
    }
    search(0,start,[],[]);
    if(exhausted||ambiguous){onBlocked?.();return undefined;}
    if(found)return found;
  }
  return undefined;
}

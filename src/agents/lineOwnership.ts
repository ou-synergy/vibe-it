import {classifyLines,OffsetSpan,subtractSpans,visibleSpans} from './fineProvenance';
export type OwnershipKind='ai-only'|'multi-ai'|'possible-mix'|'conflict';
export interface OwnershipLine {line:number;kind:OwnershipKind;sources:string[];unknown:boolean;recentUnverified:boolean}
/** Only AI evidence establishes live ownership. Unknown text may be human,
 * uncaptured AI or another tool; it never receives a human attribution.
 * Inputs are conflict-trimmed by the renderer's sweep. */
export function ownershipLines(text:string,ai:readonly {span:OffsetSpan;source:string}[],conflicts:readonly OffsetSpan[]=[],recent:readonly OffsetSpan[]=[]):OwnershipLine[]{
 const aiLines=new Map(classifyLines(text,ai).map(l=>[l.line,l]));
 const conflictLines=new Set(classifyLines(text,conflicts.map(span=>({span,source:'Conflict'}))).map(l=>l.line));
 const recentUnknown=visibleSpans(text,subtractSpans(recent,[...ai.map(c=>c.span),...conflicts]));
 const recentLines=new Set(classifyLines(text,recentUnknown.map(span=>({span,source:'Unverified edit'}))).map(l=>l.line));
 // Do not decorate wholly untracked lines, even if they were recently edited.
 return [...new Set([...aiLines.keys(),...conflictLines])].sort((a,b)=>a-b).map(line=>{
  const a=aiLines.get(line),unknown=!a||a.kind==='mixed';
  const kind:OwnershipKind=conflictLines.has(line)?'conflict':unknown?'possible-mix':a!.sources.length>1?'multi-ai':'ai-only';
  return {line,kind,sources:a?.sources??[],unknown,recentUnverified:recentLines.has(line)};
 });
}

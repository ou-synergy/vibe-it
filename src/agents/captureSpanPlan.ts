import {editorDelta,fineDelta,intersectSpans,lineRunsForSpans,mergeSpans,OffsetSpan,projectSpans,visibleSpans,offsetPosition} from './fineProvenance';
import {CaptureSource,continuityForGroups} from './sourceContinuity';
import {Observation,reconcileSpanObservations} from './observedTransitions';

export type EvidenceIdentity=CaptureSource&{operationId?:string;operationIds?:string[]};
/** Context ranges must come from the actual surviving spans, not a second,
 * independently aligned line diff. Equal/repeated lines can align differently. */
export function observedAddedSpans(observation:Observation):OffsetSpan[]{
 const {before,after,edits}=observation;
 // Invalid supplied editor offsets are not silently treated as exact offsets.
 const delta=edits?.length?(editorDelta(before,after,edits)??fineDelta(before,after)):fineDelta(before,after);
 return visibleSpans(after,delta?.added??[]);
}

/** An exact single-line editor replacement establishes where an edit occurred,
 * even when repeated text prevents a precise ownership delta. Such context is
 * a notice, never an ownership span. Broad file replacements do not qualify. */
export function unresolvedEditLines(observation:Observation,claimed:readonly OffsetSpan[]):number[]{
 const {before,after,edits}=observation;
 if(!edits?.length||!editorDelta(before,after,edits))return [];
 const ownedLines=new Set(lineRunsForSpans(after,claimed).flatMap(r=>Array.from({length:r.endLine-r.startLine+1},(_,i)=>r.startLine+i)));
 const lines=new Set<number>();let shift=0;
 for(const e of [...edits].sort((a,b)=>a.rangeOffset-b.rangeOffset)){
  const old=before.slice(e.rangeOffset,e.rangeOffset+e.rangeLength),start=e.rangeOffset+shift;
  shift+=e.text.length-e.rangeLength;
  if(old===e.text||!e.text.trim()||/[\r\n]/.test(old)||/[\r\n]/.test(e.text))continue;
  const line=offsetPosition(after,start).line;
  if(!ownedLines.has(line))lines.add(line);
 }
 return [...lines].sort((a,b)=>a-b);
}

/** Preserve independently verified operations, including historical-only edits.
 * Whole-burst fallback is limited to longer streaming bursts and cannot revive
 * rejected duplicate evidence or bridge discontinuities. */
export async function planCaptureSpans<T extends EvidenceIdentity>(observations:readonly Observation[],finalText:string,match:(o:Observation)=>Promise<T|undefined>,isBlocked?:(o:Observation)=>boolean){
 if(!observations.length||observations.at(-1)?.after!==finalText||observations.some((o,i)=>i>0&&observations[i-1].after!==o.before))return [];
 let hadCandidate=false,blocked=false;
 const groups=await reconcileSpanObservations(observations,finalText,async o=>{
  const found=await match(o);if(found)hadCandidate=true;if(isBlocked?.(o))blocked=true;return found;
 },isBlocked);
 if(groups.length){
  const continuity=continuityForGroups(observations,groups);
  return groups.map(g=>{
   const continuitySpans=continuity.get(g)??[];
   const all=[...g.spans,...continuitySpans];
   // Notices are tied to the final exact document version; do not carry a
   // possibly stale line context through later edits.
   const unresolvedLines=g.startIndex===g.endIndex&&g.endIndex===observations.length-1?unresolvedEditLines(g.observation,all):[];
   return {...g,continuitySpans,unresolvedLines,ranges:lineRunsForSpans(finalText,all)};
  });
 }
 if(hadCandidate||blocked||observations.some(o=>o.projectionOnly)||observations.length<=8)return [];
 const observation={before:observations[0].before,after:finalText,at:observations[0].at};
 if(observation.before===observation.after)return [];
 const found=await match(observation);if(!found||isBlocked?.(observation))return [];
 // A whole-burst match may claim only net additions that also survive the
 // observed transitions; no whole-file or line-wide fallback.
 let surviving:OffsetSpan[]=[];
 for(const o of observations){const delta=o.edits?.length?(editorDelta(o.before,o.after,o.edits)??fineDelta(o.before,o.after)):fineDelta(o.before,o.after);if(!delta)return [];
  surviving=mergeSpans([...projectSpans(surviving,delta),...delta.added]);
 }
 const spans=visibleSpans(finalText,intersectSpans(observedAddedSpans(observation),surviving));
 return [{match:found,spans,continuitySpans:[] as OffsetSpan[],unresolvedLines:[] as number[],ranges:lineRunsForSpans(finalText,spans),observation,startIndex:0,endIndex:observations.length-1}];
}

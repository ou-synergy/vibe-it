import {editorDelta,fineDelta,exactInsertionSequenceSpans,intersectSpans,mergeSpans,OffsetSpan,projectSpans,subtractSpans,visibleSpans} from './fineProvenance';
import {sameCaptureSource} from './ownership';
import type {Observation} from './observedTransitions';
import type {ModelIdentity} from '../providers/modelIdentity';
export interface CaptureSource {tool?:string;model?:string;modelIdentity?:ModelIdentity}
export interface PriorClaim {span:OffsetSpan;source:CaptureSource}
export const CONTINUITY_NOTE='Same-source continuity: prior attributed text and a matched edit have the same recorded source. Exact generating operation and prompt for these spans are unresolved.';
interface Group<T extends CaptureSource>{match:T;startIndex:number;endIndex:number;observation:Observation;spans:OffsetSpan[]}
const deltaFor=(o:Observation)=>o.edits?.length?(editorDelta(o.before,o.after,o.edits)??fineDelta(o.before,o.after)):fineDelta(o.before,o.after);

/** Recover source-level coverage (not operation-level credit) only inside an
 * exactly observed replacement whose old text was entirely attributed to the
 * same recorded source. Without exact editor coordinates, only an entirely
 * same-source file qualifies. Ambiguous alignment cannot create human credit. */
export function recoverSameSource(o:Observation,prior:readonly PriorClaim[],source:CaptureSource):OffsetSpan[]{
 if(!source.tool||!prior.length||o.projectionOnly||o.before===o.after)return [];
 const delta=deltaFor(o);if(!delta)return [];
 const same=mergeSpans(prior.filter(c=>sameCaptureSource(c.source,source)).map(c=>c.span));
 const other=mergeSpans(prior.filter(c=>!sameCaptureSource(c.source,source)).map(c=>c.span));
 if(!same.length)return [];
 const edits=o.edits?.length?(editorDelta(o.before,o.after,o.edits)?[...o.edits].sort((a,b)=>a.rangeOffset-b.rangeOffset):[]):[{rangeOffset:0,rangeLength:o.before.length,text:o.after}];
 let shift=0;const recovered:OffsetSpan[]=[];
 for(const e of edits){
  const old={start:e.rangeOffset,end:e.rangeOffset+e.rangeLength},next={start:e.rangeOffset+shift,end:e.rangeOffset+shift+e.text.length};shift+=e.text.length-e.rangeLength;
  if(!e.rangeLength||!e.text.trim()||o.before.slice(old.start,old.end)===e.text||!o.before.slice(old.start,old.end).trim())continue;
  if(intersectSpans([old],other).length||subtractSpans([old],same).some(s=>/\S/u.test(o.before.slice(s.start,s.end))))continue;
  recovered.push(...visibleSpans(o.after,subtractSpans([next],[...delta.added,...projectSpans(same,delta)])));
 }
 return mergeSpans(recovered);
}
/** Carry actor-level claims through the same observed sequence used for replay.
 * A grouped transition can contribute its exact net delta, but does not gain
 * continuity coverage across unverified intermediate notification boundaries. */
export function continuityForGroups<T extends CaptureSource>(observations:readonly Observation[],groups:readonly Group<T>[]):Map<Group<T>,OffsetSpan[]>{
 const result=new Map<Group<T>,OffsetSpan[]>();
 if(observations.length===1&&!observations[0]?.priorClaims?.length)return result;
 let claims:PriorClaim[]=(observations[0]?.priorClaims??[]).map(c=>({span:{...c.span},source:{...c.source}}));
 const delta=observations.map(deltaFor);let budget=500_000;const byStart=new Map(groups.map(g=>[g.startIndex,g]));
 function project(claims:PriorClaim[],i:number):PriorClaim[]{const d=delta[i];budget-=claims.length*((d?.equal.length??0)+1);return d&&budget>=0?claims.flatMap(c=>projectSpans([c.span],d).map(span=>({span,source:c.source}))):[];}
 for(let i=0;i<observations.length;){
  const g=byStart.get(i);if(!g){claims=project(claims,i);i++;continue;}
  const o=observations[i],same=g.startIndex===g.endIndex;
  const extra=same&&budget>=0?recoverSameSource(o,claims,g.match):[];
  let surviving=extra;for(let j=g.endIndex+1;j<observations.length&&surviving.length;j++)surviving=delta[j]?projectSpans(surviving,delta[j]!):[];
  result.set(g,visibleSpans(observations.at(-1)!.after,surviving));
  for(let j=i;j<=g.endIndex;j++)claims=project(claims,j);
  const d=same?delta[i]:fineDelta(g.observation.before,g.observation.after);
  const groupedAdded=same?undefined:exactInsertionSequenceSpans(observations.slice(i,g.endIndex+1));
  const added=visibleSpans(g.observation.after,[...(groupedAdded??d?.added??[]),...extra]);
  // Remove any overlapping old claim before adding the newly attributed span.
  claims=claims.flatMap(c=>subtractSpans([c.span],added).map(span=>({span,source:c.source})));
  claims.push(...added.map(span=>({span,source:g.match})));
  // Bound the auxiliary ownership state. Existing matching stays available.
  if(claims.length>20000||budget<0)claims=[];
  i=g.endIndex+1;
 }
 return result;
}

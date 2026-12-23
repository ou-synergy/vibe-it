import {fineDelta,editorDelta,exactInsertionSequenceSpans,OffsetEdit,projectSpans,visibleSpans,lineRunsForSpans,OffsetSpan} from './fineProvenance';
import {diffArrays} from 'diff';
import type {PriorClaim} from './sourceContinuity';
import {changedLineRuns} from '../multiRangeDiff';
export interface Observation {before:string;after:string;at:number;edits?:OffsetEdit[];projectionOnly?:boolean;priorClaims?:PriorClaim[]}
export interface LineSpan {startLine:number;endLine:number}
/** An independent bounded journal; never bridge a discontinuity with invented text. */
export function appendObservation(previous:readonly Observation[],next:Observation,onGap?:()=>void):Observation[]{
 if(next.before===next.after)return [...previous];
 if(next.before.length+next.after.length>2_000_000){onGap?.();return [...previous];}
 const last=previous.at(-1);
 if(last&&last.before===next.before&&last.after===next.after)return [...previous];
 const result=last&&last.after===next.before?[...previous,next]:[next];
 if(last&&last.after!==next.before)onGap?.();
 let size=result.reduce((n,x)=>n+x.before.length+x.after.length,0);
 while(result.length>128||size>16_000_000){const removed=result.shift()!;size-=removed.before.length+removed.after.length;onGap?.();}
 return result;
}
/** Map only uniquely surviving unchanged physical lines to final coordinates.
 * Repeated lines that could move ambiguously are left unclaimed. */
export function projectSurvivingLines(before:string,after:string,ranges:readonly LineSpan[]):LineSpan[]{
 if(before===after)return ranges.map(r=>({...r}));
 const a=before.split(/\r?\n/), b=after.split(/\r?\n/);
 const counts=(lines:string[])=>{const map=new Map<string,number>();for(const l of lines)map.set(l,(map.get(l)??0)+1);return map;};
 const ac=counts(a),bc=counts(b);let old=0,next=0;const result:LineSpan[]=[];
 for(const part of diffArrays(a,b)){
  if(part.added){next+=part.value.length;continue;}
  if(part.removed){old+=part.value.length;continue;}
  for(let i=0;i<part.value.length;i++){
   const line=a[old+i];if(ac.get(line)!==1||bc.get(line)!==1||!ranges.some(r=>r.startLine<=old+i&&old+i<=r.endLine))continue;
   const p=next+i,last=result.at(-1);if(last&&last.endLine===p-1)last.endLine=p;else result.push({startLine:p,endLine:p});
  }
  old+=part.value.length;next+=part.value.length;
 }
 return result;
}
/** Select independently verified transitions, not a whole-file claim. A later
 * unverified modification removes affected earlier ownership as well. */
export async function reconcileObservations<T extends {operationId?:string;operationIds?:string[]}>(observations:readonly Observation[],finalText:string,match:(observation:Observation)=>Promise<T|undefined>):Promise<Array<{match:T;ranges:LineSpan[]}>>{
 if(!observations.length||observations.at(-1)?.after!==finalText)return [];
 if(observations.some((o,i)=>i>0&&observations[i-1].after!==o.before))return [];
 const groups:Array<{match:T;ranges:LineSpan[]}>=[];
 for(let i=0;i<observations.length;i++){
  const observation=observations[i],found=await match(observation);if(!found)continue;
  let ranges=changedLineRuns(observation.before,observation.after);
  for(let j=i+1;j<observations.length&&ranges.length;j++)ranges=projectSurvivingLines(observations[j].before,observations[j].after,ranges);
  if(ranges.length)groups.push({match:found,ranges});
 }
 // Do not let identical evidence claim two observed transitions, even when
 // content returns to an earlier state and is then changed again.
 const counts=new Map<string,number>();
 for(const g of groups)for(const id of new Set(g.match.operationIds??[g.match.operationId??'']))counts.set(id,(counts.get(id)??0)+1);
 return groups.filter(g=> (g.match.operationIds??[g.match.operationId??'']).every(id=>id&&counts.get(id)===1));
}

/** Match each observed operation independently and project its surviving character
 * spans through subsequent changes. No line-wide fallback for mixed bursts. */
export async function reconcileSpanObservations<T extends {operationId?:string;operationIds?:string[]}>(observations:readonly Observation[],finalText:string,match:(observation:Observation)=>Promise<T|undefined>,isBlocked?:(observation:Observation)=>boolean):Promise<Array<{match:T;spans:OffsetSpan[];ranges:LineSpan[];observation:Observation;startIndex:number;endIndex:number}>>{
 if(!observations.length||observations.at(-1)?.after!==finalText||observations.some((o,i)=>i>0&&observations[i-1].after!==o.before))return [];
 const deltas=observations.map(o=>o.edits?(editorDelta(o.before,o.after,o.edits)??fineDelta(o.before,o.after)):fineDelta(o.before,o.after));
 const groups:Array<{match:T;spans:OffsetSpan[];ranges:LineSpan[];observation:Observation;startIndex:number;endIndex:number}>=[];
 const single:Array<T|undefined>=[];for(const o of observations)single.push(o.projectionOnly?undefined:await match(o));
 let groupBudget=32;
 for(let i=0;i<observations.length;){
  let end=i,found=single[i];let observation=observations[i];
  if(observation.projectionOnly||isBlocked?.(observation)){i++;continue;}
  // Recover a bounded group of adjacent unmatched editor notifications without
  // stealing an independently matched transition. Reject competing group ends.
  if(!found){const candidates:typeof groups=[];for(let j=i+1;j<Math.min(i+8,observations.length)&&!single[j]&&!observations[j].projectionOnly&&!isBlocked?.(observations[j])&&groupBudget>0;j++){
    const merged={before:observation.before,after:observations[j].after,at:observation.at};if(merged.before===merged.after)continue;
    groupBudget--;const m=await match(merged);if(isBlocked?.(merged)){candidates.length=0;break;}if(m)candidates.push({match:m,spans:[],ranges:[],observation:merged,startIndex:i,endIndex:j});
   }
   if(candidates.length===1&&groupBudget>0){found=candidates[0].match;end=candidates[0].endIndex;observation=candidates[0].observation;}
  }
  if(!found){i++;continue;}
  let spans=end===i?(deltas[i]?.added??[]):(exactInsertionSequenceSpans(observations.slice(i,end+1))??fineDelta(observation.before,observation.after)?.added??[]);
  for(let j=end+1;j<observations.length&&spans.length;j++)spans=deltas[j]?projectSpans(spans,deltas[j]!):[];
  spans=visibleSpans(finalText,spans);groups.push({match:found,spans,ranges:lineRunsForSpans(finalText,spans),observation,startIndex:i,endIndex:end});i=end+1;
 }
 const counts=new Map<string,number>();
 for(const g of groups)for(const id of new Set(g.match.operationIds??[g.match.operationId??'']))counts.set(id,(counts.get(id)??0)+1);
 return groups.filter(g=>(g.match.operationIds??[g.match.operationId??'']).every(id=>id&&counts.get(id)===1));
}

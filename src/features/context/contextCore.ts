import {createHash} from 'node:crypto';
import {assess,latest,Decision,Lookup} from '../decisions/decisionCore';
export interface ContextItem {id:string;revision:number;requirement:string;rationale:string;anchors:string[];health:'reviewed'|'review-required'|'unknown'|'retired';}
export interface ContextSelection {included:ContextItem[];excluded:{id:string;revision:number;reason:string}[];}
/** Explicit contribution scope only; no guessed semantic relevance or implicit delivery. */
export function selectContext(decisions:readonly Decision[],lookup:Lookup,scope:readonly string[],limit=12):ContextSelection {
  const selected=new Set(scope);const included:ContextItem[]=[];const excluded:ContextSelection['excluded']=[];
  for(const d of [...decisions].sort((a,b)=>a.id.localeCompare(b.id))){
    const r=latest(d);const anchors=r.anchors.map(a=>a.annotationId);if(!anchors.some(id=>selected.has(id)))continue;
    const health=assess(d,lookup);
    if(health!=='reviewed'||included.length>=limit){excluded.push({id:d.id,revision:r.revision,reason:health==='reviewed'?'selection limit':health});continue;}
    included.push({id:d.id,revision:r.revision,requirement:r.requirement,rationale:r.rationale,anchors,health});
  }return {included,excluded};
}
export function renderContext(selection:ContextSelection):string {
  return ['Developer-approved project context (advisory; inspect current code).',...selection.included.map(x=>`Decision ${x.id} / revision ${x.revision}\nRequirement: ${x.requirement}\nRationale: ${x.rationale||'Not recorded'}`),'Ask the developer before changing these requirements. Review status is not proof of correctness.'].join('\n\n');
}
export const contextDigest=(value:string)=>createHash('sha256').update(value).digest('hex');
export interface ContextReceipt {id:string;preparedId?:string;at:string;scope:string[];included:{id:string;revision:number}[];excluded:ContextSelection['excluded'];digest:string;state:'prepared'|'copied';}

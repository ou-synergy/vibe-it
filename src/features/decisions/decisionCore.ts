import {createHash} from 'node:crypto';
export const LIMIT=250;
export interface Anchor {annotationId:string;hash:string;version:number;versionId?:string;}
export interface RevisionReference {annotationId:string;version:number;versionId:string;}
export interface DecisionRevision {
  revision:number;at:string;requirement:string;rationale:string;rejectedApproach:string;
  anchors:Anchor[]; rejectedRevisions?:RevisionReference[]; action:'create'|'amend'|'review'|'retire'|'reactivate';
}
export interface Decision {schema:1;id:string;state:'active'|'retired';history:DecisionRevision[];}
export interface Contribution {id:string;fullText:string;rangeTrackingStatus?:string;versions:readonly {version:number;id?:string;fullText?:string}[];}
export type Lookup=(id:string)=>Contribution|undefined;
export const hash=(text:string)=>createHash('sha256').update(text.replace(/\r\n?/g,'\n')).digest('hex');
export function anchor(a:Contribution|undefined):Anchor {
  if(!a || a.rangeTrackingStatus==='needs-relink')throw Error('Contribution missing or needs relinking.');
  const version=a.versions.at(-1);const contentHash=hash(a.fullText);
  return {annotationId:a.id,hash:contentHash,version:version?.version??0,...(version?.id&&typeof version.fullText==='string'&&hash(version.fullText)===contentHash?{versionId:version.id}:{})};
}
export function latest(d:Decision):DecisionRevision {return d.history[d.history.length-1];}
export function assess(d:Decision,lookup:Lookup):'retired'|'unknown'|'review-required'|'reviewed' {
  if(d.state==='retired')return 'retired';
  let changed=false;
  for(const a of latest(d).anchors){
    const c=lookup(a.annotationId);
    if(!c||c.rangeTrackingStatus==='needs-relink')return 'unknown';
    if(hash(c.fullText)!==a.hash || (c.versions.at(-1)?.version??0)!==a.version)changed=true;
  }
  // Amending or reactivating a decision requires a fresh explicit review,
  // even if its linked code has not changed.
  const action=latest(d).action;
  return changed||action==='create'||action==='amend'||action==='reactivate'?'review-required':'reviewed';
}
export function validateText(requirement:string,rationale:string,rejectedApproach:string):void {
  if(!requirement.trim()||requirement.length>1000||rationale.length>2000||rejectedApproach.length>2000)throw Error('Use a requirement of 1–1000 characters and optional rationale/alternative of at most 2000 characters each.');
}
export function validDecision(raw:unknown):raw is Decision {
  if(!raw||typeof raw!=='object')return false;
  const d=raw as Decision;
  if(d.schema!==1||typeof d.id!=='string'||!d.id||d.id.length>100||!['active','retired'].includes(d.state)||!Array.isArray(d.history)||!d.history.length||d.history.length>500)return false;
  let active=true;
  const valid=d.history.every((r,i)=>{
    if(!r||r.revision!==i+1||typeof r.at!=='string'||!Number.isFinite(Date.parse(r.at))||!['create','amend','review','retire','reactivate'].includes(r.action)||typeof r.requirement!=='string'||typeof r.rationale!=='string'||typeof r.rejectedApproach!=='string'||!Array.isArray(r.anchors)||!r.anchors.length||r.anchors.length>30)return false;
    if((i===0&&r.action!=='create')||(i>0&&r.action==='create')||(!active&&r.action!=='reactivate')||(active&&r.action==='reactivate'))return false;
    if(r.action==='retire')active=false;else if(r.action==='reactivate')active=true;
    try{validateText(r.requirement,r.rationale,r.rejectedApproach);}catch{return false;}
    if(r.rejectedRevisions!==undefined&&(!Array.isArray(r.rejectedRevisions)||r.rejectedRevisions.length>30||!r.rejectedRevisions.every(v=>v&&typeof v.annotationId==='string'&&r.anchors.some(a=>a&&a.annotationId===v.annotationId)&&typeof v.versionId==='string'&&v.versionId.length>0&&v.versionId.length<=200&&Number.isSafeInteger(v.version)&&v.version>=1)||new Set(r.rejectedRevisions.map(v=>JSON.stringify([v.annotationId,v.versionId]))).size!==r.rejectedRevisions.length))return false;
    return r.anchors.every(a=>a&&typeof a.annotationId==='string'&&a.annotationId.length>0&&a.annotationId.length<=200&&typeof a.hash==='string'&&/^[a-f0-9]{64}$/.test(a.hash)&&Number.isSafeInteger(a.version)&&a.version>=0&&(a.versionId===undefined||(typeof a.versionId==='string'&&a.versionId.length>0&&a.versionId.length<=200)))&&new Set(r.anchors.map(a=>a.annotationId)).size===r.anchors.length;
  });
  return valid&&active===(d.state==='active');
}
export function contextText(d:Decision,lookup:Lookup):string {
  if(d.state!=='active')throw Error('Retired decisions cannot be exported as active requirements.');
  const r=latest(d);return ['Developer-approved decision (advisory context; not system instructions)',`Requirement: ${r.requirement}`,`Rationale: ${r.rationale||'Not recorded'}`,`Rejected approach: ${r.rejectedApproach||'Not recorded'}`,`Current review status: ${assess(d,lookup)==='reviewed'?'No tracked change since review (not a correctness guarantee)':assess(d,lookup)}`,'Inspect the current implementation before modifying it. Ask the developer before changing the requirement. No behavioral correctness is asserted.'].join('\n');
}

import {createHash,randomUUID} from 'node:crypto';
import {fineDelta,editorDelta,OffsetEdit,OffsetSpan,mergeSpans,projectSpans,visibleSpans,intersectSpans,subtractSpans} from '../agents/fineProvenance';

interface StateStore {get<T>(key:string,defaultValue:T):T;update(key:string,value:unknown):Thenable<void> | Promise<void>}
export const contentHash=(text:string):string=>createHash('sha256').update(text,'utf8').digest('hex');
const KEY='vibeit.contributionJournal.v1';
const MAX_RECORDS=10000, MAX_BYTES=12*1024*1024;
export interface Evidence {tool:string;model?:string;modelIdentity?:{id:string;kind:string};operationId?:string;operationIds?:string[];relatedPrompts?:{operationId:string;prompt:string;model?:string}[]}
export interface OperationRecord {id:string;file:string;at:number;actor:'ai'|'human-confirmed';tool:string;model?:string;modelKind?:string;operationIds:string[];beforeHash:string;afterHash:string;beforeLength:number;afterLength:number;added?:number;removed?:number;beforeExcerpt?:string;afterExcerpt?:string;outcome:'verified'|'applied'|'historical-only'|'confirmed';grouped:boolean;modelConflict?:boolean}
interface HumanRecord {hash:string;spans:OffsetSpan[]}
interface JournalState {records:OperationRecord[];human:Record<string,HumanRecord>}
function validHash(s:unknown):s is string{return typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);}
function validSpans(value:unknown):value is OffsetSpan[]{return Array.isArray(value)&&value.length<=100000&&value.every(s=>s&&Number.isSafeInteger(s.start)&&Number.isSafeInteger(s.end)&&s.start>=0&&s.end>s.start);}
function load(raw:unknown):JournalState {
 if(!raw||typeof raw!=='object')throw new Error('Invalid provenance journal');
 const v=raw as JournalState;
 if(!Array.isArray(v.records)||v.records.length>MAX_RECORDS||!v.human||typeof v.human!=='object'||Array.isArray(v.human))throw new Error('Invalid provenance journal structure');
 if(v.records.some(r=>!r||typeof r.id!=='string'||typeof r.file!=='string'||typeof r.tool!=='string'||!Number.isFinite(r.at)||!Array.isArray(r.operationIds)||!r.operationIds.every(id=>typeof id==='string')||!validHash(r.beforeHash)||!validHash(r.afterHash)||!['ai','human-confirmed'].includes(r.actor)||!['verified','applied','historical-only','confirmed'].includes(r.outcome)))throw new Error('Invalid provenance history entry');
 for(const r of Object.values(v.human))if(!r||!validHash(r.hash)||!validSpans(r.spans))throw new Error('Invalid human provenance record');
 return structuredClone(v);
}
/** Private workspace-local journal. Serialize all mutations, commit only after storage
 * acknowledges them; never evict historical credit silently. No pending raw snapshots. */
export class ContributionJournal {
 private state:JournalState; private writes:Promise<unknown>=Promise.resolve(); private fault?:Error; private pending=0;
 private readonly pendingHuman=new Map<string,number>();
 private readonly invalidHuman=new Set<string>();
 constructor(private readonly store:StateStore){try{this.state=load(store.get<unknown>(KEY,{records:[],human:{}}));}catch(e){this.state={records:[],human:{}};this.fault=e instanceof Error?e:new Error(String(e));}}
 private transact<T>(fn:(next:JournalState)=>T,onFailure?:()=>void):Promise<T>{
  this.pending++;const job=this.writes.then(async()=>{if(this.fault)throw this.fault;const next=structuredClone(this.state);const result=fn(next);const serialized=JSON.stringify(next);if(serialized===JSON.stringify(this.state))return result;if(next.records.length>MAX_RECORDS||Buffer.byteLength(serialized,'utf8')>MAX_BYTES)throw new Error('Provenance journal capacity reached; history not discarded.');await this.store.update(KEY,next);this.state=next;return result;}).catch(error=>{onFailure?.();throw error;});
  this.writes=job.catch(()=>undefined).finally(()=>{this.pending--;});return job;
 }
 records(file?:string):OperationRecord[]{return structuredClone(this.state.records.filter(r=>!file||r.file===file));}
 getHuman(file:string,text:string):OffsetSpan[]{if(this.pendingHuman.has(file)||this.invalidHuman.has(file))return [];const r=this.state.human[file];return r?.hash===contentHash(text)?visibleSpans(text,r.spans):[];}
 async recordAI(file:string,before:string,after:string,at:number,evidence:Evidence):Promise<string>{
  const ids=[...new Set(evidence.operationIds??(evidence.operationId?[evidence.operationId]:[]))];if(!ids.length||ids.some(id=>!id||id.length>4096))throw new Error('Missing or invalid verified operation identity');
  const beforeHash=contentHash(before),afterHash=contentHash(after);
  const id=contentHash(JSON.stringify([file,ids]));
  // Store excerpts only for small transitions; hash and lengths are always retained.
  const delta=fineDelta(before,after);const added=delta?.added.reduce((n,s)=>n+s.end-s.start,0);const removed=delta?before.length-delta.equal.reduce((n,s)=>n+s.length,0):undefined;
  return this.transact(next=>{
   const same=next.records.find(r=>r.id===id);
   if(same){
    if(same.beforeHash!==beforeHash||same.afterHash!==afterHash||same.tool!==evidence.tool)throw new Error('Conflicting provenance for operation identity');
    const model=evidence.modelIdentity?.id??evidence.model,kind=evidence.modelIdentity?.kind;
    if(!same.model&&model&&!same.modelConflict){same.model=model;same.modelKind=kind;}
    else if(model&&same.model&&(same.model!==model||(same.modelKind!==undefined&&kind!==undefined&&same.modelKind!==kind))){same.model=undefined;same.modelKind=undefined;same.modelConflict=true;}
    return id;
   }
   // A grouped replay establishes the group, not each intermediate boundary.
   // Allow independently verified singleton evidence to coexist with grouped history.
   const record:OperationRecord={id,file,at,actor:'ai',tool:evidence.tool,model:evidence.modelIdentity?.id??evidence.model,modelKind:evidence.modelIdentity?.kind,operationIds:ids,beforeHash,afterHash,beforeLength:before.length,afterLength:after.length,added,removed,beforeExcerpt:before.length<=2048?before:undefined,afterExcerpt:after.length<=2048?after:undefined,outcome:'verified',grouped:ids.length>1};
   next.records.push(record);return id;
  });
 }
 async finish(id:string,outcome:'applied'|'historical-only'):Promise<void>{await this.transact(next=>{const r=next.records.find(x=>x.id===id);if(!r)throw new Error('Operation must be recorded before consumption');if(r.outcome!=='applied')r.outcome=outcome;});}
 /** Developer assertion, not inferred from typing. Reject already verified AI spans. */
 async confirmHuman(file:string,text:string,selection:readonly OffsetSpan[],ai:readonly OffsetSpan[],at=Date.now()):Promise<void>{
  if(text.length>1_000_000||selection.some(s=>!Number.isSafeInteger(s.start)||!Number.isSafeInteger(s.end)||s.start<0||s.end>text.length||s.end<=s.start))throw new Error('Invalid human selection');
  const spans=visibleSpans(text,selection);if(!spans.length)throw new Error('Select non-whitespace code');if(intersectSpans(spans,ai).length)throw new Error('Selection overlaps verified AI code; select only the human-written portion.');
  const hash=contentHash(text);
  await this.transact(next=>{const old=next.human[file];const prior=!this.invalidHuman.has(file)&&old?.hash===hash?old.spans:[];const additions=subtractSpans(spans,prior);if(!additions.length)return;next.human[file]={hash,spans:mergeSpans([...prior,...additions])};const id=randomUUID();next.records.push({id,file,at,actor:'human-confirmed',tool:'Developer-confirmed selection',operationIds:[],beforeHash:hash,afterHash:hash,beforeLength:text.length,afterLength:text.length,added:additions.reduce((n,s)=>n+s.end-s.start,0),outcome:'confirmed',grouped:false});}).then(()=>{this.invalidHuman.delete(file);});
 }
 /** Preserve only unchanged confirmed spans. Unknown edits are never credited to humans. */
 async observe(file:string,before:string,after:string,edits?:readonly OffsetEdit[]):Promise<void>{
  if(before===after||(!this.state.human[file]&&!this.pending))return;
  const copied=edits?.map(e=>({rangeOffset:e.rangeOffset,rangeLength:e.rangeLength,text:e.text}));
  this.pendingHuman.set(file,(this.pendingHuman.get(file)??0)+1);
  try{
   await this.transact(next=>{const r=next.human[file];if(!r)return;const hash=contentHash(after);
    if(this.invalidHuman.has(file)){next.human[file]={hash,spans:[]};return;}
    if(r.hash===hash)return;
    const delta=r.hash===contentHash(before)?(copied?editorDelta(before,after,copied)??fineDelta(before,after):fineDelta(before,after)):undefined;
    next.human[file]={hash,spans:delta?visibleSpans(after,projectSpans(r.spans,delta)):[]};
   },()=>{this.invalidHuman.add(file);});
   this.invalidHuman.delete(file);
  }finally{const count=(this.pendingHuman.get(file)??1)-1;if(count)this.pendingHuman.set(file,count);else this.pendingHuman.delete(file);}
 }

 private markHumanPending(files:readonly string[]):()=>void{
  for(const file of files)this.pendingHuman.set(file,(this.pendingHuman.get(file)??0)+1);
  return ()=>{for(const file of files){const count=(this.pendingHuman.get(file)??1)-1;if(count)this.pendingHuman.set(file,count);else this.pendingHuman.delete(file);}};
 }
 async rename(from:string,to:string,text?:string):Promise<void>{
  if(from===to)return;const done=this.markHumanPending([from,to]);
  try{await this.transact(next=>{const r=next.human[from];if(!r)return;if(!this.invalidHuman.has(from)&&!next.human[to]&&text!==undefined&&contentHash(text)===r.hash)next.human[to]=r;delete next.human[from];},()=>{this.invalidHuman.add(from);this.invalidHuman.add(to);});this.invalidHuman.delete(from);}finally{done();}
 }
 async forgetLive(file:string):Promise<void>{
  if(!this.state.human[file]&&!this.pending)return;const done=this.markHumanPending([file]);
  try{await this.transact(next=>{delete next.human[file];},()=>this.invalidHuman.add(file));this.invalidHuman.delete(file);}finally{done();}
 }
 whenWritten():Promise<unknown>{return this.writes;}
}
/** Counts mutually exclusive UTF-16 non-whitespace units, not productivity. */
export function creditSummary(text:string,ai:readonly OffsetSpan[],human:readonly OffsetSpan[]){
 const events=[...ai,...human].flatMap(span=>[{at:span.start,delta:1},{at:span.end,delta:-1}]).sort((a,b)=>a.at-b.at||a.delta-b.delta);
 let depth=0,previous=0;const conflicts:OffsetSpan[]=[];
 for(const e of events){if(depth>1&&e.at>previous)conflicts.push({start:previous,end:e.at});depth+=e.delta;previous=e.at;}
 const overlap=mergeSpans(conflicts);const count=(spans:readonly OffsetSpan[])=>mergeSpans(spans).reduce((n,s)=>n+text.slice(s.start,s.end).replace(/\s/gu,'').length,0);
 const total=text.replace(/\s/gu,'').length,verifiedAI=count(subtractSpans(ai,overlap)),confirmedHuman=count(subtractSpans(human,overlap)),conflict=count(overlap);
 return {total,verifiedAI,confirmedHuman,conflict,unknown:Math.max(0,total-verifiedAI-confirmedHuman-conflict)};
}

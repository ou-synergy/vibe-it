import type {StateStore} from '../decisions/DecisionRepository';
import {createHash,randomUUID} from 'node:crypto';
export interface ReviewSnapshot {id:string;fullText:string;rangeTrackingStatus?:string;versions:readonly {id:string;version:number}[];}
export function reviewFingerprint(a:ReviewSnapshot):string {return createHash('sha256').update(JSON.stringify([a.id,a.fullText,a.rangeTrackingStatus,a.versions.at(-1)?.id,a.versions.at(-1)?.version])).digest('hex');}
export interface ReviewEntry {id:string;annotationId:string;fingerprint:string;at:string;note:string;}
const KEY='vibeit.reviewHistory.v1';
function valid(x:unknown):x is ReviewEntry {if(!x||typeof x!=='object')return false;const r=x as ReviewEntry;return typeof r.id==='string'&&r.id.length<=100&&typeof r.annotationId==='string'&&r.annotationId.length<=200&&typeof r.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(r.fingerprint)&&typeof r.at==='string'&&Number.isFinite(Date.parse(r.at))&&typeof r.note==='string'&&r.note.length<=1000;}
export class ReviewHistoryStore {
 private queue:Promise<void>=Promise.resolve();
 constructor(private readonly store:StateStore){}
 list():ReviewEntry[]{const raw=this.store.get<unknown>(KEY,[]);if(!Array.isArray(raw)||raw.length>2000||!raw.every(valid)||new Set(raw.map(x=>x.id)).size!==raw.length)throw Error('Invalid review history; no records overwritten.');return structuredClone(raw);}
 record(id:string,expected:string,note:string,lookup:(id:string)=>ReviewSnapshot|undefined):Promise<void>{const write=this.queue.then(async()=>{const current=lookup(id);if(!current||current.rangeTrackingStatus==='needs-relink'||reviewFingerprint(current)!==expected)throw Error('Contribution changed or needs relinking. Review the current code again.');const entry={id:randomUUID(),annotationId:id,fingerprint:expected,note,at:new Date().toISOString()};const rows=this.list();if(!valid(entry)||rows.length>=2000)throw Error('Review history limit or invalid note.');await this.store.update(KEY,[...rows,entry]);});this.queue=write.catch(()=>undefined);return write;}
}

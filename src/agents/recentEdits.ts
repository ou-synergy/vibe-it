import {createHash} from 'node:crypto';
import {editorDelta,mergeSpans,OffsetEdit,OffsetSpan,projectSpans,subtractSpans,visibleSpans} from './fineProvenance';
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const MAX_FILES=128,MAX_SPANS=20000,MAX_AGE=10*60*1000,MAX_GAP=5000;
export interface VerifiedEditNotice {line:number;source:string}
interface Recent {hash:string;version:number;at:number;spans:OffsetSpan[]}
/** Session-local, bounded observed additions. These are not ownership claims.
 * No text, prompts or inferred human identities are stored here. */
export class RecentEdits {
 private readonly files=new Map<string,Recent>();
 private readonly notices=new Map<string,{hash:string;version:number;at:number;items:VerifiedEditNotice[]}>();
 observe(file:string,before:string,after:string,edits:readonly OffsetEdit[],version:number,at=Date.now(),allowNew=true):void{
  const previous=this.files.get(file);this.files.delete(file);this.notices.delete(file);
  if(!Number.isSafeInteger(version)||before===after||!edits.length)return;
  const delta=editorDelta(before,after,edits);if(!delta)return;
  const prior=previous&&previous.version+1===version&&previous.hash===hash(before)&&at>=previous.at&&at-previous.at<=MAX_GAP?projectSpans(previous.spans,delta):[];
  const spans=visibleSpans(after,mergeSpans([...prior,...(allowNew?delta.added:[])]));
  if(!spans.length||spans.length>MAX_SPANS)return;
  this.files.set(file,{hash:hash(after),version,at,spans});
  while(this.files.size>MAX_FILES)this.files.delete(this.files.keys().next().value!);
 }
 get(file:string,text:string,version:number,at=Date.now()):OffsetSpan[]{
  const r=this.files.get(file);if(!r||r.version!==version||at<r.at||at-r.at>MAX_AGE||r.hash!==hash(text))return [];
  return r.spans.map(s=>({...s}));
 }
 unclaimed(file:string,text:string,version:number,claimed:readonly OffsetSpan[],at=Date.now()):OffsetSpan[]{
  // A matched operation with uncertain span ownership is not a candidate for
  // bulk human confirmation. Explicit selected-text confirmation remains.
  const lines=new Set(this.getVerified(file,text,version,at).map(n=>n.line));
  const exclusions:OffsetSpan[]=[];let start=0,line=0;
  if(lines.size)for(const part of text.match(/[^\n]*\n|[^\n]+$/g)??[]){if(lines.has(line))exclusions.push({start,end:start+part.length});start+=part.length;line++;}
  return visibleSpans(text,subtractSpans(this.get(file,text,version,at),[...claimed,...exclusions]));
 }
 noteVerified(file:string,text:string,version:number,lines:readonly number[],source:string,at=Date.now()):void{
  if(!lines.length||!Number.isSafeInteger(version))return;
  const old=this.notices.get(file),digest=hash(text);
  const items=old?.version===version&&old.hash===digest?[...old.items]:[];
  for(const line of lines){if(Number.isSafeInteger(line)&&line>=0&&!items.some(x=>x.line===line&&x.source===source))items.push({line,source});}
  this.notices.delete(file);this.notices.set(file,{hash:digest,version,at,items:items.slice(0,1000)});
  while(this.notices.size>MAX_FILES)this.notices.delete(this.notices.keys().next().value!);
 }
 getVerified(file:string,text:string,version:number,at=Date.now()):VerifiedEditNotice[]{const n=this.notices.get(file);return n&&n.version===version&&n.hash===hash(text)&&at>=n.at&&at-n.at<=MAX_AGE?n.items.map(x=>({...x})):[];}
 clear(file:string):void{this.files.delete(file);this.notices.delete(file);}
}

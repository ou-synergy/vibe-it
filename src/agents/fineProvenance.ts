import {diffArrays} from 'diff';

/** Half-open UTF-16 offsets, the same coordinate system as the editor API. */
export interface OffsetSpan {start:number; end:number}
interface EqualSpan {oldStart:number; newStart:number; length:number}
export interface SpanDelta {added:OffsetSpan[]; equal:EqualSpan[]}
const LIMIT=1_000_000;
const MAX_TOKENS=40_000;

export function mergeSpans(input:readonly OffsetSpan[]):OffsetSpan[]{
 const result:OffsetSpan[]=[];
 for(const item of input.filter(r=>Number.isSafeInteger(r.start)&&Number.isSafeInteger(r.end)&&r.start>=0&&r.end>r.start).map(r=>({...r})).sort((a,b)=>a.start-b.start||a.end-b.end)){
  const previous=result.at(-1);
  if(previous&&item.start<=previous.end)previous.end=Math.max(previous.end,item.end);
  else result.push(item);
 }
 return result;
}
export function intersectSpans(left:readonly OffsetSpan[],right:readonly OffsetSpan[]):OffsetSpan[]{
 const a=mergeSpans(left),b=mergeSpans(right),result:OffsetSpan[]=[];
 let i=0,j=0;
 while(i<a.length&&j<b.length){
  const start=Math.max(a[i].start,b[j].start),end=Math.min(a[i].end,b[j].end);
  if(start<end)result.push({start,end});
  if(a[i].end<b[j].end)i++;else j++;
 }
 return result;
}
export function subtractSpans(owned:readonly OffsetSpan[],cuts:readonly OffsetSpan[]):OffsetSpan[]{
 const a=mergeSpans(owned), b=mergeSpans(cuts),result:OffsetSpan[]=[];
 let j=0;
 for(const span of a){
  let p=span.start;
  while(j<b.length&&b[j].end<=p)j++;
  for(let k=j;k<b.length&&b[k].start<span.end;k++){
   if(b[k].start>p)result.push({start:p,end:Math.min(b[k].start,span.end)});
   p=Math.max(p,b[k].end);if(p>=span.end)break;
  }
  if(p<span.end)result.push({start:p,end:span.end});
 }
 return result;
}
function offsets(tokens:readonly string[]):number[]{const result=[0];for(const t of tokens)result.push(result.at(-1)!+t.length);return result;}
function lines(text:string):string[]{return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g)??[];}
// Lexical runs are language independent, not a parser or a claim about tokens
// emitted by an LLM. Never split a Unicode surrogate pair.
function words(text:string):string[]{return text.match(/[\p{L}\p{N}\p{M}_$]+|[ \t]+|\r\n|[\s\S]/gu)??[];}
interface Part {value:string[];added?:boolean;removed?:boolean}
function parts(a:string[],b:string[],reverse:boolean):Part[]|undefined{
 if(a.length+b.length>MAX_TOKENS)return undefined;
 const inputA=reverse?[...a].reverse():a,inputB=reverse?[...b].reverse():b;
 const result=diffArrays(inputA,inputB,{timeout:40,maxEditLength:4000});
 return result&&reverse?[...result].reverse().map(p=>({...p,value:[...p.value].reverse()})):result;
}
function one(before:string,after:string,reverse:boolean):SpanDelta|undefined{
 const result:SpanDelta={added:[],equal:[]};
 function align(a:string[],b:string[],oldBase:number,newBase:number,lineLevel:boolean):boolean{
  if(!a.length){if(b.length)result.added.push({start:newBase,end:newBase+b.reduce((s,t)=>s+t.length,0)});return true;}
  if(!b.length)return true;
  const diff=parts(a,b,reverse);if(!diff)return false;
  const ao=offsets(a),bo=offsets(b);let i=0,j=0;
  for(let p=0;p<diff.length;){
   const part=diff[p];
   if(!part.added&&!part.removed){
    const n=part.value.length,length=ao[i+n]-ao[i];
    if(length)result.equal.push({oldStart:oldBase+ao[i],newStart:newBase+bo[j],length});
    i+=n;j+=n;p++;continue;
   }
   const oi=i,nj=j;
   while(p<diff.length&&(diff[p].added||diff[p].removed)){
    if(diff[p].removed)i+=diff[p].value.length;else j+=diff[p].value.length;p++;
   }
   if(j===nj)continue;
   if(i===oi||!lineLevel){result.added.push({start:newBase+bo[nj],end:newBase+bo[j]});continue;}
   // First anchor exact whole lines, then refine each replacement hunk. An
   // isolated inserted line is never diffed against an unrelated old line.
   if(i-oi===j-nj){
    for(let k=0;k<i-oi;k++)if(!align(words(a[oi+k]),words(b[nj+k]),oldBase+ao[oi+k],newBase+bo[nj+k],false))return false;
   }else if(!align(words(a.slice(oi,i).join('')),words(b.slice(nj,j).join('')),oldBase+ao[oi],newBase+bo[nj],false))return false;
  }
  return true;
 }
 return align(lines(before),lines(after),0,0,true)?result:undefined;
}
/** Conservative observed-text provenance: agree on new spans and retained
 * offsets in forward and reverse alignments. A disagreement is unknown, not AI.
 * This is a content-delta convention, not forensic token-level authorship. */
export function fineDelta(before:string,after:string):SpanDelta|undefined{
 if(before.length>LIMIT||after.length>LIMIT)return undefined;
 if(before===after)return {added:[],equal:before.length?[{oldStart:0,newStart:0,length:before.length}]:[]};
 if(!before.length)return {added:after.length?[{start:0,end:after.length}]:[],equal:[]};
 if(!after.length)return {added:[],equal:[]};
 const f=one(before,after,false),r=one(before,after,true);if(!f||!r)return undefined;
 const reverseByShift=new Map<number,OffsetSpan[]>();
 for(const x of r.equal){const key=x.newStart-x.oldStart;const list=reverseByShift.get(key)??[];list.push({start:x.oldStart,end:x.oldStart+x.length});reverseByShift.set(key,list);}
 for(const [key,list] of reverseByShift)reverseByShift.set(key,mergeSpans(list));
 const equal:EqualSpan[]=[];
 for(const x of f.equal){const shift=x.newStart-x.oldStart;for(const m of intersectSpans([{start:x.oldStart,end:x.oldStart+x.length}],reverseByShift.get(shift)??[]))equal.push({oldStart:m.start,newStart:m.start+shift,length:m.end-m.start});}
 return {added:intersectSpans(f.added,r.added),equal};
}
export function projectSpans(spans:readonly OffsetSpan[],delta:SpanDelta):OffsetSpan[]{
 const result:OffsetSpan[]=[];
 const sorted=mergeSpans(spans);let i=0;
 for(const m of [...delta.equal].sort((a,b)=>a.oldStart-b.oldStart)){
  const end=m.oldStart+m.length;
  while(i<sorted.length&&sorted[i].end<=m.oldStart)i++;
  for(let j=i;j<sorted.length&&sorted[j].start<end;j++){
   const start=Math.max(sorted[j].start,m.oldStart),stop=Math.min(sorted[j].end,end);
   if(start<stop)result.push({start:m.newStart+start-m.oldStart,end:m.newStart+stop-m.oldStart});
  }
 }
 return mergeSpans(result);
}
export interface OffsetEdit {rangeOffset:number;rangeLength:number;text:string}
/** Use exact editor offsets for unambiguously untouched text, including repeated
 * lines; refine only replacement interiors. Validate the entire event first. */
export function editorDelta(before:string,after:string,edits:readonly OffsetEdit[]):SpanDelta|undefined{
 if(before.length>LIMIT||after.length>LIMIT||!edits.length)return undefined;
 const ordered=[...edits].sort((a,b)=>a.rangeOffset-b.rangeOffset);
 let old=0,next=0,replay='';const result:SpanDelta={added:[],equal:[]};
 for(const e of ordered){
  const start=e.rangeOffset,end=start+e.rangeLength;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(e.rangeLength)||e.rangeLength<0||start<old||end>before.length||typeof e.text!=='string')return undefined;
  const same=before.slice(old,start);replay+=same+e.text;
  if(same.length)result.equal.push({oldStart:old,newStart:next,length:same.length});next+=same.length;
  const d=fineDelta(before.slice(start,end),e.text);
  if(d){for(const s of d.added)result.added.push({start:next+s.start,end:next+s.end});for(const m of d.equal)result.equal.push({oldStart:start+m.oldStart,newStart:next+m.newStart,length:m.length});}
  old=end;next+=e.text.length;
 }
 const tail=before.slice(old);replay+=tail;if(tail.length)result.equal.push({oldStart:old,newStart:next,length:tail.length});
 return replay===after?result:undefined;
}
/** Exact net additions of a contiguous insertion-only notification group.
 * Call only after the whole group has matched provider evidence. Coordinates
 * establish location, not separate operation identities. Replacements, undo,
 * missing/invalid coordinates and discontinuities cannot use this fallback. */
export function exactInsertionSequenceSpans(observations:readonly {before:string;after:string;edits?:readonly OffsetEdit[];projectionOnly?:boolean}[]):OffsetSpan[]|undefined{
 if(!observations.length||observations.length>8)return undefined;
 let surviving:OffsetSpan[]=[];
 for(let i=0;i<observations.length;i++){
  const o=observations[i];
  if(o.projectionOnly||o.before===o.after||(i>0&&observations[i-1].after!==o.before)||!o.edits?.length||o.edits.some(e=>e.rangeLength!==0||!e.text.length))return undefined;
  const delta=editorDelta(o.before,o.after,o.edits);if(!delta)return undefined;
  surviving=mergeSpans([...projectSpans(surviving,delta),...delta.added]);
 }
 return visibleSpans(observations.at(-1)!.after,surviving);
}
export function visibleSpans(text:string,spans:readonly OffsetSpan[]):OffsetSpan[]{
 // Split per physical line; trim whitespace at each edge so gutters/hover do
 // not mark empty lines as generated code. Interior whitespace is harmless.
 const result:OffsetSpan[]=[];
 for(const r of mergeSpans(spans)){
  if(r.end>text.length)continue;
  const piece=text.slice(r.start,r.end);const re=/[^\r\n]+/g;let m:RegExpExecArray|null;
  while((m=re.exec(piece))){const value=m[0],a=value.search(/\S/);if(a<0)continue;const end=value.trimEnd().length;result.push({start:r.start+m.index+a,end:r.start+m.index+end});}
 }
 return result;
}
export interface LineProvenance {line:number;kind:'ai'|'mixed'|'multi-ai';sources:string[]}
/** Unknown/non-AI text is never promoted to human authorship. */
export function classifyLines(text:string,claims:readonly {span:OffsetSpan;source:string}[]):LineProvenance[]{
 const starts=[0];for(let i=0;i<text.length;i++)if(text[i]==='\n')starts.push(i+1);
 const byLine=new Map<number,{span:OffsetSpan;source:string}[]>();
 for(const c of claims){for(const span of visibleSpans(text,[c.span])){
  let lo=0,hi=starts.length;while(lo+1<hi){const mid=(lo+hi)>>1;if(starts[mid]<=span.start)lo=mid;else hi=mid;}
  const list=byLine.get(lo)??[];list.push({span,source:c.source});byLine.set(lo,list);
 }}
 const result:LineProvenance[]=[];
 for(const [line,cs] of byLine){
  const start=starts[line],end=starts[line+1]??text.length;
  const unknown=subtractSpans([{start,end}],cs.map(c=>c.span)).some(r=>/\S/u.test(text.slice(r.start,r.end)));
  const sources=[...new Set(cs.map(c=>c.source))].sort();
  result.push({line,kind:unknown?'mixed':sources.length>1?'multi-ai':'ai',sources});
 }
 return result.sort((a,b)=>a.line-b.line);
}

export function offsetPosition(text:string,offset:number):{line:number;character:number}{
 const safe=Math.min(text.length,Math.max(0,offset));let line=0,start=0;
 for(let i=0;i<safe;i++)if(text.charCodeAt(i)===10){line++;start=i+1;}
 // VS Code positions cannot address the CR inside CRLF.
 const lineEnd=text.indexOf('\n',start);const end=lineEnd<0?text.length:lineEnd>start&&text[lineEnd-1]==='\r'?lineEnd-1:lineEnd;
 return {line,character:Math.min(safe,end)-start};
}
export function positionOffset(text:string,position:{line:number;character:number}):number|undefined{
 if(!Number.isSafeInteger(position.line)||!Number.isSafeInteger(position.character)||position.line<0||position.character<0)return undefined;
 let start=0;for(let i=0;i<position.line;i++){const n=text.indexOf('\n',start);if(n<0)return undefined;start=n+1;}
 const n=text.indexOf('\n',start),end=n<0?text.length:n>start&&text[n-1]==='\r'?n-1:n;
 return start+position.character<=end?start+position.character:undefined;
}
export function lineRunsForSpans(text:string,spans:readonly OffsetSpan[]):{startLine:number;endLine:number}[]{
 const visible=visibleSpans(text,spans);const runs:{startLine:number;endLine:number}[]=[];
 let line=0,cursor=0;for(const span of visible){while(cursor<span.start){if(text.charCodeAt(cursor++)===10)line++;}const prev=runs.at(-1);if(prev&&line<=prev.endLine+1)prev.endLine=Math.max(prev.endLine,line);else runs.push({startLine:line,endLine:line});}
 return runs;
}

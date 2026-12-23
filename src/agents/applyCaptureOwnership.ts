import * as vscode from 'vscode';
import {getCurrentLiveSpans,SourceMetadata,SourcePasteModel} from '../sourcePasteModel';
import {intersectSpans,lineRunsForSpans,OffsetSpan,positionOffset,subtractSpans,visibleSpans} from './fineProvenance';
import {sameCaptureSource} from './ownership';
import {CONTINUITY_NOTE} from './sourceContinuity';
const overlaps=(left:vscode.Range,right:vscode.Range)=>left.start.isBefore(right.end)&&right.start.isBefore(left.end);
const textFor=(doc:vscode.TextDocument,ranges:readonly vscode.Range[])=>ranges.map(r=>doc.getText(r)).join('\n\n');
const rangesFor=(doc:vscode.TextDocument,text:string,spans:readonly OffsetSpan[])=>lineRunsForSpans(text,spans).map(r=>new vscode.Range(r.startLine,0,r.endLine,doc.lineAt(r.endLine).text.length));
function offsetsFor(text:string,ranges:readonly vscode.Range[]):OffsetSpan[]{return ranges.flatMap(r=>{const start=positionOffset(text,r.start),end=positionOffset(text,r.end);return start!==undefined&&end!==undefined?[{start,end}]:[];});}
function normalize(ranges:readonly vscode.Range[]):vscode.Range[]{
 const result:vscode.Range[]=[];
 for(const r of [...ranges].sort((a,b)=>a.start.compareTo(b.start)||a.end.compareTo(b.end))){
  const p=result.at(-1);if(p&&overlaps(p,r))result[result.length-1]=new vscode.Range(p.start,p.end.isAfter(r.end)?p.end:r.end);else result.push(new vscode.Range(r.start,r.end));
 }
 return result;
}
/** Apply the exact final span plan to the real annotation model. Never claim a
 * whole line just because it is the historical context. Returns false when
 * the document changes during application; no applied receipt in that case. */
export async function applyCaptureOwnership(model:SourcePasteModel,doc:vscode.TextDocument,text:string,metadata:SourceMetadata,exact:readonly OffsetSpan[],continuity:readonly OffsetSpan[],allowed:readonly vscode.Range[],isCurrent:()=>boolean):Promise<boolean>{
 if(!isCurrent())return false;
 const permitted=offsetsFor(text,allowed);
 const spans=visibleSpans(text,intersectSpans(exact,permitted));
 const currentClaims=model.getAnnotations(doc.uri).flatMap(a=>getCurrentLiveSpans(a,text));
 const extra=visibleSpans(text,subtractSpans(intersectSpans(continuity,permitted),[...spans,...currentClaims]));
 const all=[...spans,...extra];if(!all.length)return false;
 const context=rangesFor(doc,text,all),direct=rangesFor(doc,text,spans);
 const touched=model.getAnnotations(doc.uri).filter(a=>a.rangeTrackingStatus!=='needs-relink'&&context.some(c=>(a.ranges?.length?a.ranges:[a.range]).some(r=>overlaps(c,r))));
 const candidates=touched.filter(a=>a.liveProvenance&&!a.liveProvenance.continuityOnly&&sameCaptureSource(a.source,metadata)&&direct.some(c=>(a.ranges?.length?a.ranges:[a.range]).some(r=>overlaps(c,r))));
 const target=candidates.length===1?candidates[0]:undefined;
 for(const a of touched){if(a===target)continue;if(!isCurrent())return false;await model.detachOwnership(a.id,doc,context,all);}
 if(!isCurrent())return false;
 if(spans.length){
  if(target){
   const associated=direct.filter(c=>(target.ranges?.length?target.ranges:[target.range]).some(r=>overlaps(c,r)));
   const related=intersectSpans(spans,offsetsFor(text,associated)),remaining=subtractSpans(spans,related);
   const snapshot=normalize([...(target.ranges?.length?target.ranges:[target.range]),...associated]);
   await model.appendAnnotationVersion(target.id,snapshot,textFor(doc,snapshot),metadata,associated,textFor(doc,associated),related);
   if(!isCurrent())return false;
   if(remaining.length){const r=rangesFor(doc,text,remaining);await model.addAnnotation(doc.uri,r,textFor(doc,r),metadata,remaining);}
  }else await model.addAnnotation(doc.uri,direct,textFor(doc,direct),metadata,spans);
 }
 if(!isCurrent())return false;
 if(extra.length){
  // Deliberately separate: continuity does not identify the exact generating prompt.
  const r=rangesFor(doc,text,extra);
  await model.addAnnotation(doc.uri,r,textFor(doc,r),{tool:metadata.tool,model:metadata.model,modelIdentity:metadata.modelIdentity,sourceType:'ai',captureMethod:'unknown',provenanceStatus:'inferred-by-correlation',confirmedByUser:false,notes:CONTINUITY_NOTE},extra,true);
 }
 if(!isCurrent())return false;
 const visible=model.getAnnotations(doc.uri).filter(a=>sameCaptureSource(a.source,metadata)).flatMap(a=>getCurrentLiveSpans(a,text));
 if(subtractSpans(all,visible).some(s=>/\S/u.test(text.slice(s.start,s.end))))throw new Error('Attribution application did not retain the expected source spans');
 return true;
}

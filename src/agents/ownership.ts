import type {ModelIdentity} from '../providers/modelIdentity';
/** Only merge revisions when both agent and available model evidence agree.
 * Distinct or missing-vs-known model evidence never relabels older ownership. */
export function sameCaptureSource(a:{tool?:string;model?:string;modelIdentity?:ModelIdentity},b:typeof a):boolean{
 return a.tool===b.tool && (a.model??'')===(b.model??'') && (a.modelIdentity?.id??'')===(b.modelIdentity?.id??'')&&(a.modelIdentity?.kind??'')===(b.modelIdentity?.kind??'');
}
export interface LineSpan{startLine:number;endLine:number}
export function subtractOwnedLines(owned:readonly LineSpan[],changed:readonly LineSpan[]):LineSpan[]{
 let remaining=owned.map(x=>({...x}));
 for(const cut of changed){remaining=remaining.flatMap(r=>{
  if(r.endLine<cut.startLine||r.startLine>cut.endLine)return [r];
  const parts:LineSpan[]=[];
  if(r.startLine<cut.startLine)parts.push({startLine:r.startLine,endLine:cut.startLine-1});
  if(r.endLine>cut.endLine)parts.push({startLine:cut.endLine+1,endLine:r.endLine});
  return parts;
 });}
 return remaining;
}

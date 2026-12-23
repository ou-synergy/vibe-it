/** Conservative replay for one explicit Update File section. No shell execution,
 * fuzzy context, or offset guessing. Multi-file update sets are split separately. */
import * as path from 'node:path';
export type SingleFilePatch={file:string;patch:string};
type Hunk={old:string[];next:string[];hasChange:boolean;eof:boolean};
const normalize=(text:string)=>text.replace(/\r\n?/g,'\n');
function parseHunks(body:readonly string[]):Hunk[]|undefined {
  const hunks:Hunk[]=[];let current:Hunk|undefined;
  for(const line of body){
    if(line==='@@'||line.startsWith('@@ ')){
      if(current?.eof)return undefined;
      if(current)hunks.push(current);
      if(hunks.length>=128)return undefined;
      current={old:[],next:[],hasChange:false,eof:false};continue;
    }
    if(!current)return undefined;
    if(line==='*** End of File'){if(current.eof)return undefined;current.eof=true;continue;}
    if(current.eof)return undefined;
    const prefix=line[0];if(![' ','+','-'].includes(prefix))return undefined;
    const text=line.slice(1);
    if(prefix!=='+')current.old.push(text);
    if(prefix!=='-')current.next.push(text);
    if(prefix!==' ')current.hasChange=true;
  }
  if(current)hunks.push(current);
  if(!hunks.length||hunks.some(x=>!x.old.length||!x.hasChange))return undefined;
  return hunks;
}
export function parseSingleFilePatch(raw:string):SingleFilePatch|undefined {
  if(typeof raw!=='string'||raw.length>160000)return undefined;
  const text=normalize(raw),lines=text.trimEnd().split('\n');
  if(lines[0]!=='*** Begin Patch'||lines.at(-1)!=='*** End Patch'||!lines[1]?.startsWith('*** Update File: '))return undefined;
  const file=lines[1].slice('*** Update File: '.length).trim();
  if(!file||path.isAbsolute(file)||path.win32.isAbsolute(file)||/^[A-Za-z]:/.test(file)||file.includes('\0')||file.replaceAll('\\','/').split('/').some(x=>x==='..'))return undefined;
  if(!parseHunks(lines.slice(2,-1)))return undefined;
  return {file,patch:text};
}
export function replaySingleFilePatch(before:string,patch:string):string|undefined {
  const parsed=parseSingleFilePatch(patch);if(!parsed)return undefined;
  const hunks=parseHunks(parsed.patch.trimEnd().split('\n').slice(2,-1));if(!hunks)return undefined;
  // Whole-line matches only. Bound the work of replay on unusually large input.
  if(before.length>2000000)return undefined;
  const original=normalize(before);const content=original.split('\n');let end=0,comparisons=0;
  for(const h of hunks){
    const positions:number[]=[];
    for(let i=end;i<=content.length-h.old.length;i++){
      if(h.eof&&i+h.old.length!==content.length&&!(i+h.old.length===content.length-1&&content.at(-1)===''))continue;
      comparisons+=h.old.length;if(comparisons>3000000)return undefined;
      if(h.old.every((line,j)=>content[i+j]===line)){positions.push(i);if(positions.length>1)break;}
    }
    if(positions.length!==1)return undefined;
    const i=positions[0];content.splice(i,h.old.length,...h.next);end=i+h.next.length;
  }
  const result=content.join('\n');return result!==original?result:undefined;
}

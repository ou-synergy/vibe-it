/** Locate a single exact, unique code fragment. No fuzzy matching, no inferred
 * provenance, and no automatic reassignment to look-alike functions. */
export interface ExactPosition {startLine:number;startCharacter:number;endLine:number;endCharacter:number;}
const normalize=(value:string)=>value.replace(/\r\n?/g,'\n');
function toPosition(text:string,offset:number):{line:number;character:number}{
  const before=text.slice(0,offset);
  const index=before.lastIndexOf('\n');
  return {line:(before.match(/\n/g)||[]).length,character:offset-index-1};
}
export function exactUniqueLocation(source:string,snippet:string):ExactPosition|undefined {
  const code=normalize(source),target=normalize(snippet);
  if(target.trim().length<8 || target.length>1024*1024 || code.includes('\0') || target.includes('\0')) {return undefined;}
  const start=code.indexOf(target);
  if(start<0 || code.indexOf(target,start+1)>=0){return undefined;}
  const a=toPosition(code,start),b=toPosition(code,start+target.length);
  return {startLine:a.line,startCharacter:a.character,endLine:b.line,endCharacter:b.character};
}
export function samePosition(a:ExactPosition,b:ExactPosition):boolean {
  return a.startLine===b.startLine&&a.startCharacter===b.startCharacter&&a.endLine===b.endLine&&a.endCharacter===b.endCharacter;
}

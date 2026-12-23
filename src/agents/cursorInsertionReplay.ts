/** Exact, bounded reverse replay for Cursor's unpositioned insertion batches.
 * No guessed insertion offset, no generic empty-string replacements. */
export function replayCursorInsertions(before:string, after:string, input:Record<string,unknown>):string|undefined {
 const norm=(s:string)=>s.replace(/\r\n?/g,'\n');
 const start=norm(before), target=norm(after);
 if(start===target||start.length>1_000_000||target.length>1_000_000||!Array.isArray(input.edits)||!input.edits.length||input.edits.length>8)return;
 const edits:{old:string;next:string}[]=[];
 for(const e of input.edits){if(!e||typeof e.old_string!=='string'||typeof e.new_string!=='string'||!e.new_string||e.replace_all===true)return;edits.push({old:norm(e.old_string),next:norm(e.new_string)});}
 let matches=0, steps=0, exhausted=false;
 function reverse(i:number,text:string):void{
  if(++steps>2000){exhausted=true;return;}
  if(matches>1||exhausted)return;
  if(i<0){if(text===start)matches++;return;}
  const {old,next}=edits[i];
  if(old===next)return;
  for(let p=text.indexOf(next);p!==-1;p=text.indexOf(next,p+1)){
   if(++steps>2000){exhausted=true;return;}
   const prior=text.slice(0,p)+old+text.slice(p+next.length);
   if(old&&(prior.indexOf(old)!==p||prior.indexOf(old,p+1)!==-1))continue;
   reverse(i-1,prior);if(matches>1||exhausted)return;
  }
 }
 reverse(edits.length-1,target);
 return matches===1&&!exhausted?target:undefined;
}

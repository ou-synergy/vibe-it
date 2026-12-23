import * as path from 'node:path';
import {parseSingleFilePatch} from './patchReplay';
/** Split only explicit Update File sections. A move, add, delete, shell command,
 * malformed section, or duplicate destination makes the entire patch unsupported.
 * Each resulting patch must still replay against the observed file contents. */
export function splitUpdatePatch(raw:string):Array<{file:string;patch:string}>|undefined {
  if(typeof raw!=='string'||raw.length>160000)return undefined;
  const lines=raw.replace(/\r\n?/g,'\n').trimEnd().split('\n');
  if(lines[0]!=='*** Begin Patch'||lines.at(-1)!=='*** End Patch')return undefined;
  const sections:Array<{file:string;body:string[]}>=[];
  const seen=new Set<string>();
  for(const line of lines.slice(1,-1)){
    if(line.startsWith('*** Update File: ')){
      const file=line.slice('*** Update File: '.length).trim();
      if(!file||file.includes('\0')||path.posix.isAbsolute(file)||path.win32.isAbsolute(file)||/^[A-Za-z]:/.test(file)||file.includes('\\')||file.split('/').some(x=>!x||x==='.'||x==='..'))return undefined;
      const key=process.platform==='win32'?file.toLowerCase():file;
      if(seen.has(key)||sections.length>=32)return undefined;
      seen.add(key);sections.push({file,body:[]});
    }else{
      if(!sections.length||(!line.startsWith('@@')&&!/^[ +\-]/.test(line)&&line!=='*** End of File'))return undefined;
      sections.at(-1)!.body.push(line);
    }
  }
  if(!sections.length||sections.some(s=>!s.body[0]?.startsWith('@@')||!s.body.some(l=>/^[+-]/.test(l))))return undefined;
  const parts=sections.map(s=>({file:s.file,patch:['*** Begin Patch',`*** Update File: ${s.file}`,...s.body,'*** End Patch'].join('\n')}));
  return parts.every(p=>!!parseSingleFilePatch(p.patch))?parts:undefined;
}

import * as path from 'node:path';
/** Bounded add-only patch parser. No update/delete/move interpretation. */
export function parseAddFilePatch(raw:string):Array<{file:string;content:string}>|undefined {
  if(typeof raw!=='string'||raw.length>160000)return undefined;
  const lines=raw.replace(/\r\n?/g,'\n').trimEnd().split('\n');
  if(lines[0]!=='*** Begin Patch'||lines.at(-1)!=='*** End Patch')return undefined;
  const files:Array<{file:string;lines:string[]}>=[];const seen=new Set<string>();
  for(const line of lines.slice(1,-1)){
    if(line.startsWith('*** Add File: ')){
      const file=line.slice(14);const key=process.platform==='win32'?file.toLowerCase():file;
      if(!file||file!==file.trim()||path.posix.isAbsolute(file)||path.win32.isAbsolute(file)||/[\\:\x00]/.test(file)||file.split('/').some(p=>!p||p==='.'||p==='..')||seen.has(key)||files.length>=32)return undefined;
      seen.add(key);files.push({file,lines:[]});
    }else if(line.startsWith('+')&&files.length)files[files.length-1].lines.push(line.slice(1));else return undefined;
  }
  return files.length&&files.every(f=>f.lines.length)?files.map(f=>({file:f.file,content:f.lines.join('\n')+'\n'})):undefined;
}

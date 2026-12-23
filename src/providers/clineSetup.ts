import * as fs from 'node:fs/promises';
import * as path from 'node:path';
const events=['UserPromptSubmit','PostToolUse'] as const;
function script(command:string):string{return '#!/usr/bin/env sh\n'+command+'\n';}
async function read(file:string):Promise<string|undefined>{try{return await fs.readFile(file,'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}}
/** Cline has fixed filenames. Never replace existing developer hooks. */
export async function configureCline(root:string,command:(event:string)=>string):Promise<void>{
 if(process.platform==='win32')throw Error('Cline workspace hooks are not supported on Windows in this candidate.');
 const dir=path.join(root,'.clinerules','hooks');
 const entries=events.map(event=>({file:path.join(dir,event),content:script(command(event))}));
 for(const e of entries){const old=await read(e.file);if(old!==undefined&&old!==e.content)throw Error('Existing Cline hook is not owned by Vibe-It: '+e.file);}
 await fs.mkdir(dir,{recursive:true});const created:string[]=[];
 try{for(const e of entries){if(await read(e.file)===undefined){await fs.writeFile(e.file,e.content,{flag:'wx',mode:0o700});created.push(e.file);}}}
 catch(error){for(const file of created){const entry=entries.find(e=>e.file===file);if(entry&&await read(file)===entry.content)await fs.unlink(file);}throw error;}
}
export async function removeCline(root:string,command:(event:string)=>string):Promise<void>{
 const entries=events.map(event=>({file:path.join(root,'.clinerules','hooks',event),content:script(command(event))}));
 for(const e of entries){const old=await read(e.file);if(old!==undefined&&old!==e.content)throw Error('Refusing to remove a modified Cline hook: '+e.file);}
 for(const e of entries){if(await read(e.file)===e.content)await fs.unlink(e.file);}
}

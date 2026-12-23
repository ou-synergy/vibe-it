// Vibe-It opt-in local-only agent hook. Node 18+. Installed by the user in the
// extension's private storage; NEVER prints prompts/tool inputs to stdout.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const [provider, eventName, logFile, workspace] = process.argv.slice(2);
const allowed = ['copilot','gemini','codex','cursor','cline','claude'];
function asObject(v) {return v && typeof v==='object' && !Array.isArray(v)?v:null;}
// Private, bounded snapshots of only the explicitly named file. Never walk
// the project, record shell contents, or follow file/parent symlinks.
function checkpointFile(filename,allowMissing){
  try{
    const root=path.resolve(workspace),file=path.resolve(filename),rel=path.relative(root,file);
    if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel.split(path.sep).some(x=>['.git','node_modules','dist','build','out','coverage'].includes(x)))return;
    const realRoot=fs.realpathSync(root),parent=fs.realpathSync(path.dirname(file));
    const parentRel=path.relative(realRoot,parent);
    if(parentRel==='..'||parentRel.startsWith('..'+path.sep)||path.isAbsolute(parentRel))return;
    // Require the physical parent to correspond to its lexical position under
    // the real workspace root, not a redirected symlink inside the workspace.
    const expected=path.join(realRoot,path.dirname(rel));
    if(process.platform==='win32'?expected.toLowerCase()!==parent.toLowerCase():expected!==parent)return;
    let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT'&&allowMissing)return '';return;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>48_000)return;
    const raw=fs.readFileSync(file);const final=fs.lstatSync(file);
    if(final.isSymbolicLink()||!final.isFile()||final.size!==stat.size||final.mtimeMs!==stat.mtimeMs||final.ino!==stat.ino||raw.length!==stat.size||raw.includes(0))return;
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
  }catch{return;}
}
function pendingCheckpoint(id){
  const dir=path.join(path.dirname(logFile),'claude-checkpoints');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Invalid checkpoint directory');
  return {dir,file:path.join(dir,createHash('sha256').update(id).digest('hex')+'.json')};
}
function saveCheckpoint(id,file,tool){
  try{
    const target=pendingCheckpoint(id),now=Date.now();
    const items=fs.readdirSync(target.dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n));
    for(const name of items.slice(0,200)){const p=path.join(target.dir,name);try{if(now-fs.lstatSync(p).mtimeMs>600_000)fs.unlinkSync(p);}catch{}}
    if(fs.readdirSync(target.dir).length>=128)return;
    const before=checkpointFile(file,tool==='Write');if(before===undefined)return;
    fs.writeFileSync(target.file,JSON.stringify({file,tool,before,at:now}),{flag:'wx',mode:0o600});
  }catch{}
}
function takeCheckpoint(id,file,tool,failed){
  try{
    const target=pendingCheckpoint(id),stat=fs.lstatSync(target.file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>300_000)return;
    const raw=fs.readFileSync(target.file,'utf8');fs.unlinkSync(target.file);
    if(failed)return;
    const pre=JSON.parse(raw),now=Date.now();
    if(pre.file!==file||pre.tool!==tool||typeof pre.before!=='string'||!Number.isFinite(pre.at)||pre.at>now||now-pre.at>600_000)return;
    const after=checkpointFile(file,false);if(after===undefined)return;
    if(pre.before.length+after.length>96_000)return;
    return {before:pre.before,after,preAt:pre.at};
  }catch{return;}
}
function emit(input) {
  if (!allowed.includes(provider) || !path.isAbsolute(workspace) || !path.isAbsolute(logFile)) return;
  const data = asObject(input);
  if (!data) return;
  function nativePath(value){
    if(typeof value!=='string'||value.includes('\0'))return undefined;
    if(process.platform==='win32'&&/^\/[a-z]:[\\/]/i.test(value))value=value.slice(1);
    return path.isAbsolute(value)?path.resolve(value):undefined;
  }
  const actualCwd = typeof data.cwd==='string' ? nativePath(data.cwd) : workspace;
  if(!actualCwd)return;
  // Hooks can run in other workspaces; never mix their events into this trace.
  if (!path.isAbsolute(actualCwd)) return;
  const rel = path.relative(path.resolve(workspace),path.resolve(actualCwd));
  if (rel==='..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) return;
  const session = provider==='cursor' ? (data.conversation_id ?? data.session_id ?? (eventName==='afterTabFileEdit' ? randomUUID() : undefined)) : provider==='cline'?data.taskId:data.sessionId ?? data.session_id;
  if (typeof session!=='string' || !session || session.length>256) return;
  const now = Date.now();
  const entry = {schema:1,id:randomUUID(),provider,at:now,session,cwd:path.resolve(actualCwd)};
  if(provider==='codex'){
    if(typeof data.turn_id==='string'&&data.turn_id.length<=256&&data.turn_id)entry.turn=data.turn_id;
    if(typeof data.agent_id==='string'&&data.agent_id.length<=256&&data.agent_id)entry.agent=data.agent_id;
  }
  if(provider==='claude') {
    if(data.hook_event_name!==eventName||!nativePath(data.cwd)||process.env.GROK_HOOK_EVENT)return;
    if(typeof data.prompt_id==='string'&&data.prompt_id.length<=256&&data.prompt_id)entry.turn=data.prompt_id;
    if(eventName==='UserPromptSubmit'){
      if(typeof data.prompt!=='string'||!data.prompt.trim())return;
      entry.kind='prompt';entry.prompt=data.prompt.slice(0,16000);
    }else if(['PreToolUse','PostToolUse','PostToolUseFailure'].includes(eventName)){
      if(!['Write','Edit','MultiEdit'].includes(data.tool_name)||!asObject(data.tool_input)||typeof data.tool_use_id!=='string'||!data.tool_use_id||data.tool_use_id.length>256)return;
      const file=nativePath(data.tool_input.file_path);if(!file)return;
      const fileRel=path.relative(path.resolve(workspace),file);if(!fileRel||fileRel==='..'||fileRel.startsWith('..'+path.sep)||path.isAbsolute(fileRel))return;
      entry.id='claude:'+createHash('sha256').update(JSON.stringify([session,data.tool_use_id])).digest('hex');
      if(eventName==='PreToolUse'){saveCheckpoint(entry.id,file,data.tool_name);return;}
      const failed=eventName==='PostToolUseFailure'||data.tool_response?.is_error===true||data.tool_response?.isError===true||!!data.tool_response?.error;
      const checkpoint=takeCheckpoint(entry.id,file,data.tool_name,failed);if(failed)return;
      entry.kind='tool';entry.tool=data.tool_name;entry.input={...data.tool_input,file_path:file};entry.succeeded=true;
      if(checkpoint)entry.checkpoint=checkpoint;
    }else return;
  } else if(provider==='cline') {
    if(data.hookName!==eventName||!Array.isArray(data.workspaceRoots)||data.workspaceRoots.length!==1||typeof data.workspaceRoots[0]!=='string'||path.resolve(data.workspaceRoots[0])!==path.resolve(workspace))return;
    if(eventName==='UserPromptSubmit'){
      const prompt=asObject(data.userPromptSubmit)?.prompt;
      if(typeof prompt!=='string'||!prompt.trim())return;
      entry.kind='prompt';entry.prompt=prompt.slice(0,16000);
    }else if(eventName==='PostToolUse'){
      const result=asObject(data.postToolUse);
      if(result?.success!==true||typeof result.toolName!=='string'||!asObject(result.parameters))return;
      entry.kind='tool';entry.tool=result.toolName;entry.input=result.parameters;entry.succeeded=true;
    }else return;
  } else if (provider==='cursor') {
    // Cursor Tab events need not contain conversation IDs. Never invent a prompt.
    const equal=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
    const roots=data.workspace_roots;
    const envRoot=process.env.CURSOR_PROJECT_DIR;
    if(roots!==undefined&&!Array.isArray(roots))return;
    if(envRoot&&(!nativePath(envRoot)||!equal(nativePath(envRoot),path.resolve(workspace))))return;
    if(Array.isArray(roots)&&roots.length){if(roots.some(r=>!nativePath(r))||!roots.some(r=>equal(nativePath(r),path.resolve(workspace))))return;}
    else if(!envRoot)return;
    if(data.hook_event_name!==undefined&&data.hook_event_name!==eventName)return;
    if (typeof data.generation_id==='string' && data.generation_id.length<=256 && data.generation_id) entry.turn=data.generation_id;
    if(eventName==='beforeSubmitPrompt') {
      if(typeof data.prompt!=='string'||!data.prompt.trim())return;
      entry.kind='prompt';entry.prompt=data.prompt.slice(0,16000);
    } else if(eventName==='afterFileEdit'||eventName==='afterTabFileEdit') {
      if(!nativePath(data.file_path)||!Array.isArray(data.edits)||!data.edits.length||data.edits.length>64)return;
      if(!data.edits.every(e=>asObject(e)&&typeof e.old_string==='string'&&typeof e.new_string==='string'))return;
      const insertion=data.edits.some(e=>!e.old_string);
      if(insertion&&(data.edits.length>8||data.edits.some(e=>!e.new_string||e.range!==undefined||e.old_line!==undefined||e.new_line!==undefined)))return;
      entry.kind='tool';entry.tool=insertion?'CursorInsertions':'MultiEdit';entry.input={file_path:nativePath(data.file_path),edits:data.edits.map(e=>({old_string:e.old_string,new_string:e.new_string}))};entry.succeeded=true;
      entry.interaction=eventName==='afterTabFileEdit'?'tab':'agent';
      // Cursor documents this as selected model, not necessarily response model.
      const selected=data.model_id??data.model;
      if(typeof selected==='string'&&selected.trim()&&selected.length<=180){entry.model=selected;entry.modelKind='selected';}
    } else return;
  } else if (provider==='copilot') {
    if (eventName==='userPromptSubmitted'||eventName==='UserPromptSubmit') {
      if (typeof data.prompt!=='string' || !data.prompt.trim()) return;
      entry.kind='prompt';entry.prompt=data.prompt.slice(0,16000);
    } else if((eventName==='PostToolUse'||eventName==='postToolUse')&&typeof data.tool_name==='string') {
      if(!asObject(data.tool_input))return;
      if(Object.hasOwn(data,'tool_result')) {if(asObject(data.tool_result)?.result_type!=='success')return;}
      else if(typeof data.tool_response!=='string'&&!asObject(data.tool_response))return;
      const response=asObject(data.tool_response);
      if(response?.error||response?.isError===true||response?.is_error===true)return;
      entry.kind='tool';entry.tool=data.tool_name;entry.input=data.tool_input;entry.succeeded=true;
    } else if (eventName==='postToolUse') {
      if (typeof data.toolName!=='string'||!asObject(data.toolArgs)) return;
      if (!asObject(data.toolResult) || data.toolResult.resultType!=='success') return;
      entry.kind='tool';entry.tool=data.toolName;entry.input=data.toolArgs;entry.succeeded=true;
    } else return;
  } else if (provider==='gemini') {
    if (eventName==='BeforeAgent') {
      if (typeof data.prompt!=='string'||!data.prompt.trim()) return;
      entry.kind='prompt';entry.prompt=data.prompt.slice(0,16000);
    } else if (eventName==='BeforeModel') {
      const model=asObject(data.llm_request)?.model;
      if (typeof model!=='string'||!model.trim()||model.length>180) return;
      entry.kind='model';entry.model=model;entry.modelKind='requested';
    } else if (eventName==='AfterTool') {
      if (typeof data.tool_name!=='string'||!asObject(data.tool_input)) return;
      const response = asObject(data.tool_response);
      if (response?.error || response?.isError===true) return;
      // A successful hook event does not establish the file actually changed;
      // the extension must deterministically replay the observed before/after.
      entry.kind='tool';entry.tool=data.tool_name;entry.input=data.tool_input;entry.succeeded=true;
    } else return;
  } else if (provider==='codex') {
    // Official Codex project hooks. Caller must explicitly trust the hook in
    // Codex; this script cannot override agent permissions or tool results.
    if(eventName==='UserPromptSubmit') {
      if(typeof data.prompt!=='string'||!data.prompt.trim())return;
      entry.kind='prompt';entry.prompt=data.prompt.slice(0,16000);
    } else if(eventName==='PreModelRequest') {
      if(typeof data.model!=='string'||!data.model.trim()||data.model.length>180)return;
      entry.kind='model';entry.model=data.model;entry.modelKind='requested';
    } else if(eventName==='PostModelRequest') {
      if(!['completed','failed','cancelled'].includes(data.status))return;
      entry.kind='model';
      if(data.status!=='completed'){entry.modelFailed=true;}
      else {if(typeof data.model!=='string'||!data.model.trim()||data.model.length>180)return;entry.model=data.model;entry.modelKind='completed-request';}
    } else if((eventName==='PostToolUse'||eventName==='postToolUse')&&typeof data.tool_name==='string') {
      if(typeof data.tool_name!=='string'||!asObject(data.tool_input))return;
      const response=asObject(data.tool_response);
      if(response?.isError===true||response?.is_error===true||response?.error)return;
      entry.kind='tool';entry.tool=data.tool_name;entry.input=data.tool_input;entry.succeeded=true;
    }else return;
    if(typeof data.model==='string'&&data.model.trim()&&data.model.length<=180&&entry.kind==='tool'){
      // Event-local evidence for a model, avoiding an association from a
      // different session's model request.
      entry.model=data.model;entry.modelKind='requested';
    }
  }
  let raw=JSON.stringify(entry);
  if(Buffer.byteLength(raw)>200000&&entry.checkpoint){delete entry.checkpoint;raw=JSON.stringify(entry);}
  if (Buffer.byteLength(raw)>200000) return; // Do not truncate operations (would misattribute).
  try {
    fs.mkdirSync(path.dirname(logFile),{recursive:true,mode:0o700});
    // Event logs are private and bounded. Avoid overwriting other agent's file.
    if (fs.existsSync(logFile) && fs.statSync(logFile).size>16*1024*1024) {
      try {fs.renameSync(logFile,logFile+'.old');} catch { /* concurrent rotate */ }
    }
    fs.appendFileSync(logFile,raw+'\n',{mode:0o600});
    try {if (process.platform!=='win32') fs.chmodSync(logFile,0o600);}catch{}
  } catch { /* capture is observational, never blocks the coding agent */ }
}
let chunks=[]; let size=0;
process.stdin.on('data',(chunk)=>{size+=chunk.length;if(size<=300000)chunks.push(chunk);});
process.stdin.on('end',()=>{
  try {if(size<=300000)emit(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{}
  // The hook does not change the agent's permissions, prompt, or tool output.
  process.stdout.write(provider==='cline'?'{"cancel":false}\n':'{}\n');
});
process.stdin.on('error',()=>process.stdout.write(provider==='cline'?'{"cancel":false}\n':'{}\n'));

'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const Module=require('node:module');
const {spawnSync}=require('node:child_process');
const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-install-ws-'));
const privateDir=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-install-private-'));
const oldLoad=Module._load;
const workspaceState=new Map();
const vs={workspace:{workspaceFolders:[{uri:{scheme:'file',fsPath:workspace}}],isTrusted:true}};
Module._load=function(request,parent,isMain){if(request==='vscode')return vs;return oldLoad.call(this,request,parent,isMain);};
const {AgentCaptureService}=require('../out/agents/AgentCaptureService');
const service=new AgentCaptureService({globalStorageUri:{fsPath:privateDir},extensionPath:path.resolve(__dirname,'..'),workspaceState:{get:(k,d)=>workspaceState.get(k)??d,update:async(k,v)=>workspaceState.set(k,v)}},{appendLine:()=>{}});
const copilot=path.join(workspace,'.github','hooks','vibeit.json');
const gemini=path.join(workspace,'.gemini','settings.json');
const opencode=path.join(workspace,'.opencode','plugins','vibeit-tracker.js');
const codex=path.join(workspace,'.codex','hooks.json');
(async()=>{
 try{
   await service.install('copilot');const parsed=JSON.parse(fs.readFileSync(copilot));
   if(process.platform!=='win32') {
     const hook=parsed.hooks.userPromptSubmitted[0].bash;
     const run=spawnSync('bash',['-c',hook],{input:JSON.stringify({sessionId:'real-command',cwd:workspace,prompt:'Test actual installed shell command'}),encoding:'utf8',timeout:5000});
     assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'{}');
     assert.ok((await service.diagnostics()).includes('Copilot/VS Code Chat 1'));
   }
   assert.equal(parsed.version,1);assert.equal(parsed.hooks.postToolUse.length,1);assert.ok(parsed.hooks.userPromptSubmitted[0].bash.includes('userPromptSubmitted'));
   await service.install('copilot');assert.equal(JSON.parse(fs.readFileSync(copilot)).hooks.postToolUse.length,1);
   // An owned hook file may also contain user hooks; never erase those.
   const mixed=JSON.parse(fs.readFileSync(copilot));
   mixed.hooks.postToolUse.push({type:'command',command:'echo preserve-claimed-user-hook'});
   mixed.hooks.sessionStart=[{type:'command',command:'echo preserve-second-hook'}];
   fs.writeFileSync(copilot,JSON.stringify(mixed));
   await service.install('copilot');
   assert.equal(JSON.parse(fs.readFileSync(copilot)).hooks.postToolUse.length,2);
   await service.remove('copilot');
   const remaining=JSON.parse(fs.readFileSync(copilot));
   assert.equal(remaining.hooks.postToolUse.length,1);
   assert.equal(remaining.hooks.postToolUse[0].command,'echo preserve-claimed-user-hook');
   assert.equal(remaining.hooks.sessionStart.length,1);
   fs.unlinkSync(copilot);
   await service.install('copilot');
   await service.remove('copilot');assert.equal(fs.existsSync(copilot),false);
   fs.writeFileSync(copilot,JSON.stringify({version:1,hooks:{preToolUse:[]}}));
   await assert.rejects(service.install('copilot'),/not overwrite/);
   await assert.rejects(service.remove('copilot'),/Refusing/);
   fs.unlinkSync(copilot);
   fs.mkdirSync(path.dirname(gemini),{recursive:true});
   fs.writeFileSync(gemini,JSON.stringify({ui:{theme:'dark'},hooks:{BeforeAgent:[{hooks:[{name:'other',type:'command',command:'echo preserve'}]}]}}));
   await service.install('gemini');
   let g=JSON.parse(fs.readFileSync(gemini));
   if(process.platform!=='win32') {
     const command=g.hooks.BeforeAgent[1].hooks[0].command;
     const run=spawnSync('bash',['-c',command],{input:JSON.stringify({session_id:'g-install',cwd:workspace,prompt:'Test Gemini installed shell command'}),encoding:'utf8',timeout:5000});
     assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'{}');
     assert.ok((await service.diagnostics()).includes('Gemini CLI 1'));
   }
   assert.equal(g.ui.theme,'dark');assert.equal(g.hooks.BeforeAgent.length,2);assert.equal(g.hooks.AfterTool.length,1);
   await service.install('gemini');g=JSON.parse(fs.readFileSync(gemini));assert.equal(g.hooks.BeforeAgent.length,2);
   await service.remove('gemini');g=JSON.parse(fs.readFileSync(gemini));assert.equal(g.hooks.BeforeAgent.length,1);assert.equal(g.hooks.BeforeAgent[0].hooks[0].name,'other');assert.equal(g.ui.theme,'dark');
   fs.mkdirSync(path.dirname(codex),{recursive:true});
   fs.writeFileSync(codex,JSON.stringify({description:'keep user settings',hooks:{SessionStart:[{hooks:[{type:'command',command:'echo hello'}]}]}}));
   await service.install('codex');let c=JSON.parse(fs.readFileSync(codex,'utf8'));
   assert.equal(c.hooks.UserPromptSubmit.length,1);
   assert.equal(c.hooks.PreModelRequest.length,1);
   assert.equal(c.hooks.PostToolUse.length,1);
   assert.equal(c.hooks.SessionStart.length,1);
   assert(c.hooks.PostToolUse[0].hooks[0].commandWindows.includes('codex'));
   if(process.platform!=='win32') {
     const hook=c.hooks.UserPromptSubmit[0].hooks[0].command;
     const run=spawnSync('bash',['-c',hook],{input:JSON.stringify({session_id:'codex-real',cwd:workspace,prompt:'Improve code',model:'gpt-example'}),encoding:'utf8',timeout:5000});
     assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'{}');
     assert.ok((await service.diagnostics()).includes('Codex 1'));
   }
   await service.install('codex');c=JSON.parse(fs.readFileSync(codex));assert.equal(c.hooks.PostToolUse.length,1);
   await service.remove('codex');c=JSON.parse(fs.readFileSync(codex));
   assert.equal(c.description,'keep user settings');assert.equal(c.hooks.SessionStart.length,1);
   assert.equal(c.hooks.PostToolUse,undefined);
   // A pre-existing, otherwise empty config belongs to the developer.
   fs.writeFileSync(codex,JSON.stringify({description:'Do not delete my empty hooks file',hooks:{}}));
   await service.install('codex');await service.remove('codex');
   assert.equal(JSON.parse(fs.readFileSync(codex,'utf8')).description,'Do not delete my empty hooks file');
   // Conversely Vibe-It may clean up a brand-new config it itself created.
   fs.unlinkSync(codex);
   await service.install('codex');await service.remove('codex');
   assert.equal(fs.existsSync(codex),false);
   await service.install('opencode');assert.ok(fs.readFileSync(opencode,'utf8').includes('export default'));
   fs.appendFileSync(opencode,'\n// user custom code');
   await assert.rejects(service.install('opencode'),/Refusing to overwrite/);
   await assert.rejects(service.remove('opencode'),/Refusing to delete/);
   fs.writeFileSync(opencode,fs.readFileSync(opencode,'utf8').replace('\n// user custom code',''));
   await service.remove('opencode');assert.equal(fs.existsSync(opencode),false);
   fs.writeFileSync(opencode,'// a user plugin');
   await assert.rejects(service.install('opencode'),/already exists/);
   await assert.rejects(service.remove('opencode'),/Refusing/);
   const cursor=path.join(workspace,'.cursor','hooks.json');
   fs.mkdirSync(path.dirname(cursor),{recursive:true});
   fs.writeFileSync(cursor,JSON.stringify({version:1,custom:true,hooks:{afterFileEdit:[{command:'echo developer'}]}}));
   await service.install('cursor');await service.install('cursor');
   const cu=JSON.parse(fs.readFileSync(cursor));assert.equal(cu.hooks.afterFileEdit.length,2);assert.equal(cu.hooks.afterTabFileEdit.length,1);
   if(process.platform!=='win32'){
     const run=spawnSync('bash',['-c',cu.hooks.beforeSubmitPrompt[0].command],{input:JSON.stringify({workspace_roots:[workspace],conversation_id:'cursor-install',generation_id:'g',prompt:'Test Cursor installed command'}),encoding:'utf8',timeout:5000});
     assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'{}');assert.ok((await service.diagnostics()).includes('Cursor 1'));
   }
   const runnerFile=service.runner;const baseline=fs.readFileSync(path.join(__dirname,'fixtures','original-0.9.2-hook.cjs.fixture'));
   fs.writeFileSync(runnerFile,baseline);const unchanged=fs.readFileSync(cursor);
   assert.equal(await service.refreshOriginalCursorRunner(),true);assert(fs.readFileSync(cursor).equals(unchanged));assert(fs.readFileSync(runnerFile).equals(fs.readFileSync(path.resolve('media/agents/hook.cjs'))));
   fs.appendFileSync(runnerFile,'\n// local change');assert.equal(await service.refreshOriginalCursorRunner(),false);await assert.rejects(service.install('cursor'),/differs from the known/);
   fs.writeFileSync(runnerFile,fs.readFileSync(path.resolve('media/agents/hook.cjs')));
   const claude=path.join(workspace,'.claude','settings.local.json');fs.mkdirSync(path.dirname(claude),{recursive:true});fs.writeFileSync(claude,JSON.stringify({permissions:{allow:['Read']},hooks:{PostToolUse:[{matcher:'Read',hooks:[{type:'command',command:'echo user'}]}]}}));
   await service.install('claude');await service.install('claude');const cc=JSON.parse(fs.readFileSync(claude));assert.equal(cc.hooks.PostToolUse.length,2);assert.equal(cc.hooks.UserPromptSubmit.length,1);
   if(process.platform!=='win32'){
     const cmd=cc.hooks.PostToolUse[1].hooks[0].command;const target=path.join(workspace,'test.py');const result=spawnSync('bash',['-c',cmd],{input:JSON.stringify({session_id:'native-claude',cwd:workspace,hook_event_name:'PostToolUse',tool_name:'Write',tool_use_id:'tool-1',tool_input:{file_path:target,content:'a=1\n'},tool_response:{success:true}}),encoding:'utf8',timeout:5000});assert.equal(result.status,0,result.stderr);assert.equal(service.match('','a=1\n',target).tool,'Claude');
   }
   await service.remove('claude');const ccRemoved=JSON.parse(fs.readFileSync(claude));assert.equal(ccRemoved.hooks.PostToolUse.length,1);assert.equal(ccRemoved.permissions.allow[0],'Read');
   await service.remove('cursor');const remainingCursor=JSON.parse(fs.readFileSync(cursor));assert.equal(remainingCursor.custom,true);assert.deepEqual(remainingCursor.hooks,{afterFileEdit:[{command:'echo developer'}]});
   if(process.platform!=='win32'){
     await service.install('cline');const promptHook=path.join(workspace,'.clinerules','hooks','UserPromptSubmit');
     const run=spawnSync(promptHook,[],{input:JSON.stringify({workspaceRoots:[workspace],taskId:'cline-install',hookName:'UserPromptSubmit',userPromptSubmit:{prompt:'Test Cline installed command'}}),encoding:'utf8',timeout:5000});
     assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'{"cancel":false}');assert.ok((await service.diagnostics()).includes('Cline 1'));
     await service.remove('cline');assert.equal(fs.existsSync(promptHook),false);
   }else await assert.rejects(service.install('cline'),/not supported on Windows/);
   console.log('Agent installation passed: real POSIX hook commands, idempotency, mixed hook preservation, safe uninstall, modified-plugin refusal, Gemini backup, and user settings retention.');
 }finally {Module._load=oldLoad;fs.rmSync(workspace,{recursive:true,force:true});fs.rmSync(privateDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});

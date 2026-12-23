'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const cp=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {matchAgentEvents,normalizeFileTool,safeWorkspaceFile,validAgentEvent}=require('../out/agents/eventCore');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-agent-'));
const workspace=path.join(root,'workspace');fs.mkdirSync(workspace);
const runner=path.resolve(__dirname,'../media/agents/hook.cjs');
const file=path.join(workspace,'lib','core.ts');
const log=path.join(root,'private','events.jsonl');
let passed=0;
function test(name,fn){fn();passed++;console.log('✓ '+name);}
function run(agent,kind,data){
  const r=cp.spawnSync(process.execPath,[runner,agent,kind,log,workspace],{input:JSON.stringify(data),encoding:'utf8',timeout:5000});
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'{}');
}
function events(){return fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];}
function clear(){try{fs.unlinkSync(log);}catch{}}
function match(before,after,filename=file,ev=events(),consumed=new Set()){return matchAgentEvents(before,after,filename,workspace,ev,consumed);}
try {
 test('reject cross-workspace file paths and traversal',()=>{
   assert.equal(safeWorkspaceFile(workspace,'../../etc/passwd'),undefined);
   assert.equal(safeWorkspaceFile(workspace,'/etc/passwd'),undefined);
   assert.equal(safeWorkspaceFile(workspace,'lib/core.ts'),file);
 });
 test('normalize only deterministic write/edit tools',()=>{
   assert.equal(normalizeFileTool('apply_patch',{file_path:file,patch:'x'}),undefined);
   assert.equal(normalizeFileTool('run_shell_command',{command:'echo x'}),undefined);
   assert.equal(normalizeFileTool('edit',{filePath:file,oldString:'old',newString:'new'}).name,'Edit');
   assert.equal(normalizeFileTool('replace',{file_path:file,old_string:'old',new_string:'new'}).name,'Edit');
   assert.equal(normalizeFileTool('write_file',{file_path:file,content:'new'}).name,'Write');
   assert.equal(normalizeFileTool('edit_file',{file_path:file,oldString:'old',newString:'new'}).name,'Edit');
   assert.equal(normalizeFileTool('edit_file',{file_path:file,newString:'new'}),undefined);
 });
 test('Copilot / VS Code Chat: prompt and successful tool => exact replay, unknown model',()=>{
   clear();
   run('copilot','userPromptSubmitted',{sessionId:'cop1',cwd:workspace,prompt:'Fix hello()'});
   run('copilot','postToolUse',{sessionId:'cop1',cwd:workspace,toolName:'edit',toolArgs:{file_path:file,old_string:'hello',new_string:'goodbye'},toolResult:{resultType:'success'}});
   const result=match('hello world','goodbye world');
   assert.equal(result.tool,'GitHub Copilot');assert.equal(result.prompt,'Fix hello()');
   assert.equal(result.model,undefined);
   assert.equal(result.operationIds.length,1);
   assert.equal(match('hello world','unrelated world'),undefined);
   assert.equal(match('hello world','goodbye world',file,events(),new Set(result.operationIds)),undefined);
 });
 test('different session prompt cannot leak into a tool operation',()=>{
   clear();run('copilot','userPromptSubmitted',{sessionId:'first',cwd:workspace,prompt:'Secret other session'});
   run('copilot','postToolUse',{sessionId:'second',cwd:workspace,toolName:'create',toolArgs:{file_path:file,content:'new'},toolResult:{resultType:'success'}});
   assert.equal(match('old','new'),undefined);
 });
 test('Copilot failed tool is ignored, no false positive',()=>{
   clear();run('copilot','userPromptSubmitted',{sessionId:'c',cwd:workspace,prompt:'Fix code'});
   run('copilot','postToolUse',{sessionId:'c',cwd:workspace,toolName:'edit',toolArgs:{file_path:file,old_string:'bad',new_string:'good'},toolResult:{resultType:'error'}});
   assert.equal(match('bad','good'),undefined);
 });
 test('Copilot missing tool-result proof must not be attributed',()=>{
   clear();run('copilot','userPromptSubmitted',{sessionId:'cx',cwd:workspace,prompt:'Fix the value'});
   run('copilot','postToolUse',{sessionId:'cx',cwd:workspace,toolName:'edit',toolArgs:{file_path:file,old_string:'bad',new_string:'good'}});
   assert.equal(match('bad','good'),undefined);
 });
 test('Gemini CLI tool + model + prompt captures direct fields',()=>{
   clear();run('gemini','BeforeAgent',{session_id:'g',cwd:workspace,prompt:'Change one line'});
   run('gemini','BeforeModel',{session_id:'g',cwd:workspace,llm_request:{model:'gemini-2.5-pro'}});
   run('gemini','AfterTool',{session_id:'g',cwd:workspace,tool_name:'replace',tool_input:{file_path:file,old_string:'foo',new_string:'bar'},tool_response:{error:null}});
   const result=match('foo(1)','bar(1)');
   assert.equal(result.tool,'Gemini CLI');assert.equal(result.model,undefined);assert.deepEqual(result.modelIdentity,{id:'gemini-2.5-pro',kind:'requested'});
   assert.equal(result.prompt,'Change one line');
 });
 test('Gemini error response is ignored',()=>{
   clear();run('gemini','BeforeAgent',{session_id:'g',cwd:workspace,prompt:'Make change'});
   run('gemini','AfterTool',{session_id:'g',cwd:workspace,tool_name:'write_file',tool_input:{file_path:file,content:'changed'},tool_response:{error:'permission denied'}});
   assert.equal(match('before','changed'),undefined);
 });
 test('mixed agents matching the same outcome are ambiguous, not auto-attributed',()=>{
   clear();run('copilot','userPromptSubmitted',{sessionId:'c',cwd:workspace,prompt:'Replace'});
   run('copilot','postToolUse',{sessionId:'c',cwd:workspace,toolName:'create',toolArgs:{file_path:file,content:'X'},toolResult:{resultType:'success'}});
   run('gemini','BeforeAgent',{session_id:'g',cwd:workspace,prompt:'Replace'});
   run('gemini','AfterTool',{session_id:'g',cwd:workspace,tool_name:'write_file',tool_input:{file_path:file,content:'X'},tool_response:{}});
   assert.equal(match('Y','X'),undefined);
 });
 test('directory isolation: hooks running outside project are ignored',()=>{
   clear();run('copilot','userPromptSubmitted',{sessionId:'c',cwd:path.join(root,'elsewhere'),prompt:'Private prompt'});
   assert.equal(events().length,0);
 });
 test('accept two-operation chain and preserve both prompt references',()=>{
   clear();run('gemini','BeforeAgent',{session_id:'g',cwd:workspace,prompt:'First change'});
   run('gemini','AfterTool',{session_id:'g',cwd:workspace,tool_name:'replace',tool_input:{file_path:file,old_string:'alpha',new_string:'beta'},tool_response:{}});
   run('gemini','BeforeAgent',{session_id:'g',cwd:workspace,prompt:'Second change'});
   run('gemini','AfterTool',{session_id:'g',cwd:workspace,tool_name:'replace',tool_input:{file_path:file,old_string:'beta',new_string:'gamma'},tool_response:{}});
   const result=match('alpha','gamma');assert.equal(result.operationIds.length,2);
   assert.deepEqual(result.relatedPrompts.map(x=>x.prompt),['First change','Second change']);
 });
 test('generic file-name mentions and shell output do not count as source attribution',()=>{
   clear();run('gemini','BeforeAgent',{session_id:'g',cwd:workspace,prompt:'Update core.ts'});
   run('gemini','AfterTool',{session_id:'g',cwd:workspace,tool_name:'run_shell_command',tool_input:{command:'echo gamma > core.ts',file_path:file},tool_response:{}});
   assert.equal(match('alpha','gamma'),undefined);
 });
 test('OpenCode V1/V2 plugin is syntactically valid and V2 hooks create evidence',()=>{
   clear();const template=fs.readFileSync(path.resolve(__dirname,'../media/agents/opencode-plugin.js.txt'),'utf8');
   const src=template.replaceAll('__VIBEIT_EVENT_FILE__',JSON.stringify(log)).replaceAll('__VIBEIT_ROOT__',JSON.stringify(workspace));
   const tmp=path.join(root,'vibeit-plugin.mjs');fs.writeFileSync(tmp,src);
   const r=cp.spawnSync(process.execPath,['--input-type=module','-e',`import plugin from ${JSON.stringify(pathToFileURL(tmp).href)};
     const hooks={};await plugin.setup({session:{hook:async(k,f)=>{hooks['s:'+k]=f}},tool:{hook:async(k,f)=>{hooks['t:'+k]=f}}});
     await hooks['s:prompt']({sessionID:'oc',prompt:{text:'OpenCode fixes thing'}});
     await hooks['s:experimental.model.resolve']({sessionID:'oc',kind:'title',model:{providerID:'another',id:'wrong'}});
     await hooks['s:experimental.model.resolve']({sessionID:'oc',kind:'primary',model:{providerID:'anthropic',id:'claude-sonnet'}});
     await hooks['t:execute.after']({sessionID:'oc',status:'completed',tool:'edit',input:{filePath:${JSON.stringify(file)},oldString:'bad',newString:'good'}});
     const v1=await plugin.server(); await v1['chat.message']({sessionID:'v1'},{parts:[{type:'text',text:'V1 edit'}]});
     await v1['tool.execute.after']({sessionID:'v1',tool:'edit'},{args:{filePath:${JSON.stringify(file)},oldString:'zero',newString:'one'}});`],{encoding:'utf8',timeout:6000});
   assert.equal(r.status,0,r.stderr);const got=match('bad','good');assert.equal(got.tool,'OpenCode');
   assert.equal(got.prompt,'OpenCode fixes thing');assert.equal(got.model,'anthropic/claude-sonnet');
   assert.equal(match('zero','one').prompt,'V1 edit');
 });
 console.log(`Multi-agent capture: ${passed} regression tests passed.`);
}finally {fs.rmSync(root,{recursive:true,force:true});}

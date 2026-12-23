'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {matchAgentEvents}=require('../out/agents/eventCore');
const {modelIdentityLabel,validateModelIdentity}=require('../out/providers/modelIdentity');
const {parseAddFilePatch}=require('../out/agents/addFilePatch');
const {cursorConfig}=require('../out/providers/cursorSetup');
const {configureCline,removeCline}=require('../out/providers/clineSetup');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-universal-')),log=path.join(root,'trace.jsonl'),file=path.join(root,'a.js');
const runner=path.resolve(__dirname,'../media/agents/hook.cjs');
function run(provider,event,data){const result=spawnSync(process.execPath,[runner,provider,event,log,root],{input:JSON.stringify({cwd:root,...data}),encoding:'utf8',timeout:5000});assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),provider==='cline'?'{"cancel":false}':'{}');}
function events(){return fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[];}
function reset(){fs.rmSync(log,{force:true});}
function match(before='old',after='new',target=file,consumed=new Set()){return matchAgentEvents(before,after,target,root,events(),consumed);}
(async()=>{try{
 const cursor={workspace_roots:[root],conversation_id:'c',generation_id:'g'};
 run('cursor','beforeSubmitPrompt',{...cursor,prompt:'Change it'});
 run('cursor','afterFileEdit',{...cursor,file_path:file,edits:[{old_string:'old',new_string:'new'}],model_id:'future-model'});
 assert.equal(match().tool,'Cursor');assert.equal(match().model,undefined);assert.deepEqual(match().modelIdentity,{id:'future-model',kind:'selected'});assert.equal(match('old old','new old'),undefined);
 reset();run('cursor','afterTabFileEdit',{workspace_roots:[root],file_path:file,edits:[{old_string:'old',new_string:'new'}]});assert.equal(match().prompt,'');
 reset();run('cursor','afterTabFileEdit',{workspace_roots:[root],file_path:file,edits:[{old_string:'',new_string:'new'}]});assert.equal(events().length,1);assert.equal(match('','new').tool,'Cursor');assert.equal(match('old','new'),undefined);
 reset();const c={workspaceRoots:[root],taskId:'task'};
 run('cline','UserPromptSubmit',{...c,hookName:'UserPromptSubmit',userPromptSubmit:{prompt:'Change it'}});
 run('cline','PostToolUse',{...c,hookName:'PostToolUse',postToolUse:{success:true,toolName:'Edit',parameters:{file_path:file,old_string:'old',new_string:'new'}}});assert.equal(match().tool,'Cline');
 run('cline','PostToolUse',{...c,hookName:'PostToolUse',postToolUse:{success:false,toolName:'Edit',parameters:{file_path:file,old_string:'old',new_string:'new'}}});assert.equal(events().length,2);
 reset();const cop={session_id:'cop'};run('copilot','UserPromptSubmit',{...cop,prompt:'Edit'});const edit={...cop,tool_name:'Edit',tool_input:{file_path:file,old_string:'old',new_string:'new'}};
 run('copilot','PostToolUse',{...edit,tool_result:{result_type:'failure'}});run('copilot','PostToolUse',{...edit,tool_response:null});assert.equal(events().length,1);
 run('copilot','PostToolUse',{...edit,tool_result:{result_type:'success'}});assert.equal(match().tool,'GitHub Copilot');
 reset();const cod={session_id:'cod',turn_id:'1',agent_id:'main'};run('codex','UserPromptSubmit',{...cod,prompt:'Edit'});run('codex','PreModelRequest',{...cod,model:'new-model'});run('codex','PostModelRequest',{...cod,model:'new-model',status:'completed'});
 const tool={...cod,tool_name:'Edit',tool_input:{file_path:file,old_string:'old',new_string:'new'},tool_response:{success:true}};run('codex','PostToolUse',tool);assert.equal(match().modelIdentity.kind,'completed-request');
 reset();run('codex','UserPromptSubmit',{...cod,prompt:'Edit'});run('codex','PreModelRequest',{...cod,model:'new-model'});run('codex','PostModelRequest',{...cod,status:'failed'});run('codex','PostToolUse',tool);assert.equal(match().modelIdentity,undefined);
 reset();run('codex','UserPromptSubmit',{...cod,prompt:'Edit'});run('codex','PreModelRequest',{...cod,model:'new-model'});run('codex','PostToolUse',{...tool,turn_id:'2'});assert.equal(match(),undefined);run('codex','PostToolUse',{...tool,agent_id:'child'});assert.equal(match(),undefined);
 reset();const patch='*** Begin Patch\n*** Add File: a.js\n+one\n*** Add File: b.js\n+two\n*** End Patch';run('codex','UserPromptSubmit',{...cod,prompt:'Add files'});run('codex','PostToolUse',{...cod,tool_name:'apply_patch',tool_input:{command:patch},tool_response:{success:true}});const a=match('','one\n');assert(a);assert.equal(match('old','one\n'),undefined);const b=match('','two\n',path.join(root,'b.js'),new Set(a.operationIds));assert(b);assert.notEqual(a.operationId,b.operationId);assert.equal(parseAddFilePatch(patch.replace('a.js','../a.js')),undefined);
 const cc=JSON.stringify({version:1,hooks:{afterFileEdit:[{command:'afterFileEdit',timeout:10}]}});assert.throws(()=>cursorConfig(cc,e=>e),/modified/);assert.deepEqual(cursorConfig(cc,e=>e,true),JSON.parse(cc));
 assert.equal(validateModelIdentity({id:'bad\nmodel',kind:'response'}),undefined);assert.match(modelIdentityLabel({modelIdentity:{id:'future',kind:'requested'}}),/response unknown/);
 if(process.platform!=='win32'){const cmd=e=>'echo '+e;await configureCline(root,cmd);await configureCline(root,cmd);const hook=path.join(root,'.clinerules','hooks','PostToolUse');fs.writeFileSync(hook,'user content');await assert.rejects(configureCline(root,cmd),/not owned/);await assert.rejects(removeCline(root,cmd),/modified/);assert.equal(fs.readFileSync(hook,'utf8'),'user content');fs.unlinkSync(hook);await removeCline(root,cmd);}
 console.log('PASS Cursor agent/Tab, Cline success and ownership, Copilot snake case, Codex model boundaries and add-only patch, model labels');
}finally{fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});

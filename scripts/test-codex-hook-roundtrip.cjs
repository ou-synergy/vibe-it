'use strict';
/** End-to-end local hook runner smoke test with representative, synthetic Codex events.
 * This is NOT a live Codex/VS Code compatibility test.
 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {matchAgentEvents}=require('../out/agents/eventCore');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'vibeit-codex-hook-'));
try{
 const root=path.join(temp,'project');fs.mkdirSync(path.join(root,'src'),{recursive:true});
 const log=path.join(temp,'private','events.jsonl');
 const runner=path.join(__dirname,'../media/agents/hook.cjs');
 function run(event,input){
   const r=spawnSync(process.execPath,[runner,'codex',event,log,root],{input:JSON.stringify({cwd:root,session_id:'codex-test-session',...input}),encoding:'utf8',timeout:4000});
   assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'{}');
 }
 const patch='*** Begin Patch\n*** Update File: src/main.py\n@@\n def calculate():\n-    return 2\n+    return 3\n*** End Patch';
 run('UserPromptSubmit',{prompt:'Change calculate to return three'});
 run('PreModelRequest',{model:'synthetic-model-id'});
 run('PostToolUse',{tool_name:'apply_patch',tool_input:{command:patch},tool_response:{success:true}});
 const entries=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(entries.map(e=>e.kind),['prompt','model','tool']);
 const trace=matchAgentEvents('def calculate():\n    return 2\n','def calculate():\n    return 3\n',path.join(root,'src/main.py'),root,entries,new Set());
 assert(trace,'A uniquely replayable hooked operation should be linked');
 assert.equal(trace.tool,'OpenAI Codex');assert.equal(trace.model,undefined);assert.deepEqual(trace.modelIdentity,{id:'synthetic-model-id',kind:'requested'});
 assert.equal(trace.prompt,'Change calculate to return three');
 run('PostToolUse',{tool_name:'apply_patch',tool_input:{command:patch},tool_response:{isError:true}});
 const later=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(later.length,3,'Failed operations cannot be treated as successful');
 run('PostToolUse',{tool_name:'shell_command',tool_input:{command:'touch src/main.py'},tool_response:{success:true}});
 const shellEntries=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(shellEntries.length,4,'Unsupported shell input can be logged for diagnosis');
 assert.equal(matchAgentEvents('x','y',path.join(root,'src/main.py'),root,[...shellEntries.slice(0,2),shellEntries.at(-1)],new Set()),undefined);
 assert(!fs.existsSync(path.join(root,'.codex','hooks.json')),'Running the local hook does not modify project configuration');
 console.log('PASS synthetic Codex prompt/model/tool hook round-trip, strict replay, failed tool and unsupported shell');
}finally{fs.rmSync(temp,{recursive:true,force:true});}

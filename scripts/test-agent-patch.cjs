'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {parseSingleFilePatch,replaySingleFilePatch}=require('../out/agents/patchReplay');
const {matchAgentEvents}=require('../out/agents/eventCore');
const good='*** Begin Patch\n*** Update File: src/main.py\n@@\n def calculate():\n-    return 2\n+    return 3\n*** End Patch';
assert.deepEqual(parseSingleFilePatch(good),{file:'src/main.py',patch:good});
assert.equal(replaySingleFilePatch('def calculate():\n    return 2\n',good),'def calculate():\n    return 3\n');
assert.equal(replaySingleFilePatch('def calculate():\n    return 3\n',good),undefined);
assert.equal(parseSingleFilePatch(good.replace('src/main.py','../secret.py')),undefined);
assert.equal(parseSingleFilePatch(good.replace('*** End Patch','*** Add File: another.py\n+bad\n*** End Patch')),undefined);
assert.equal(replaySingleFilePatch('def calculate():\n    return 2\ndef calculate():\n    return 2\n',good),undefined);
const root=path.resolve('/home/vibeit-test');
const now=Date.now();
const events=[
 {schema:1,id:'prompt',provider:'codex',kind:'prompt',at:now-700,session:'s1',cwd:root,prompt:'Improve the result'},
 {schema:1,id:'model',provider:'codex',kind:'model',at:now-600,session:'s1',cwd:root,model:'gpt-6-codex'},
 {schema:1,id:'patch',provider:'codex',kind:'tool',at:now-400,session:'s1',cwd:root,tool:'apply_patch',input:{command:good},succeeded:true}
];
const before='def calculate():\n    return 2\n',after='def calculate():\n    return 3\n';
const trace=matchAgentEvents(before,after,path.join(root,'src','main.py'),root,events,new Set(),now);
assert(trace, 'codex patch replay should link to prompt when unique');
assert.equal(trace.tool,'OpenAI Codex');assert.equal(trace.model,'gpt-6-codex');
assert.equal(trace.prompt,'Improve the result');
assert.equal(matchAgentEvents(before,after,path.join(root,'src','main.py'),root,events,new Set(['patch']),now),undefined);
assert.equal(matchAgentEvents(before,after,path.join(root,'src','main.py'),root,[...events,{...events[2],provider:'gemini',id:'another'}],new Set(),now)?.tool,'OpenAI Codex'); // no Gemini prompt
console.log('PASS bounded exact patch replay, traversal/ambiguity rejection, Codex session+model+prompt evidence');

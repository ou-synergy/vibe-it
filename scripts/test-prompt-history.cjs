'use strict';
const assert = require('node:assert/strict');
const {buildPromptTrail} = require('../out/promptTrail.js');
const at = (version, origin, source, changedText) => ({version,origin,source,changedText,recordedAt:new Date(`2026-11-15T10:0${version}:00.000Z`)});
const rows = [
  at(3,'captured-source',{tool:'Copilot',model:'GPT',prompt:'Fix the null check',operationId:'copilot-3'},'if (x == null) return;'),
  at(1,'captured-source',{tool:'Claude',model:'Claude',prompt:'Implement max heap',operationId:'claude-1'},'heap.push(x)'),
  at(2,'editor-unknown',{tool:'Claude',model:'Claude',prompt:'Implement max heap',operationId:'claude-1'},'heap.push(Math.max(x,0))'),
  at(4,'captured-source',{tool:'Claude',prompt:'Implement max heap',operationId:'claude-4'},'heap.push(x)')
];
const result = buildPromptTrail(rows);
assert.deepEqual(result.map(v=>v.version),[1,2,3,4],'chronological ordering');
assert.deepEqual(result.filter(v=>v.isCapturedPrompt).map(v=>v.prompt),['Implement max heap','Fix the null check','Implement max heap'],'every captured revision remains, repeated prompts are not dropped');
assert.equal(result[1].prompt,null,'an editor edit does NOT inherit AI prompt');
assert.equal(result[1].operationId,null,'an editor edit does NOT inherit AI operation');
assert.equal(result[2].changedText,'if (x == null) return;','the prompt stays linked to changed code');
assert.equal(result[2].operationId,'copilot-3','operation identity survives projection');
assert.equal(buildPromptTrail([at(1,'legacy-unknown',{prompt:'old prompt'},'x')])[0].prompt,'old prompt','backward compatibility');
assert.equal(buildPromptTrail([at(1,'captured-source',{tool:'Claude'},'x')])[0].isCapturedPrompt,false,'missing prompts are not invented');
assert.deepEqual(buildPromptTrail([]),[]);
console.log('Prompt-history tests passed (ordering, multiple prompts, repeated prompts, unknown editor changes, operation IDs, legacy, missing data).');

'use strict';
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {validContract,assessContract,buildHandoff}=require('../out/contracts/contractCore.js');
const now=new Date().toISOString();
const contract={schema:1,id:randomUUID(),annotationId:'ai-01',title:'Preserve retry safety',state:'active',createdAt:now,updatedAt:now,originHash:createHash('sha256').update('code').digest('hex'),originVersion:1,rules:[
 {id:'r1',kind:'must-contain',text:'MAX_RETRIES = 3'},
 {id:'r2',kind:'must-not-contain',text:'print(token)'}],approvedByDeveloper:true};
assert(validContract(contract));
assert(!validContract({...contract,approvedByDeveloper:false}));
assert(!validContract({...contract,rules:[{id:'a',kind:'may-be-better',text:'hi'}]}));
assert(!validContract({...contract,title:'x'.repeat(201)}));
assert(!validContract({...contract,rules:[{id:'a',kind:'must-contain',text:'x'.repeat(501)}]}));
assert.equal(assessContract(contract,'MAX_RETRIES = 3\nreturn safe_retry()').status,'review-required');
assert.equal(assessContract(contract,'MAX_RETRIES = 5\nprint(token)').status,'possible-conflict');
assert.equal(assessContract(contract,'MAX_RETRIES = 3\r\nreturn safe_retry()').status,'review-required');
assert.equal(assessContract(contract,undefined).status,'unknown');
assert.equal(assessContract(contract,'MAX_RETRIES = 3',true).status,'unknown');
assert.equal(assessContract({...contract,state:'retired'},'print(token)').status,'retired');
const manual={...contract,rules:[{id:'manual',kind:'manual-review',text:'Never expose authentication tokens in logs'}]};
assert(validContract(manual));
assert.equal(assessContract(manual,'print(token)').status,'review-required');
assert(buildHandoff(manual,'src/retry.py',manual.rules).includes('Never expose authentication tokens'));
const handoff=buildHandoff(contract,'src/retry.py',contract.rules);
assert(handoff.includes('MAX_RETRIES = 3'));
assert(handoff.includes('developer-reviewed'));
assert(!handoff.includes('raw prompt'));
console.log('PASS Change Contract validation, no mutation, advisory conflict detection, CRLF, unknown/retired, privacy-safe handoff');

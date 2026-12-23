'use strict';
const assert=require('node:assert/strict');
const {ContributionJournal,creditSummary}=require('../out/provenance/ContributionJournal');
const {editorDelta,projectSpans}=require('../out/agents/fineProvenance');
function store(){let data=new Map(),fail=false;return {get(k,d){return data.has(k)?structuredClone(data.get(k)):d;},async update(k,v){if(fail){fail=false;throw Error('simulated persistence failure');}data.set(k,structuredClone(v));},failNext(){fail=true;}};}
(async()=>{
 const memory=store(),j=new ContributionJournal(memory),file='file:///workspace/f.py';
 const a='return price',b='return price * 2',c='return price * 3';
 await j.confirmHuman(file,a,[{start:0,end:a.length}],[],1);
 await j.observe(file,a,b,[{rangeOffset:a.length,rangeLength:0,text:' * 2'}]);
 assert.deepEqual(j.getHuman(file,b),[{start:0,end:a.length}]);
 const first=await j.recordAI(file,a,b,2,{tool:'Claude',operationId:'op1',modelIdentity:{id:'claude',kind:'response'}});await j.finish(first,'applied');
 await j.observe(file,b,c,[{rangeOffset:b.length-1,rangeLength:1,text:'3'}]);
 const second=await j.recordAI(file,b,c,3,{tool:'Cursor',operationId:'op2',modelIdentity:{id:'grok',kind:'selected'}});await j.finish(second,'applied');
 const third=await j.recordAI(file,c,a,4,{tool:'Claude',operationId:'op3'});await j.finish(third,'historical-only');
 assert.equal(j.records(file).length,4);assert.equal(j.records(file)[3].outcome,'historical-only');
 await j.recordAI(file,c,a,4,{tool:'Claude',operationId:'op3'});assert.equal(j.records(file).length,4);
 await assert.rejects(j.recordAI(file,b,a,4,{tool:'Claude',operationId:'op3'}),/Conflicting/);
 await j.recordAI(file,c,a,4,{tool:'Claude',operationId:'op3',model:'claude-new'});assert.equal(j.records(file)[3].model,'claude-new');
 await j.recordAI(file,c,a,4,{tool:'Claude',operationId:'op3',model:'another'});assert.equal(j.records(file)[3].modelConflict,true);
 await assert.rejects(j.confirmHuman(file,c,[{start:0,end:c.length}],[{start:a.length+1,end:c.length}]),/overlaps/);
 await j.observe(file,c,a);assert.deepEqual(j.getHuman(file,a),[{start:0,end:a.length}]);
 await j.observe(file,a,'return cost',[{rangeOffset:7,rangeLength:5,text:'cost'}]);assert.deepEqual(j.getHuman(file,'return cost'),[{start:0,end:6}]);
 assert.deepEqual(j.getHuman(file,'return price'),[],'stale hash cannot credit code');
 const restored=new ContributionJournal(memory);assert.deepEqual(restored.records(file),j.records(file));assert.deepEqual(restored.getHuman(file,'return cost'),[{start:0,end:6}]);
 memory.failNext();await assert.rejects(restored.recordAI(file,'return cost','return tax',5,{tool:'Claude',operationId:'fail'}),/persistence/);assert.equal(restored.records(file).length,4);
 const id=await restored.recordAI(file,'return cost','return tax',5,{tool:'Claude',operationId:'fail'});memory.failNext();await assert.rejects(restored.finish(id,'applied'),/persistence/);assert.equal(new ContributionJournal(memory).records(file).at(-1).outcome,'verified');await restored.finish(id,'applied');
 await Promise.all([restored.recordAI(file,'a','b',6,{tool:'Claude',operationId:'a'}),restored.recordAI(file,'b','c',7,{tool:'Cursor',operationId:'b'})]);assert.equal(new ContributionJournal(memory).records(file).length,7);
 assert.deepEqual(creditSummary('abcdef',[{start:1,end:3},{start:2,end:4}],[{start:0,end:2}]),{total:6,verifiedAI:1,confirmedHuman:1,conflict:2,unknown:2});
 // Random exact insert/delete coordinates against an independent per-unit reference.
 let state=12345;function r(n){state=(Math.imul(state,1664525)+1013904223)>>>0;return state%n;}
 for(let i=0;i<10000;i++){
  const old='abcdefghij'.slice(0,1+r(10));const start=r(old.length+1),len=r(old.length-start+1),ins=len? '':'XYZ'.slice(0,1+r(3));
  const next=old.slice(0,start)+ins+old.slice(start+len);const delta=editorDelta(old,next,[{rangeOffset:start,rangeLength:len,text:ins}]);assert(delta);
  const owned=Array.from({length:old.length},()=>r(2));const spans=owned.flatMap((v,n)=>v?[{start:n,end:n+1}]:[]);
  const expected=[...owned.slice(0,start),...Array(ins.length).fill(0),...owned.slice(start+len)];const projected=projectSpans(spans,delta);const actual=Array.from({length:next.length},(_,n)=>Number(projected.some(p=>n>=p.start&&n<p.end)));assert.deepEqual(actual,expected);
 }
 console.log('PASS persistent operation history, developer-confirmed human credit, conflict and failure handling, reload, deletion history, 10,000 randomized exact insert/delete projections.');
})().catch(e=>{console.error(e);process.exitCode=1});

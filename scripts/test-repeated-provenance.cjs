'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os');
const {appendObservation,reconcileSpanObservations}=require('../out/agents/observedTransitions');
const {matchAgentEvents}=require('../out/agents/eventCore');
const {ContributionJournal}=require('../out/provenance/ContributionJournal');
const {planObservedDiskCapture}=require('../out/diskCaptureDecision');
(async()=>{
 const root=path.resolve(os.tmpdir(),'vibe-repeated'),file=path.join(root,'same.py'),now=Date.now(),events=[];let observations=[],content='return value_0\n';
 for(let i=1;i<=100;i++){
  const provider=i%2?'claude':'cursor',old='value_'+(i-1),next='value_'+i,after=content.replace(old,next);
  events.push({schema:1,id:'edit-'+i,provider,kind:'tool',session:provider,turn:'turn-'+i,cwd:root,at:now-10000+i*50,tool:'Edit',succeeded:true,input:{file_path:file,old_string:old,new_string:next},model:i%2?'claude':'grok',modelKind:i%2?'response':'selected'});
  observations=appendObservation(observations,{before:content,after,at:now-10000+i*50,edits:[{rangeOffset:7,rangeLength:old.length,text:next}]});content=after;
 }
 assert.equal(observations.length,100);const groups=await reconcileSpanObservations(observations,content,async o=>matchAgentEvents(o.before,o.after,file,root,events,new Set(),now,o.at));
 assert.equal(groups.length,100);assert.deepEqual(groups.map(g=>g.match.operationId),events.map(e=>e.id));assert(groups.slice(0,-1).every(g=>g.spans.length===0));assert.deepEqual(groups.at(-1).spans,[{start:7,end:16}]);
 const data=new Map();const journal=new ContributionJournal({get(k,d){return data.get(k)??d;},async update(k,v){data.set(k,structuredClone(v));}});
 for(const g of groups){const id=await journal.recordAI(file,g.observation.before,g.observation.after,g.observation.at,g.match);await journal.finish(id,g.spans.length?'applied':'historical-only');}
 assert.equal(journal.records(file).length,100);assert.equal(journal.records(file).filter(r=>r.outcome==='historical-only').length,99);
 // One agent operation delivered as multiple editor notifications, followed by a separate operation.
 const split=[{before:'x',after:'xa',at:1},{before:'xa',after:'xab',at:2},{before:'xab',after:'xabZ',at:3}];
 const combined=await reconcileSpanObservations(split,'xabZ',async o=>o.before==='x'&&o.after==='xab'?{operationId:'streamed'}:o.before==='xab'&&o.after==='xabZ'?{operationId:'later'}:undefined);
 assert.deepEqual(combined.map(g=>[g.match.operationId,g.startIndex,g.endIndex]),[['streamed',0,1],['later',2,2]]);
 // Repeated identical changes with the same candidate cannot award duplicate credit.
 const duplicate=await reconcileSpanObservations([{before:'x',after:'xy',at:1},{before:'xy',after:'x',at:2},{before:'x',after:'xy',at:3}],'xy',async o=>o.before==='x'?{operationId:'same'}:undefined);assert.equal(duplicate.length,0);
 assert.deepEqual(planObservedDiskCapture('text','',false),{before:'text',after:''});
 console.log('PASS 100 alternating normalized Claude/Cursor operations on one expression, 99 historical-only records, coalesced observations, duplicate rejection and disk deletion.');
})().catch(e=>{console.error(e);process.exitCode=1});

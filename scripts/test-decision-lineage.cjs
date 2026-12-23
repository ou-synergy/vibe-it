'use strict';
const assert=require('node:assert/strict');
const {anchor,latest,assess,validDecision,hash}=require('../out/features/decisions/decisionCore');
const {DecisionRepository}=require('../out/features/decisions/DecisionRepository');
const {DecisionService}=require('../out/features/decisions/DecisionService');
const key='vibeit.decisions.v1';
const old={legacyAnnotations:['preserve'],contracts:['preserve'],study:['preserve']};
const state=new Map(Object.entries(old));let fail=false;
const store={get:(k,d)=>state.has(k)?structuredClone(state.get(k)):d,update:async(k,v)=>{await new Promise(r=>setImmediate(r));if(fail)throw Error('simulated storage failure');state.set(k,structuredClone(v));}};
const a={id:'a',fullText:'if (key) retry();',rangeTrackingStatus:'tracked',uri:'file:///work/payment.ts',source:{prompt:'PRIVATE PROMPT',notes:'developer rationale'},versions:[{id:'a1',version:1,fullText:'retry();'},{id:'a2',version:2,fullText:'if (key) retry();'}]};
const b={id:'b',fullText:'limit = 3',rangeTrackingStatus:'tracked',uri:'file:///work/retry.ts',versions:[{id:'b1',version:1,fullText:'limit = 3'}]};
const lookup=id=>({a,b})[id];const initial=structuredClone([a,b]);
const make=()=>new DecisionService(new DecisionRepository(store),lookup);
const current=(s,id)=>s.find(id);const currentAnchors=(d)=>latest(d).anchors.map(x=>anchor(lookup(x.annotationId)));
(async()=>{
 const s=make();
 await assert.rejects(()=>s.create('require key','','',['a'],[],[{...anchor(a),hash:'0'.repeat(64)}]),/changed after decision preview/);
 await assert.rejects(()=>s.create('require key','','',['a'],[{annotationId:'a',version:9,versionId:'missing'}],[anchor(a)]),/no longer available/);
 const id=await s.create('Require idempotency key','Avoid duplicate payments','Unconditional retries',['a','b'],[{annotationId:'a',version:1,versionId:'a1'}],[anchor(a),anchor(b)]);
 let d=current(s,id);assert.equal(s.status(d),'review-required','initial intent is not a code review');assert.equal(latest(d).anchors.length,2);assert.equal(latest(d).rejectedRevisions[0].versionId,'a1');assert.equal(latest(d).anchors[0].versionId,'a2');assert(validDecision(d));
 assert.deepEqual([a,b],initial,'capturing a decision never mutates annotation records');
 await s.update(id,1,'review',undefined,currentAnchors(d));d=current(s,id);assert.equal(s.status(d),'reviewed');assert.equal(d.history.length,2);
 const handoff=s.context(d);assert(handoff.includes('Avoid duplicate payments'));assert(handoff.includes('Unconditional retries'));assert(!handoff.includes('PRIVATE PROMPT'));assert(!handoff.includes('if (key) retry()'));assert(handoff.includes('not a correctness guarantee'));
 const preview=currentAnchors(d);a.fullText='retry();';a.versions.push({id:'a3',version:3,fullText:'retry();'});assert.equal(s.status(d),'review-required');
 await assert.rejects(()=>s.update(id,2,'review',undefined,preview),/changed after preview/);assert.equal(current(s,id).history.length,2);
 await s.update(id,2,'review',undefined,currentAnchors(d));d=current(s,id);assert.equal(s.status(d),'reviewed');assert.equal(d.history[0].anchors[0].versionId,'a2');assert.equal(latest(d).anchors[0].versionId,'a3');
 b.rangeTrackingStatus='needs-relink';assert.equal(s.status(d),'unknown');await assert.rejects(()=>s.update(id,3,'review',undefined,[]),/relink/);b.rangeTrackingStatus='tracked';
 // Amendment never implicitly approves code, even if the hash matches.
 await s.update(id,3,'amend',{requirement:'Require idempotency key and limit retries',rationale:'Updated rationale',rejectedApproach:'Unbounded retries'});d=current(s,id);assert.equal(s.status(d),'review-required');assert.equal(d.history[0].requirement,'Require idempotency key');
 await assert.rejects(()=>s.update(id,3,'retire'),/changed; reopen/);
 // Serialized writes, stale-revision rejection, failed writes do not publish partial state.
 const results=await Promise.allSettled([s.update(id,4,'review',undefined,currentAnchors(d)),s.update(id,4,'retire')]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);d=current(s,id);assert.equal(d.history.length,5);
 fail=true;await assert.rejects(()=>s.update(id,5,'retire'),/simulated storage failure/);assert.equal(current(s,id).state,'active');assert.equal(current(s,id).history.length,5);fail=false;
 await s.update(id,5,'retire');d=current(s,id);assert.equal(s.status(d),'retired');assert.throws(()=>s.context(d),/Retired/);await assert.rejects(()=>s.update(id,6,'review',undefined,[]),/not available/);
 await s.update(id,6,'reactivate');d=current(s,id);assert.equal(s.status(d),'review-required');
 // A rename preserves stable annotation ID; relocation requiring relink does not claim review.
 a.uri='file:///work/renamed.ts';assert.equal(latest(d).anchors[0].annotationId,'a');assert.equal(s.status(d),'review-required');
 await s.update(id,7,'review',undefined,currentAnchors(d));d=current(s,id);assert.equal(s.status(d),'reviewed');
 a.fullText=a.fullText.replace(/\n/g,'\r\n');assert.equal(s.status(d),'reviewed');assert.equal(hash('a\r\nb'),hash('a\nb'));
 const copies=s.list();copies[0].history[0].requirement='corrupted';assert.equal(s.find(id).history[0].requirement,'Require idempotency key');
 assert.equal(s.heads()[0].history.length,1);assert.equal(make().find(id).history.length,8);assert.deepEqual(Object.fromEntries([...state].filter(([k])=>k!==key)),old);
 const bad=structuredClone(d);bad.history[0].anchors=[null];assert.equal(validDecision(bad),false);const persisted=state.get(key);state.set(key,[bad]);assert.throws(()=>make(),/invalid/);assert.deepEqual(state.get(key),[bad]);state.set(key,persisted);
 console.log('PASS VibeGuard: multi-contribution decision, rejected revision references, explicit review, stale snapshot/transaction rejection, amendment/retirement/reactivation, persistence rollback, restart, immutable legacy records, privacy and corrupt state');
})().catch(e=>{console.error(e.stack);process.exitCode=1;});

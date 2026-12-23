'use strict';
const assert=require('node:assert/strict');
const {anchor}=require('../out/features/decisions/decisionCore');
const {selectContext,renderContext,contextDigest}=require('../out/features/context/contextCore');
const {ContextReceiptStore}=require('../out/features/context/ContextReceiptStore');
(async()=>{
 const a={id:'a',fullText:'one',versions:[{id:'v1',version:1,fullText:'one'}]};const lookup=id=>id==='a'?a:undefined;
 const d={schema:1,id:'decision',state:'active',history:[{revision:2,at:'2026-01-01T00:00:00Z',requirement:'preserve behavior',rationale:'why',anchors:[anchor(a)],action:'review',rejectedApproach:''}]};
 const select=()=>selectContext([d],lookup,['a']);assert.equal(select().included.length,1);assert.equal(selectContext([d],lookup,['b']).included.length,0);assert.match(renderContext(select()),/preserve behavior/);
 a.fullText='changed';assert.equal(select().excluded[0].reason,'review-required');a.fullText='one';d.state='retired';assert.equal(select().excluded[0].reason,'retired');d.state='active';
 let data=[];let fail=false;const store=new ContextReceiptStore({get:()=>data,update:async(_,value)=>{if(fail)throw Error('write failed');data=structuredClone(value);}});
 const r={id:'r1',at:'2026-01-01T00:00:00Z',scope:['a'],included:[{id:'decision',revision:2}],excluded:[],digest:contextDigest(renderContext(select())),state:'prepared'};await store.append(r);await assert.rejects(store.append(r));fail=true;await assert.rejects(store.append({...r,id:'r2'}));assert.equal(store.list().length,1);fail=false;await store.append({...r,id:'r2',preparedId:'r1',state:'copied'});assert.equal(store.list().length,2);data=[{}];assert.throws(()=>store.list());await assert.rejects(store.append(r));console.log('PASS context scope, changed/retired exclusions, digest, receipt linkage, duplicate/failed/corrupt storage');
})().catch(e=>{console.error(e);process.exitCode=1;});

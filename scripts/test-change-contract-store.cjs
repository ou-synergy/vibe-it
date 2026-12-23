'use strict';
const assert=require('node:assert/strict');
const Module=require('node:module');
const oldLoad=Module._load;
class EventEmitter{
 constructor(){this.listeners=new Set();this.event=(fn)=>{this.listeners.add(fn);return {dispose:()=>this.listeners.delete(fn)};};}
 fire(v){for(const fn of this.listeners)fn(v);}
 dispose(){this.listeners.clear();}
}
const vscode={EventEmitter,Uri:{parse:s=>({toString:()=>s})},workspace:{asRelativePath:()=> 'src/safe.py'}};
Module._load=function(req,parent,main){if(req==='vscode')return vscode;return oldLoad.call(this,req,parent,main);};
const {ChangeContractService}=require('../out/contracts/ChangeContractService.js');
const store=new Map([['legacy-key','untouched']]);
const context={workspaceState:{get:(key,d)=>store.has(key)?store.get(key):d,update:async (key,value)=>{await new Promise(r=>setImmediate(r));store.set(key,structuredClone(value));}}};
const annotation={id:'a1',uri:'file:///project/src/safe.py',rangeTrackingStatus:'tracked',fullText:'MAX_RETRIES = 3',versions:[{version:9}],source:{tool:'Claude Code'}};
const original=structuredClone(annotation);
const events=new EventEmitter();
const model={onDidChange:events.event,getAnnotationById:id=>id===annotation.id?annotation:undefined};
(async()=>{try{
 const service=new ChangeContractService(context,model);
 const c=await service.create('a1','Retries must remain bounded');
 assert.equal(c.originVersion,9);
 await service.addRule(c.id,'must-contain','MAX_RETRIES = 3');
 await service.addRule(c.id,'manual-review','Never log secrets');
 assert.equal(service.assessment(service.list()[0]).status,'unknown');
 const previous=service.list();previous[0].rules[0].text='corrupt';
 assert.equal(service.list()[0].rules[0].text,'MAX_RETRIES = 3');
 const handoff=await service.makeHandoff(c.id);
 assert(handoff.includes('Never log secrets'));assert(!handoff.includes('original prompt'));
 annotation.fullText='MAX_RETRIES = 6';events.fire();
 assert.equal(service.assessment(service.list()[0]).status,'possible-conflict');
 await service.acknowledgeCurrentRevision(c.id);
 assert.equal(service.assessment(service.list()[0]).status,'possible-conflict'); // reviewing cannot make a violated rule pass
 annotation.fullText='MAX_RETRIES = 3';events.fire();
 assert.equal(service.assessment(service.list()[0]).status,'review-required');
 await service.acknowledgeCurrentRevision(c.id);
 assert.equal(service.assessment(service.list()[0]).status,'unknown'); // a manual-review rule remains advisory
 await service.setState(c.id,'retired');assert.equal(service.assessment(service.list()[0]).status,'retired');
 service.dispose();
 assert.equal(store.get('legacy-key'),'untouched');
 const service2=new ChangeContractService(context,model);
 assert.equal(service2.list().length,1);
 assert.equal(service2.list()[0].state,'retired');
 await service2.setState(c.id,'active');
 await service2.deleteRule(c.id,service2.list()[0].rules[0].id);
 assert.equal(service2.list()[0].rules.length,1);
 service2.dispose();
 assert.equal(original.id,annotation.id);assert.deepEqual(original.versions,annotation.versions);
 assert.deepEqual(original.source,annotation.source);
 assert.equal(store.size,2);
 console.log('PASS local contracts create/edit/retire/restart; isolated persistence and legacy annotation history unchanged');
}finally{Module._load=oldLoad;}})().catch(e=>{console.error(e.stack);process.exitCode=1;});

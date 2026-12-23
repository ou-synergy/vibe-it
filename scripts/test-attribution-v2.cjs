'use strict';
const assert=require('node:assert/strict');const path=require('node:path');
const {matchAgentEvents,normalizeFileTools}=require('../out/agents/eventCore');
const {splitUpdatePatch}=require('../out/agents/multiFilePatch');
const {parseSingleFilePatch,replaySingleFilePatch}=require('../out/agents/patchReplay');
const {providerChoices,reportedModel,isProviderId}=require('../out/providers/registry');
const {adapterFor}=require('../out/providers/adapters');
const root=path.resolve('synthetic-vibe-workspace'),now=1700000000000,first=path.join(root,'a.ts'),second=path.join(root,'b.ts');
let serial=0;const event=(kind,props={})=>({schema:1,id:'e'+(++serial),provider:'codex',kind,at:now-1000+serial%800,session:'s1',cwd:root,...props});
const prompt=(props={})=>event('prompt',{prompt:'Correct the implementation',...props});
const tool=(name,input,props={})=>event('tool',{tool:name,input,succeeded:true,...props});
const section=(name,old,next)=>`*** Update File: ${name}\n@@\n-${old}\n+${next}`;
const patch=(...sections)=>`*** Begin Patch\n${sections.join('\n')}\n*** End Patch`;
const match=(before,after,events,file=first,consumed=new Set())=>matchAgentEvents(before,after,file,root,events,consumed,now);
for(const id of ['copilot','gemini','opencode','codex'])assert(providerChoices().some(p=>p.value===id));assert.equal(isProviderId('__proto__'),false);assert.equal(reportedModel('vendor/new-model-2030'), 'vendor/new-model-2030');assert.equal(reportedModel('a'.repeat(181)),undefined);assert.equal(reportedModel('a\nb'),undefined);
const p=prompt();assert.equal(adapterFor('gemini').normalizeEvent(p),undefined);assert.equal(adapterFor('codex').normalizeEvent(p),p);
const multi=patch(section('a.ts','old a','new a'),section('b.ts','old b','new b'));
assert.equal(splitUpdatePatch(multi).length,2);assert.equal(normalizeFileTools('apply_patch',{command:multi}).length,2);assert.equal(parseSingleFilePatch(multi),undefined);
const ev=[prompt(),event('model',{model:'vendor/brand-new-model'}),tool('apply_patch',{command:multi})];
const a=match('old a\n','new a\n',ev);const b=match('old b\n','new b\n',ev,second,new Set(a.operationIds));assert(a&&b);assert.notEqual(a.operationId,b.operationId);assert.equal(a.model,'vendor/brand-new-model');assert.equal(b.model,a.model);
assert.equal(match('old a\n','new a\n',ev,first,new Set(a.operationIds)),undefined);assert.equal(match('old b\n','new b\n',ev,second,new Set([ev[2].id])),undefined);
for(const invalid of [patch(section('a.ts','old a','new a'),section('a.ts','x','y')),patch(section('a.ts','old a','new a'),section('../outside.ts','x','y')),patch(section('a.ts','old a','new a'),section('C:\\private.ts','x','y')),patch(section('a.ts','old a','new a'),'*** Add File: b.ts\n+x'),patch(section('a.ts','old a','new a'),'*** Update File: b.ts\n@@\n+insert only')])assert.equal(splitUpdatePatch(invalid),undefined);
const eof=patch(section('a.ts','old','new')+'\n*** End of File');assert.equal(replaySingleFilePatch('old\nother\n',eof),undefined);assert.equal(replaySingleFilePatch('other\nold\n',eof),'other\nnew\n');
// Do not stitch independent sessions into a single AI operation chain.
const cross=[prompt({session:'s1'}),tool('edit',{file_path:first,old_string:'a',new_string:'b'},{session:'s1'}),prompt({session:'s2'}),tool('edit',{file_path:first,old_string:'b',new_string:'c'},{session:'s2'})];assert.equal(match('a','c',cross),undefined);
const ambiguous=[prompt({session:'s1'}),tool('write',{file_path:first,content:'same'},{session:'s1'}),prompt({session:'s2'}),tool('write',{file_path:first,content:'same'},{session:'s2'})];assert.equal(match('before','same',ambiguous),undefined);
const newTurn=[prompt(),event('model',{model:'first-model'}),prompt({prompt:'new turn'}),tool('write',{file_path:first,content:'after'})];assert.equal(match('before','after',newTurn).model,undefined);assert.equal(match('before','after',newTurn).prompt,'new turn');
const outOfOrder=[prompt({at:now-500}),event('model',{model:'future-model',at:now-100}),tool('write',{file_path:first,content:'after'},{at:now-200})];assert.equal(match('before','after',outOfOrder).model,undefined);
const duplicates=[prompt(),tool('write',{file_path:first,content:'after'})];assert.equal(match('before','after',[...duplicates,duplicates[1]]),undefined);
// 230 labeled synthetic scenarios. This tests the matcher, not live integrations.
const legacyProviders=providerChoices().filter(p=>['copilot','gemini','opencode','codex'].includes(p.value));
const groups=[['create',20],['edit',30],['multi-file',30],['rewrite',20],['mixed-human-ai',30],['parallel',20],['rename',20],['shell',20],['undo-redo',20],['unsupported',20]];
let total=0,matched=0,eligible=0,expectedUnknown=0,correctUnknown=0;
for(const [group,count] of groups){
 for(let i=0;i<count;i++){
   const provider=legacyProviders[i%4].value,props={provider};let before=`old_${i}`,after=`new_${i}`,events=[prompt(props)],expected=false;
   if(group==='create'){before='';events.push(tool('create_file',{file_path:first,content:after},props));expected=true;}
   if(group==='edit'){events.push(tool('edit',{file_path:first,old_string:before,new_string:after},props));expected=true;}
   if(group==='multi-file'){before+='\n';after+='\n';events.push(tool('apply_patch',{command:patch(section('a.ts',before.trim(),after.trim()),section('b.ts','old b','new b'))},props));expected=true;}
   if(group==='rewrite'){before=`function old_${i}(){return 1;}\n`;after=`function new_${i}(){return 2;}\n`;events.push(tool('write_file',{file_path:first,content:after},props));expected=true;}
   if(group==='mixed-human-ai'){events.push(tool('edit',{file_path:first,old_string:before,new_string:after},props));after+='\n// human edit';}
   if(group==='parallel'){events.push(tool('write',{file_path:first,content:after},props),prompt({...props,session:'other'}),tool('write',{file_path:first,content:after},{...props,session:'other'}));}
   if(group==='rename'){events.push(tool('rename',{file_path:first,new_path:second},props));}
   if(group==='shell'){events.push(tool('shell_command',{command:'write arbitrary file',file_path:first},props));}
   if(group==='undo-redo'){const prior=tool('write',{file_path:first,content:after},props);events.push(prior);assert.equal(match(before,after,events,first,new Set([prior.id])),undefined);after=before;}
   if(group==='unsupported'){events.push(tool('write',{file_path:first,content:after},{...props,succeeded:false}));}
   const result=match(before,after,events);assert.equal(!!result,expected,`${group} #${i}`);total++;if(expected){eligible++;matched++;assert.equal(result.tool,legacyProviders[i%4].name);}else{expectedUnknown++;if(!result)correctUnknown++;}
 }
}
assert.equal(total,230);assert.equal(matched,eligible);assert.equal(expectedUnknown,correctUnknown);
console.log(`PASS provider adapter boundary, future model IDs, per-file operation consumption, EOF/path/malformed patch rejection, independent sessions, stale models and duplicate evidence. ${total} synthetic labeled cases: ${matched}/${eligible} eligible exact matches; ${correctUnknown}/${expectedUnknown} expected unknown/no-op cases left unclassified. Not live-agent precision or recall.`);

'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {matchAgentEvents}=require('../out/agents/eventCore');
const {appendObservation,reconcileObservations}=require('../out/agents/observedTransitions');
const {sameCaptureSource,subtractOwnedLines}=require('../out/agents/ownership');
const {replayCursorInsertions}=require('../out/agents/cursorInsertionReplay');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'vibe-rebuild-')),file=path.join(root,'nested','greetings.py'),log=path.join(root,'events.jsonl');
const runner=path.resolve('media/agents/hook.cjs');
const events=()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[];
function hook(provider,name,payload){const run=spawnSync(process.execPath,[runner,provider,name,log,root],{input:JSON.stringify(payload),encoding:'utf8',env:{...process.env,CURSOR_PROJECT_DIR:root,GROK_HOOK_EVENT:''},timeout:5000});assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'{}');}
function cursor(i,edits,model='grok-future'){hook('cursor','afterFileEdit',{session_id:'cursor-session',generation_id:'turn-'+i,workspace_roots:[root],hook_event_name:'afterFileEdit',file_path:file,model,edits});}
function claude(i,before,after){hook('claude','PostToolUse',{session_id:'claude-session',prompt_id:'p'+i,cwd:root,hook_event_name:'PostToolUse',tool_name:'Write',tool_use_id:'id'+i,tool_input:{file_path:file,content:after},tool_response:{success:true}});}
(async()=>{try{
 assert.equal(replayCursorInsertions('a\nb\n','a\nx\nb\ny\n',{edits:[{old_string:'',new_string:'x\n'},{old_string:'',new_string:'y\n'}]}),'a\nx\nb\ny\n');
 assert.equal(replayCursorInsertions('aa','aaa',{edits:[{old_string:'',new_string:'a'}]}),undefined,'ambiguous insertion positions');
 assert.equal(replayCursorInsertions('a\n','a\nx\nHUMAN\n',{edits:[{old_string:'',new_string:'x\n'}]}),undefined);
 let content='',consumed=new Set();
 for(let i=0;i<50;i++){
  const insertion=`def function_${i}(): return ${i}\n`,after=content+insertion;
  if(i%2===0)cursor(i,[{old_string:'',new_string:insertion}],i%4===0?'grok-future':'claude-selected-in-cursor');else claude(i,content,after);
  const found=matchAgentEvents(content,after,file,root,events(),consumed);assert(found,`consecutive edit ${i}`);
  assert.equal(found.tool,i%2===0?'Cursor':'Claude');
  if(i%2===0){assert.equal(found.modelIdentity.kind,'selected');assert.equal(found.model,undefined);}else assert.equal(found.modelIdentity,undefined);
  found.operationIds.forEach(id=>consumed.add(id));assert.equal(matchAgentEvents(content,after,file,root,events(),consumed),undefined);content=after;
 }
 fs.rmSync(log);const base='original\n',mid=base+'grok line\n',final=mid+'claude line\n';cursor(100,[{old_string:'',new_string:'grok line\n'}]);claude(101,mid,final);
 let journal=[];journal=appendObservation(journal,{before:base,after:mid,at:Date.now()});journal=appendObservation(journal,{before:mid,after:final,at:Date.now()});
 const groups=await reconcileObservations(journal,final,async o=>matchAgentEvents(o.before,o.after,file,root,events(),new Set()));
 assert.deepEqual(groups.map(g=>[g.match.tool,g.ranges]),[['Cursor',[{startLine:1,endLine:1}]],['Claude',[{startLine:2,endLine:2}]]]);
 // An overwritten AI line must not survive as a prior model's current ownership.
 const edited=final.replace('grok line','human line');journal=appendObservation(journal,{before:final,after:edited,at:Date.now()});
 const surviving=await reconcileObservations(journal,edited,async o=>matchAgentEvents(o.before,o.after,file,root,events(),new Set()));
 assert.deepEqual(surviving.map(g=>g.match.tool),['Claude']);
 assert.deepEqual(subtractOwnedLines([{startLine:1,endLine:6}],[{startLine:3,endLine:4}]),[{startLine:1,endLine:2},{startLine:5,endLine:6}]);
 assert(!sameCaptureSource({tool:'Cursor',modelIdentity:{id:'grok',kind:'selected'}},{tool:'Cursor',modelIdentity:{id:'claude',kind:'selected'}}));
 assert(!sameCaptureSource({tool:'Cursor'},{tool:'Claude'}));
 const before=events().length;hook('claude','PostToolUseFailure',{session_id:'bad',cwd:root,hook_event_name:'PostToolUseFailure',tool_name:'Write',tool_use_id:'failure',tool_input:{file_path:file,content:'no'}});assert.equal(events().length,before);
 console.log('PASS 50 sequential alternating raw hook operations, future model IDs, consumed IDs, mixed burst separation, surviving ownership, unsupported failures and ambiguous insertion rejection.');
}finally{fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1});

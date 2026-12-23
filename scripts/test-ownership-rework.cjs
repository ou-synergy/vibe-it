'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const realLoad = Module._load;
class Position {
  constructor(line,character){this.line=line;this.character=character;}
  compareTo(other){return this.line-other.line || this.character-other.character;}
  isBefore(other){return this.compareTo(other)<0;}
  isBeforeOrEqual(other){return this.compareTo(other)<=0;}
  isAfter(other){return this.compareTo(other)>0;}
  isAfterOrEqual(other){return this.compareTo(other)>=0;}
  isEqual(other){return this.compareTo(other)===0;}
}
class Range {
  constructor(a,b,c,d){if(a instanceof Position){this.start=a;this.end=b;}else{this.start=new Position(a,b);this.end=new Position(c,d);}}
  get isEmpty(){return this.start.isEqual(this.end);}
}
class EventEmitter { constructor(){this.event=()=>({dispose(){}});}fire(){}dispose(){} }
const fileUri={scheme:'file',toString(){return 'file:///workspace/sample.ts';}};
let currentDoc;
const vscode={Position,Range,EventEmitter,Uri:{parse(){return fileUri;}},workspace:{textDocuments:[],asRelativePath(){return 'sample.ts';},async openTextDocument(){return currentDoc;}}};
Module._load=function(name,parent,isMain){if(name==='vscode')return vscode;return realLoad.call(this,name,parent,isMain);};
const {SourcePasteModel,getCurrentLiveSpans}=require('../out/sourcePasteModel');
vscode.window={visibleTextEditors:[],createTextEditorDecorationType(options){return {options,dispose(){}};}};
vscode.OverviewRulerLane={Left:1};vscode.DecorationRangeBehavior={ClosedClosed:1};vscode.MarkdownString=class {constructor(value){this.value=value;}};
const {SourceMarkers}=require('../out/sourceMarkers');
const {applyCaptureOwnership}=require('../out/agents/applyCaptureOwnership');
const {fineDelta,visibleSpans}=require('../out/agents/fineProvenance');
Module._load=realLoad;
let saved=new Map();
const context={workspaceState:{get(key,defaultValue){return saved.get(key)??defaultValue;},async update(key,value){saved.set(key,value);}}};
function document(content){const lines=content.split('\n');return{uri:fileUri,version:1,positionAt(o){const prefix=content.slice(0,o).split('\n');return new Position(prefix.length-1,prefix.at(-1).length);},getText(range){if(!range)return content;const start=lines.slice(0,range.start.line).reduce((n,l)=>n+l.length+1,0)+range.start.character;const end=lines.slice(0,range.end.line).reduce((n,l)=>n+l.length+1,0)+range.end.character;return content.slice(start,end);},lineCount:lines.length,lineAt(i){return{text:lines[i]};}};}

const path=require('node:path'),os=require('node:os');
const {planCaptureSpans,unresolvedEditLines}=require('../out/agents/captureSpanPlan');
const {recoverSameSource}=require('../out/agents/sourceContinuity');
const {RecentEdits}=require('../out/agents/recentEdits');
const {ownershipLines}=require('../out/agents/lineOwnership');
const {editorDelta,projectSpans,subtractSpans,lineRunsForSpans}=require('../out/agents/fineProvenance');
const {ContributionJournal}=require('../out/provenance/ContributionJournal');
const {matchAgentEvents}=require('../out/agents/eventCore');
const {matchClaudeOperationTrace,replayClaudeFileOperation}=require('../out/claudeOperationTrace');
const {commonTranscriptModel,reconcileCaptureModel}=require('../out/agents/captureIdentity');
const {changedLineRuns}=require('../out/multiRangeDiff');
const source={tool:'Claude',model:'claude-test',modelIdentity:{id:'claude-test',kind:'response'},captureMethod:'agent-hook',provenanceStatus:'verified-by-adapter'};
const cursor={tool:'Cursor',modelIdentity:{id:'grok-test',kind:'selected'},captureMethod:'agent-hook',provenanceStatus:'verified-by-adapter'};
const file=fileUri.toString();
let version=0,model,journal,recent;
function setup(text){saved=new Map();currentDoc=document(text);currentDoc.version=++version;vscode.workspace.textDocuments=[currentDoc];model=new SourcePasteModel(context);journal=new ContributionJournal(context.workspaceState);recent=new RecentEdits();}
function pos(text,o){const p=text.slice(0,o).split('\n');return new Position(p.length-1,p.at(-1).length);}
const claimSpans=text=>model.getAnnotations(fileUri).flatMap(a=>getCurrentLiveSpans(a,text).map(span=>({span,source:a.source})));
function render(){const rendered=new Map();const editor={document:currentDoc,setDecorations(type,options){rendered.set(type,options);}};vscode.window.visibleTextEditors=[editor];const marker=new SourceMarkers(model,recent);marker.refreshEditor(editor);const labels=[...rendered].filter(([d,rs])=>d.options.after&&rs.length).flatMap(([d,rs])=>rs.map(r=>[r.range.start.line,d.options.after.contentText]));const hovers=[...rendered.values()].flat().map(r=>r.hoverMessage?.value);marker.dispose();return{labels,hovers};}
async function edit(after,edits){const before=currentDoc.getText(),priorClaims=claimSpans(before),actual=edits.map(e=>({...e,range:new Range(pos(before,e.rangeOffset),pos(before,e.rangeOffset+e.rangeLength))}));currentDoc=document(after);currentDoc.version=++version;vscode.workspace.textDocuments=[currentDoc];recent.observe(file,before,after,actual,version);await model.updateAnnotationsForDocumentChange(currentDoc,actual);await journal.observe(file,before,after,actual);return{before,after,edits,at:Date.now(),priorClaims};}
async function apply(o,evidence){const groups=await planCaptureSpans([o],o.after,async()=>evidence);assert.equal(groups.length,1);const g=groups[0];if(g.ranges.length){const ranges=g.ranges.map(r=>new Range(r.startLine,0,r.endLine,currentDoc.lineAt(r.endLine).text.length));assert(await applyCaptureOwnership(model,currentDoc,o.after,evidence,g.spans,g.continuitySpans,ranges,()=>currentDoc.getText()===o.after));}return g;}
async function main(){
 // Exact hook evidence and repeated-line case. The old line diff points to line 1,
 // but the editor reported an insertion in line 0; intersecting those loses credit.
 setup('x\nx y\n');let before=currentDoc.getText();await journal.confirmHuman(file,before,[{start:0,end:before.length}],[]);
 let o=await edit('x y\nx y\n',[{rangeOffset:1,rangeLength:0,text:' y'}]);
 assert.deepEqual(changedLineRuns(o.before,o.after),[{startLine:1,endLine:1}]);
 const root=path.resolve(os.tmpdir(),'vibe-ownership'),dest=path.join(root,'same.py'),at=Date.now();
 const event={schema:1,id:'human-line-ai',provider:'claude',kind:'tool',session:'s',turn:'t',cwd:root,at,tool:'Edit',succeeded:true,input:{file_path:dest,old_string:'x\n',new_string:'x y\n'},model:'claude-test',modelKind:'response'};
 const evidence=matchAgentEvents(o.before,o.after,dest,root,[event],new Set(),at,at);assert(evidence);
 let g=await apply(o,{...source,...evidence});assert.deepEqual(g.spans,[{start:2,end:3}]);assert.deepEqual(g.ranges,[{startLine:0,endLine:0}]);assert(render().labels.some(([l,t])=>l===0&&t.includes('Possible human–AI mix')));assert(!render().labels.some(([l])=>l===1));assert(journal.records(file).some(r=>r.actor==='human-confirmed'));
 model.dispose();
 // Exact live-like comment insertion into previously confirmed (legacy) human code.
 // The old human map may include the whole resulting document; it is ignored by
 // the live renderer. Match actual normalized events, then apply the real plan.
 setup('def factorial(n):\n    result = 1.0\n    return result\n');before=currentDoc.getText();
 await journal.confirmHuman(file,before,[{start:0,end:before.length}],[]);
 const comment='    # Initialize accumulator\n',index=before.indexOf('    result');
 o=await edit(before.slice(0,index)+comment+before.slice(index),[{rangeOffset:index,rangeLength:0,text:comment}]);
 const commentEvent={...event,id:'comment-1',at:o.at,input:{file_path:dest,old_string:o.before,new_string:o.after}};
 const commentEvidence=matchAgentEvents(o.before,o.after,dest,root,[commentEvent],new Set(),o.at,o.at);assert(commentEvidence);
 // Simulate a broad historical assertion recorded after the edit, as observed in
 // the user's report. It must neither mask the subsequent AI match nor count.
 await journal.confirmHuman(file,o.after,[{start:0,end:o.after.length}],[]);
 await apply(o,{...source,...commentEvidence});
 assert.deepEqual(render().labels,[[1,'AI only']]);assert(render().hovers.some(h=>h?.includes('Claude')));
 before=currentDoc.getText();const eol=before.indexOf('\n',before.indexOf('result = 1.0'));const addition=' # Start at one';
 o=await edit(before.slice(0,eol)+addition+before.slice(eol),[{rangeOffset:eol,rangeLength:0,text:addition}]);
 const inlineEvent={...event,id:'comment-2',at:o.at,input:{file_path:dest,old_string:o.before,new_string:o.after}};
 const inlineEvidence=matchAgentEvents(o.before,o.after,dest,root,[inlineEvent],new Set(),o.at,o.at);assert(inlineEvidence);
 await apply(o,{...source,...inlineEvidence});assert(render().labels.some(([l,t])=>l===2&&t.includes('Possible human–AI mix')));assert(render().labels.some(([l,t])=>l===1&&t==='AI only'));
 // A subsequent unsupported insertion on a wholly unknown line is not labeled
 // human or AI; existing valid AI claims and metadata remain intact.
 before=currentDoc.getText();o=await edit(before+'# No evidence\n',[{rangeOffset:before.length,rangeLength:0,text:'# No evidence\n'}]);
 assert(!render().labels.some(([l])=>l===4));assert(render().labels.some(([l,t])=>l===1&&t==='AI only'));model.dispose();
 // Same-AI repeated text under a broad edit: base algorithm loses alignment.
 setup('');o=await edit('return a + a',[{rangeOffset:0,rangeLength:0,text:'return a + a'}]);await apply(o,{...source,operationId:'create'});
 assert(render().labels.some(([,t])=>t==='AI only'));
 before=currentDoc.getText();o=await edit('return a + a + a',[{rangeOffset:0,rangeLength:before.length,text:'return a + a + a'}]);g=await apply(o,{...source,operationId:'repeat',prompt:'add an operand'});
 assert(g.continuitySpans.length>0);assert(render().labels.some(([,t])=>t==='AI only'));assert(!render().labels.some(([,t])=>t.includes('Possible human–AI mix')));const continuity=model.getAnnotations(fileUri).find(a=>a.liveProvenance?.continuityOnly);assert(continuity);assert.equal(continuity.source.prompt,undefined);assert.equal(continuity.source.operationId,undefined);assert(render().hovers.some(x=>x?.includes('AI source continuity')));
 const reload=new SourcePasteModel(context);assert(reload.getAnnotations(fileUri).some(a=>a.liveProvenance?.continuityOnly));reload.dispose();
 // Human inserts new characters into previously AI-only text: possible mix,
 // without requiring any authorship assertion.
 before=currentDoc.getText();o=await edit(before+' + human',[{rangeOffset:before.length,rangeLength:0,text:' + human'}]);assert(render().labels.some(([,t])=>t.includes('Possible human–AI mix')));
 let spans=recent.unclaimed(file,o.after,version,claimSpans(o.after).map(c=>c.span));assert.deepEqual(spans.map(s=>o.after.slice(s.start,s.end)),['+ human']);await journal.confirmHuman(file,o.after,spans,claimSpans(o.after).map(c=>c.span));assert(render().labels.some(([,t])=>t.includes('Possible human–AI mix')));
 // AI edits previously unknown text; old confirmation is inert. Only matched
 // new AI spans receive attribution.
 before=currentDoc.getText();const start=before.indexOf('human');o=await edit(before.slice(0,start)+'agent',[{rangeOffset:start,rangeLength:5,text:'agent'}]);await apply(o,{...cursor,operationId:'cursor-edit'});assert(render().labels.some(([,t])=>t.includes('Possible human–AI mix')));assert(render().hovers.some(x=>x?.includes('grok')&&x?.includes('response unknown')));
 // Complete replacement by a human cannot retain old AI live credit. Legacy
 // confirmations remain readable but cannot create a marker.
 before=currentDoc.getText();o=await edit('MANUAL',[{rangeOffset:0,rangeLength:before.length,text:'MANUAL'}]);assert(!claimSpans(o.after).length);spans=recent.unclaimed(file,o.after,version,[]);await journal.confirmHuman(file,o.after,spans,[]);assert.deepEqual(render().labels,[]);model.dispose();
 // Multi-AI, same-provider revisions, untracked text, conflict and no human inference.
 setup('');o=await edit('a+b',[{rangeOffset:0,rangeLength:0,text:'a+b'}]);await apply(o,{...source,operationId:'a'});o=await edit('a+c',[{rangeOffset:2,rangeLength:1,text:'c'}]);await apply(o,{...cursor,operationId:'c'});assert(render().labels.some(([,t])=>t==='◈ Multi-AI'));assert(!render().labels.some(([,t])=>t.includes('Possible human–AI mix')));model.dispose();
 assert.equal(ownershipLines('abc',[{span:{start:0,end:1},source:'A'},{span:{start:1,end:2},source:'B'}],[])[0].kind,'possible-mix');
 assert.equal(ownershipLines('abc',[{span:{start:0,end:1},source:'A'}])[0].kind,'possible-mix');
 assert.equal(ownershipLines('abc',[],[{start:0,end:1}])[0].kind,'conflict');
 // No same-source recovery if old region is human/unknown, mixed models,
 // invalid offsets, projection-only undo/redo, or partial source coverage.
 const repeated={before:'x + x',after:'x + x + x',edits:[{rangeOffset:0,rangeLength:5,text:'x + x + x'}],at:1};
 assert(recoverSameSource(repeated,[{span:{start:0,end:5},source}],source).length);
 assert.deepEqual(recoverSameSource(repeated,[{span:{start:0,end:1},source}],source),[]);
 assert.deepEqual(recoverSameSource(repeated,[{span:{start:0,end:5},source}],cursor),[]);
 assert.deepEqual(recoverSameSource({...repeated,projectionOnly:true},[{span:{start:0,end:5},source}],source),[]);
 assert.deepEqual(recoverSameSource({...repeated,edits:[{rangeOffset:0,rangeLength:4,text:'BAD'}]},[{span:{start:0,end:5},source}],source),[]);
 // An exact edit on previously unknown/human text can be verified even if
 // repeated tokens prevent attribution of individual characters. Display the
 // operation's line context without awarding any code ownership.
 setup('x + x');o=await edit('x + x + x',[{rangeOffset:0,rangeLength:5,text:'x + x + x'}]);g=await apply(o,{...source,operationId:'ambiguous-location'});assert.deepEqual(g.spans,[]);assert.deepEqual(g.continuitySpans,[]);assert.deepEqual(g.unresolvedLines,[0]);recent.noteVerified(file,o.after,version,g.unresolvedLines,'Claude · claude-test');assert(render().labels.some(([,t])=>t==='AI edit · span unresolved'));assert(!claimSpans(o.after).length);assert.deepEqual(recent.getVerified(file,o.after,version+1),[]);model.dispose();
 // Same-source coverage is complete for repeated text when exact editor
 // coordinates and prior ownership agree; never fill an unknown old region.
 for(let i=2;i<102;i++){
  const a=Array(i).fill('x').join(' + '),b=a+' + x';const obs={before:a,after:b,at:1,edits:[{rangeOffset:0,rangeLength:a.length,text:b}]};
  const d=editorDelta(a,b,obs.edits);const recovered=recoverSameSource(obs,[{span:{start:0,end:a.length},source}],source);
  const all=[...projectSpans([{start:0,end:a.length}],d),...d.added,...recovered];assert(!subtractSpans([{start:0,end:b.length}],all).some(r=>/\S/.test(b.slice(r.start,r.end))));
 }
 // Rapid, contiguous AI burst derives same-source prior ownership from its
 // own verified operations even before those annotations have been applied.
 const sequence=[{before:'',after:'x + x',at:1,edits:[{rangeOffset:0,rangeLength:0,text:'x + x'}]}, {...repeated,at:2}];
 const planned=await planCaptureSpans(sequence,repeated.after,async o=>({...source,operationId:String(o.at)}));assert.equal(planned.length,2);assert(planned[1].continuitySpans.length);assert.deepEqual(planned[0].spans,[]);
 // Undo/redo do not replay evidence. A rejected duplicate cannot be revived
 // by whole-burst matching; stale document prevents application.
 const dup=[{before:'x',after:'xy',at:1},{before:'xy',after:'x',at:2},{before:'x',after:'xy',at:3}];assert.deepEqual(await planCaptureSpans(dup,'xy',async o=>o.before==='x'?{...source,operationId:'duplicate'}:undefined),[]);
 const undo=[{before:'x',after:'xy',at:1},{before:'xy',after:'x',at:2,projectionOnly:true},{before:'x',after:'xy',at:3,projectionOnly:true}];const u=await planCaptureSpans(undo,'xy',async o=>({...source,operationId:'only-edit'}));assert.equal(u.length,1);assert.deepEqual(u[0].spans,[]);
 setup('abc');assert.equal(await applyCaptureOwnership(model,currentDoc,'abc',source,[{start:0,end:3}],[],[new Range(0,0,0,3)],()=>false),false);assert.equal(model.getAnnotations(fileUri).length,0);model.dispose();
 // Model disagreement never borrows another response identity.
 assert.equal(commonTranscriptModel([{model:'a'},{model:'b'}]),undefined);assert.equal(commonTranscriptModel([{model:'a'},{}]),undefined);
 assert.equal(reconcileCaptureModel({model:'a',modelIdentity:{id:'a',kind:'response'}},{model:'b'}).model,undefined);
 assert.equal(reconcileCaptureModel({modelIdentity:{id:'a',kind:'selected'}},{model:'a'}).model,undefined);
 assert.equal(replayClaudeFileOperation('aaa','Edit',{old_string:'aa',new_string:'b'}),undefined);
 const op=(id,from,to,timestamp)=>({id,timestamp,prompt:'',toolName:'Edit',input:{old_string:from,new_string:to}});
 assert.equal(matchClaudeOperationTrace('a','z',[op('x','a','b',1),op('y','b','z',2),op('p','a','c',3),op('q','c','z',4),op('direct','a','z',5)]).operations[0].id,'direct');
 // Failed human projection must not resurrect old credit when identical text
 // reappears. Delayed projection masks visible state until acknowledged.
 let store=new Map(),fail=false;const j=new ContributionJournal({get(k,d){return store.get(k)??d;},async update(k,v){if(fail){fail=false;throw Error('failed');}store.set(k,structuredClone(v));}});
 await j.confirmHuman(file,'human',[{start:0,end:5}],[]);fail=true;await assert.rejects(j.observe(file,'human',''),/failed/);assert.deepEqual(j.getHuman(file,'human'),[]);await j.observe(file,'','human');assert.deepEqual(j.getHuman(file,'human'),[]);
 // Recent candidates are bounded to actual document version and exact
 // coordinates; undo/redo restoration is not a new human edit candidate.
 const r=new RecentEdits();r.observe(file,'a','ab',[{rangeOffset:1,rangeLength:0,text:'b'}],2,100);assert.deepEqual(r.get(file,'ab',2,101),[{start:1,end:2}]);assert.deepEqual(r.get(file,'ab',3,101),[]);r.observe(file,'ab','a',[{rangeOffset:1,rangeLength:1,text:''}],3,102,false);r.observe(file,'a','ab',[{rangeOffset:1,rangeLength:0,text:'b'}],4,103,false);assert.deepEqual(r.get(file,'ab',4,104),[]);
 console.log('PASS actual matcher → span plan → annotation model → decoration pipeline; human-to-AI, AI-to-human, same/multi-AI, continuity/reload, repeated-line clipping, unknown/undo, model conflicts, stale state and failed human projection.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

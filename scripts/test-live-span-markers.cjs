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
const {fineDelta,visibleSpans}=require('../out/agents/fineProvenance');
Module._load=realLoad;
let saved=new Map();
const context={workspaceState:{get(key,defaultValue){return saved.get(key)??defaultValue;},async update(key,value){saved.set(key,value);}}};
function document(content){const lines=content.split('\n');return{uri:fileUri,getText(range){if(!range)return content;const start=lines.slice(0,range.start.line).reduce((n,l)=>n+l.length+1,0)+range.start.character;const end=lines.slice(0,range.end.line).reduce((n,l)=>n+l.length+1,0)+range.end.character;return content.slice(start,end);},lineCount:lines.length,lineAt(i){return{text:lines[i]};}};}

async function run(){
 const before='return x + 1',after='return x * 2',next='return x * 3';
 currentDoc=document(after);vscode.workspace.textDocuments=[currentDoc];
 const model=new SourcePasteModel(context);const range=new Range(0,0,0,after.length);
 await model.addAnnotation(fileUri,range,after,{tool:'Claude',prompt:'fix arithmetic',captureMethod:'agent-hook'},visibleSpans(after,fineDelta(before,after).added));
 const annotation=model.getAnnotations(fileUri)[0];assert(annotation);assert.deepEqual(getCurrentLiveSpans(annotation,after).map(s=>after.slice(s.start,s.end)),['*','2']);
 currentDoc=document(next);vscode.workspace.textDocuments=[currentDoc];await model.updateAnnotationsForDocumentChange(currentDoc,[{range:new Range(0,11,0,12),rangeOffset:11,rangeLength:1,text:'3'}]);
 assert.deepEqual(getCurrentLiveSpans(annotation,next).map(s=>next.slice(s.start,s.end)),['*']);
 await model.addAnnotation(fileUri,new Range(0,0,0,next.length),next,{tool:'Codex',captureMethod:'agent-hook'},[{start:11,end:12}]);
 const reloaded=new SourcePasteModel(context);const records=reloaded.getAnnotations(fileUri);assert.equal(records.length,2);assert.deepEqual(records.map(r=>getCurrentLiveSpans(r,next).map(s=>next.slice(s.start,s.end))),[['*'],['3']]);assert.deepEqual(getCurrentLiveSpans(records[0],after),[]);
 currentDoc.positionAt=o=>new Position(0,o);const rendered=new Map();const editor={document:currentDoc,setDecorations(type,options){rendered.set(type,options);}};vscode.window.visibleTextEditors=[editor];
 const markers=new SourceMarkers(reloaded);markers.refreshEditor(editor);
 const precise=[...rendered].filter(([t])=>t.options.rangeBehavior&&!t.options.after).flatMap(([,rs])=>rs);assert.deepEqual(precise.map(r=>currentDoc.getText(r.range)).sort(),['*','3']);
 const mixed=[...rendered].find(([t])=>t.options.after?.contentText==='◐ Possible human–AI mix');assert.equal(mixed[1].length,1);
 assert(precise.some(r=>r.hoverMessage.value.includes('Claude')));assert(precise.some(r=>r.hoverMessage.value.includes('Codex')));
 markers.setAutoHide(true);assert([...rendered.values()].every(a=>a.length===0));markers.dispose();
 const {ContributionJournal}=require('../out/provenance/ContributionJournal');const journal=new ContributionJournal(context.workspaceState);
 await journal.confirmHuman(fileUri.toString(),next,[{start:0,end:8}],[{start:9,end:10},{start:11,end:12}]);
 const mixedMarkers=new SourceMarkers(reloaded);rendered.clear();mixedMarkers.refreshEditor(editor);
 const human=[...rendered.values()].flat().find(r=>r.hoverMessage?.value.includes('Human-confirmed contribution'));assert(!human);assert.equal([...rendered].find(([t])=>t.options.after?.contentText.includes('Possible human–AI mix'))[1].length,1);assert(journal.records(fileUri.toString()).some(r=>r.actor==='human-confirmed'));
 mixedMarkers.dispose();model.dispose();reloaded.dispose();console.log('PASS actual model persistence/reload and editor decoration payloads: partial AI edit, surviving spans, distinct sources, mixed-line label, stale-hash rejection and hide.');
}
run().catch(e=>{console.error(e);process.exitCode=1});

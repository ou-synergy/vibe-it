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
const {SourcePasteModel}=require('../out/sourcePasteModel');
Module._load=realLoad;
let saved=new Map();
const context={workspaceState:{get(key,defaultValue){return saved.get(key)??defaultValue;},async update(key,value){saved.set(key,value);}}};
function document(content){const lines=content.split('\n');return{uri:fileUri,getText(range){if(!range)return content;const start=lines.slice(0,range.start.line).reduce((n,l)=>n+l.length+1,0)+range.start.character;const end=lines.slice(0,range.end.line).reduce((n,l)=>n+l.length+1,0)+range.end.character;return content.slice(start,end);},lineCount:lines.length,lineAt(i){return{text:lines[i]};}};}
const old=[
'// first comment','function alpha() {','  const alphaValue = 10; // inline','  return alphaValue * 2;','}', '',
'// second comment','function beta() {','  const betaValue = 20; // inline','  return betaValue * 3;','}', '',
'// third comment','function gamma() {','  const gammaValue = 30; // inline','  return gammaValue * 4;','}',
].join('\n');
const after=old.split('\n').filter(l=>!l.trimStart().startsWith('//')).map(l=>l.replace(/; \/\/.*$/,';')).join('\n');
const originalDoc=document(old);
currentDoc=originalDoc;vscode.workspace.textDocuments=[originalDoc];
const model=new SourcePasteModel(context);
const ranges=[[1,4],[7,10],[13,16]];
for(let i=0;i<3;i++){
 const [start,end]=ranges[i],range=new Range(start,0,end,originalDoc.lineAt(end).text.length),snippet=originalDoc.getText(range);
 const annotation={id:'a'+i,uri:fileUri.toString(),range,ranges:[range],originalText:snippet,fullText:snippet,textPreview:snippet,recordedAt:new Date(),verificationStatus:'Untested',source:{sourceType:'ai',tool:'Claude',prompt:'prompt'+i},versions:[{version:1,fullText:snippet,source:{sourceType:'ai',tool:'Claude',prompt:'prompt'+i},ranges:[range],changedRanges:[range],changedText:snippet,recordedAt:new Date(),verificationStatus:'Untested'}]};
 model.annotationsByUri.set(fileUri.toString(),[...(model.annotationsByUri.get(fileUri.toString())||[]),annotation]);model.annotationIndex.set(annotation.id,annotation);
}
async function run(){
 currentDoc=document(after);
 const last=old.split('\n');const endLine=last.length-1;
 await model.updateAnnotationsForDocumentChange(currentDoc,[{range:new Range(0,0,endLine,last[endLine].length),text:after}]);
 const mapped=model.getAnnotations(fileUri);
 assert.equal(mapped.length,3);
 assert.deepEqual(mapped.map(a=>[a.range.start.line,a.range.end.line]),[[0,3],[5,8],[10,13]]);
 assert(mapped.every(a=>a.rangeTrackingStatus==='tracked'));
 assert(new Set(mapped.map(a=>a.range.start.line)).size===3);
 assert.deepEqual(mapped.map(a=>a.originalText),ranges.map(([start,end])=>originalDoc.getText(new Range(start,0,end,originalDoc.lineAt(end).text.length))));
 assert.deepEqual(mapped.map(a=>a.source.prompt),['prompt0','prompt1','prompt2']);
 console.log('PASS full-file Claude comment removal preserves three separate annotations and prompts');
 // Simulate already-corrupted stored locations from the previous release.
 const corruptEnd=currentDoc.lineCount-1;
 for(const a of mapped){a.range=new Range(0,0,corruptEnd,currentDoc.lineAt(corruptEnd).text.length);a.ranges=[a.range];}
 const repaired=await model.repairAnnotationLocations(fileUri);
 assert.equal(repaired.repaired,3);
 assert.deepEqual(mapped.map(a=>[a.range.start.line,a.range.end.line]),[[0,3],[5,8],[10,13]]);
 console.log('PASS explicit repair fixes three formerly identical full-file ranges');
 // A destructive rewrite must retain the history and flag it rather than misattribute.
 const replaced='function unrelated(){\n  return somethingElse();\n}';
 currentDoc=document(replaced);
 await model.updateAnnotationsForDocumentChange(currentDoc,[{range:new Range(0,0,corruptEnd,document(after).lineAt(corruptEnd).text.length),text:replaced}]);
 assert(mapped.every(a=>a.rangeTrackingStatus==='needs-relink'));
 assert(mapped.every(a=>a.originalText.includes('function')));
 console.log('PASS unidentifiable replacement preserves history and flags relinking');
 const persisted=saved.get('vibe.annotations');assert.equal(persisted[0][1].length,3);
 assert(persisted[0][1].every(x=>x.rangeTrackingStatus==='needs-relink'));
 console.log('PASS warning state survives persistence');
 // Off-screen disk edit: no onDidChangeTextDocument event occurs, but the
 // source model must still relocate each existing annotation before AI matching.
 saved=new Map(); currentDoc=originalDoc;vscode.workspace.textDocuments=[originalDoc];
 const model2=new SourcePasteModel(context);
 for(let i=0;i<3;i++){
  const [start,end]=ranges[i],range=new Range(start,0,end,originalDoc.lineAt(end).text.length),snippet=originalDoc.getText(range);
  const annotation={id:'external-'+i,uri:fileUri.toString(),range,ranges:[range],originalText:snippet,fullText:snippet,textPreview:snippet,recordedAt:new Date(),verificationStatus:'Untested',source:{sourceType:'ai',tool:'Claude',prompt:'external prompt '+i},versions:[{version:1,fullText:snippet,source:{sourceType:'ai',tool:'Claude',prompt:'external prompt '+i},ranges:[range],changedRanges:[range],changedText:snippet,recordedAt:new Date(),verificationStatus:'Untested'}]};
  model2.annotationsByUri.set(fileUri.toString(),[...(model2.annotationsByUri.get(fileUri.toString())||[]),annotation]);model2.annotationIndex.set(annotation.id,annotation);
 }
 currentDoc=document(after);
 await model2.reconcileExternalDocumentChange(currentDoc,old);
 const external=model2.getAnnotations(fileUri);
 assert.deepEqual(external.map(a=>[a.range.start.line,a.range.end.line]),[[0,3],[5,8],[10,13]]);
 assert(external.every(a=>a.versions.length===1),'external file reconciliation should not invent an AI prompt');
 assert.deepEqual(external.map(a=>a.source.prompt),['external prompt 0','external prompt 1','external prompt 2']);
 console.log('PASS off-screen disk rewrite reconciles all annotations without a VS Code editor-change event');
 // Confirm cross-source ownership removal preserves history, IDs and source.
 const retained=external[0];const oldPrompt=retained.source.prompt;const versionCount=retained.versions.length;
 await model2.detachOwnership(retained.id,currentDoc,[new Range(1,0,1,currentDoc.lineAt(1).text.length)]);
 assert.deepEqual(retained.ranges.map(r=>[r.start.line,r.end.line]),[[0,0],[2,3]]);
 assert.equal(retained.source.prompt,oldPrompt);assert.equal(retained.versions.length,versionCount);
 const splitSaved=saved.get('vibe.annotations')[0][1].find(a=>a.id===retained.id);assert.deepEqual(splitSaved.ranges.map(r=>[r.start.line,r.end.line]),[[0,0],[2,3]]);
 await model2.detachOwnership(retained.id,currentDoc,[new Range(0,0,3,currentDoc.lineAt(3).text.length)]);
 assert.equal(retained.rangeTrackingStatus,'needs-relink');assert.equal(retained.source.prompt,oldPrompt);
 assert(saved.get('vibe.annotations')[0][1].find(a=>a.id===retained.id).rangeTrackingStatus==='needs-relink');
 console.log('PASS cross-source ownership subtraction, persisted disjoint surviving ranges, preserved history and fully displaced record.');
 model2.dispose();model.dispose();
}
run().catch(err=>{console.error(err);process.exitCode=1;model.dispose();});

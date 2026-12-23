'use strict';
const assert = require('node:assert/strict');
const {replayClaudeFileOperation, matchClaudeOperationTrace} = require('../out/claudeOperationTrace.js');
const op = (id, timestamp, prompt, toolName, input) => ({id, timestamp, prompt, toolName, input, model:'claude-opus'});
const base='def add(a,b):\n    return a+b\n';
const after1='def add(a,b):\n    return (a+b)\n';
const after2='def add(a,b):\n    return (a+b)\n\ndef subtract(a,b):\n    return a-b\n';
const one=op('first',100,'Fix add', 'Edit',{old_string:'return a+b',new_string:'return (a+b)'});
const two=op('second',101,'Add subtract','Edit',{old_string:'    return (a+b)\n',new_string:'    return (a+b)\n\ndef subtract(a,b):\n    return a-b\n'});
const unrelated=op('other',99,'Do not use','Edit',{old_string:'ghost',new_string:'phantom'});
assert.equal(replayClaudeFileOperation(base,'Edit',one.input),after1);
assert.equal(replayClaudeFileOperation(after1,'Edit',two.input),after2);
const chain=matchClaudeOperationTrace(base,after2,[unrelated,one,two]);
assert.deepEqual(chain.operations.map(x=>x.id),['first','second']);
assert.deepEqual(chain.operations.map(x=>x.prompt),['Fix add','Add subtract']);
assert.deepEqual(chain.intermediateTexts,[after1,after2]);
console.log('PASS two sequential Claude edits and their distinct prompts match the final file');
assert.deepEqual(matchClaudeOperationTrace(base,after1,[one]).operations.map(x=>x.id),['first']);
assert.equal(matchClaudeOperationTrace(base,'something unrelated',[one,two]),undefined);
console.log('PASS a single operation matches; unrelated human changes fail closed');
const write=op('write',100,'Rewrite all','Write',{content:after1});
const multi=matchClaudeOperationTrace(base,after2,[write,two]);
assert.deepEqual(multi.operations.map(x=>x.id),['write','second']);
console.log('PASS full-file Write followed by Edit preserves both operations');
const equivalent=op('equivalent',103,'Same final patch','Write',{content:after1});
assert.equal(matchClaudeOperationTrace(base,after1,[one,equivalent]),undefined);
console.log('PASS ambiguous competing operation paths are not attributed');
assert.equal(replayClaudeFileOperation('aaa aaa','Edit',{old_string:'aaa',new_string:'bbb'}),undefined);
assert.equal(replayClaudeFileOperation('aaa aaa','Edit',{old_string:'aaa',new_string:'bbb',replace_all:true}),'bbb bbb');
console.log('PASS ambiguous edit locations and replace_all are distinguished');
const deletion=op('delete',104,'Remove comments','Edit',{old_string:'  # comment\n',new_string:''});
assert.equal(replayClaudeFileOperation('x\n  # comment\ny\n','Edit',deletion.input),'x\ny\n');
console.log('PASS deletion-only Claude operation can be replayed');

// Integration: an unknown fallback revision must be replaced, not duplicated,
// when independent file-operation evidence later establishes the exact snapshot.
const Module=require('node:module');const real=Module._load;
class Position {constructor(line,character){this.line=line;this.character=character;} compareTo(x){return this.line-x.line||this.character-x.character;}isBefore(x){return this.compareTo(x)<0;}isAfter(x){return this.compareTo(x)>0;}isBeforeOrEqual(x){return this.compareTo(x)<=0;}isAfterOrEqual(x){return this.compareTo(x)>=0;}isEqual(x){return this.compareTo(x)===0;}}
class Range {constructor(a,b,c,d){if(a instanceof Position){this.start=a;this.end=b;}else{this.start=new Position(a,b);this.end=new Position(c,d);}}get isEmpty(){return this.start.isEqual(this.end);}}
class EventEmitter {constructor(){this.event=()=>({dispose(){}});}fire(){}dispose(){}}
const uri={scheme:'file',fsPath:'/workspace/test.py',toString(){return 'file:///workspace/test.py';}};
const mockDoc={uri,getText(){return after2;},lineCount:after2.split('\n').length,lineAt(i){return {text:after2.split('\n')[i]||''};}};
const vscode={Position,Range,EventEmitter,Uri:{parse(){return uri;}},workspace:{textDocuments:[mockDoc],asRelativePath(){return 'test.py';},async openTextDocument(){return mockDoc;}}};
Module._load=function(name,parent,isMain){return name==='vscode'?vscode:real.call(this,name,parent,isMain);};
const {SourcePasteModel,buildExportData}=require('../out/sourcePasteModel.js');
Module._load=real;
let writes=new Map();const context={workspaceState:{get(key,fallback){return writes.get(key)??fallback;},async update(key,val){writes.set(key,val);}}};
const range=new Range(0,0,1,12);
const metadata={sourceType:'ai',tool:'Claude',model:'claude-opus',prompt:'Original',captureMethod:'extension-log-parser',provenanceStatus:'inferred-by-correlation'};
const version=(v,fullText,origin,source)=>({id:'v'+v,version:v,recordedAt:new Date(),ranges:[range],changedRanges:[range],fullText,changedText:fullText,textPreview:fullText,verificationStatus:'Untested',origin,source});
async function exercise(){
 const model=new SourcePasteModel(context);
 const ann={id:'annotation-a',uri:uri.toString(),range,ranges:[range],recordedAt:new Date(),textPreview:after2,originalText:base,fullText:after2,verificationStatus:'Untested',source:{...metadata,notes:'Important: verify edge cases'},versions:[version(1,base,'captured-source',metadata),version(2,after2,'editor-unknown',metadata)]};
 model.annotationsByUri.set(uri.toString(),[ann]);model.annotationIndex.set(ann.id,ann);
 await model.appendAnnotationVersion(ann.id,[range],after2,{...metadata,prompt:'Add subtract',operationId:'second',relatedPrompts:chain.operations.map(o=>({operationId:o.id,prompt:o.prompt,model:o.model}))},[range],after2);
 assert.equal(ann.versions.length,2,'late matching source operation must not duplicate matching unknown code snapshot');
 assert.equal(ann.source.notes,'Important: verify edge cases','Claude must never delete the developer note on a new revision');
 assert.equal(ann.versions[1].origin,'captured-source');
 assert.equal(ann.versions[1].source.prompt,'Add subtract');
 assert.equal(ann.versions[1].source.relatedPrompts.length,2);
 console.log('PASS exact late Claude attribution repairs unknown revision without duplicate');
 const promptTrail=require('../out/promptTrail').buildPromptTrail(ann.versions);
 assert.deepEqual(promptTrail[1].relatedPrompts.map(x=>x.prompt),['Fix add','Add subtract']);
 console.log('PASS multi-operation prompt lineage appears in Studio data projection');
 // Distinct later content must create a separate revision rather than rewriting earlier history.
 const different='def add(a,b):\n return a+b\n';
 await model.appendAnnotationVersion(ann.id,[range],different,{...metadata,model:undefined,modelIdentity:{id:'future-model',kind:'requested'},prompt:'Another change',operationId:'third'},[range],different);
 assert.equal(ann.versions.length,3);
 assert.deepEqual(buildExportData([ann])[0].versions[2].modelIdentity,{id:'future-model',kind:'requested'});
 const intermediate=new SourcePasteModel(context);assert.deepEqual(intermediate.getAnnotationById('annotation-a').versions[2].source.modelIdentity,{id:'future-model',kind:'requested'});intermediate.dispose();
 const latest=ann.versions[2];latest.origin='editor-unknown';latest.source={...metadata,modelIdentity:{id:'stale',kind:'selected'}};
 const beforeLink=buildExportData([ann])[0].versions[2];
 assert.equal(beforeLink.origin,'editor-unknown');assert.equal(beforeLink.prompt,undefined);assert.equal(beforeLink.modelIdentity,undefined);
 assert.equal(beforeLink.tool,undefined);assert.equal(beforeLink.provenanceStatus,'unknown');
 console.log('PASS exported unknown revision cannot inherit earlier AI prompt or provenance');
 const linked=await model.linkPromptToUnknownRevision(ann.id,3,'Claude asked to check edge cases');
 assert.equal(linked,true);
 assert.equal(ann.versions.length,3);
 assert.equal(latest.origin,'user-linked');
 assert.equal(latest.source.provenanceStatus,'verified-by-user');
 assert.equal(latest.source.operationId,undefined);
 assert.equal(ann.versions[1].source.prompt,'Add subtract','historical automatic source remains unchanged');
 const invalid=await model.linkPromptToUnknownRevision(ann.id,1,'fake');assert.equal(invalid,false);
 console.log('PASS user-confirmed prompt can recover an unknown revision without claiming automatic evidence');
 const model2=new SourcePasteModel(context);
 const reloaded=model2.getAnnotationById('annotation-a');
 assert.equal(reloaded.versions[1].source.relatedPrompts.length,2);
 assert.equal(reloaded.versions[2].origin,'user-linked');
 assert.equal(reloaded.versions[2].source.prompt,'Claude asked to check edge cases');
 console.log('PASS prompt lineage and user-confirmed recovery persist across restart');
 model.dispose();model2.dispose();
}
exercise().catch(e=>{console.error(e);process.exitCode=1;});

'use strict';
const assert=require('node:assert/strict');const Module=require('node:module');
const loader=Module._load;
class Position{constructor(line,character){this.line=line;this.character=character;}compareTo(o){return this.line-o.line||this.character-o.character;}}
class Range{constructor(a,b,c,d){if(a instanceof Position){this.start=a;this.end=b;}else{this.start=new Position(a,b);this.end=new Position(c,d);}}}
class EventEmitter{constructor(){this.event=()=>({dispose(){}});}fire(){}dispose(){}}
const uri={scheme:'file',toString(){return 'file:///workspace/example.py';}};
let data='// header\nfunction important() {\n  return 42;\n}\n';
const lines=()=>data.split('\n');
const document={uri,lineCount:lines().length,lineAt:i=>({text:lines()[i]}),getText(range){if(!range)return data;const offsets=[0];for(let i=0;i<data.length;i++)if(data[i]==='\n')offsets.push(i+1);return data.slice(offsets[range.start.line]+range.start.character,offsets[range.end.line]+range.end.character);}};
const vs={Position,Range,EventEmitter,Uri:{parse:()=>uri},workspace:{textDocuments:[document],openTextDocument:async()=>document,asRelativePath:()=> 'example.py'}};
Module._load=function(req,parent,main){if(req==='vscode')return vs;return loader.call(this,req,parent,main);};
const {SourcePasteModel}=require('../out/sourcePasteModel');Module._load=loader;
const state=new Map(),context={workspaceState:{get:(k,d)=>state.get(k)??d,update:async(k,v)=>state.set(k,v)}};
(async()=>{const model=new SourcePasteModel(context);try{
 const text='function important() {\n  return 42;\n}';
 const wrong=new Range(0,0,2,1);
 const version={id:'v1',version:1,fullText:text,recordedAt:new Date(),source:{sourceType:'ai',tool:'Claude Code',prompt:'Keep return 42'},ranges:[wrong],changedRanges:[wrong],changedText:text};
 const annotation={recordedAt:new Date(),id:'ann-1',uri:uri.toString(),range:wrong,ranges:[wrong],fullText:text,originalText:text,textPreview:'function important()',verificationStatus:'Untested',source:{sourceType:'ai',tool:'Claude Code',prompt:'Keep return 42'},versions:[version],rangeTrackingStatus:'needs-relink'};
 model.annotationIndex.set(annotation.id,annotation);
 model.annotationsByUri.set(uri.toString(),[annotation]);
 assert.equal(await model.relinkAnnotationExactRange(annotation.id,{startLine:0,startCharacter:0,endLine:2,endCharacter:1}),false);
 assert.equal(await model.relinkAnnotationExactRange(annotation.id,{startLine:1,startCharacter:0,endLine:3,endCharacter:1}),true);
 assert.equal(annotation.ranges[0].start.line,1);assert.equal(annotation.rangeTrackingStatus,'tracked');
 assert.equal(annotation.fullText,text);assert.equal(annotation.versions.length,1);assert.equal(annotation.versions[0].source.prompt,'Keep return 42');
 assert.equal(await model.relinkAnnotationExactRange(annotation.id,{startLine:1,startCharacter:1,endLine:3,endCharacter:1}),false);
 console.log('PASS exact text/character-range relink; rejects wrong locations and preserves annotation source plus immutable version history');
}finally{model.dispose();}})().catch(e=>{console.error(e.stack);process.exitCode=1;});

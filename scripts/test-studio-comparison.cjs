'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
let contentProvider, receiver, latestSnapshot, warnings=[], calls=[];
const disposable = () => ({dispose(){}});
const makeUri = value => ({fsPath: value.replace(/^file:\/\//,''), toString(){return value;}});
const webview = {
  cspSource: 'vscode-webview:',
  asWebviewUri: uri => uri,
  onDidReceiveMessage: fn => {receiver=fn;return disposable();},
  postMessage: msg => {latestSnapshot=msg;return Promise.resolve(true);},
};
const panel = {
  webview, reveal(){}, iconPath:null,
  onDidDispose(){return disposable();}, dispose(){},
};
const vscode = {
  Uri: {from: ({scheme,path}) => makeUri(`${scheme}:${path}`), parse: makeUri, joinPath:(base,...parts)=>makeUri(`${base.toString()}/${parts.join('/')}`)},
  ViewColumn: {Active:1},
  workspace: {
    registerTextDocumentContentProvider:(scheme,provider)=>{contentProvider=provider;return disposable();},
    asRelativePath: uri => uri.toString().replace('file:///work/',''),
  },
  window: {
    createWebviewPanel:()=>panel,
    showWarningMessage:async message=>{warnings.push(message);},
    showErrorMessage:async message=>{throw new Error(message);},
  },
  commands: { executeCommand: async (...args)=>{calls.push(args);} }
};
const load=Module._load;
Module._load = function(name,...args){if(name==='vscode')return vscode;return load.call(this,name,...args);};
const {StudioPanel} = require('../out/ui/studio/StudioPanel.js');
Module._load=load;
const date=new Date('2026-11-18T12:00:00Z');
const path='file:///work/example.ts';
const annotation={
 id:'A1',uri:path,recordedAt:date,source:{tool:'Claude',model:'Claude',prompt:'Initial implementation',provenanceStatus:'verified-by-adapter'},
 verificationStatus:'Untested',range:{start:{line:0},end:{line:10}},ranges:[{start:{line:0},end:{line:10}}],
 originalText:'',fullText:'current\n',textPreview:'current',versions:[
  {id:'v1',version:1,recordedAt:date,origin:'captured-source',source:{tool:'Claude',prompt:'Initial implementation'},fullText:'first\n',changedText:'first\n'},
  {id:'v2',version:2,recordedAt:date,origin:'captured-source',source:{tool:'Claude',prompt:'Second edit'},fullText:'second\n',changedText:'second\n'},
  {id:'v3',version:3,recordedAt:date,origin:'editor-unknown',source:{tool:'Claude',prompt:'Should not be treated as new'},fullText:'third\n',changedText:'third\n'},
 ]
};
const model={
 getAllAnnotations:()=>[annotation],getAnnotationById:id=>id===annotation.id?annotation:undefined,
 onDidChange:()=>disposable(),getReviewReasons:()=>[]
};
const entry=(id,recordedAt)=>({id,recordedAt,label:'',annotationIds:[],byteSize:12,reason:'saved'});
const entries=[entry('new','2026-11-18T12:00:00Z'),entry('old','2026-11-18T11:00:00Z')];
let readCalls=0;
const history={
 onDidChange:()=>disposable(),listFiles:async()=>[{fileUri:path,relativePath:'example.ts',count:2,latest:entries[0].recordedAt}],
 listCheckpoints:async file=>file===path?entries:[],
 listProjectSets:async()=>[],
 readCheckpoint:async(file,id)=>{readCalls++;return file===path&&['old','new'].includes(id)?{entry:entries.find(x=>x.id===id),text:id==='old'?'old\n':'new\n'}:undefined;},
};
async function flush(){await new Promise(resolve=>setTimeout(resolve,15));}
async function run(){
 const studio=new StudioPanel({extensionUri:makeUri('file:///extension')},model,history);
 studio.open();await receiver({type:'ready'});await flush();
 assert.deepEqual(latestSnapshot.detail.comparisonOptions.map(x=>x.id),['original','revision:1','revision:2','revision:3','current']);
 assert.deepEqual(latestSnapshot.history.comparisonOptions.map(x=>x.id),['checkpoint:new','checkpoint:old','current']);
 await receiver({type:'compareVersions',id:'A1',from:'revision:2',to:'revision:3'});
 assert.equal(calls.length,1);assert.equal(calls[0][0],'vscode.diff');
 assert.equal(contentProvider.provideTextDocumentContent(calls[0][1]),'second\n');
 assert.equal(contentProvider.provideTextDocumentContent(calls[0][2]),'third\n');
 assert.match(calls[0][3],/Revision 2 ↔ Revision 3/);
 await receiver({type:'compareVersions',id:'A1',from:'original',to:'current'});
 assert.equal(contentProvider.provideTextDocumentContent(calls[1][1]),'','empty original capture must render as empty, NOT unavailable');
 assert.equal(contentProvider.provideTextDocumentContent(calls[1][2]),'current\n');
 await receiver({type:'compareVersions',id:'WRONG',from:'original',to:'current'});
 await receiver({type:'compareVersions',id:'A1',from:'revision:999',to:'current'});
 await receiver({type:'compareVersions',id:'A1',from:'revision:1',to:'revision:1'});
 assert.equal(calls.length,2,'invalid target and different annotation must not open a diff');
 assert.equal(warnings.length,2);
 await receiver({type:'compare',version:2});
 assert.equal(calls.length,3,'old compare-with-current shortcut retained');
 assert.equal(contentProvider.provideTextDocumentContent(calls[2][1]),'second\n');
 assert.equal(contentProvider.provideTextDocumentContent(calls[2][2]),'current\n');
 // Local History: arbitrary pair and current file. No Git, no mutations.
 await receiver({type:'historyCompareVersions',fileUri:path,from:'checkpoint:old',to:'checkpoint:new'});
 assert.equal(calls.length,4);
 assert.equal(contentProvider.provideTextDocumentContent(calls[3][1]),'old\n');
 assert.equal(contentProvider.provideTextDocumentContent(calls[3][2]),'new\n');
 await receiver({type:'historyCompareVersions',fileUri:path,from:'checkpoint:new',to:'current'});
 assert.equal(calls.length,5);
 assert.equal(contentProvider.provideTextDocumentContent(calls[4][1]),'new\n');
 assert.equal(calls[4][2].toString(),path);
 const reads=readCalls;
 await receiver({type:'historyCompareVersions',fileUri:'file:///other/private.ts',from:'checkpoint:old',to:'current'});
 await receiver({type:'historyCompareVersions',fileUri:path,from:'checkpoint:stale',to:'current'});
 await receiver({type:'historyCompareVersions',fileUri:path,from:'current',to:'current'});
 assert.equal(calls.length,5);
 assert.equal(readCalls,reads,'unauthorized/stale selections must not access snapshot data');
 assert.equal(warnings.length,4);
 studio.dispose();
 console.log('PASS Studio message handlers: any revision pair, empty snapshot, original/current, legacy shortcut, wrong annotation, stale revisions, arbitrary history pair, current file, unauthorized path, missing checkpoint, and no mutation commands.');
}
run().catch(err=>{console.error(err);process.exitCode=1;});

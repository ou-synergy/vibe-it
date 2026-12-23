/* Headless source-history smoke/integration tests. Does not require downloaded VS Code. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeit-history-test-'));
const project = path.join(root, 'project');
const storage = path.join(root, 'storage');
fs.mkdirSync(project);
const f1=path.join(project,'app.ts');
fs.writeFileSync(f1,'const value = 1;\n');
class FakeUri {
  constructor(fsPath) {this.fsPath=fsPath;this.scheme='file';}
  toString(){return 'file://'+this.fsPath;}
  static parse(s){return new FakeUri(s.replace(/^file:\/\//,''));}
}
class FakeEmitter {
  listeners=[];
  event=(fn)=>{this.listeners.push(fn);return {dispose:()=>{}};};
  fire(v){for(const l of this.listeners)l(v);}
  dispose(){this.listeners=[];}
}
const openEmitter=new FakeEmitter(), editEmitter=new FakeEmitter(), saveEmitter=new FakeEmitter();
const watcher=new FakeEmitter();
let warning='';
const fake = {
  EventEmitter:FakeEmitter,
  Uri:{parse:FakeUri.parse},
  FileType:{File:1},
  window:{showWarningMessage:async(message,opts,...actions)=>{warning=message;return actions[0];},showInformationMessage:async(message,opts,...actions)=>actions[0],showInputBox:async()=> 'Manual point',showTextDocument:async()=>({revealRange(){}})},
  workspace:{workspaceFolders:[{uri:new FakeUri(project)}],textDocuments:[],isTrusted:true,
    getWorkspaceFolder:uri=>uri.fsPath.startsWith(project+path.sep)?{uri:new FakeUri(project)}:undefined,
    asRelativePath:uri=>path.relative(project,uri.fsPath),
    getConfiguration:()=>({get:(key,fallback)=>fallback}),
    onDidOpenTextDocument:fn=>openEmitter.event(fn),
    onDidRenameFiles:fn=>({dispose(){}}),
    onDidChangeTextDocument:fn=>editEmitter.event(fn),
    onDidSaveTextDocument:fn=>saveEmitter.event(fn),
    createFileSystemWatcher:()=>({onDidChange:fn=>watcher.event(fn),onDidCreate:fn=>watcher.event(fn),dispose(){}}),
    fs:{stat:async uri=>({type:1,size:fs.statSync(uri.fsPath).size}),readFile:async uri=>fsp.readFile(uri.fsPath)},
    findFiles:async()=>[new FakeUri(f1)],
    openTextDocument:async uri=>({uri,isClosed:false,isDirty:false,getText:()=>fs.readFileSync(uri.fsPath,'utf8'),positionAt:x=>({line:0,character:x})}),
    applyEdit:async()=>{throw new Error('Unexpected restore in protected file');}
  },
  Position:class{constructor(line,character){this.line=line;this.character=character;}},
  Range:class{constructor(start,end){this.start=start;this.end=end;}},
  WorkspaceEdit:class{replace(){}},
};
const original=Module._load;
Module._load=function(request,parent,isMain){if(request==='vscode')return fake;return original.apply(this,arguments);};
const {LocalHistoryService}=require('../out/localHistory/LocalHistoryService');
const {appendCheckpoint,hashBuffer,isEligibleRelativeFile,safeHistoryIndex}=require('../out/localHistory/historyCore');
const uri=new FakeUri(f1);
const context={globalStorageUri:{fsPath:storage}};
const model={getAnnotations:()=>[],getAnnotationById:()=>undefined};
let passed=0;
async function test(title, fn){await fn(); passed++;console.log('PASS',title);}
(async()=>{
  try {
    await test('core dedup and exclusions',async()=>{
      const a={id:'one',fileUri:uri.toString(),recordedAt:new Date().toISOString(),hash:hashBuffer('a'),byteSize:1,reason:'saved',annotationIds:[]};
      const b=appendCheckpoint({version:1,checkpoints:[]},a,3);
      assert.equal(b.added,true);
      assert.equal(appendCheckpoint(b.index,a,3).added,false);
      assert.equal(isEligibleRelativeFile('.env.local'),false);
      assert.equal(isEligibleRelativeFile('src/main.ts'),true);
      assert.equal(safeHistoryIndex({version:4}).checkpoints.length,0);
    });
    const store=new LocalHistoryService(context,model);
    const doc={uri,isClosed:false,isDirty:false,getText:()=>fs.readFileSync(f1,'utf8')};
    await test('baseline checkpoint stores compressed source',async()=>{
      assert.equal(await store.checkpointDocument(doc,'opened'),true);
      const cps=await store.listCheckpoints(uri.toString());
      assert.equal(cps.length,1);
      assert.equal((await store.readCheckpoint(uri.toString(),cps[0].id)).text,'const value = 1;\n');
    });
    await test('unchanged save is deduplicated',async()=>{
      assert.equal(await store.checkpointDocument(doc,'saved'),false);
      assert.equal((await store.listCheckpoints(uri.toString())).length,1);
    });
    await test('external modifications and explicit bookmarks preserve earlier contents',async()=>{
      fs.writeFileSync(f1,'const value = 2;\n');
      assert.equal(await store.checkpointDisk(uri),true);
      assert.equal(await store.checkpointDocument(doc,'manual','Before refactor'),true);
      const cps=await store.listCheckpoints(uri.toString());
      assert.equal(cps.length,3);
      assert.equal((await store.readCheckpoint(uri.toString(),cps[2].id)).text,'const value = 1;\n');
      assert.equal(cps[0].label,'Before refactor');
    });
    await test('automatic restore refuses to overwrite tracked AI annotations',async()=>{
      model.getAnnotations=()=>[{id:'annotation-1'}];
      const cps=await store.listCheckpoints(uri.toString());
      await store.restore(uri.toString(),cps[2].id);
      assert.match(warning,/blocked to protect annotation history/);
      assert.equal(fs.readFileSync(f1,'utf8'),'const value = 2;\n');
    });
    await test('history survives service restart',async()=>{
      store.dispose();
      model.getAnnotations=()=>[];
      const again=new LocalHistoryService(context,model);
      const files=await again.listFiles();
      assert.equal(files.length,1);
      assert.equal(files[0].count,3);
      assert.equal((await again.listCheckpoints(uri.toString())).length,3);
      const movedPath=path.join(project,'renamed.ts');
      fs.renameSync(f1,movedPath);
      const newUri=new FakeUri(movedPath);
      await again.handleRenames([{oldUri:uri,newUri}]);
      assert.equal((await again.listFiles())[0].fileUri,newUri.toString());
      const moved=await again.listCheckpoints(newUri.toString());
      assert.equal(moved.length,4);
      assert.equal(moved[0].reason,'renamed');
      assert.equal((await again.readCheckpoint(newUri.toString(),moved[3].id)).text,'const value = 1;\n');
      await again.deleteFileHistory(newUri.toString());
      assert.equal((await again.listFiles()).length,0);
      again.dispose();
    });
    console.log(`\n${passed} local history tests passed (including rename migration and privacy deletion).`);
  }finally{Module._load=original;await fsp.rm(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});

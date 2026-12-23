'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
class Element{
 constructor(tag='div'){this.tag=tag;this.children=[];this.className='';this.listeners={};this.disabled=false;this.checked=false;this.textContent='';this.innerHTML='';this.style={};this.classList={add(){},toggle(){}};}
 append(...els){this.children.push(...els);return undefined;}
 appendChild(el){this.children.push(el);return el;}
 replaceChildren(...els){this.children=[...els];}
 addEventListener(name,fn){this.listeners[name]=fn;}
 setAttribute(){}
 dispatch(event){this.listeners[event]?.({preventDefault(){}});}
 get id(){return this._id;}set id(v){this._id=v;}
}
const els=new Map(),messages=[],callbacks={};
const doc={documentElement:{dataset:{}},getElementById:id=>{if(!els.has(id))els.set(id,new Element());return els.get(id);},
 createElement:name=>new Element(name),querySelectorAll:()=>[],addEventListener:()=>{}};
const fake={window:{addEventListener:(ev,fn)=>callbacks[ev]=fn},document:doc,acquireVsCodeApi:()=>({postMessage:v=>messages.push(v)}),console,Set,Intl};
vm.runInNewContext(fs.readFileSync('media/webview.js','utf8'),fake,{filename:'webview.js'});
assert.equal(messages[0].type,'ready');
const snapshot={type:'update',view:'settings',fileLabel:'math_utils.py',records:[],settings:{lightMode:false,autoHideMarkers:false,autoAnnotationDetection:true,showAIPopup:false,localHistoryEnabled:true,captureIdleEdits:true}};
callbacks.message({data:snapshot});
const collect=(e,acc=[])=>{acc.push(e);for(const child of e.children)collect(child,acc);return acc;};
const nodes=()=>collect(els.get('content'));
const find=id=>nodes().find(e=>e.id===id);
const labels=nodes().map(e=>e.textContent).filter(Boolean).join(' | ');
assert(labels.includes('Color theme'));assert(!labels.includes('Light mode'));assert(labels.includes('Auto-hide markers'));assert(labels.includes('Save local history'));
assert(!labels.includes('SourceDoc'));
assert.equal(find('lightMode'),undefined);
find('showAIPopup').checked=true;find('showAIPopup').dispatch('change');assert.equal(messages.at(-1).key,'showAIPopup');
find('localHistoryEnabled').checked=false;find('localHistoryEnabled').dispatch('change');assert.equal(messages.at(-1).key,'localHistoryEnabled');
nodes().find(e=>e.tag==='button'&&e.textContent==='Choose color theme…').dispatch('click');assert.equal(messages.at(-1).type,'chooseVSCodeTheme');
callbacks.message({data:{...snapshot,settings:{...snapshot.settings,lightMode:true,autoAnnotationDetection:false,localHistoryEnabled:false}}});
assert.equal(find('lightMode'),undefined);assert.equal(find('showAIPopup').disabled,true);assert.equal(find('captureIdleEdits').disabled,true);
const css=fs.readFileSync('media/webview.css','utf8');assert(css.includes('var(--vscode-sideBar-background'));assert(!css.includes("[data-sd-theme='light']"));
const studio=fs.readFileSync('media/studio/studio.css','utf8');assert(studio.includes('--vscode-editor-background'));
const publish=fs.readFileSync('media/publish/publish.css','utf8');assert(publish.includes('--vscode-editor-background'));
const project=[{uri:'file:///workspace/plain.py',label:'plain.py',count:0},{uri:'file:///workspace/src/tracked.py',label:'src/tracked.py',count:2}];
const annotated=[project[1]];
const projectSnapshot={...snapshot,view:'annotations',files:annotated,projectFiles:project,records:[]};
callbacks.message({data:projectSnapshot});
assert(nodes().some(e=>e.textContent==='plain.py'));
const folder=nodes().find(e=>e.textContent==='▸ src');assert(folder);nodes().find(e=>e.className==='folder-item').dispatch('click');
callbacks.message({data:projectSnapshot});assert(nodes().some(e=>e.textContent==='tracked.py'));
nodes().find(e=>e.textContent==='Annotated only').dispatch('click');callbacks.message({data:projectSnapshot});assert(!nodes().some(e=>e.textContent==='plain.py'));
nodes().find(e=>e.textContent==='Refresh').dispatch('click');assert.equal(messages.at(-1).type,'refreshProjectFiles');
const {mergeProjectFiles}=require('../out/ui/projectFiles/projectFiles');assert.equal(mergeProjectFiles(project.map(({uri,label})=>({uri,label})),annotated).length,2);
console.log('PASS project explorer inventory, ordinary files, folder expansion, annotation filter, manual refresh.');
console.log('PASS: Settings labels, switches, theme picker, popup and history preferences; Studio/Publish theme bindings preserved.');

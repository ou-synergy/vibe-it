'use strict';
// Lightweight DOM harness for Publish & Review: verifies visible copy,
// availability guidance, and all original Git/GitHub action bindings.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
class Element {
 constructor(tag){this.tag=tag;this.children=[];this.attrs={};this.listeners={};this.textContent='';this.value='';this.checked=false;this.disabled=false;this.lastChild=null;}
 appendChild(child){this.children.push(child);this.lastChild=child;return child;}
 replaceChildren(...nodes){this.children=[...nodes];this.lastChild=this.children[this.children.length-1]||null;}
 setAttribute(k,v){this.attrs[k]=v;}
 addEventListener(k,fn){this.listeners[k]=fn;}
 dispatch(k){this.listeners[k]?.({preventDefault(){},stopPropagation(){}});}
 querySelector(){return null;}
}
const app=new Element('div'),handlers={},messages=[];
const doc={getElementById:()=>app,createElement:tag=>new Element(tag),querySelector:()=>null};
const context={document:doc,window:{addEventListener:(k,fn)=>handlers[k]=fn,confirm:()=>true},acquireVsCodeApi:()=>({postMessage:x=>messages.push(x)}),console};
vm.runInNewContext(fs.readFileSync('media/publish/publish.js','utf8'),context,{filename:'publish.js'});
assert.equal(messages[0].type,'ready');
const collect=(root,out=[])=>{out.push(root);for(const child of root.children)collect(child,out);return out;};
const getButton=label=>collect(app).find(x=>x.tag==='button'&&x.textContent===label);
const choose=label=>{const b=getButton(label);assert(b,`Missing ${label}`);assert(!b.disabled,`${label} unexpectedly disabled`);b.dispatch('click');return b;};
const hasText=value=>collect(app).some(x=>x.textContent===value);
const sample={type:'snapshot',drafts:[{id:'example-123',title:'Fix queue',updatedAt:new Date().toISOString(),selectedCount:1}],
 draft:{id:'example-123',title:'Fix queue',purpose:'Fix queue',constraints:'',annotationIds:['a']},
 annotations:[{id:'a',file:'src/PriorityQueue.java',tool:'Claude',model:'',provenance:'unknown',verificationStatus:'Untested',promptCount:1}],
 findings:[],changedSinceDraft:[],missing:[],currentTaskPasses:0,unverified:1,
 git:{available:true,root:'/tmp/example',head:'a'.repeat(40),branch:'main',changedFiles:[]}};
handlers.message({data:sample});
assert(!hasText('Select the work, inspect evidence, then choose what to share.'),'Obsolete subtitle must be removed');
choose('3 · Share');
assert(hasText('Share through Git or GitHub'),'Git sharing is not grouped');
assert(hasText('Share selected annotations'));
choose('Preview commit & push all…');assert.equal(messages.at(-1).type,'publishAll');
assert(!hasText('Connect to Git (optional)'),'Old standalone Git section must not remain');
assert(hasText('1 · Save a Review Capsule'));
assert(hasText('2 · Share detailed history with teammates (optional)'));
assert(hasText('3 · Post a summary on a GitHub pull request (optional)'));
assert(collect(app).some(x=>x.tag==='details'&&x.className==='gitAdvanced'),'Local HEAD-reference helper must remain in optional Git tools');
for(const name of ['Check against HEAD','Preview exact data','Save capsule locally','Push capsules to remote…','Fetch shared capsules…','View capsules at HEAD','Copy capsule PR summary','Merge fetched notes…','Publish to GitHub PR…','Link current HEAD reference','Open VS Code Source Control'])
 assert(getButton(name),`Original action missing: ${name}`);
choose('Open VS Code Source Control');assert.equal(messages.at(-1).type,'openGit');
choose('Link current HEAD reference');assert.equal(messages.at(-1).type,'linkCommit');
choose('Check against HEAD');assert.equal(messages.at(-1).type,'checkCapsule');
choose('Preview exact data');assert.equal(messages.at(-1).type,'previewCapsule');assert.equal(messages.at(-1).prompts,false);assert.equal(messages.at(-1).revisionCode,false);
const options=collect(app).filter(x=>x.tag==='label'&&x.className==='gitOption');assert.equal(options.length,2);
for(const option of options){const checkbox=option.children[0];checkbox.checked=true;checkbox.dispatch('change');}
choose('Preview exact data');assert.equal(messages.at(-1).prompts,true);assert.equal(messages.at(-1).revisionCode,true);
for(const option of options){const checkbox=option.children[0];checkbox.checked=false;checkbox.dispatch('change');}
choose('Save capsule locally');assert.equal(messages.at(-1).type,'saveCapsule');assert.equal(messages.at(-1).prompts,false);
choose('Fetch shared capsules…');assert.equal(messages.at(-1).type,'fetchCapsules');
choose('Push capsules to remote…');assert.equal(messages.at(-1).type,'pushCapsules');
choose('Merge fetched notes…');assert.equal(messages.at(-1).type,'mergeCapsules');
choose('View capsules at HEAD');assert.equal(messages.at(-1).type,'openCapsules');
choose('Copy capsule PR summary');assert.equal(messages.at(-1).type,'copyCapsulePR');
choose('Publish to GitHub PR…');assert.equal(messages.at(-1).type,'publishGitHubPR');

// Without Git, export remains available, the Git status explains why,
// and Vibe-It still provides the original Source Control shortcut.
handlers.message({data:{...sample,git:{available:false,changedFiles:[],error:'No Git repository detected.'}}});
choose('3 · Share');
assert(hasText('No Git repository detected.'));
assert(!getButton('Push capsules to remote…'));
choose('Open VS Code Source Control');assert.equal(messages.at(-1).type,'openGit');
choose('Export Markdown…');assert.equal(messages.at(-1).type,'export');

// An unsaved package cannot publish, and the reason should be visible.
handlers.message({data:{...sample,draft:null}});
choose('3 · Share');
assert(getButton('Save capsule locally').disabled);
assert(hasText('Create and save a Review Package in Prepare first.'));
choose('Preview commit & push all…');assert.equal(messages.at(-1).type,'publishAll');
handlers.message({data:{...sample,draft:null,annotations:[]}});choose('3 · Share');assert(getButton('Preview commit & push all…').disabled);
handlers.message({data:sample});choose('1 · Prepare');choose('Select all annotations');choose('Save locally');assert.deepEqual(Array.from(messages.at(-1).annotationIds),['a']);
console.log('PASS: Git sharing is consolidated; old actions, privacy toggles, disabled-state help, and non-Git exports still work.');

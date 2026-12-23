'use strict';
const assert = require('node:assert/strict');
const {matchesClaudeRecordedChange:match} = require('../out/claudeChangeMatcher');
const {changedLineRuns} = require('../out/multiRangeDiff');
const {planObservedDiskCapture:planDisk} = require('../out/diskCaptureDecision');
let passed=0;
function check(name,fn){try {fn(); console.log('PASS '+name);passed++;}catch(e){console.error('FAIL '+name);throw e;}}
const first=Array.from({length:40},(_,i)=>`function f${i}() { return ${i}; }`).join('\n')+'\n';
const appended='\nfunction second() { return 42; }\nfunction third() { return 50; }\n';
const second=first+appended;
const path='/workspace/test.ts';
check('new file: Claude Write 40 lines',()=>{
 assert(match('',first,'Write',{file_path:path,content:first}));
 assert.deepEqual(changedLineRuns('',first),[{startLine:0,endLine:39}]);
});
check('same file: follow-up Claude Edit appends unrelated new functions',()=>{
 assert(match(first,second,'Edit',{file_path:path,old_string:'function f39() { return 39; }\n',new_string:'function f39() { return 39; }\n'+appended}));
 assert.deepEqual(changedLineRuns(first,second),[{startLine:41,endLine:42}]);
});
check('second operation not accidentally matched to first',()=>{
 assert(!match(first,second,'Write',{content:first}));
});
check('insertion in middle of existing file',()=>{
 const old='function a(){}\nfunction c(){}\n';
 const updated='function a(){}\nfunction b(){}\nfunction c(){}\n';
 assert(match(old,updated,'Edit',{old_string:'function c(){}',new_string:'function b(){}\nfunction c(){}'}));
 assert.deepEqual(changedLineRuns(old,updated),[{startLine:1,endLine:1}]);
});
check('replace an existing AI function',()=>{
 assert(match('const a=1;','const a=2;','Edit',{old_string:'a=1',new_string:'a=2'}));
});
check('one-line new AI code',()=>{
 const old='const a=1;\n';const next=old+'x();\n';
 assert(match(old,next,'Edit',{old_string:'const a=1;\n',new_string:'const a=1;\nx();\n'}));
 assert.deepEqual(changedLineRuns(old,next),[{startLine:1,endLine:1}]);
});
check('multi-edit separated insertions',()=>{
 const old='a\nb\nc';const next='aa\nb\ncc';
 assert(match(old,next,'MultiEdit',{edits:[{old_string:'a',new_string:'aa'},{old_string:'c',new_string:'cc'}]}));
 assert.deepEqual(changedLineRuns(old,next),[{startLine:0,endLine:0},{startLine:2,endLine:2}]);
});
check('replace_all multiple identical occurrences',()=>{
 assert(match('foo foo','bar bar','Edit',{old_string:'foo',new_string:'bar',replace_all:true}));
 assert(!match('foo foo','bar bar','Edit',{old_string:'foo',new_string:'bar'}));
});
check('CRLF normalization',()=>{
 assert(match('a\r\nb\r\n','a\r\nb\r\nc\r\n','Edit',{old_string:'b\nc',new_string:'z'})===false);
 assert(match('a\r\nb\r\n','a\r\nb\r\nc\r\n','Edit',{old_string:'b\n',new_string:'b\nc\n'}));
});
check('unrelated human edit does not pass attribution proof',()=>{
 assert(!match('const x=1;','const x=3;','Edit',{old_string:'x=1',new_string:'x=2'}));
});
check('pure deletion produces no annotation range',()=>{
 assert.deepEqual(changedLineRuns('a\nb\nc','a\nc'),[]);
});
check('ambiguous missing fields fail closed',()=>{
 assert(!match('a','b','Edit',{new_string:'b'}));
 assert(!match('a','b','unknown',{content:'b'}));
});
check('same prompt repeated twice still yields two distinct changed ranges',()=>{
 const old='a\n';const mid='a\nb\n';const latest='a\nb\nc\n';
 assert(match(old,mid,'Edit',{old_string:'a\n',new_string:'a\nb\n'}));
 assert(match(mid,latest,'Edit',{old_string:'b\n',new_string:'b\nc\n'}));
 assert.deepEqual(changedLineRuns(mid,latest),[{startLine:2,endLine:2}]);
});
check('filesystem: new empty file then first Write',()=>{
 assert.equal(planDisk('', '', true), undefined);
 assert.deepEqual(planDisk('', first, false), {before:'',after:first});
});
check('filesystem: second Claude operation on an already annotated file',()=>{
 assert.deepEqual(planDisk(first,second,false), {before:first,after:second});
});
check('filesystem: duplicate save does not trigger another capture',()=>{
 assert.equal(planDisk(second,second,false),undefined);
});
check('filesystem: unknown pre-existing file does not create false AI attribution',()=>{
 assert.equal(planDisk(undefined,first,false),undefined);
});
check('filesystem: newly created populated file can be compared against empty state',()=>{
 assert.deepEqual(planDisk(undefined,first,true),{before:'',after:first});
});
check('filesystem: subsequent edit after extension restart with seeded baseline',()=>{
 assert.deepEqual(planDisk(first,second,false),{before:first,after:second});
});
console.log(`\n${passed} capture regression scenarios passed.`);

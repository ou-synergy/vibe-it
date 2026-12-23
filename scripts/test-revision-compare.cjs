'use strict';
const assert = require('node:assert/strict');
const {
  annotationComparisonChoices, resolveComparison, localHistoryComparisonChoices
} = require('../out/ui/studio/comparisonCore.js');

const revisions = [
  {version:3,fullText:'third\n'},
  {version:1,fullText:'first\n'},
  {version:2,fullText:'second\n'},
];
const options=annotationComparisonChoices('original\n', revisions, 'latest\n');
assert.deepEqual(options.map(x=>x.id),['original','revision:1','revision:2','revision:3','current']);
assert.deepEqual(options.map(x=>x.label),['Original capture','Revision 1','Revision 2','Revision 3','Current tracked code']);
assert.match(annotationComparisonChoices('a',[{version:2,fullText:'b',origin:'editor-unknown',recordedAt:new Date('2026-11-18T10:00:00Z')}],'c')[1].label,/Source unknown/);
assert.match(annotationComparisonChoices('a',[{version:2,fullText:'b',source:{tool:'Claude'}}],'c')[1].label,/Claude/);
let choice=resolveComparison(options,'revision:2','revision:3');
assert.equal(choice.from.content,'second\n');
assert.equal(choice.to.content,'third\n');
choice=resolveComparison(options,'revision:3','revision:1');
assert.equal(choice.from.content,'third\n');
assert.equal(choice.to.content,'first\n');
choice=resolveComparison(options,'original','current');
assert.equal(choice.from.content,'original\n');
assert.equal(choice.to.content,'latest\n');
assert.equal(resolveComparison(options,'revision:40','current'),undefined);
assert.equal(resolveComparison(options,'revision:2','revision:2'),undefined);
assert.equal(resolveComparison(options,'revision:0','current'),undefined);
assert.equal(resolveComparison(options,'__proto__','current'),undefined);
assert.equal(resolveComparison(options,null,'current'),undefined);
assert.equal(resolveComparison(options,'original',{}),undefined);
assert.deepEqual(annotationComparisonChoices('',[],''),[
  {id:'original',label:'Original capture',content:''},
  {id:'current',label:'Current tracked code',content:''},
]);
assert.equal(resolveComparison(annotationComparisonChoices('',[],''),'original','current').from.content,'', 'empty source is a valid snapshot');
const gapped=annotationComparisonChoices('initial', [{version:1,fullText:'one'},{version:8,fullText:'eight'},{version:8,fullText:'duplicate'},{version:-1,fullText:'invalid'},{version:1.2,fullText:'fraction'}], 'latest');
assert.deepEqual(gapped.map(x=>x.id),['original','revision:1','revision:8','current']);
assert.equal(resolveComparison(gapped,'revision:8','current').from.content,'eight');
const local=localHistoryComparisonChoices([{id:'newest',recordedAt:'2026-11-18T12:00:00Z',label:'Before refactor'},{id:'older',recordedAt:'2026-11-18T11:00:00Z'}]);
assert.deepEqual(local.map(x=>x.id),['checkpoint:newest','checkpoint:older','current']);
assert.equal(resolveComparison(local,'checkpoint:older','checkpoint:newest').from.id,'checkpoint:older');
assert.equal(resolveComparison(local,'checkpoint:deleted','current'),undefined);
assert.equal(resolveComparison(local,'current','current'),undefined);
assert.deepEqual(localHistoryComparisonChoices([]),[{id:'current',label:'Current file'}]);
console.log('PASS revision comparison: original, any pair, reverse direction, current, missing and duplicate revisions, empty snapshots, stale/malicious selections, and local checkpoint choices.');

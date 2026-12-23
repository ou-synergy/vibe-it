'use strict';
const assert = require('node:assert/strict');
const {relocateAfterRewrite: relocate} = require('../out/rangeReconciliation');
let passed=0;
function test(label,fn){fn();passed++;console.log('PASS '+label);}
const original = [
  '// section alpha',
  'function alpha() {',
  '  const alphaValue = 10; // alpha comment',
  '  return alphaValue * 2;',
  '}',
  '',
  '// section beta',
  'function beta() {',
  '  const betaValue = 20; // beta comment',
  '  return betaValue * 3;',
  '}',
  '',
  '// section gamma',
  'function gamma() {',
  '  const gammaValue = 30; // gamma comment',
  '  return gammaValue * 4;',
  '}',
].join('\n');
const ranges=[{startLine:1,endLine:4},{startLine:7,endLine:10},{startLine:13,endLine:16}];
const removedComments = original.split('\n').filter(line => !line.trimStart().startsWith('//')).map(line=>line.replace(/; \/\/.*$/,';')).join('\n');
test('three distinct annotations remain separate after whole-file remove-comments rewrite',()=>{
  const result=ranges.map(r=>relocate(original,removedComments,[r]));
  assert(result.every(r=>r.status==='tracked'));
  assert.deepEqual(result.map(r=>r.ranges[0]),[{startLine:0,endLine:3},{startLine:5,endLine:8},{startLine:10,endLine:13}]);
  assert.equal(new Set(result.map(r=>JSON.stringify(r.ranges))).size,3);
});
test('insert unrelated lines at beginning without expanding annotations',()=>{
  const later='const prefaceValue = 123;\n'+original;
  assert.deepEqual(relocate(original,later,[ranges[1]]).ranges,[{startLine:8,endLine:11}]);
});
test('complete function removal fails closed, never maps whole file',()=>{
  const next=original.split('\n').filter(line=>!line.includes('beta')&&!line.includes('betaValue')).join('\n');
  const r=relocate(original,next,[ranges[1]]);
  assert.equal(r.status,'needs-relink'); assert.deepEqual(r.ranges,[]);
});
test('changed body with surviving signature anchors still stays localized',()=>{
  const next=original.replace('  return gammaValue * 4;','  return gammaValue * 5;');
  const r=relocate(original,next,[ranges[2]]);
  assert.equal(r.status,'tracked'); assert(r.ranges[0].startLine>=13);
});
test('no surviving identifiers does not assign new content',()=>{
  const r=relocate(original,'function unrelated(){\n  return replacementOnly();\n}',[ranges[0]]);
  assert.equal(r.status,'needs-relink');
});
test('small single-line annotation can be found exactly',()=>{
  const r=relocate('let firstNumber = 1;\nlet secondNumber = 2;', 'let firstNumber = 1;\n// inserted\nlet secondNumber = 2;',[{startLine:1,endLine:1}]);
  assert.deepEqual(r.ranges,[{startLine:2,endLine:2}]);
});
test('pure comment annotations cannot be attributed after removal',()=>{
  assert.equal(relocate('// only a comment\nlet realFunction = 1;','let realFunction = 1;',[{startLine:0,endLine:0}]).status,'needs-relink');
});
console.log(`\n${passed} range reconciliation regression scenarios passed.`);

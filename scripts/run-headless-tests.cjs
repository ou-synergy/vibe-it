'use strict';
/** CI-friendly source regressions. This is not a replacement for tsc, lint or VS Code's extension-host tests. */
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function run(filename){
  return spawnSync(process.execPath,[filename],{cwd:root,stdio:'inherit',env:process.env,timeout:120000}).status===0;
}
if(!run(path.join('scripts','transpile-headless.cjs')))process.exit(1);
const tests=fs.readdirSync(path.join(root,'scripts')).filter(f=>/^test-.*\.cjs$/.test(f)).sort();
let failed=0;
for(const test of tests){
  process.stdout.write(`\n=== ${test} ===\n`);
  if(!run(path.join('scripts',test)))failed++;
}
console.log(`\nHeadless suites: ${tests.length-failed}/${tests.length} passed.`);
if(failed)process.exitCode=1;

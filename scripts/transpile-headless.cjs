'use strict';
// Development-only fallback for running headless Node integration suites when
// webpack/VS Code SDK packages cannot be installed in a restricted environment.
let ts;try{ts=require('typescript');}catch{throw new Error('Install dependencies with npm ci before running this optional helper.');}
const fs=require('node:fs'),path=require('node:path');
function walk(dir){for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
 const file=path.join(dir,ent.name);
 if(ent.isDirectory())walk(file);else if(ent.name.endsWith('.ts')&&!ent.name.endsWith('.d.ts')){
  const relative=path.relative('src',file);const out=path.join('out',relative).replace(/\.ts$/,'.js');
  const input=fs.readFileSync(file,'utf8');
  const result=ts.transpileModule(input,{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:false}});
  const errors=(result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error);
  if(errors.length)throw new Error(file+' syntax errors: '+errors.map(e=>ts.flattenDiagnosticMessageText(e.messageText,' ')).join('; '));
  fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,result.outputText);
 }
}}
walk('src');console.log('Transpiled all TypeScript source files for headless testing.');

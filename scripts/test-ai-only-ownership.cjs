'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {ownershipLines}=require('../out/agents/lineOwnership');
const {creditSummary,ContributionJournal}=require('../out/provenance/ContributionJournal');
const {editorDelta,projectSpans,visibleSpans}=require('../out/agents/fineProvenance');
const span=(start,end,source='Claude · response unknown')=>({span:{start,end},source});
const kinds=(text,claims,conflicts=[],recent=[])=>ownershipLines(text,claims,conflicts,recent).map(x=>[x.line,x.kind]);
async function main(){
 assert.deepEqual(kinds('human text',[],[],[{start:0,end:10}]),[],'untracked editing must not display ownership');
 assert.deepEqual(kinds('x = 1',[span(0,5)]),[[0,'ai-only']]);
 assert.deepEqual(kinds('x = 1 # note',[span(6,12)]),[[0,'possible-mix']]);
 assert.deepEqual(kinds('x + y',[span(0,3),span(4,5,'Codex')]),[[0,'multi-ai']]);
 assert.deepEqual(kinds('x + y',[span(0,1),span(4,5,'Codex')]),[[0,'possible-mix']]);
 assert.deepEqual(kinds('x + y',[span(0,3),span(4,5)]),[[0,'ai-only']]);
 assert.deepEqual(kinds('x = 1',[span(0,1)],[{start:2,end:3}]),[[0,'conflict']]);
 assert.deepEqual(kinds(' \t\n\t',[span(0,4)]),[]);
 const text='\t# AI\r\n\treturn x\r\n';
 assert.deepEqual(kinds(text,[span(1,5)]),[[0,'ai-only']]);
 const emoji='x = "😀"';assert.deepEqual(kinds(emoji,[span(0,emoji.length)]),[[0,'ai-only']]);
 const before='return 1',after='return 1 + x',delta=editorDelta(before,after,[{rangeOffset:before.length,rangeLength:0,text:' + x'}]);
 assert.deepEqual(kinds(after,projectSpans([{start:0,end:before.length}],delta).map(s=>span(s.start,s.end))),[[0,'possible-mix']]);
 const removed=editorDelta(after,'x',[{rangeOffset:0,rangeLength:after.length-1,text:''}]);
 assert.deepEqual(kinds('x',projectSpans([{start:0,end:before.length}],removed).map(s=>span(s.start,s.end))),[]);
 // Legacy journal entries are preserved and never input to live credit totals.
 const state=new Map(),journal=new ContributionJournal({get(k,d){return state.get(k)??d;},async update(k,v){state.set(k,structuredClone(v));}}),file='file:///math.py';
 await journal.confirmHuman(file,'abc',[{start:0,end:3}],[]);
 await journal.recordAI(file,'ab','abc',1,{tool:'Claude',operationId:'comment'});
 assert.equal(journal.records(file).length,2);assert.equal(journal.records(file)[0].actor,'human-confirmed');
 assert.deepEqual(creditSummary('abc',[{start:2,end:3}],[]),{total:3,verifiedAI:1,confirmedHuman:0,conflict:0,unknown:2});
 // Verify live activation paths, not only the pure classifier. The old journal
 // implementation is retained for backwards-readable data, not called by host.
 const extension=fs.readFileSync('src/extension.ts','utf8'),manifest=JSON.parse(fs.readFileSync('package.json','utf8'));
 assert(!/contributionJournal\.(?:confirmHuman|getHuman|observe|rename|forgetLive)\(/.test(extension));
 assert(extension.includes('new SourceMarkers(model,recentEdits)'));
 assert(extension.includes('creditSummary(text,ai,[])'));
 assert(!manifest.contributes.commands.some(c=>/confirm(?:Recent)?Human/.test(c.command)));
 assert(!Object.values(manifest.contributes.menus).flat().some(c=>/confirm(?:Recent)?Human/.test(c.command)));
 assert(!manifest.activationEvents.some(c=>/confirm(?:Recent)?Human/.test(c)));
 assert(!fs.readFileSync('src/ui/workflowCommands.ts','utf8').includes('sourcedoc.confirmHumanSelection'));
 console.log('PASS evidence-only classification, no labels for unknown text, possible mix, full single/multi-AI, conflicts, whitespace/UTF16, deletion, inert legacy history and host wiring.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

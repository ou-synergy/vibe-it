'use strict';
const assert=require('node:assert/strict');
const {planCaptureSpans}=require('../out/agents/captureSpanPlan');
const {matchAgentEvents}=require('../out/agents/eventCore');
const {exactInsertionSequenceSpans}=require('../out/agents/fineProvenance');
const path=require('node:path');const os=require('node:os');
async function main(){
 const root=path.resolve(os.tmpdir(),'vibe-grouped-insertion'),file=path.join(root,'math.py'),at=Date.now();
 const a='x\nx y\n',b='x \nx y\n',c='x y\nx y\n';
 const observations=[{before:a,after:b,at,edits:[{rangeOffset:1,rangeLength:0,text:' '}]},{before:b,after:c,at:at+1,edits:[{rangeOffset:2,rangeLength:0,text:'y'}]}];
 const event={schema:1,id:'group',provider:'claude',kind:'tool',session:'s',turn:'t',cwd:root,at,tool:'Edit',succeeded:true,input:{file_path:file,old_string:'x\n',new_string:'x y\n'},model:'claude-test',modelKind:'response'};
 const match=async o=>matchAgentEvents(o.before,o.after,file,root,[event],new Set(),o.at,at+1);
 const groups=await planCaptureSpans(observations,c,match);
 assert.equal(groups.length,1);assert.equal(groups[0].startIndex,0);assert.equal(groups[0].endIndex,1);
 assert.deepEqual(groups[0].spans,[{start:2,end:3}], 'matched grouped insertion must attribute the actual first line');
 assert.deepEqual(groups[0].ranges,[{startLine:0,endLine:0}]);
 assert.deepEqual(await planCaptureSpans(observations,c,async()=>undefined),[]);
 assert.deepEqual(await planCaptureSpans(observations,c,match,o=>o.before===a&&o.after===b),[]);
 assert.equal(exactInsertionSequenceSpans([{...observations[0],edits:undefined},observations[1]]),undefined);
 assert.equal(exactInsertionSequenceSpans([{...observations[0],projectionOnly:true},observations[1]]),undefined);
 assert.equal(exactInsertionSequenceSpans([{...observations[0],edits:[{rangeOffset:2,rangeLength:0,text:' '}]},observations[1]]),undefined);
 assert.equal(exactInsertionSequenceSpans([{...observations[0],edits:[{rangeOffset:0,rangeLength:1,text:'x '}]},observations[1]]),undefined);
 assert.equal(exactInsertionSequenceSpans([observations[1],observations[0]]),undefined);
 // Repeated insertions shift prior added spans; check final exact coordinates.
 assert.deepEqual(exactInsertionSequenceSpans([{before:'z',after:'az',edits:[{rangeOffset:0,rangeLength:0,text:'a'}]},{before:'az',after:'baz',edits:[{rangeOffset:0,rangeLength:0,text:'b'}]}]),[{start:0,end:2}]);
 // Later unmatched insertion remains unclaimed, even on the same line.
 const final='x y + fee\nx y\n';const third={before:c,after:final,at:at+2,edits:[{rangeOffset:3,rangeLength:0,text:' + fee'}]};
 const projected=await planCaptureSpans([...observations,third],final,match);assert.deepEqual(projected[0].spans,[{start:2,end:3}]);
 console.log('PASS actual event replay with grouped repeated-line insertion, exact offsets, unmatched additions, and conservative fallback boundaries.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

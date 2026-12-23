import * as assert from 'node:assert/strict';
import { appendCheckpoint, FileCheckpoint, hashBuffer, isEligibleRelativeFile, safeHistoryIndex, relocateUri } from '../localHistory/historyCore';

const testEntry = (id: string, fileUri: string, contents: string): FileCheckpoint => ({
  id, fileUri, recordedAt: `2026-11-15T12:${id.padStart(2,'0')}:00.000Z`, hash: hashBuffer(contents),
  byteSize: Buffer.byteLength(contents), reason: 'saved', annotationIds: []
});

suite('Vibe-It local history core', () => {
  test('sha256 is stable and differentiates distinct content', () => {
    assert.equal(hashBuffer('abc'), hashBuffer(Buffer.from('abc')));
    assert.notEqual(hashBuffer('abc'), hashBuffer('abd'));
  });
  test('automatic checkpoints deduplicate unchanged contents, manual bookmarks do not', () => {
    let index = { version: 1 as const, checkpoints: [] as FileCheckpoint[] };
    index = appendCheckpoint(index, testEntry('1','file:///a.ts','A'), 4).index;
    const same = appendCheckpoint(index, testEntry('2','file:///a.ts','A'),4);
    assert.equal(same.added, false);
    assert.equal(same.index.checkpoints.length,1);
    const manual = appendCheckpoint(index,{...testEntry('3','file:///a.ts','A'),reason:'manual',label:'Before refactor'},4);
    assert.equal(manual.added,true);
    assert.equal(manual.index.checkpoints.length,2);
  });
  test('per-file retention drops oldest versions without dropping other files', () => {
    let index = {version:1 as const,checkpoints:[] as FileCheckpoint[]};
    for(let i=0;i<9;i++) {index=appendCheckpoint(index,testEntry(String(i),'file:///one.ts',String(i)),3).index;}
    index=appendCheckpoint(index,testEntry('9','file:///two.ts','other'),3).index;
    assert.deepEqual(index.checkpoints.filter(x=>x.fileUri==='file:///one.ts').map(x=>x.id),['6','7','8']);
    assert.equal(index.checkpoints.filter(x=>x.fileUri==='file:///two.ts').length,1);
  });
  test('source allowlist excludes private, binary, dependency and generated files', () => {
    for(const filename of ['src/main.ts','src/x.cpp','README.md','lib/app.py','web/index.html']) {assert.equal(isEligibleRelativeFile(filename),true,filename);}
    for(const filename of ['node_modules/lodash/index.js','.git/config','dist/bundle.js','out/app.js','.env.local','src/private.key','secrets.json','src/image.png','data.sqlite','src/app.min.js']) {assert.equal(isEligibleRelativeFile(filename),false,filename);}
  });
  test('malformed history indices are rejected rather than trusted', () => {
    assert.deepEqual(safeHistoryIndex({version:2,checkpoints:[]}).checkpoints,[]);
    assert.deepEqual(safeHistoryIndex({version:1,checkpoints:[{hash:'../index.json',id:'x',fileUri:'file:///a.ts',byteSize:1,recordedAt:'x',annotationIds:[]}]}).checkpoints,[]);
  });
  test('file and directory moves preserve exact paths, not similar prefixes', () => {
    assert.equal(relocateUri('file:///repo/old/a.ts','file:///repo/old','file:///repo/new'),'file:///repo/new/a.ts');
    assert.equal(relocateUri('file:///repo/old.ts','file:///repo/old','file:///repo/new'),undefined);
    assert.equal(relocateUri('file:///repo/old','file:///repo/old','file:///repo/new'),'file:///repo/new');
  });
  test('project group identifiers survive validated import', () => {
    const entry={...testEntry('1','file:///a.ts','a'),groupId:'project-set-1'};
    const index=safeHistoryIndex({version:1,checkpoints:[entry]});
    assert.equal(index.checkpoints[0]?.groupId,'project-set-1');
  });
});

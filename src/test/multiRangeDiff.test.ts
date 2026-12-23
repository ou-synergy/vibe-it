import * as assert from 'assert';
import { changedLineRuns } from '../multiRangeDiff';

suite('Precise AI multi-range diff', () => {
	test('separates insertions before and after unchanged code', () => {
		const oldText = ['def bubble():', '  pass', '', 'def selection():', '  pass'].join('\n');
		const newText = ['def bubble():', '  pass', '', 'def insertion():', '  return 1', '', 'def selection():', '  pass', '', 'def quick():', '  return 2'].join('\n');
		assert.deepStrictEqual(changedLineRuns(oldText, newText), [
			{ startLine: 3, endLine: 4 },
			{ startLine: 9, endLine: 10 },
		]);
	});

	test('captures distant modifications without unchanged middle lines', () => {
		assert.deepStrictEqual(changedLineRuns('a = 1\nkeep1\nkeep2\nz = 1', 'a = 2\nkeep1\nkeep2\nz = 2'), [
			{ startLine: 0, endLine: 0 },
			{ startLine: 3, endLine: 3 },
		]);
	});

	test('supports several inserts and replacements in one response', () => {
		assert.deepStrictEqual(changedLineRuns('one\nkeep-a\ntwo\nkeep-b\nthree', 'ONE\nnew-a\nkeep-a\ntwo\nkeep-b\nnew-b\nTHREE'), [
			{ startLine: 0, endLine: 1 },
			{ startLine: 5, endLine: 6 },
		]);
	});

	test('does not annotate pure deletions', () => {
		assert.deepStrictEqual(changedLineRuns('a\nremove\nb', 'a\nb'), []);
	});

	test('handles large files without collapsing to a bounding range', () => {
		const oldLines = Array.from({ length: 2500 }, (_, i) => `line-${i}`);
		const newLines = [...oldLines];
		newLines.splice(100, 0, 'insert-near-top');
		newLines.splice(2201, 0, 'insert-near-bottom');
		assert.deepStrictEqual(changedLineRuns(oldLines.join('\n'), newLines.join('\n')), [
			{ startLine: 100, endLine: 100 },
			{ startLine: 2201, endLine: 2201 },
		]);
	});

	test('handles repeated identical lines', () => {
		assert.deepStrictEqual(changedLineRuns('x\nsame\nmiddle\nsame\ny', 'x\nadded-1\nsame\nmiddle\nsame\nadded-2\ny'), [
			{ startLine: 1, endLine: 1 },
			{ startLine: 5, endLine: 5 },
		]);
	});
	test('captures a same-line rewrite for history versioning', () => {
		assert.deepStrictEqual(changedLineRuns('const answer = 1;', 'const answer = 2;'), [
			{ startLine: 0, endLine: 0 },
		]);
	});

	test('keeps unchanged middle code out of a broad replacement', () => {
		const oldText = ['before = 1', 'keep()', 'after = 1'].join('\n');
		const newText = ['before = 2', 'keep()', 'after = 2'].join('\n');
		assert.deepStrictEqual(changedLineRuns(oldText, newText), [
			{ startLine: 0, endLine: 0 },
			{ startLine: 2, endLine: 2 },
		]);
	});

});

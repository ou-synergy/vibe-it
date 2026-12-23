import * as assert from 'assert';
import { CodeChangeRecord, TextChange, TypingGrouper, isKeystrokeSized, recordForChange } from '../studyChangeRecords';

function lineAt(text: string, offset: number): number {
	return text.slice(0, offset).split('\n').length - 1;
}

/** Builds the change VS Code would report for replacing `deleteLength` characters at `offset`. */
function edit(text: string, offset: number, insert: string, deleteLength = 0): { change: TextChange; next: string } {
	return {
		change: {
			rangeOffset: offset,
			rangeLength: deleteLength,
			text: insert,
			startLine: lineAt(text, offset),
			endLine: lineAt(text, offset + deleteLength),
		},
		next: text.slice(0, offset) + insert + text.slice(offset + deleteLength),
	};
}

/** Feeds keystrokes for one document through a TypingGrouper. */
class TypingSession {
	private readonly grouper = new TypingGrouper();
	readonly records: CodeChangeRecord[] = [];

	constructor(public text: string) {}

	type(offset: number, insert: string, now: number, annotations: string[] = []): void {
		const { change, next } = edit(this.text, offset, insert);
		this.records.push(...this.grouper.addKeystroke('doc', change, this.text, annotations, now));
		this.text = next;
	}

	backspace(offset: number, now: number): void {
		const { change, next } = edit(this.text, offset - 1, '', 1);
		this.records.push(...this.grouper.addKeystroke('doc', change, this.text, [], now));
		this.text = next;
	}

	finish(): CodeChangeRecord[] {
		this.records.push(...this.grouper.finish('doc', this.text));
		return this.records;
	}
}

suite('Study code changes', () => {
	test('tells keystroke-sized changes apart from pastes, AI edits and block deletions', () => {
		const text = 'one\ntwo\nthree\n';
		const cases: Array<[string, TextChange, boolean]> = [
			['typed character', edit(text, 1, 'x').change, true],
			['Enter with auto-indent', edit(text, 3, '\n    ').change, true],
			['auto-closed pair', edit(text, 3, '()').change, true],
			['tab as spaces', edit(text, 0, '    ').change, true],
			['backspace joining two lines', edit(text, 3, '', 1).change, true],
			['deleting a selection within one line', edit(text, 0, '', 3).change, true],
			['typing over a selection within one line', edit(text, 0, 'x', 3).change, true],
			['paste of one line', edit(text, 0, 'foo(bar)').change, false],
			['multi-line insertion', edit(text, 0, 'a\nb\n').change, false],
			['deleting several lines', edit(text, 0, '', 8).change, false],
			['typing over a multi-line selection', edit(text, 0, 'x', 8).change, false],
		];
		for (const [name, change, expected] of cases) {
			assert.strictEqual(isKeystrokeSized(change), expected, name);
		}
	});

	test('groups continuous typing into one change and counts every key', () => {
		const session = new TypingSession('let \n');
		session.type(4, 'r', 1000);
		session.type(5, 'e', 1200);
		session.type(6, 't', 1500);
		const records = session.finish();

		assert.strictEqual(records.length, 1);
		assert.deepStrictEqual(records[0], {
			line: 1,
			column: 5,
			removed: '',
			added: 'ret',
			keystrokes: 3,
			annotations: [],
			startedAt: 1000,
			durationMs: 500,
		});
	});

	test('records the net result when the participant backspaces and retypes', () => {
		const session = new TypingSession('x = ;\n');
		let now = 0;
		let offset = 4;
		for (const char of 'retrun') { session.type(offset++, char, now += 100); }
		for (let index = 0; index < 3; index += 1) { session.backspace(offset--, now += 100); }
		for (const char of 'urn') { session.type(offset++, char, now += 100); }
		const records = session.finish();

		assert.strictEqual(records.length, 1);
		assert.strictEqual(records[0].added, 'return');
		assert.strictEqual(records[0].removed, '');
		assert.strictEqual(records[0].keystrokes, 12);
	});

	test('starts a new change after a 3-second pause', () => {
		const session = new TypingSession('\n');
		session.type(0, 'a', 0);
		session.type(1, 'b', 2999);
		session.type(2, 'c', 5999);
		const records = session.finish();

		assert.deepStrictEqual(records.map((r) => [r.added, r.keystrokes]), [['ab', 2], ['c', 1]]);
	});

	test('starts a new change when typing moves to a distant line', () => {
		const session = new TypingSession('0\n1\n2\n3\n4\n5\n');
		session.type(1, 'a', 0);
		session.type(11, 'b', 100);
		const records = session.finish();

		assert.deepStrictEqual(records.map((r) => [r.line, r.added]), [[1, 'a'], [6, 'b']]);
	});

	test('keeps lines created with Enter in the same change', () => {
		const session = new TypingSession('\n');
		session.type(0, 'a', 0);
		session.type(1, '\n', 100);
		session.type(2, '\n', 200);
		session.type(3, 'b', 300);
		const records = session.finish();

		assert.strictEqual(records.length, 1);
		assert.strictEqual(records[0].added, 'a\n\nb');
	});

	test('collects every AI annotation the typing touched', () => {
		const session = new TypingSession('\n');
		session.type(0, 'a', 0, ['a1']);
		session.type(1, 'b', 100);
		session.type(2, 'c', 200, ['a2', 'a1']);
		const records = session.finish();

		assert.deepStrictEqual(records[0].annotations, ['a1', 'a2']);
	});

	test('a single edit records the text it replaced and where', () => {
		const before = 'if err != nil {\n\tif errors.Is(err, &e) {\n';
		const { change } = edit(before, 27, 'As', 2);
		const record = recordForChange(before, change, ['a7'], 4200);

		assert.deepStrictEqual(record, {
			line: 2,
			column: 12,
			removed: 'Is',
			added: 'As',
			keystrokes: 1,
			annotations: ['a7'],
			startedAt: 4200,
		});
	});
});

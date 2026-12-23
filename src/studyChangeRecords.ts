/** Typing that stops for this long ends the current change. */
export const TYPING_PAUSE_MS = 3000;

/** One content change as VS Code reports it, in the coordinates of the text before the change. */
export interface TextChange {
	rangeOffset: number;
	rangeLength: number;
	text: string;
	/** 0-based lines where the replaced range starts and ends. */
	startLine: number;
	endLine: number;
}

export interface CodeChangeRecord {
	/** 1-based position of the change in the text before it. */
	line: number;
	column: number;
	removed: string;
	added: string;
	/** How many separate changes VS Code reported: typing has one per key. */
	keystrokes: number;
	/** AI annotations the change touched. */
	annotations: string[];
	startedAt: number;
	/** Only for grouped typing: time from the first to the last key. */
	durationMs?: number;
}

interface TypingGroup {
	startText: string;
	firstLine: number;
	lastLine: number;
	keystrokes: number;
	annotations: Set<string>;
	startedAt: number;
	lastAt: number;
}

/**
 * A change one key press can make: a character, Enter with its auto-indent, an
 * auto-closed pair, a tab's worth of spaces, or a deletion within one line.
 */
export function isKeystrokeSized(change: TextChange): boolean {
	const { text } = change;
	if (text === '') {return change.startLine === change.endLine || change.rangeLength <= 1;}
	if (change.startLine !== change.endLine) {return false;}
	if (text.length === 1) {return true;}
	if (/^\r?\n[ \t]*$/.test(text)) {return true;}
	if (/^(\(\)|\[\]|\{\}|""|''|``)$/.test(text)) {return true;}
	return /^[ \t]{1,8}$/.test(text);
}

function lineAndColumn(text: string, offset: number): { line: number; column: number } {
	const before = text.slice(0, offset);
	const lineStart = before.lastIndexOf('\n') + 1;
	return { line: before.split('\n').length, column: offset - lineStart + 1 };
}

function newlineCount(text: string): number {
	return text.split('\n').length - 1;
}

/** A change that is logged on its own: an AI edit, a paste, an undo, and so on. */
export function recordForChange(
	before: string,
	change: TextChange,
	annotations: string[],
	now: number
): CodeChangeRecord {
	return {
		...lineAndColumn(before, change.rangeOffset),
		removed: before.substr(change.rangeOffset, change.rangeLength),
		added: change.text,
		keystrokes: 1,
		annotations,
		startedAt: now,
	};
}

/**
 * Groups continuous typing in one place into a single change per document. A group
 * ends after a pause, when typing moves to a distant line, or when the caller ends it
 * because some other kind of change arrived.
 */
export class TypingGrouper {
	private readonly groups = new Map<string, TypingGroup>();

	/** Adds one keystroke. Returns the previous group if this keystroke starts a new one. */
	addKeystroke(
		documentKey: string,
		change: TextChange,
		before: string,
		annotations: string[],
		now: number
	): CodeChangeRecord[] {
		const lineDelta = newlineCount(change.text) - (change.endLine - change.startLine);
		const group = this.groups.get(documentKey);
		const continues =
			group !== undefined &&
			now - group.lastAt < TYPING_PAUSE_MS &&
			change.startLine >= group.firstLine - 1 &&
			change.startLine <= group.lastLine + 1;

		if (group && continues) {
			group.keystrokes += 1;
			group.lastAt = now;
			group.firstLine = Math.min(group.firstLine, change.startLine);
			group.lastLine = Math.max(group.firstLine, Math.max(group.lastLine, change.startLine) + lineDelta);
			for (const id of annotations) {group.annotations.add(id);}
			return [];
		}

		const finished = this.finish(documentKey, before);
		this.groups.set(documentKey, {
			startText: before,
			firstLine: change.startLine,
			lastLine: change.startLine + Math.max(0, lineDelta),
			keystrokes: 1,
			annotations: new Set(annotations),
			startedAt: now,
			lastAt: now,
		});
		return finished;
	}

	/** Ends the document's group. `current` is the text right after its last keystroke. */
	finish(documentKey: string, current: string): CodeChangeRecord[] {
		const group = this.groups.get(documentKey);
		if (!group) {return [];}
		this.groups.delete(documentKey);

		const before = group.startText;
		const maxShared = Math.min(before.length, current.length);
		let prefix = 0;
		while (prefix < maxShared && before.charCodeAt(prefix) === current.charCodeAt(prefix)) {prefix += 1;}
		let suffix = 0;
		while (
			suffix < maxShared - prefix &&
			before.charCodeAt(before.length - 1 - suffix) === current.charCodeAt(current.length - 1 - suffix)
		) {suffix += 1;}

		return [{
			...lineAndColumn(before, prefix),
			removed: before.slice(prefix, before.length - suffix),
			added: current.slice(prefix, current.length - suffix),
			keystrokes: group.keystrokes,
			annotations: [...group.annotations],
			startedAt: group.startedAt,
			durationMs: group.lastAt - group.startedAt,
		}];
	}

	hasGroup(documentKey: string): boolean {
		return this.groups.has(documentKey);
	}

	documentsWithGroups(): string[] {
		return [...this.groups.keys()];
	}
}

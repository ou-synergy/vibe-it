import * as vscode from 'vscode';
import type { SourcePasteModel } from './sourcePasteModel';
import type { StudyLog } from './studyLog';
import {
	CodeChangeRecord,
	TextChange,
	TYPING_PAUSE_MS,
	TypingGrouper,
	isKeystrokeSized,
	recordForChange,
} from './studyChangeRecords';

function touches(annotationRange: vscode.Range, changeRange: vscode.Range): boolean {
	if (changeRange.isEmpty) {return annotationRange.contains(changeRange.start);}
	return changeRange.start.isBefore(annotationRange.end) && annotationRange.start.isBefore(changeRange.end);
}

/**
 * Logs every change VS Code sees in a project file as a `code-change` study event.
 * Must be created before the model's own change listener, so annotation ranges are
 * still in the coordinates of the text before each change.
 */
export class StudyChangeLogger implements vscode.Disposable {
	/** Text of each open file as of the last change, to know exactly what a change removed. */
	private readonly snapshots = new Map<string, string>();
	/**
	 * Cursors of each file's editor as of the last selection change. VS Code reports
	 * selection changes after content changes, so these are the cursors before a change.
	 */
	private readonly cursors = new Map<string, readonly vscode.Selection[]>();
	private readonly grouper = new TypingGrouper();
	private readonly pauseTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly studyLog: StudyLog, private readonly model: SourcePasteModel) {
		for (const document of vscode.workspace.textDocuments) {this.remember(document);}
		for (const editor of vscode.window.visibleTextEditors) {this.rememberCursors(editor, editor.selections);}
		this.disposables.push(
			vscode.window.onDidChangeTextEditorSelection((event) => this.rememberCursors(event.textEditor, event.selections)),
			vscode.window.onDidChangeActiveTextEditor((editor) => {
				if (editor) {this.rememberCursors(editor, editor.selections);}
			}),
			vscode.workspace.onDidOpenTextDocument((document) => this.remember(document)),
			vscode.workspace.onDidCloseTextDocument((document) => {
				const key = document.uri.toString();
				this.finishTyping(key);
				this.snapshots.delete(key);
				this.cursors.delete(key);
			}),
			vscode.workspace.onDidChangeTextDocument((event) => this.onChange(event))
		);
	}

	/** Writes out any typing still being grouped, e.g. when VS Code shuts down. */
	finishAllTyping(): void {
		for (const key of this.grouper.documentsWithGroups()) {this.finishTyping(key);}
	}

	dispose(): void {
		this.finishAllTyping();
		for (const disposable of this.disposables) {disposable.dispose();}
	}

	private remember(document: vscode.TextDocument): void {
		if (document.uri.scheme === 'file') {this.snapshots.set(document.uri.toString(), document.getText());}
	}

	private rememberCursors(editor: vscode.TextEditor, selections: readonly vscode.Selection[]): void {
		if (editor.document.uri.scheme === 'file') {this.cursors.set(editor.document.uri.toString(), selections);}
	}

	/**
	 * Typing happens at a cursor. AI edits and reloads from disk usually happen elsewhere,
	 * and VS Code can shrink them to a single character, so size alone can't tell them apart.
	 */
	private isAtCursor(key: string, changeRange: vscode.Range): boolean {
		return this.cursors.get(key)?.some((selection) => selection.intersection(changeRange) !== undefined) ?? false;
	}

	private onChange(event: vscode.TextDocumentChangeEvent): void {
		const document = event.document;
		if (document.uri.scheme !== 'file' || event.contentChanges.length === 0) {return;}

		const key = document.uri.toString();
		const before = this.snapshots.get(key);
		this.snapshots.set(key, document.getText());
		if (before === undefined) {return;}

		const now = Date.now();
		const reason =
			event.reason === vscode.TextDocumentChangeReason.Undo ? 'undo' :
			event.reason === vscode.TextDocumentChangeReason.Redo ? 'redo' :
			undefined;
		const changes = event.contentChanges.map((change) => ({
			change: {
				rangeOffset: change.rangeOffset,
				rangeLength: change.rangeLength,
				text: change.text,
				startLine: change.range.start.line,
				endLine: change.range.end.line,
			} satisfies TextChange,
			range: change.range,
			annotations: this.touchedAnnotations(document.uri, change.range),
		}));

		const isTyping =
			!reason &&
			changes.length === 1 &&
			isKeystrokeSized(changes[0].change) &&
			this.isAtCursor(key, changes[0].range);
		if (isTyping) {
			const finished = this.grouper.addKeystroke(key, changes[0].change, before, changes[0].annotations, now);
			for (const record of finished) {this.log(key, record);}
			this.restartPauseTimer(key);
			return;
		}

		this.finishTyping(key, before);
		for (const { change, annotations } of changes) {
			this.log(key, recordForChange(before, change, annotations, now), {
				reason,
				changesInEdit: changes.length > 1 ? changes.length : undefined,
			});
		}
	}

	private touchedAnnotations(uri: vscode.Uri, changeRange: vscode.Range): string[] {
		return this.model
			.getAnnotations(uri)
			.filter((annotation) => {
				const ranges = annotation.ranges?.length ? annotation.ranges : [annotation.range];
				return ranges.some((range) => touches(range, changeRange));
			})
			.map((annotation) => annotation.id);
	}

	private restartPauseTimer(key: string): void {
		clearTimeout(this.pauseTimers.get(key));
		this.pauseTimers.set(key, setTimeout(() => this.finishTyping(key), TYPING_PAUSE_MS));
	}

	/** Ends the document's typing group. `current` defaults to the latest known text. */
	private finishTyping(key: string, current = this.snapshots.get(key)): void {
		clearTimeout(this.pauseTimers.get(key));
		this.pauseTimers.delete(key);
		if (current === undefined || !this.grouper.hasGroup(key)) {return;}
		for (const record of this.grouper.finish(key, current)) {this.log(key, record);}
	}

	private log(key: string, record: CodeChangeRecord, extra: Record<string, unknown> = {}): void {
		this.studyLog.append(
			'code-change',
			{
				line: record.line,
				column: record.column,
				removed: record.removed,
				added: record.added,
				keystrokes: record.keystrokes,
				durationMs: record.durationMs,
				annotations: record.annotations.length ? record.annotations : undefined,
				...extra,
			},
			vscode.Uri.parse(key),
			new Date(record.startedAt)
		);
	}
}

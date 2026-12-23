import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getParticipantId } from './studyParticipant';
import { isSecretFileName, redactValue } from './studyRedaction';

const STUDY_LOG_FILE = 'study-log.jsonl';

/** Files under .git and files that hold secrets are never logged or exported. */
export function isExcludedFromStudy(uri: vscode.Uri): boolean {
	const segments = uri.fsPath.split(path.sep);
	if (segments.includes('.git')) {return true;}
	return isSecretFileName(segments[segments.length - 1]);
}

/** Path inside the project, or undefined for a file outside every workspace folder. */
export function projectPath(uri: vscode.Uri): string | undefined {
	const folder = vscode.workspace.getWorkspaceFolder(uri);
	if (!folder) {return undefined;}

	const relative = path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep).join('/');
	// In a multi-root workspace, roots are named by position so folder names stay out of the log.
	const folderCount = vscode.workspace.workspaceFolders?.length ?? 0;
	return folderCount > 1 ? `root${folder.index + 1}/${relative}` : relative;
}

/**
 * The per-project study log: one JSON object per line, appended as each event happens.
 */
export class StudyLog {
	private pending: Promise<void> = Promise.resolve();
	private directoryReady = false;

	constructor(private readonly context: vscode.ExtensionContext) {}

	/**
	 * Appends one event. Nothing is written when no folder is open, the participant has
	 * no ID yet, or the event concerns a file under .git or a file that holds secrets.
	 */
	append(type: string, fields: Record<string, unknown> = {}, uri?: vscode.Uri, time = new Date()): void {
		const storageUri = this.context.storageUri;
		if (!storageUri || !vscode.workspace.workspaceFolders?.length) {return;}

		const participant = getParticipantId(this.context.globalState);
		if (!participant) {return;}

		const event: Record<string, unknown> = { time: time.toISOString(), participant, type };
		if (uri) {
			if (uri.scheme !== 'file' || isExcludedFromStudy(uri)) {return;}
			event.file = projectPath(uri) ?? null;
		}
		for (const [key, value] of Object.entries(redactValue(fields) as Record<string, unknown>)) {
			if (!(key in event)) {event[key] = value;}
		}

		const line = `${JSON.stringify(event)}\n`;
		const logPath = path.join(storageUri.fsPath, STUDY_LOG_FILE);

		// Writes are chained so events land in the order they happened.
		this.pending = this.pending
			.then(async () => {
				if (!this.directoryReady) {
					await fs.promises.mkdir(storageUri.fsPath, { recursive: true });
					this.directoryReady = true;
				}
				await fs.promises.appendFile(logPath, line, 'utf8');
			})
			.catch((error) => {
				console.error('Vibe-It: could not write to the study log.', error);
			});
	}

	/** Resolves once every event appended so far is on disk. */
	whenWritten(): Promise<void> {
		return this.pending;
	}

	/** Where this project's log lives, or undefined when no folder is open. */
	logFilePath(): string | undefined {
		const storageUri = this.context.storageUri;
		return storageUri ? path.join(storageUri.fsPath, STUDY_LOG_FILE) : undefined;
	}
}

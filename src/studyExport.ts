import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { strToU8, zipSync, Zippable } from 'fflate';
import { buildExportData, SourcePasteModel } from './sourcePasteModel';
import type { StudyChangeLogger } from './studyChanges';
import { StudyLog, isExcludedFromStudy, projectPath } from './studyLog';
import { getParticipantId } from './studyParticipant';
import { collectProjectFiles, SkippedCounts } from './studyProjectFiles';
import { redactText, redactValue } from './studyRedaction';

const TITLE = 'Vibe-It: Export Study Log';

function fileNameSafe(text: string): string {
	return text.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function fileNameTimestamp(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function megabytes(bytes: number): string {
	return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * Exports the current project's study log, its AI annotations and (optionally) its files
 * to one zip that the participant uploads to the post-survey.
 */
export async function exportStudyLog(
	context: vscode.ExtensionContext,
	studyLog: StudyLog,
	studyChanges: StudyChangeLogger,
	model: SourcePasteModel
): Promise<void> {
	const logStudyExport = (outcome: string, fields: Record<string, unknown> = {}) => {
		studyLog.append('feature-use', { action: 'study-export', outcome, ...fields });
	};

	const folders = vscode.workspace.workspaceFolders ?? [];
	const logPath = studyLog.logFilePath();
	if (!folders.length || !logPath) {
		void vscode.window.showWarningMessage('Vibe-It: Open your project folder first, then export.');
		return;
	}
	const participantId = getParticipantId(context.globalState);
	if (!participantId) {
		void vscode.window.showWarningMessage('Vibe-It: Generate your participant ID first (Vibe-It: Generate Participant ID).');
		return;
	}

	const task = await vscode.window.showInputBox({
		title: TITLE,
		prompt: 'Task name (optional), for example HW3. Leave blank if you have none.',
		ignoreFocusOut: true,
	});
	if (task === undefined) {logStudyExport('cancelled'); return;}

	const choice = await vscode.window.showQuickPick(
		[
			{ label: 'Yes, include my project files', description: 'Recommended', include: true },
			{ label: 'No, only the log', include: false },
		],
		{ title: TITLE, placeHolder: "Include your project's files?", ignoreFocusOut: true }
	);
	if (!choice) {logStudyExport('cancelled'); return;}

	const now = new Date();
	const fileName = `${[participantId, fileNameSafe(task), fileNameTimestamp(now)].filter(Boolean).join('_')}.zip`;
	const downloads = path.join(os.homedir(), 'Downloads');
	const saveUri = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.file(path.join(fs.existsSync(downloads) ? downloads : os.homedir(), fileName)),
		filters: { 'Zip archive': ['zip'] },
		saveLabel: 'Export',
		title: TITLE,
	});
	if (!saveUri) {logStudyExport('cancelled'); return;}

	let sizeBytes: number;
	try {
		sizeBytes = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: 'Vibe-It: exporting study log…' },
			async () => {
				// Pending typing is written out first so the export covers everything up to now.
				studyChanges.finishAllTyping();
				await studyLog.whenWritten();

				let events = '';
				try {events = await fs.promises.readFile(logPath, 'utf8');} catch {/* nothing logged yet */}

				const annotations = buildExportData(model.getAllAnnotations())
					.filter((annotation) => !isExcludedFromStudy(vscode.Uri.parse(annotation.file)))
					.map((annotation) => redactValue({ ...annotation, file: projectPath(vscode.Uri.parse(annotation.file)) ?? null }));

				const projectEntries: Zippable = {};
				const skipped: SkippedCounts = { gitignored: 0, dependencyFolders: 0, secret: 0, binary: 0, tooLarge: 0, symlinks: 0 };
				let projectFileCount = 0;
				if (choice.include) {
					for (const folder of folders) {
						// Roots are named by position so folder names stay out of the export.
						const prefix = folders.length > 1 ? `project/root${folder.index + 1}/` : 'project/';
						const collected = await collectProjectFiles(folder.uri.fsPath);
						for (const file of collected.files) {projectEntries[prefix + file.path] = strToU8(file.content);}
						projectFileCount += collected.files.length;
						for (const key of Object.keys(skipped) as Array<keyof SkippedCounts>) {skipped[key] += collected.skipped[key];}
					}
				}

				const info = {
					participantId,
					task: task.trim() ? redactText(task.trim()) : null,
					exportedAt: now.toISOString(),
					editor: vscode.env.appName,
					editorVersion: vscode.version,
					sourceDocVersion: context.extension.packageJSON.version,
					events: events.split('\n').filter((line) => line.trim()).length,
					annotations: annotations.length,
					projectFilesIncluded: choice.include,
					...(choice.include ? { projectFiles: projectFileCount, projectFilesLeftOut: skipped } : {}),
				};

				const zipped = zipSync(
					{
						'info.json': strToU8(JSON.stringify(info, null, 2)),
						'events.jsonl': strToU8(events),
						'annotations.json': strToU8(JSON.stringify(annotations, null, 2)),
						...projectEntries,
					},
					{ level: 6 }
				);
				await fs.promises.writeFile(saveUri.fsPath, zipped);
				return zipped.length;
			}
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(`Vibe-It: Study export failed: ${message}`);
		logStudyExport('failed', { projectFilesIncluded: choice.include });
		return;
	}

	const limitMB = vscode.workspace.getConfiguration('sourcedoc.study').get<number>('uploadLimitMB', 50);
	const overLimit = sizeBytes > limitMB * 1024 * 1024;
	logStudyExport('saved', { projectFilesIncluded: choice.include, sizeBytes, overLimit });

	const picked = overLimit
		? await vscode.window.showWarningMessage(
			`Vibe-It: This export is ${megabytes(sizeBytes)} MB, over the ${limitMB} MB upload limit. ` +
			'Try exporting again without project files, or contact the researcher.',
			'Show File'
		)
		: await vscode.window.showInformationMessage(
			`Vibe-It: Study log exported (${megabytes(sizeBytes)} MB). Upload this file to the post-survey.`,
			'Show File'
		);
	if (picked === 'Show File') {
		await vscode.commands.executeCommand('revealFileInOS', saveUri);
	}
}

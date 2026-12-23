import {fineDelta,editorDelta,projectSpans,subtractSpans,mergeSpans,visibleSpans,lineRunsForSpans,positionOffset,OffsetSpan} from './agents/fineProvenance';
import {subtractOwnedLines} from './agents/ownership';
import {ModelIdentity,validateModelIdentity,modelIdentityLabel} from './providers/modelIdentity';
import { createHash } from 'node:crypto';
import { relocateUri } from './localHistory/historyCore';
import * as vscode from 'vscode';
import { changedLineRuns } from './multiRangeDiff';
import { relocateAfterRewrite } from './rangeReconciliation';
import type { StudyLog } from './studyLog';

export type SourceType = 'ai';

// Predefined tools for button UI. Keep the original non-AI/manual sources,
// and add AI coding tools that can be auto-suggested by the code watcher.
export const PREDEFINED_TOOLS = [
	'ChatGPT',
	'Cursor',
	'Copilot',
	'GitHub Copilot',
	'VS Code Chat',
	'Claude',
	'Gemini',
	'Gemini CLI',
	'OpenCode',
	'OpenAI Codex',
	'Continue',
	'Codeium',
	'Cody',
	'Stack Overflow',
	'GeeksforGeeks',
	'GitHub',
	'Other AI',
	'Unknown AI',
	'Other',
] as const;

export type PredefinedTool = (typeof PREDEFINED_TOOLS)[number];

export type CaptureMethod =
	| 'manual-entry'
	| 'code-watcher'
	| 'extension-detection'
	| 'vscode-chat-adapter'
	| 'copilot-adapter'
	| 'agent-hook'
	| 'extension-log-parser'
	| 'clipboard'
	| 'user-confirmation'
	| 'unknown';

export type ProvenanceStatus =
	| 'verified-by-user'
	| 'verified-by-adapter'
	| 'inferred-by-correlation'
	| 'unknown';

export type VerificationStatus =
	| 'Untested'
	| 'Tests passed'
	| 'Tests failed'
	| 'Manually reviewed'
	| 'Needs review'
	| 'Not sure';

export const VERIFICATION_STATUSES: VerificationStatus[] = [
	'Untested',
	'Tests passed',
	'Tests failed',
	'Manually reviewed',
	'Needs review',
	'Not sure',
];

export interface SourceMetadata {
	sourceType: SourceType;
	tool?: string;
	model?: string;
	modelIdentity?: ModelIdentity;
	prompt?: string;
	/** Exact adapter operation identifier, when available (never inferred from editor edits). */
	operationId?: string;
	/** All deterministically replayed operations in one observed edit burst. */
	relatedPrompts?: Array<{ operationId: string; prompt: string; model?: string }>;
	notes?: string;

	// Additive provenance fields. These do not replace manual annotation.
	captureMethod?: CaptureMethod;
	provenanceStatus?: ProvenanceStatus;
	confidence?: number;
	confirmedByUser?: boolean;

	// Used when the modal creates/updates an annotation.
	verificationStatus?: VerificationStatus;
}

export interface AnnotationVersion {
	/** Captured source, unattributed editor edit, or legacy import with unknown origin. */
	origin?: 'captured-source' | 'editor-unknown' | 'user-linked' | 'legacy-unknown';
	id: string;
	version: number;
	recordedAt: Date;
	/** Complete AI-owned snapshot for this version. */
	ranges: vscode.Range[];
	textPreview: string;
	fullText: string;
	/** Exact ranges/code changed by the AI operation that created this version. */
	changedRanges: vscode.Range[];
	changedText: string;
	verificationStatus: VerificationStatus;
	source: SourceMetadata;
}

export interface VerificationEvidence {
	id: string;
	recordedAt: Date;
	/** Human-initiated VS Code task; execution does NOT establish its relevance to this function. */
	kind: 'vscode-task';
	taskName: string;
	outcome: 'passed' | 'failed' | 'unknown';
	/** Content hash for tracked code at the time the task was started. */
	contentHash: string;
	/** Task code snapshot is linked, but task-level coverage is not established. */
	coverage: 'not-established';
}

export function hashTrackedContent(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

export interface LiveProvenance { hash:string; spans:OffsetSpan[]; continuityOnly?:boolean }
function validLiveProvenance(value:unknown):LiveProvenance|undefined{
 if(!value||typeof value!=='object')return undefined;
 const v=value as LiveProvenance;
 if(typeof v.hash!=='string'||!/^[a-f0-9]{64}$/.test(v.hash)||!Array.isArray(v.spans)||v.spans.length>20_000||!v.spans.every(x=>x&&Number.isSafeInteger(x.start)&&Number.isSafeInteger(x.end)&&x.start>=0&&x.end>x.start&&x.end<=1_000_000))return undefined;
 return {hash:v.hash,spans:mergeSpans(v.spans),...(v.continuityOnly===true?{continuityOnly:true}:{})};
}
export function getCurrentLiveSpans(annotation:AIAnnotation,text:string):OffsetSpan[]{
 const p=annotation.liveProvenance;return p&&p.hash===hashTrackedContent(text)&&annotation.rangeTrackingStatus!=='needs-relink'?visibleSpans(text,p.spans):[];
}
export interface AIAnnotation {
 /** Current observed code provenance; history ranges remain line-context ranges.
  * Absent means legacy/manual line attribution, never inferred exact spans. */
 liveProvenance?:LiveProvenance;
	id: string;
	uri: string;
	/** Backward-compatible bounding range. Disjoint regions live in `ranges`. */
	range: vscode.Range;
	ranges: vscode.Range[];
	isManualRange?: boolean;
	/** A whole-file rewrite made the old location unreliable. No current-code ownership is claimed. */
	rangeTrackingStatus?: 'tracked' | 'needs-relink';
	autoTrackedRange?: vscode.Range;
	recordedAt: Date;
	textPreview: string;
	fullText: string;
	originalText: string;
	verificationStatus: VerificationStatus;
	source: SourceMetadata;
	/** Immutable AI-code snapshots. Existing annotations migrate to Version 1. */
	versions: AnnotationVersion[];
	verificationEvidence?: VerificationEvidence[];
	/** Code snapshot at the time a manual status was selected; absent on legacy imports. */
	verificationClaimHash?: string;
}

export interface TrackerEvent {
	id: string;
	timestamp: string;
	type: 'code-edit' | 'annotation-created' | 'annotation-version' | 'annotation-updated' | 'annotation-deleted' | 'verification-updated';
	uri?: string;
	relativePath?: string;
	startLine?: number;
	endLine?: number;
	insertedText?: string;
	deletedText?: string;
	tool?: string;
	prompt?: string;
	captureMethod?: CaptureMethod;
	provenanceStatus?: ProvenanceStatus;
	confidence?: number;
	verificationStatus?: VerificationStatus;
	linkedAnnotationId?: string;
}

export interface FileAiFootprint {
	uri: string;
	fileLabel: string;
	annotationCount: number;
	aiAssistedLines: number;
	untestedCount: number;
	needsReviewCount: number;
	testsFailedCount: number;
	notSureCount: number;
	manuallyReviewedCount: number;
	testsPassedCount: number;
	missingPromptCount: number;
	missingSourceCount: number;
}

export interface TrackerStats {
	totalAnnotations: number;
	annotatedLines: number;
	filesWithAnnotations: number;
	untestedRegions: number;
	needsReviewRegions: number;
	testsFailedRegions: number;
	notSureRegions: number;
	testsPassedRegions: number;
	manuallyReviewedRegions: number;
	missingPrompts: number;
	missingSources: number;
	toolsBreakdown: Array<{ label: string; value: number }>;
	modelsBreakdown: Array<{ label: string; value: number }>;
	verificationBreakdown: Array<{ label: string; value: number }>;
	fileBreakdown: FileAiFootprint[];
	avgEditRatio?: number;
}

export function formatTime(d: Date): string {
	const h = d.getHours().toString().padStart(2, '0');
	const m = d.getMinutes().toString().padStart(2, '0');
	return `${h}:${m}`;
}

function shouldTrackDocument(document: vscode.TextDocument): boolean {
	return document.uri.scheme === 'file';
}

function createTextPreview(text: string): string {
	const normalized = text.replace(/\s+/g, ' ').trim();
	if (!normalized) {
		return '';
	}
	return normalized.length > 120 ? `${normalized.slice(0, 117)}...` : normalized;
}

function countLinesInRange(range: vscode.Range): number {
	return Math.max(1, range.end.line - range.start.line + 1);
}

export function getAnnotationRanges(annotation: AIAnnotation): vscode.Range[] {
	return annotation.ranges?.length ? annotation.ranges : [annotation.range];
}

function cloneRanges(ranges: readonly vscode.Range[]): vscode.Range[] {
	return ranges.map((range) => new vscode.Range(range.start, range.end));
}

function cloneSource(source: SourceMetadata): SourceMetadata {
	return { ...source, ...(source.modelIdentity?{modelIdentity:validateModelIdentity(source.modelIdentity)}:{}) };
}

function makeVersion(
	version: number,
	ranges: readonly vscode.Range[],
	text: string,
	verificationStatus: VerificationStatus,
	source: SourceMetadata,
	recordedAt = new Date(),
	changedRanges: readonly vscode.Range[] = ranges,
	changedText: string = text
): AnnotationVersion {
	return {
		id: `version-${Date.now()}-${version}-${Math.random().toString(36).slice(2, 8)}`,
		version,
		recordedAt,
		ranges: cloneRanges(ranges),
		textPreview: createTextPreview(text),
		fullText: text,
		changedRanges: cloneRanges(changedRanges),
		changedText,
		verificationStatus,
		origin: 'captured-source',
		source: cloneSource(source),
	};
}

function boundingRange(ranges: readonly vscode.Range[]): vscode.Range {
	const sorted = [...ranges].sort((a, b) =>
		a.start.compareTo(b.start) || a.end.compareTo(b.end)
	);
	return new vscode.Range(sorted[0].start, sorted[sorted.length - 1].end);
}

function joinRangeText(document: vscode.TextDocument, ranges: readonly vscode.Range[]): string {
	return ranges.map((range) => document.getText(range)).join('\n\n');
}

function rangeLineNumbers(range: vscode.Range): number[] {
	// VS Code ranges are end-exclusive. When a range ends at character 0 of a
	// later line, that final line is not part of the range and must not be
	// counted as AI-assisted.
	let lastLine = range.end.line;
	if (range.end.character === 0 && range.end.line > range.start.line) {
		lastLine -= 1;
	}
	lastLine = Math.max(range.start.line, lastLine);

	const lines: number[] = [];
	for (let line = range.start.line; line <= lastLine; line++) {
		lines.push(line);
	}
	return lines;
}

function countLinesInAnnotation(annotation: AIAnnotation): number {
	if (annotation.rangeTrackingStatus === 'needs-relink') {return 0;}
	const lines = new Set<number>();
	for (const range of getAnnotationRanges(annotation)) {
		for (const line of rangeLineNumbers(range)) { lines.add(line); }
	}
	return lines.size;
}

function countUniqueAnnotatedLines(annotations: readonly AIAnnotation[]): number {
	const perFile = new Map<string, Set<number>>();
	for (const annotation of annotations) {
		if (annotation.rangeTrackingStatus === 'needs-relink') {continue;}
		let lines = perFile.get(annotation.uri);
		if (!lines) {
			lines = new Set<number>();
			perFile.set(annotation.uri, lines);
		}
		for (const range of getAnnotationRanges(annotation)) {
			for (const line of rangeLineNumbers(range)) { lines.add(line); }
		}
	}
	let total = 0;
	for (const lines of perFile.values()) { total += lines.size; }
	return total;
}

function normalizeVerificationStatus(value?: string): VerificationStatus {
	return VERIFICATION_STATUSES.includes(value as VerificationStatus)
		? (value as VerificationStatus)
		: 'Untested';
}

function normalizeCaptureMethod(value?: string): CaptureMethod {
	const allowed: CaptureMethod[] = [
		'manual-entry',
		'code-watcher',
		'extension-detection',
		'vscode-chat-adapter',
		'copilot-adapter',
		'agent-hook',
		'extension-log-parser',
		'clipboard',
		'user-confirmation',
		'unknown',
	];
	return allowed.includes(value as CaptureMethod) ? (value as CaptureMethod) : 'manual-entry';
}

function normalizeProvenanceStatus(value?: string): ProvenanceStatus {
	const allowed: ProvenanceStatus[] = [
		'verified-by-user',
		'verified-by-adapter',
		'inferred-by-correlation',
		'unknown',
	];
	return allowed.includes(value as ProvenanceStatus) ? (value as ProvenanceStatus) : 'unknown';
}

function fileLabelForAnnotationUri(uriString: string): string {
	try {
		const uri = vscode.Uri.parse(uriString);
		if (uri.scheme === 'file') {
			return vscode.workspace.asRelativePath(uri);
		}
		return uri.toString();
	} catch {
		return uriString;
	}
}

// normalize tool name (avoid messy stats), while preserving custom/manual values.
function normalizeTool(tool?: string): string | undefined {
	if (!tool) {return undefined;}

	const trimmed = tool.trim();

	const map: Record<string, PredefinedTool> = {
		chatgpt: 'ChatGPT',
		gpt: 'ChatGPT',
		openai: 'ChatGPT',
		cursor: 'Cursor',
		copilot: 'Copilot',
		'github copilot': 'GitHub Copilot',
		'copilot chat': 'VS Code Chat',
		'github copilot chat': 'VS Code Chat',
		'vscode chat': 'VS Code Chat',
		'vs code chat': 'VS Code Chat',
		claude: 'Claude',
		anthropic: 'Claude',
		gemini: 'Gemini',
		'gemini cli': 'Gemini CLI',
		opencode: 'OpenCode',
		'google gemini': 'Gemini',
		continue: 'Continue',
		codeium: 'Codeium',
		cody: 'Cody',
		'sourcegraph cody': 'Cody',
		stackoverflow: 'Stack Overflow',
		'stack overflow': 'Stack Overflow',
		geeksforgeeks: 'GeeksforGeeks',
		github: 'GitHub',
		'other ai': 'Other AI',
		'unknown ai': 'Unknown AI',
		unknown: 'Unknown AI',
		other: 'Other',
	};

	const key = trimmed.toLowerCase();
	return map[key] || trimmed;
}

function computeEditRatio(original: string, edited: string): number {
	if (!original && !edited) {return 0;}

	const maxLen = Math.max(original.length, edited.length);
	if (maxLen === 0) {return 0;}

	let same = 0;
	const minLen = Math.min(original.length, edited.length);

	for (let i = 0; i < minLen; i++) {
		if (original[i] === edited[i]) {same++;}
	}

	const similarity = same / maxLen;
	return 1 - similarity;
}

function getReviewReasons(annotation: AIAnnotation): string[] {
	const reasons: string[] = [];
	if (annotation.rangeTrackingStatus === 'needs-relink') {reasons.push('Location needs relinking after rewrite');}

	if (
		annotation.verificationStatus === 'Needs review' ||
		annotation.verificationStatus === 'Untested' ||
		annotation.verificationStatus === 'Tests failed' ||
		annotation.verificationStatus === 'Not sure'
	) {
		reasons.push(annotation.verificationStatus);
	}

	if (annotation.verificationStatus !== 'Untested' && annotation.verificationClaimHash && annotation.verificationClaimHash !== hashTrackedContent(annotation.fullText)) {
		reasons.push('Manual status predates latest code');
	}

	if (!annotation.source.prompt?.trim()) {
		reasons.push('Missing prompt');
	}

	if (!annotation.source.tool?.trim() || annotation.source.tool === 'Unknown AI') {
		reasons.push('Missing source');
	}

	return reasons;
}

function buildStatsFromAnnotations(annotations: readonly AIAnnotation[]): TrackerStats {
	const totalAnnotations = annotations.length;
	// Count physical AI-assisted lines once per file. Overlapping annotations or
	// overlapping multi-ranges must not inflate the project total.
	const annotatedLines = countUniqueAnnotatedLines(annotations);
	const filesWithAnnotations = new Set(annotations.map((a) => a.uri)).size;

	const untestedRegions = annotations.filter((a) => a.verificationStatus === 'Untested').length;
	const needsReviewRegions = annotations.filter((a) => a.verificationStatus === 'Needs review').length;
	const testsFailedRegions = annotations.filter((a) => a.verificationStatus === 'Tests failed').length;
	const notSureRegions = annotations.filter((a) => a.verificationStatus === 'Not sure').length;
	const testsPassedRegions = annotations.filter((a) => a.verificationStatus === 'Tests passed').length;
	const manuallyReviewedRegions = annotations.filter((a) => a.verificationStatus === 'Manually reviewed').length;
	const missingPrompts = annotations.filter((a) => !a.source.prompt?.trim()).length;
	const missingSources = annotations.filter((a) => !a.source.tool?.trim() || a.source.tool === 'Unknown AI').length;

	const toolCounts = new Map<string, number>();
	for (const item of annotations) {
		const label = item.source.tool?.trim() || 'Unspecified tool';
		toolCounts.set(label, (toolCounts.get(label) ?? 0) + 1);
	}

	const toolsBreakdown = [...toolCounts.entries()]
		.map(([label, value]) => ({ label, value }))
		.sort((a, b) => b.value - a.value);

	const modelCounts = new Map<string, number>();
	for (const item of annotations) {
		const label = modelIdentityLabel(item.source);
		modelCounts.set(label, (modelCounts.get(label) ?? 0) + 1);
	}

	const modelsBreakdown = [...modelCounts.entries()]
		.map(([label, value]) => ({ label, value }))
		.sort((a, b) => b.value - a.value);

	const verificationCounts = new Map<string, number>();
	for (const item of annotations) {
		const label = item.verificationStatus || 'Untested';
		verificationCounts.set(label, (verificationCounts.get(label) ?? 0) + 1);
	}

	const verificationBreakdown = [...verificationCounts.entries()]
		.map(([label, value]) => ({ label, value }))
		.sort((a, b) => b.value - a.value);

	const fileMap = new Map<string, FileAiFootprint>();
	const fileLineSets = new Map<string, Set<number>>();
	for (const item of annotations) {
		let entry = fileMap.get(item.uri);
		if (!entry) {
			entry = {
				uri: item.uri,
				fileLabel: fileLabelForAnnotationUri(item.uri),
				annotationCount: 0,
				aiAssistedLines: 0,
				untestedCount: 0,
				needsReviewCount: 0,
				testsFailedCount: 0,
				notSureCount: 0,
				manuallyReviewedCount: 0,
				testsPassedCount: 0,
				missingPromptCount: 0,
				missingSourceCount: 0,
			};
			fileMap.set(item.uri, entry);
		}

		entry.annotationCount += 1;
		let fileLines = fileLineSets.get(item.uri);
		if (!fileLines) {
			fileLines = new Set<number>();
			fileLineSets.set(item.uri, fileLines);
		}
		for (const range of item.rangeTrackingStatus === 'needs-relink' ? [] : getAnnotationRanges(item)) {
			for (const line of rangeLineNumbers(range)) { fileLines.add(line); }
		}

		if (item.verificationStatus === 'Untested') {entry.untestedCount += 1;}
		if (item.verificationStatus === 'Needs review') {entry.needsReviewCount += 1;}
		if (item.verificationStatus === 'Tests failed') {entry.testsFailedCount += 1;}
		if (item.verificationStatus === 'Not sure') {entry.notSureCount += 1;}
		if (item.verificationStatus === 'Manually reviewed') {entry.manuallyReviewedCount += 1;}
		if (item.verificationStatus === 'Tests passed') {entry.testsPassedCount += 1;}
		if (!item.source.prompt?.trim()) {entry.missingPromptCount += 1;}
		if (!item.source.tool?.trim() || item.source.tool === 'Unknown AI') {entry.missingSourceCount += 1;}
	}

	for (const [uri, entry] of fileMap.entries()) {
		entry.aiAssistedLines = fileLineSets.get(uri)?.size ?? 0;
	}
	const fileBreakdown = [...fileMap.values()].sort((a, b) => a.fileLabel.localeCompare(b.fileLabel));

	let totalEditRatio = 0;
	let count = 0;
	for (const item of annotations) {
		if (item.originalText && item.fullText) {
			totalEditRatio += computeEditRatio(item.originalText, item.fullText);
			count++;
		}
	}

	return {
		totalAnnotations,
		annotatedLines,
		filesWithAnnotations,
		untestedRegions,
		needsReviewRegions,
		testsFailedRegions,
		notSureRegions,
		testsPassedRegions,
		manuallyReviewedRegions,
		missingPrompts,
		missingSources,
		toolsBreakdown,
		modelsBreakdown,
		verificationBreakdown,
		fileBreakdown,
		avgEditRatio: count > 0 ? totalEditRatio / count : 0,
	};
}

function studyLineRanges(ranges: readonly vscode.Range[]): Array<{ startLine: number; endLine: number }> {
	return ranges.map((range) => ({ startLine: range.start.line + 1, endLine: range.end.line + 1 }));
}

function studySourceFields(source: SourceMetadata): Record<string, unknown> {
	return {
		tool: source.tool,
		model: source.model,
		prompt: source.prompt,
		operationId: source.operationId,
		captureMethod: source.captureMethod,
		provenanceStatus: source.provenanceStatus,
		confidence: source.confidence,
		confirmedByUser: source.confirmedByUser,
	};
}

export class SourcePasteModel implements vscode.Disposable {
	private static STORAGE_KEY = 'vibe.annotations';
	private static EVENTS_STORAGE_KEY = 'vibe.trackerEvents.v1';

	private readonly annotationsByUri = new Map<string, AIAnnotation[]>();
	private readonly annotationIndex = new Map<string, AIAnnotation>();
	private readonly trackerEvents: TrackerEvent[] = [];
	private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
	readonly onDidChange = this._onDidChange.event;

	private nextId = 1;
	private nextEventId = 1;
	private storageWrites: Promise<void> = Promise.resolve();
	private readonly editorRevisionTimers = new Map<string, ReturnType<typeof setTimeout>>();

	private createAnnotationId(): string {
		return `annotation-${Date.now()}-${this.nextId++}-${Math.random()
			.toString(36)
			.slice(2, 8)}`;
	}

	private readonly documentBaselines = new Map<string,string>();

	rememberDocument(document: vscode.TextDocument): void {
		if (document.uri.scheme === 'file' && document.getText().length <= 2_000_000) {
			this.documentBaselines.set(document.uri.toString(), document.getText());
		}
	}

	constructor(private context: vscode.ExtensionContext, private readonly studyLog?: StudyLog) {
		this.loadFromStorage();
		this.loadEventsFromStorage();
		for (const document of vscode.workspace.textDocuments) {this.rememberDocument(document);}
	}

	dispose(): void {
		for (const timer of this.editorRevisionTimers.values()) {clearTimeout(timer);}
		this.editorRevisionTimers.clear();
		this._onDidChange.dispose();
	}

	private async saveToStorage(): Promise<void> {
		const data = Array.from(this.annotationsByUri.entries()).map(([uri, list]) => [
			uri,
			list.map((a) => ({
				id: a.id,
				uri: a.uri,
				recordedAt: a.recordedAt.toISOString(),
				textPreview: a.textPreview || '',
				fullText: a.fullText || '',
				originalText: a.originalText || '',
				isManualRange: !!a.isManualRange,
				rangeTrackingStatus: a.rangeTrackingStatus || 'tracked',
				liveProvenance: a.liveProvenance,
				verificationStatus: a.verificationStatus || 'Untested',
				verificationClaimHash: a.verificationClaimHash,
				verificationEvidence: (a.verificationEvidence || []).map((e) => ({ ...e, recordedAt: e.recordedAt.toISOString() })),
				versions: (a.versions || []).map((v) => ({
					id: v.id,
					version: v.version,
					recordedAt: v.recordedAt.toISOString(),
					textPreview: v.textPreview,
					fullText: v.fullText,
					changedText: v.changedText,
					verificationStatus: v.verificationStatus,
					origin: v.origin,
					source: v.source,
					ranges: v.ranges.map((range) => ({
						start: { line: range.start.line, character: range.start.character },
						end: { line: range.end.line, character: range.end.character },
					})),
					changedRanges: v.changedRanges.map((range) => ({
						start: { line: range.start.line, character: range.start.character },
						end: { line: range.end.line, character: range.end.character },
					})),
				})),
				source: {
					sourceType: 'ai',
					tool: a.source.tool,
					model: a.source.model,
					modelIdentity: a.source.modelIdentity,
					prompt: a.source.prompt,
					operationId: a.source.operationId,
					relatedPrompts: a.source.relatedPrompts,
					notes: a.source.notes,
					captureMethod: a.source.captureMethod,
					provenanceStatus: a.source.provenanceStatus,
					confidence: a.source.confidence,
					confirmedByUser: a.source.confirmedByUser,
				},
				ranges: getAnnotationRanges(a).map((range) => ({
					start: { line: range.start.line, character: range.start.character },
					end: { line: range.end.line, character: range.end.character },
				})),
				range: {
					start: { line: a.range.start.line, character: a.range.start.character },
					end: { line: a.range.end.line, character: a.range.end.character },
				},
				autoTrackedRange: a.autoTrackedRange
					? {
							start: {
								line: a.autoTrackedRange.start.line,
								character: a.autoTrackedRange.start.character,
							},
							end: {
								line: a.autoTrackedRange.end.line,
								character: a.autoTrackedRange.end.character,
							},
						}
					: undefined,
			})),
		]);

		const write = this.storageWrites.then(() => this.context.workspaceState.update(SourcePasteModel.STORAGE_KEY, data));
		this.storageWrites = write.catch(error => { console.error('Vibe-It annotation persistence error', error); });
		await write;
	}

	private loadFromStorage(): void {
		const data = this.context.workspaceState.get<any[]>(
			SourcePasteModel.STORAGE_KEY,
			[]
		);

		const restored = new Map<string, AIAnnotation[]>();
		const seenIds = new Set<string>();
		let maxId = 0;
		let changed = false;

		if (!Array.isArray(data)) {
			return;
		}

		for (const entry of data) {
			if (!Array.isArray(entry) || entry.length !== 2) {
				changed = true;
				continue;
			}

			const [uri, list] = entry;

			if (typeof uri !== 'string' || !Array.isArray(list)) {
				changed = true;
				continue;
			}

			const restoredList: AIAnnotation[] = [];

			for (const a of list) {
				try {
					if (!a || !a.range || !a.range.start || !a.range.end) {
						changed = true;
						continue;
					}

					let id = String(a.id || '');

					if (!id || seenIds.has(id)) {
						id = this.createAnnotationId();
						changed = true;
					}

					seenIds.add(id);

					const match = /^annotation-(\d+)$/.exec(String(a.id || ''));
					if (match) {
						maxId = Math.max(maxId, Number(match[1]));
					}

					const range = new vscode.Range(
						new vscode.Position(
							Number(a.range.start.line) || 0,
							Number(a.range.start.character) || 0
						),
						new vscode.Position(
							Number(a.range.end.line) || 0,
							Number(a.range.end.character) || 0
						)
					);

					const ranges: vscode.Range[] = Array.isArray(a.ranges) && a.ranges.length
						? a.ranges.map((stored: any) => new vscode.Range(
							new vscode.Position(Number(stored?.start?.line) || 0, Number(stored?.start?.character) || 0),
							new vscode.Position(Number(stored?.end?.line) || 0, Number(stored?.end?.character) || 0)
						))
						: [range];

					const autoTrackedRange = a.autoTrackedRange
						? new vscode.Range(
								new vscode.Position(
									Number(a.autoTrackedRange.start.line) || 0,
									Number(a.autoTrackedRange.start.character) || 0
								),
								new vscode.Position(
									Number(a.autoTrackedRange.end.line) || 0,
									Number(a.autoTrackedRange.end.character) || 0
								)
							)
						: undefined;

					const restoredVersions: AnnotationVersion[] = Array.isArray(a.versions) && a.versions.length
						? a.versions.map((v: any, index: number) => ({
							id: String(v.id || `version-restored-${index + 1}`),
							version: Number(v.version) || index + 1,
							recordedAt: v.recordedAt ? new Date(v.recordedAt) : (a.recordedAt ? new Date(a.recordedAt) : new Date()),
							ranges: Array.isArray(v.ranges) && v.ranges.length ? v.ranges.map((stored: any) => new vscode.Range(
								new vscode.Position(Number(stored?.start?.line) || 0, Number(stored?.start?.character) || 0),
								new vscode.Position(Number(stored?.end?.line) || 0, Number(stored?.end?.character) || 0)
							)) : cloneRanges(ranges),
							textPreview: v.textPreview || createTextPreview(v.fullText || ''),
							fullText: v.fullText || '',
							changedRanges: Array.isArray(v.changedRanges) ? v.changedRanges.map((stored: any) => new vscode.Range(
								new vscode.Position(Number(stored?.start?.line) || 0, Number(stored?.start?.character) || 0),
								new vscode.Position(Number(stored?.end?.line) || 0, Number(stored?.end?.character) || 0)
							)) : (Array.isArray(v.ranges) && v.ranges.length ? v.ranges.map((stored: any) => new vscode.Range(
								new vscode.Position(Number(stored?.start?.line) || 0, Number(stored?.start?.character) || 0),
								new vscode.Position(Number(stored?.end?.line) || 0, Number(stored?.end?.character) || 0)
							)) : cloneRanges(ranges)),
							changedText: typeof v.changedText === 'string' ? v.changedText : (v.fullText || ''),
							verificationStatus: normalizeVerificationStatus(v.verificationStatus),
							origin: v.origin === 'editor-unknown' ? 'editor-unknown' : v.origin === 'captured-source' ? 'captured-source' : v.origin === 'user-linked' ? 'user-linked' : 'legacy-unknown',
							source: { sourceType: 'ai', ...(v.source || {}), modelIdentity: v.origin==='editor-unknown'?undefined:validateModelIdentity(v.source?.modelIdentity) },
						}))
						: [];

					// Older tracker builds saved only the complete snapshot for every version.
					// For legacy single-range versions, reconstruct changed line runs by diffing
					// the previous and current snapshots so existing history is more informative.
					for (let versionIndex = 1; versionIndex < restoredVersions.length; versionIndex += 1) {
						const rawVersion = a.versions?.[versionIndex];
						if (Array.isArray(rawVersion?.changedRanges)) { continue; }
						const previous = restoredVersions[versionIndex - 1];
						const current = restoredVersions[versionIndex];
						if (current.ranges.length !== 1 || !previous.fullText || !current.fullText || previous.fullText === current.fullText) { continue; }
						const runs = changedLineRuns(previous.fullText, current.fullText);
						if (!runs.length) { continue; }
						const baseLine = current.ranges[0].start.line;
						const currentLines = current.fullText.split(/\r?\n/);
						current.changedRanges = runs.map((run) => new vscode.Range(
							new vscode.Position(baseLine + run.startLine, 0),
							new vscode.Position(baseLine + run.endLine, Number.MAX_SAFE_INTEGER)
						));
						current.changedText = runs
							.map((run) => currentLines.slice(run.startLine, run.endLine + 1).join('\n'))
							.join('\n\n');
					}

					const item: AIAnnotation = {
						...a,
						id,
						uri,
						fullText: a.fullText || '',
						originalText: a.originalText || a.fullText || '',
						textPreview: a.textPreview || createTextPreview(a.fullText || ''),
						recordedAt: a.recordedAt ? new Date(a.recordedAt) : new Date(),
						range: boundingRange(ranges),
						ranges,
						autoTrackedRange,
						rangeTrackingStatus: a.rangeTrackingStatus === 'needs-relink' ? 'needs-relink' : 'tracked',
						liveProvenance: a.liveProvenance===undefined?undefined:(validLiveProvenance(a.liveProvenance)??{hash:'0'.repeat(64),spans:[]}),
						verificationStatus: normalizeVerificationStatus(a.verificationStatus),
						source: {
							sourceType: 'ai',
							tool: a.source?.tool,
							model: a.source?.model,
							modelIdentity: validateModelIdentity(a.source?.modelIdentity),
							prompt: a.source?.prompt,
							operationId: typeof a.source?.operationId === 'string' ? a.source.operationId : undefined,
							relatedPrompts: Array.isArray(a.source?.relatedPrompts) ? a.source.relatedPrompts.filter((op: any) => op && typeof op.operationId === 'string' && typeof op.prompt === 'string').slice(0, 8).map((op: any) => ({operationId:op.operationId,prompt:op.prompt,model:typeof op.model === 'string' ? op.model : undefined})) : undefined,
							notes: a.source?.notes,
							captureMethod: normalizeCaptureMethod(a.source?.captureMethod),
							provenanceStatus: normalizeProvenanceStatus(a.source?.provenanceStatus),
							confidence:
								typeof a.source?.confidence === 'number'
									? Math.max(0, Math.min(1, a.source.confidence))
									: 0,
							confirmedByUser:
								typeof a.source?.confirmedByUser === 'boolean'
									? a.source.confirmedByUser
									: false,
						},
						verificationClaimHash: typeof a.verificationClaimHash === 'string' ? a.verificationClaimHash : undefined,
						verificationEvidence: Array.isArray(a.verificationEvidence) ? a.verificationEvidence.filter((e: any) => e && e.kind === 'vscode-task' && ['passed', 'failed', 'unknown'].includes(e.outcome) && typeof e.contentHash === 'string').map((e: any) => ({ ...e, recordedAt: new Date(e.recordedAt), coverage: 'not-established' as const })) : [],
						versions: restoredVersions,
					};
					if (!item.versions.length) {
						item.versions = [makeVersion(1, ranges, item.originalText || item.fullText, item.verificationStatus, item.source, item.recordedAt)];
						changed = true;
					} else {
						// Version 1 represents the complete code snapshot from when the
						// annotation was first created. Older builds could persist a
						// shortened Version 1 snapshot; repair it from originalText,
						// which is intentionally immutable.
						const firstVersion = item.versions.find((version) => version.version === 1) ?? item.versions[0];
						if (firstVersion && item.originalText && firstVersion.fullText !== item.originalText) {
							firstVersion.fullText = item.originalText;
							firstVersion.textPreview = createTextPreview(item.originalText);
							changed = true;
						}
					}

					restoredList.push(item);
				} catch {
					changed = true;
					continue;
				}
			}

			restored.set(uri, restoredList);
		}

		this.annotationsByUri.clear();
		this.annotationIndex.clear();

		for (const [uri, list] of restored.entries()) {
			this.annotationsByUri.set(uri, list);

			for (const item of list) {
				this.annotationIndex.set(item.id, item);
			}
		}

		this.nextId = Math.max(this.nextId, maxId + 1);

		if (changed) {
			void this.saveToStorage();
		}
	}

	private loadEventsFromStorage(): void {
		const data = this.context.workspaceState.get<TrackerEvent[]>(
			SourcePasteModel.EVENTS_STORAGE_KEY,
			[]
		);
		if (Array.isArray(data)) {
			this.trackerEvents.splice(0, this.trackerEvents.length, ...data);
		}
	}

	private async saveEventsToStorage(): Promise<void> {
		await this.context.workspaceState.update(SourcePasteModel.EVENTS_STORAGE_KEY, this.trackerEvents);
	}

	async addTrackerEvent(event: Omit<TrackerEvent, 'id' | 'timestamp'>): Promise<TrackerEvent> {
		const fullEvent: TrackerEvent = {
			...event,
			id: `event-${Date.now()}-${this.nextEventId++}-${Math.random().toString(36).slice(2, 8)}`,
			timestamp: new Date().toISOString(),
		};

		this.trackerEvents.push(fullEvent);
		if (this.trackerEvents.length > 1000) {
			this.trackerEvents.splice(0, this.trackerEvents.length - 1000);
		}
		await this.saveEventsToStorage();
		return fullEvent;
	}

	private logStudyEvent(type: string, annotation: AIAnnotation, fields: Record<string, unknown> = {}): void {
		this.studyLog?.append(type, { annotation: annotation.id, ...fields }, vscode.Uri.parse(annotation.uri));
	}

	getTrackerEvents(): readonly TrackerEvent[] {
		return this.trackerEvents;
	}

	getAnnotations(uri: vscode.Uri): readonly AIAnnotation[] {
		return this.annotationsByUri.get(uri.toString()) ?? [];
	}

	getAllAnnotations(): readonly AIAnnotation[] {
		return Array.from(this.annotationsByUri.values()).flat();
	}

	getAnnotationsByUri(): ReadonlyMap<string, readonly AIAnnotation[]> {
		return this.annotationsByUri;
	}

	getAnnotatedFiles(): Array<{ uri: string; count: number }> {
		return Array.from(this.annotationsByUri.entries())
			.filter(([, annotations]) => annotations.length > 0)
			.map(([uri, annotations]) => ({
				uri,
				count: annotations.length,
			}))
			.sort((a, b) => fileLabelForAnnotationUri(a.uri).localeCompare(fileLabelForAnnotationUri(b.uri)));
	}

	getProjectStats(): TrackerStats {
		return buildStatsFromAnnotations(this.getAllAnnotations());
	}

	getStatsForUris(uris: readonly string[]): TrackerStats {
		const selected = new Set(uris);
		return buildStatsFromAnnotations(this.getAllAnnotations().filter((annotation) => selected.has(annotation.uri)));
	}

	getStats(uri: vscode.Uri): TrackerStats {
		return buildStatsFromAnnotations(this.getAnnotations(uri));
	}

	getReviewQueue(): AIAnnotation[] {
		return this.getAllAnnotations().filter((annotation) => getReviewReasons(annotation).length > 0);
	}

	getReviewReasons(annotation: AIAnnotation): string[] {
		return getReviewReasons(annotation);
	}

	getAnnotationById(annotationId: string): AIAnnotation | undefined {
		return this.annotationIndex.get(annotationId);
	}

	async addAnnotation(
		uri: vscode.Uri,
		rangeOrRanges: vscode.Range | readonly vscode.Range[],
		text: string,
		metadata: SourceMetadata,
		preciseSpans?: readonly OffsetSpan[],
		continuityOnly=false
	): Promise<void> {
		const key = uri.toString();

		const document = vscode.workspace.textDocuments.find(
			(doc: vscode.TextDocument) => doc.uri.toString() === key
		);

		if (!document || !shouldTrackDocument(document)) {
			return;
		}

		let list = this.annotationsByUri.get(key);
		if (!list) {
			list = [];
			this.annotationsByUri.set(key, list);
		}

		const inputRanges = Array.isArray(rangeOrRanges) ? [...rangeOrRanges] : [rangeOrRanges];
		const ranges = inputRanges
			.map((range) => new vscode.Range(range.start, range.end))
			.sort((a, b) => a.start.compareTo(b.start) || a.end.compareTo(b.end));
		if (!ranges.length) { return; }
		const range = boundingRange(ranges);

		const captureMethod = normalizeCaptureMethod(metadata.captureMethod);
		const confirmedByUser = metadata.confirmedByUser ?? (captureMethod === 'manual-entry' || captureMethod === 'user-confirmation');
		const provenanceStatus = metadata.provenanceStatus
			? normalizeProvenanceStatus(metadata.provenanceStatus)
			: confirmedByUser
				? 'verified-by-user'
				: 'inferred-by-correlation';

		const annotation: AIAnnotation = {
			id: this.createAnnotationId(),
			uri: key,
			liveProvenance: preciseSpans===undefined?undefined:{hash:hashTrackedContent(document.getText()),spans:visibleSpans(document.getText(),preciseSpans),...(continuityOnly?{continuityOnly:true}:{})},
			range,
			ranges,
			recordedAt: new Date(),
			textPreview: createTextPreview(text),
			originalText: text,
			fullText: text,
			verificationStatus: normalizeVerificationStatus(metadata.verificationStatus),
			source: {
				sourceType: 'ai',
				tool: normalizeTool(metadata.tool),
				model: metadata.model?.trim() || undefined,
				modelIdentity: validateModelIdentity(metadata.modelIdentity),
				prompt: metadata.prompt?.trim() || undefined,
				operationId: typeof metadata.operationId === 'string' ? metadata.operationId.slice(0, 1024) : undefined,
				relatedPrompts: metadata.relatedPrompts,
				notes: metadata.notes?.trim() || undefined,
				captureMethod,
				provenanceStatus,
				confidence: typeof metadata.confidence === 'number' ? Math.max(0, Math.min(1, metadata.confidence)) : (confirmedByUser ? 1 : 0),
				confirmedByUser,
			},
			versions: [],
			verificationEvidence: [],
		};
		annotation.versions = [makeVersion(1, ranges, text, annotation.verificationStatus, annotation.source, annotation.recordedAt)];

		list.push(annotation);
		this.annotationIndex.set(annotation.id, annotation);

		await this.saveToStorage();
		await this.addTrackerEvent({
			type: 'annotation-created',
			uri: key,
			relativePath: fileLabelForAnnotationUri(key),
			startLine: annotation.range.start.line + 1,
			endLine: annotation.range.end.line + 1,
			insertedText: annotation.fullText,
			tool: annotation.source.tool,
			prompt: annotation.source.prompt,
			captureMethod: annotation.source.captureMethod,
			provenanceStatus: annotation.source.provenanceStatus,
			confidence: annotation.source.confidence,
			verificationStatus: annotation.verificationStatus,
			linkedAnnotationId: annotation.id,
		});
		this.logStudyEvent('annotation-created', annotation, {
			version: 1,
			ranges: studyLineRanges(annotation.ranges),
			code: annotation.fullText,
			...studySourceFields(annotation.source),
			verificationStatus: annotation.verificationStatus,
		});
		this._onDidChange.fire(uri);
	}

	/** Remove lines claimed by a different confirmed source, preserving the original
	 * record and immutable versions. Fully displaced contributions become historical. */
	async detachOwnership(annotationId:string,document:vscode.TextDocument,changes:readonly vscode.Range[],preciseCuts?:readonly OffsetSpan[]):Promise<void>{
		const annotation=this.annotationIndex.get(annotationId);
		if(!annotation||annotation.rangeTrackingStatus==='needs-relink'||!changes.length)return;
		if(annotation.liveProvenance){
			const text=document.getText(),originals=getCurrentLiveSpans(annotation,text);
			const cuts=preciseCuts??changes.flatMap(r=>{const start=positionOffset(text,r.start),end=positionOffset(text,r.end);return start!==undefined&&end!==undefined?[{start,end}]:[];});
			const remaining=subtractSpans(originals,cuts);
			if(JSON.stringify(originals)===JSON.stringify(remaining))return;
			const timer=this.editorRevisionTimers.get(annotationId);if(timer){clearTimeout(timer);this.editorRevisionTimers.delete(annotationId);}
			this.applyLiveSpans(annotation,document,remaining);
			await this.saveToStorage();this._onDidChange.fire(document.uri);return;
		}
		const lines=(r:vscode.Range)=>({startLine:r.start.line,endLine:r.end.character===0&&r.end.line>r.start.line?r.end.line-1:r.end.line});
		const originals=getAnnotationRanges(annotation);
		const cuts=changes.map(lines);
		const remaining=subtractOwnedLines(originals.map(lines),cuts);
		if(JSON.stringify(remaining)===JSON.stringify(originals.map(lines)))return;
		const timer=this.editorRevisionTimers.get(annotationId);
		if(timer){clearTimeout(timer);this.editorRevisionTimers.delete(annotationId);}
		const latest=annotation.versions.at(-1);
		if(!remaining.length){annotation.rangeTrackingStatus='needs-relink';annotation.fullText=latest?.fullText??annotation.originalText;}
		else{
			annotation.ranges=remaining.map(r=>new vscode.Range(r.startLine,0,r.endLine,document.lineAt(r.endLine).text.length));
			annotation.range=boundingRange(annotation.ranges);
			annotation.fullText=joinRangeText(document,annotation.ranges);
			annotation.verificationStatus='Untested';
		}
		annotation.textPreview=createTextPreview(annotation.fullText);
		await this.saveToStorage();
		this._onDidChange.fire(document.uri);
	}

	async appendAnnotationVersion(
		annotationId: string,
		ranges: readonly vscode.Range[],
		text: string,
		metadata: SourceMetadata,
		changedRanges: readonly vscode.Range[] = ranges,
		changedText: string = text,
		preciseSpans?: readonly OffsetSpan[]
	): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation || !ranges.length) { return; }
		const source: SourceMetadata = {
			sourceType: 'ai',
			tool: normalizeTool(metadata.tool),
			model: metadata.model?.trim() || undefined,
			modelIdentity: validateModelIdentity(metadata.modelIdentity),
			prompt: metadata.prompt?.trim() || undefined,
			operationId: typeof metadata.operationId === 'string' ? metadata.operationId.slice(0, 1024) : undefined,
			relatedPrompts: metadata.relatedPrompts,
			// Notes belong to the contribution, not to the most recent AI tool call.
			// A follow-up Claude edit must not silently erase the developer's notes.
			notes: metadata.notes?.trim() || annotation.source.notes,
			captureMethod: normalizeCaptureMethod(metadata.captureMethod),
			provenanceStatus: normalizeProvenanceStatus(metadata.provenanceStatus),
			confidence: typeof metadata.confidence === 'number' ? Math.max(0, Math.min(1, metadata.confidence)) : (metadata.confirmedByUser ? 1 : 0),
			confirmedByUser: metadata.confirmedByUser ?? false,
		};
		const status = normalizeVerificationStatus(metadata.verificationStatus);
		annotation.versions = annotation.versions || [];
		const editorTimer = this.editorRevisionTimers.get(annotationId);
		if (editorTimer) { clearTimeout(editorTimer); this.editorRevisionTimers.delete(annotationId); }
		const latest = annotation.versions[annotation.versions.length - 1];
		// A disk/agent operation may be recorded after the fallback timer fired.
		// Reconcile ONLY when the captured snapshot exactly matches the unknown
		// revision. Different content or an intervening edit must retain its history.
		if (latest?.origin === 'editor-unknown' && latest.fullText === text) {
			latest.origin = 'captured-source';
			latest.source = cloneSource(source);
			latest.changedRanges = cloneRanges(changedRanges);
			latest.changedText = changedText;
			latest.verificationStatus = status;
		} else {
			annotation.versions.push(makeVersion(annotation.versions.length + 1, ranges, text, status, source, new Date(), changedRanges, changedText));
		}
		if(preciseSpans!==undefined&&annotation.liveProvenance){
			const document=vscode.workspace.textDocuments.find(d=>d.uri.toString()===annotation.uri);
			if(document){const text=document.getText();annotation.liveProvenance={hash:hashTrackedContent(text),spans:visibleSpans(text,mergeSpans([...getCurrentLiveSpans(annotation,text),...preciseSpans]))};}
		}
		annotation.ranges = cloneRanges(ranges);
		annotation.rangeTrackingStatus = 'tracked';
		annotation.range = boundingRange(annotation.ranges);
		annotation.fullText = text;
		annotation.textPreview = createTextPreview(text);
		annotation.source = source;
		annotation.verificationStatus = status;
		await this.saveToStorage();
		await this.addTrackerEvent({
			type: 'annotation-version',
			uri: annotation.uri,
			relativePath: fileLabelForAnnotationUri(annotation.uri),
			startLine: annotation.range.start.line + 1,
			endLine: annotation.range.end.line + 1,
			insertedText: text,
			tool: source.tool,
			prompt: source.prompt,
			captureMethod: source.captureMethod,
			provenanceStatus: source.provenanceStatus,
			confidence: source.confidence,
			verificationStatus: status,
			linkedAnnotationId: annotation.id,
		});
		this.logStudyEvent('annotation-version', annotation, {
			version: annotation.versions.length,
			ranges: studyLineRanges(annotation.ranges),
			code: text,
			changedRanges: studyLineRanges(changedRanges),
			changedCode: changedText,
			...studySourceFields(source),
			verificationStatus: status,
		});
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
	}

	async updateAnnotation(annotationId: string, metadata: SourceMetadata): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation) {
			return;
		}

		const captureMethod = normalizeCaptureMethod(metadata.captureMethod ?? annotation.source.captureMethod ?? 'user-confirmation');
		const confirmedByUser = metadata.confirmedByUser ?? true;
		const provenanceStatus = metadata.provenanceStatus
			? normalizeProvenanceStatus(metadata.provenanceStatus)
			: confirmedByUser
				? 'verified-by-user'
				: normalizeProvenanceStatus(annotation.source.provenanceStatus);

		annotation.source = {
			sourceType: 'ai',
			tool: normalizeTool(metadata.tool),
			model: metadata.model?.trim() || undefined,
			modelIdentity: validateModelIdentity(metadata.modelIdentity) ?? (normalizeTool(metadata.tool)===annotation.source.tool && (metadata.model?.trim()||undefined)===annotation.source.model?validateModelIdentity(annotation.source.modelIdentity):undefined),
			prompt: metadata.prompt?.trim() || undefined,
			operationId: metadata.operationId ?? annotation.source.operationId,
			relatedPrompts: metadata.relatedPrompts ?? annotation.source.relatedPrompts,
			notes: metadata.notes?.trim() || undefined,
			captureMethod,
			provenanceStatus,
			confidence: typeof metadata.confidence === 'number' ? Math.max(0, Math.min(1, metadata.confidence)) : annotation.source.confidence ?? 1,
			confirmedByUser,
		};

		if (metadata.verificationStatus) {
			annotation.verificationStatus = normalizeVerificationStatus(metadata.verificationStatus);
		}

		await this.saveToStorage();
		await this.addTrackerEvent({
			type: 'annotation-updated',
			uri: annotation.uri,
			relativePath: fileLabelForAnnotationUri(annotation.uri),
			startLine: annotation.range.start.line + 1,
			endLine: annotation.range.end.line + 1,
			tool: annotation.source.tool,
			prompt: annotation.source.prompt,
			captureMethod: annotation.source.captureMethod,
			provenanceStatus: annotation.source.provenanceStatus,
			confidence: annotation.source.confidence,
			verificationStatus: annotation.verificationStatus,
			linkedAnnotationId: annotation.id,
		});
		this.logStudyEvent('annotation-updated', annotation, {
			...studySourceFields(annotation.source),
			notes: annotation.source.notes,
			verificationStatus: annotation.verificationStatus,
		});
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
	}

	/** Store an actual task result, not a user-selected status. Applicability is intentionally unproven. */
	async recordTaskEvidence(annotationId: string, taskName: string, outcome: 'passed' | 'failed' | 'unknown', contentHash: string): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation) {return;}
		annotation.verificationEvidence ||= [];
		annotation.verificationEvidence.push({
			id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
			recordedAt: new Date(), kind: 'vscode-task', taskName: taskName.slice(0, 300),
			outcome, contentHash, coverage: 'not-established',
		});
		await this.saveToStorage();
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
	}

	/** Editing a note must not turn an inferred source into user-confirmed provenance. */
	async updateAnnotationNotes(annotationId: string, notes: string): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation) {return;}
		annotation.source.notes = notes.trim().slice(0, 20000) || undefined;
		await this.saveToStorage();
		await this.addTrackerEvent({ type: 'annotation-updated', uri: annotation.uri, linkedAnnotationId: annotationId });
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
	}

	/** Coalesce rapid editor events into one revision; origin is deliberately unknown. */
	private scheduleEditorRevision(annotationId: string): void {
		const existing = this.editorRevisionTimers.get(annotationId);
		if (existing) {clearTimeout(existing);}
		this.editorRevisionTimers.set(annotationId, setTimeout(() => {
			this.editorRevisionTimers.delete(annotationId);
			void this.flushEditorRevision(annotationId);
		// The Claude correlation worker waits for an edit burst to settle before
		// writing its verified AI revision. Do not persist a competing unknown
		// editor revision first; appendAnnotationVersion cancels this timer.
		}, 9500));
	}

	private async flushEditorRevision(annotationId: string): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation || !annotation.versions.length) {return;}
		const previous = annotation.versions[annotation.versions.length - 1];
		if (previous.fullText === annotation.fullText) {return;}
		// Editor events do not establish whether a human, formatter or agent caused an edit.
		const version = makeVersion(annotation.versions.length + 1, annotation.ranges, annotation.fullText, annotation.verificationStatus, annotation.source);
		version.origin = 'editor-unknown';
		delete version.source.modelIdentity;
		version.changedText = annotation.fullText;
		annotation.versions.push(version);
		await this.saveToStorage();
		await this.addTrackerEvent({ type: 'annotation-version', uri: annotation.uri, linkedAnnotationId: annotation.id, provenanceStatus: 'unknown', captureMethod: 'unknown' });
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
	}

	/** Human-attested prompt for an unattributed revision. No automatic agent claim is made. */
	async linkPromptToUnknownRevision(annotationId: string, version: number, prompt: string): Promise<boolean> {
		const annotation = this.annotationIndex.get(annotationId);
		const revision = annotation?.versions.find(v => v.version === version);
		if (!annotation || !revision || revision.origin !== 'editor-unknown' || !prompt.trim() || prompt.length > 20000) {return false;}
		revision.origin = 'user-linked';
		revision.source = {
			sourceType: 'ai',
			tool: 'Claude',
			prompt: prompt.trim(),
			captureMethod: 'user-confirmation',
			provenanceStatus: 'verified-by-user',
			confirmedByUser: true,
			confidence: 1,
		};
		// If this is the current snapshot, update only provenance; do not rewrite
		// earlier versions or create a new code snapshot.
		if (annotation.versions[annotation.versions.length - 1] === revision && annotation.fullText === revision.fullText) {
			annotation.source = cloneSource(revision.source);
		}
		await this.saveToStorage();
		await this.addTrackerEvent({type:'annotation-updated',uri:annotation.uri,linkedAnnotationId:annotation.id,
			captureMethod:'user-confirmation',provenanceStatus:'verified-by-user',tool:'Claude'});
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
		return true;
	}

	async updateVerificationStatus(annotationId: string, status: VerificationStatus): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation) {
			return;
		}

		annotation.verificationStatus = normalizeVerificationStatus(status);
		annotation.verificationClaimHash = hashTrackedContent(annotation.fullText);
		await this.saveToStorage();
		await this.addTrackerEvent({
			type: 'verification-updated',
			uri: annotation.uri,
			relativePath: fileLabelForAnnotationUri(annotation.uri),
			startLine: annotation.range.start.line + 1,
			endLine: annotation.range.end.line + 1,
			tool: annotation.source.tool,
			captureMethod: 'user-confirmation',
			provenanceStatus: annotation.source.provenanceStatus,
			confidence: annotation.source.confidence,
			verificationStatus: annotation.verificationStatus,
			linkedAnnotationId: annotation.id,
		});
		this.logStudyEvent('verification-updated', annotation, {
			verificationStatus: annotation.verificationStatus,
		});
		this._onDidChange.fire(vscode.Uri.parse(annotation.uri));
	}

	/** Explicit repair for older releases that expanded several annotations to a whole-file range. */
	async repairAnnotationLocations(uri: vscode.Uri): Promise<{ repaired: number; unchanged: number; unresolved: number }> {
		const annotations = this.getAnnotations(uri);
		const document = await vscode.workspace.openTextDocument(uri);
		let repaired = 0, unchanged = 0, unresolved = 0;
		for (const annotation of annotations) {
			if(annotation.liveProvenance){if(getCurrentLiveSpans(annotation,document.getText()).length){unchanged++;}else{unresolved++;}continue;}
			const source = annotation.originalText || annotation.versions[0]?.fullText || '';
			if (!source.trim()) {unresolved++;continue;}
			const count = source.split(/\r?\n/).length;
			const result = relocateAfterRewrite(source, document.getText(), [{startLine:0,endLine:count-1}]);
			if (result.status !== 'tracked') {
				// Do not discard the previous snapshot or claim an arbitrary location.
				annotation.rangeTrackingStatus = 'needs-relink';
				unresolved++;
				continue;
			}
			const proposal = result.ranges[0];
			const previous = annotation.range;
			if (previous.start.line === proposal.startLine && previous.end.line === proposal.endLine && annotation.rangeTrackingStatus !== 'needs-relink') {
				unchanged++;
				continue;
			}
			const success = await this.updateAnnotationRanges(annotation.id, result.ranges);
			if (success) {repaired++;} else {unresolved++;}
		}
		await this.saveToStorage();
		this._onDidChange.fire(uri);
		return {repaired,unchanged,unresolved};
	}

	async updateAnnotationRanges(
		annotationId: string,
		lineRanges: Array<{ startLine: number; endLine: number }>
	): Promise<boolean> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation || !lineRanges.length) { return false; }
		const uri = vscode.Uri.parse(annotation.uri);
		let document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === annotation.uri);
		if (!document) { try { document = await vscode.workspace.openTextDocument(uri); } catch { return false; } }
		if (!shouldTrackDocument(document) || document.lineCount === 0) { return false; }
		const ranges = lineRanges.map(({ startLine, endLine }) => {
			const safeStart = Math.max(0, Math.min(document!.lineCount - 1, Math.floor(startLine)));
			const safeEnd = Math.max(safeStart, Math.min(document!.lineCount - 1, Math.floor(endLine)));
			return new vscode.Range(new vscode.Position(safeStart, 0), new vscode.Position(safeEnd, document!.lineAt(safeEnd).text.length));
		}).sort((a, b) => a.start.compareTo(b.start) || a.end.compareTo(b.end));
		annotation.autoTrackedRange = new vscode.Range(annotation.range.start, annotation.range.end);
		annotation.ranges = ranges;
		annotation.range = boundingRange(ranges);
		annotation.isManualRange = true;
		delete annotation.liveProvenance;
		annotation.rangeTrackingStatus = 'tracked';
		annotation.fullText = joinRangeText(document, ranges);
		annotation.textPreview = createTextPreview(annotation.fullText);
		await this.saveToStorage();
		this.logStudyEvent('annotation-lines-changed', annotation, { ranges: studyLineRanges(ranges) });
		this._onDidChange.fire(uri);
		return true;
	}

	/** Developer-approved exact relocation. Unlike line-only repair, this preserves
	 * character offsets and the original text/versions, never inventing new AI history. */
	async relinkAnnotationExactRange(annotationId:string, position:{startLine:number;startCharacter:number;endLine:number;endCharacter:number}):Promise<boolean> {
		const annotation=this.annotationIndex.get(annotationId);
		if(!annotation || getAnnotationRanges(annotation).length!==1){return false;}
		const uri=vscode.Uri.parse(annotation.uri);
		const document=await vscode.workspace.openTextDocument(uri);
		if(!shouldTrackDocument(document) || position.startLine<0 || position.endLine>=document.lineCount ||
			position.endLine<position.startLine || ![position.startLine,position.endLine,position.startCharacter,position.endCharacter].every(Number.isSafeInteger)) {return false;}
		if(position.startCharacter<0 || position.endCharacter<0 ||
			position.startCharacter>document.lineAt(position.startLine).text.length ||
			position.endCharacter>document.lineAt(position.endLine).text.length ||
			(position.startLine===position.endLine && position.endCharacter<position.startCharacter)){return false;}
		const range=new vscode.Range(new vscode.Position(position.startLine,position.startCharacter),new vscode.Position(position.endLine,position.endCharacter));
		if(document.getText(range).replace(/\r\n?/g,'\n')!==annotation.fullText.replace(/\r\n?/g,'\n')){return false;}
		annotation.autoTrackedRange=new vscode.Range(annotation.range.start,annotation.range.end);
		annotation.ranges=[range];annotation.range=range;annotation.isManualRange=true;
		delete annotation.liveProvenance;
		annotation.rangeTrackingStatus='tracked';
		await this.saveToStorage();
		this._onDidChange.fire(uri);
		return true;
	}

	async updateAnnotationRange(annotationId: string, startLine: number, endLine: number): Promise<boolean> {
		return this.updateAnnotationRanges(annotationId, [{ startLine, endLine }]);
	}

	async deleteAnnotation(annotationId: string): Promise<void> {
		const annotation = this.annotationIndex.get(annotationId);
		if (!annotation) {
			return;
		}

		const key = annotation.uri;
		const list = this.annotationsByUri.get(key);
		if (!list) {
			return;
		}

		const nextList = list.filter((item) => item.id !== annotationId);
		this.annotationsByUri.set(key, nextList);
		this.annotationIndex.delete(annotationId);

		await this.saveToStorage();
		await this.addTrackerEvent({
			type: 'annotation-deleted',
			uri: key,
			relativePath: fileLabelForAnnotationUri(key),
			startLine: annotation.range.start.line + 1,
			endLine: annotation.range.end.line + 1,
			tool: annotation.source.tool,
			captureMethod: annotation.source.captureMethod,
			provenanceStatus: annotation.source.provenanceStatus,
			confidence: annotation.source.confidence,
			verificationStatus: annotation.verificationStatus,
			linkedAnnotationId: annotation.id,
		});
		this.logStudyEvent('annotation-deleted', annotation);
		this._onDidChange.fire(vscode.Uri.parse(key));
	}

	/** Preserve annotation IDs and metadata when a source file is renamed in VS Code. */
	async renameAnnotations(oldUri: vscode.Uri, newUri: vscode.Uri): Promise<void> {
		const oldKey = oldUri.toString();
		const newKey = newUri.toString();
		if (oldKey === newKey) {return;}
		const changes = [...this.annotationsByUri.entries()]
			.map(([key, entries]) => ({key, entries, target: relocateUri(key, oldKey, newKey)}))
			.filter((x): x is {key:string; entries:AIAnnotation[]; target:string} => !!x.target);
		if (!changes.length) {return;}
		for(const {key,entries,target} of changes) {
			const existing = this.annotationsByUri.get(target) || [];
			for(const annotation of entries) {annotation.uri = target;}
			this.annotationsByUri.delete(key);
			this.annotationsByUri.set(target,[...existing,...entries.filter(x=>!existing.some(y=>x.id===y.id))]);
		}
		await this.saveToStorage();
		for(const {key,target} of changes) {
			this._onDidChange.fire(vscode.Uri.parse(key));
			this._onDidChange.fire(vscode.Uri.parse(target));
		}
	}

	async clearAnnotationsForUri(uri: vscode.Uri): Promise<void> {
		const key = uri.toString();
		const list = this.annotationsByUri.get(key) ?? [];

		for (const item of list) {
			this.annotationIndex.delete(item.id);
			this.logStudyEvent('annotation-deleted', item, { reason: 'cleared-file' });
		}

		this.annotationsByUri.set(key, []);

		await this.saveToStorage();
		this._onDidChange.fire(uri);
	}

	private applyLiveSpans(annotation:AIAnnotation,document:vscode.TextDocument,spans:readonly OffsetSpan[]):void{
		const text=document.getText();const visible=visibleSpans(text,spans);
		annotation.liveProvenance={hash:hashTrackedContent(text),spans:visible,...(annotation.liveProvenance?.continuityOnly?{continuityOnly:true}:{})};
		const lines=lineRunsForSpans(text,visible);
		if(!lines.length){annotation.rangeTrackingStatus='needs-relink';return;}
		annotation.ranges=lines.map(r=>new vscode.Range(r.startLine,0,r.endLine,document.lineAt(r.endLine).text.length));
		annotation.range=boundingRange(annotation.ranges);annotation.rangeTrackingStatus='tracked';
		annotation.fullText=joinRangeText(document,annotation.ranges);annotation.textPreview=createTextPreview(annotation.fullText);
	}

	/** Synchronize a disk-only edit when VS Code never emitted a document change.
	 * The original on-disk text is necessary: a document opened after Claude's
	 * write already contains the new text and cannot supply the prior positions.
	 */
	async reconcileExternalDocumentChange(document: vscode.TextDocument, beforeText: string): Promise<void> {
		const after = document.getText();
		const key = document.uri.toString();
		if (beforeText === after || beforeText.length > 2_000_000 || after.length > 2_000_000) {return;}
		if (!this.getAnnotations(document.uri).length) {
			this.documentBaselines.set(key, after);
			return;
		}
		const lines = beforeText.split(/\r?\n/);
		const last = lines.length - 1;
		const wholeFile: vscode.TextDocumentContentChangeEvent = {
			range: new vscode.Range(0,0,last,lines[last].length),
			rangeOffset: 0,
			rangeLength: beforeText.length,
			text: after,
		};
		this.documentBaselines.set(key, beforeText);
		await this.updateAnnotationsForDocumentChange(document,[wholeFile],true);
	}

	/** Apply one VS Code document event exactly once. Changes share the pre-event coordinates. */
	async updateAnnotationsForDocumentChange(
		document: vscode.TextDocument,
		changes: readonly vscode.TextDocumentContentChangeEvent[],
		forceFullRelocation = false
	): Promise<void> {
		const key = document.uri.toString();
		const annotations = this.annotationsByUri.get(key);
		const before = this.documentBaselines.get(key);
		const after = document.getText();
		if (after.length <= 2_000_000) {this.documentBaselines.set(key, after);} else {this.documentBaselines.delete(key);}
		if (!annotations?.length || !changes.length) {return;}

		const maxLine = Math.max(0, document.lineCount - 1);
		const clamp = (range: vscode.Range) => {
			const start = Math.max(0,Math.min(maxLine,range.start.line));
			const end = Math.max(start,Math.min(maxLine,range.end.line));
			return new vscode.Range(start, Math.min(range.start.character, document.lineAt(start).text.length),
				end, Math.min(range.end.character, document.lineAt(end).text.length));
		};
		const orderedChanges = [...changes].sort((a,b) => b.range.start.compareTo(a.range.start));
		// Broad replacements invalidate the old location of many distinct annotations.
		// Never assign their complete replacement text to every overlapping range.
		const broadRewrite = forceFullRelocation || changes.some(change => {
			if (change.range.isEmpty || !change.text) {return false;}
			const overlaps = annotations.filter(a => getAnnotationRanges(a).some(r =>
				change.range.start.isBeforeOrEqual(r.start) && change.range.end.isAfterOrEqual(r.end))).length;
			return overlaps >= 2 || (overlaps >= 1 && change.range.end.line - change.range.start.line >= 12);
		});
		const remaining: AIAnnotation[] = [];
		const hasPrecise=annotations.some(a=>a.liveProvenance);
		const beforeHash=hasPrecise&&before!==undefined?hashTrackedContent(before):undefined;
		const afterHash=hasPrecise?hashTrackedContent(after):undefined;
		const preciseDelta=hasPrecise&&before!==undefined?(editorDelta(before,after,changes)??fineDelta(before,after)):undefined;
		for (const annotation of annotations) {
			if(annotation.liveProvenance){
				if(annotation.liveProvenance.hash!==afterHash){
					const surviving=preciseDelta&&annotation.liveProvenance.hash===beforeHash?projectSpans(annotation.liveProvenance.spans,preciseDelta):[];
					this.applyLiveSpans(annotation,document,surviving);
					if(annotation.rangeTrackingStatus!=='needs-relink'&&annotation.versions.at(-1)?.fullText!==annotation.fullText)this.scheduleEditorRevision(annotation.id);
				}
				remaining.push(annotation);continue;
			}
			if (broadRewrite) {
				const result = relocateAfterRewrite(before || '', after, getAnnotationRanges(annotation).map(r => ({
					startLine:r.start.line,
					endLine:r.end.character === 0 && r.end.line>r.start.line ? r.end.line-1 : r.end.line,
				})));
				if (result.status === 'needs-relink') {
					annotation.rangeTrackingStatus = 'needs-relink';
					// Keep historical text and ranges for manual recovery; do not claim that
					// the current file still contains this contribution.
					remaining.push(annotation);
					continue;
				}
				annotation.ranges = result.ranges.map(r => new vscode.Range(r.startLine,0,r.endLine,document.lineAt(r.endLine).text.length));
				annotation.rangeTrackingStatus = 'tracked';
			} else if (annotation.rangeTrackingStatus !== 'needs-relink') {
				const ranges = getAnnotationRanges(annotation).map(original => {
					let current: vscode.Range | undefined = original;
					for (const change of orderedChanges) {if (current) {current = transformRange(current,change);}}
					return current;
				}).filter((r):r is vscode.Range=>!!r).map(clamp);
				if (!ranges.length) {
					annotation.rangeTrackingStatus = 'needs-relink';
					remaining.push(annotation);
					continue;
				}
				annotation.ranges = ranges;
			}
			if (annotation.rangeTrackingStatus !== 'needs-relink') {
				annotation.range = boundingRange(annotation.ranges);
				annotation.fullText = joinRangeText(document,annotation.ranges);
				annotation.textPreview = createTextPreview(annotation.fullText);
				if (annotation.versions.length && annotation.versions[annotation.versions.length-1].fullText !== annotation.fullText) {
					this.scheduleEditorRevision(annotation.id);
				}
			}
			remaining.push(annotation);
		}
		this.annotationsByUri.set(key,remaining);
		await this.saveToStorage();
		this._onDidChange.fire(document.uri);
	}

	/** Kept for callers using one change; extension events use the batch method. */
	async updateAnnotationsForEdit(document:vscode.TextDocument,change:vscode.TextDocumentContentChangeEvent):Promise<void> {
		return this.updateAnnotationsForDocumentChange(document,[change]);
	}

}

export interface ExportAnnotation {
	rangeTrackingStatus?: 'tracked' | 'needs-relink';
	id: string;
	file: string;
	startLine: number;
	endLine: number;
	ranges: Array<{ startLine: number; endLine: number }>;
	recordedAt: string;
	tool?: string;
	model?: string;
	modelIdentity?: ModelIdentity;
	prompt?: string;
	operationId?: string;
	relatedPrompts?: Array<{operationId:string;prompt:string;model?:string}>;
	notes?: string;
	verificationStatus?: VerificationStatus;
	captureMethod?: CaptureMethod;
	provenanceStatus?: ProvenanceStatus;
	confidence?: number;
	textPreview: string;
	originalText: string;
	fullText: string;
	versions?: Array<{ version: number; origin?: AnnotationVersion['origin']; relatedPrompts?: Array<{operationId:string;prompt:string;model?:string}>; recordedAt: string; ranges: Array<{ startLine: number; endLine: number }>; changedRanges: Array<{ startLine: number; endLine: number }>; tool?: string; model?: string; modelIdentity?: ModelIdentity; prompt?: string; operationId?: string; notes?: string; captureMethod?: CaptureMethod; provenanceStatus?: ProvenanceStatus; confidence?: number; verificationStatus: VerificationStatus; fullText: string; changedText: string }>;
}

export function buildExportData(annotations: readonly AIAnnotation[]): ExportAnnotation[] {
	return annotations.map(a => ({
		rangeTrackingStatus: a.rangeTrackingStatus || 'tracked',
		id: a.id,
		file: a.uri,
		startLine: a.range.start.line + 1,
		endLine: a.range.end.line + 1,
		ranges: getAnnotationRanges(a).map((range) => ({ startLine: range.start.line + 1, endLine: range.end.line + 1 })),
		recordedAt: a.recordedAt.toISOString(),
		tool: a.source.tool,
		model: a.source.model,
		modelIdentity: validateModelIdentity(a.source.modelIdentity),
		prompt: a.source.prompt,
		operationId: a.source.operationId,
		relatedPrompts: a.source.relatedPrompts,
		notes: a.source.notes,
		verificationStatus: a.verificationStatus,
		captureMethod: a.source.captureMethod,
		provenanceStatus: a.source.provenanceStatus,
		confidence: a.source.confidence,
		textPreview: a.textPreview,
		originalText: a.originalText,
		fullText: a.fullText,
		versions: (() => {
			const versions = [...(a.versions || [])].sort((left, right) => left.version - right.version);
			return versions.map((v) => ({
				version: v.version,
				origin: v.origin,
				relatedPrompts: v.origin === 'editor-unknown' ? [] : v.source.relatedPrompts,
				recordedAt: v.recordedAt.toISOString(),
				ranges: v.ranges.map((r) => ({ startLine: r.start.line + 1, endLine: r.end.line + 1 })),
				changedRanges: v.changedRanges.map((r) => ({ startLine: r.start.line + 1, endLine: r.end.line + 1 })),
				tool: v.origin === 'editor-unknown' ? undefined : v.source.tool,
				model: v.origin === 'editor-unknown' ? undefined : v.source.model,
				modelIdentity: v.origin === 'editor-unknown' ? undefined : validateModelIdentity(v.source.modelIdentity),
				prompt: v.origin === 'editor-unknown' ? undefined : v.source.prompt,
				operationId: v.origin === 'editor-unknown' ? undefined : v.source.operationId,
				notes: v.source.notes,
				captureMethod: v.origin === 'editor-unknown' ? 'unknown' : v.source.captureMethod,
				provenanceStatus: v.origin === 'editor-unknown' ? 'unknown' : v.source.provenanceStatus,
				confidence: v.origin === 'editor-unknown' ? 0 : v.source.confidence,
				verificationStatus: v.verificationStatus,
				// Always export the immutable complete original snapshot for Version 1.
				fullText: v.version === 1 && a.originalText ? a.originalText : v.fullText,
				changedText: v.version === 1 && a.originalText ? a.originalText : (v.changedText || v.fullText),
			}));
		})()
	}));
}

function rangesOverlap(a: vscode.Range, b: vscode.Range): boolean {
	return a.end.isAfterOrEqual(b.start) && a.start.isBeforeOrEqual(b.end);
}

function isLikelyTypingLikeEdit(change: vscode.TextDocumentContentChangeEvent): boolean {
	if (!change.text) {return true;}
	if (change.text.includes('\n') || change.text.includes('\r')) {return false;}
	return change.text.length <= 2;
}

function insertedEndPosition(change: vscode.TextDocumentContentChangeEvent): vscode.Position {
	const lines = change.text.split(/\r?\n/);
	if (lines.length === 1) {
		return new vscode.Position(change.range.start.line, change.range.start.character + lines[0].length);
	}
	return new vscode.Position(
		change.range.start.line + lines.length - 1,
		lines[lines.length - 1].length
	);
}

function mapPositionAfterChange(
	position: vscode.Position,
	change: vscode.TextDocumentContentChangeEvent
): vscode.Position {
	const insertedEnd = insertedEndPosition(change);
	const oldEnd = change.range.end;
	if (position.line === oldEnd.line) {
		return new vscode.Position(
			insertedEnd.line,
			Math.max(0, insertedEnd.character + position.character - oldEnd.character)
		);
	}
	return new vscode.Position(
		Math.max(0, position.line + insertedEnd.line - oldEnd.line),
		position.character
	);
}

function transformRange(
	original: vscode.Range,
	change: vscode.TextDocumentContentChangeEvent
): vscode.Range | undefined {
	const isInsertion = change.range.isEmpty && change.text.length > 0;
	if (isInsertion) {
		const point = change.range.start;
		// Insertion exactly at the end belongs after the tracked block and must not
		// expand it. Insertion at the start is considered before the block and shifts it.
		if (point.isAfterOrEqual(original.end)) { return original; }
		if (point.isBeforeOrEqual(original.start)) {
			return new vscode.Range(
				mapPositionAfterChange(original.start, change),
				mapPositionAfterChange(original.end, change)
			);
		}
		if (point.isAfter(original.start) && point.isBefore(original.end)) {
			return new vscode.Range(original.start, mapPositionAfterChange(original.end, change));
		}
		return original;
	}

	if (change.range.isEmpty) { return original; }

	// Edit entirely before the block: move both boundaries through the replacement.
	if (change.range.end.isBeforeOrEqual(original.start)) {
		return new vscode.Range(
			mapPositionAfterChange(original.start, change),
			mapPositionAfterChange(original.end, change)
		);
	}
	// Edit entirely after the block (including its end boundary): no ownership change.
	if (change.range.start.isAfterOrEqual(original.end)) { return original; }

	const replacementEnd = insertedEndPosition(change);
	const isPureDeletion = change.text.length === 0;
	const fullyCovered =
		change.range.start.isBeforeOrEqual(original.start) &&
		change.range.end.isAfterOrEqual(original.end);
	if (isPureDeletion && fullyCovered) { return undefined; }

	let nextStart: vscode.Position;
	if (original.start.isBefore(change.range.start)) {
		nextStart = original.start;
	} else if (original.start.isAfterOrEqual(change.range.end)) {
		nextStart = mapPositionAfterChange(original.start, change);
	} else {
		nextStart = change.range.start;
	}

	let nextEnd: vscode.Position;
	if (original.end.isAfter(change.range.end)) {
		nextEnd = mapPositionAfterChange(original.end, change);
	} else if (original.end.isBeforeOrEqual(change.range.start)) {
		nextEnd = original.end;
	} else {
		nextEnd = replacementEnd;
	}

	if (nextEnd.isBefore(nextStart) || (isPureDeletion && nextEnd.isEqual(nextStart))) {
		return undefined;
	}
	return new vscode.Range(nextStart, nextEnd);
}

function deletePasteByIdFromList<T extends { id: string }>(list: readonly T[], id: string): T[] {
	return list.filter((x) => x.id !== id);
}

function clearPastesFromList<T>(): T[] {
	return [];
}

export const __test = {
	transformRange,
	rangesOverlap,
	isLikelyTypingLikeEdit,
	deletePasteByIdFromList,
	clearPastesFromList,
};

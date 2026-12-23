import {ContributionJournal,creditSummary} from './provenance/ContributionJournal';
import {fineDelta,editorDelta,visibleSpans,lineRunsForSpans,intersectSpans,subtractSpans,positionOffset,OffsetSpan} from './agents/fineProvenance';
import {appendObservation,Observation} from './agents/observedTransitions';
import {planCaptureSpans} from './agents/captureSpanPlan';
import {applyCaptureOwnership} from './agents/applyCaptureOwnership';
import type {PriorClaim} from './agents/sourceContinuity';
import {RecentEdits} from './agents/recentEdits';
import {commonTranscriptModel,reconcileCaptureModel} from './agents/captureIdentity';
import {sameCaptureSource} from './agents/ownership';
import {ModelIdentity,modelIdentityLabel} from './providers/modelIdentity';
import { StudioPanel } from './ui/studio/StudioPanel';
import { LocalHistoryService } from './localHistory/LocalHistoryService';
import * as vscode from 'vscode';
import { SourcePasteModel, SourceMetadata, CaptureMethod, ProvenanceStatus, getCurrentLiveSpans } from './sourcePasteModel';
import { SourceMarkers } from './sourceMarkers';
import { SourceWebviewViewProvider } from './sourceWebviewViewProvider';
import { ReviewPackageStore } from './publish/ReviewPackageStore';
import { PublishReviewPanel } from './ui/PublishReviewPanel';
import PDFDocument from 'pdfkit/js/pdfkit.standalone';
import { changedLineRuns, RelativeChangedLineRange } from './multiRangeDiff';
import { getOrCreateParticipantId } from './studyParticipant';
import { StudyLog } from './studyLog';
import { StudyChangeLogger } from './studyChanges';
import { exportStudyLog } from './studyExport';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { getVSCodeUserDataCandidates, logTextContainsPath } from './platformPaths';
import { AgentCaptureService } from './agents/AgentCaptureService';
import { registerAgentCaptureCommands } from './agents/agentCommands';
import {registerContext} from './features/context/registerContext';
import {registerContracts} from './contracts/registerContracts';
import {registerWorkflowCommands} from './ui/workflowCommands';
import {registerDecisionCommands} from './features/decisions/registerDecisions';

// =========================
// PASTE DETECTION
// =========================
function detectPaste(change: vscode.TextDocumentContentChangeEvent): boolean {
	const text = change.text;
	const trimmed = text.trim();

	if (!trimmed) {return false;}

	// Keep automatic popup helpful, but avoid triggering on normal short typing.
	const insertedLines = trimmed.split(/\r?\n/).filter(Boolean).length;
	if (insertedLines >= 2) {return true;}
	if (trimmed.length >= 80) {return true;}

	return false;
}

function shouldRecordCodeEdit(change: vscode.TextDocumentContentChangeEvent): boolean {
	const inserted = change.text.trim();
	const insertedLines = inserted.split(/\r?\n/).filter(Boolean).length;

	if (insertedLines >= 2) {return true;}
	if (inserted.length >= 80) {return true;}
	if (change.rangeLength >= 80) {return true;}

	return false;
}

function getInstalledAITools(): string[] {
	const tools: string[] = [];

	if (
		vscode.extensions.getExtension('GitHub.copilot') ||
		vscode.extensions.getExtension('GitHub.copilot-chat')
	) {
		tools.push('GitHub Copilot');
		tools.push('VS Code Chat');
	}

	if (vscode.extensions.getExtension('Continue.continue')) {tools.push('Continue');}
	if (vscode.extensions.getExtension('Codeium.codeium')) {tools.push('Codeium');}
	if (vscode.extensions.getExtension('sourcegraph.cody-ai')) {tools.push('Cody');}

	const allIds = vscode.extensions.all.map((ext) => ext.id.toLowerCase());
	if (allIds.some((id) => id.includes('claude') || id.includes('anthropic'))) {tools.push('Claude');}
	if (allIds.some((id) => id.includes('cursor'))) {tools.push('Cursor');}
	if (allIds.some((id) => id.includes('gemini'))) {tools.push('Gemini');}

	return [...new Set(tools)];
}

function normalizeForSourceDetection(text: string): string {
	return String(text || '')
		.replace(/\r\n?/g, '\n')
		.trim();
}

function isClipboardPaste(insertedText: string, clipboardText: string): boolean {
	const inserted = normalizeForSourceDetection(insertedText);
	const clipboard = normalizeForSourceDetection(clipboardText);

	if (!inserted || !clipboard) {return false;}

	// Exact match is the common case for Ctrl/Cmd+V from ChatGPT/Claude web.
	if (inserted === clipboard) {return true;}

	// VS Code sometimes normalizes final newline/indentation. This still means
	// the edit almost certainly came from a human clipboard paste, not VS Code Chat apply.
	if (inserted.length >= 40 && (clipboard.includes(inserted) || inserted.includes(clipboard))) {
		return true;
	}

	return false;
}

interface AdapterAttribution {
	tool: string;
	model?: string;
	modelIdentity?: ModelIdentity;
	prompt?: string;
	confidence: number;
	captureMethod: CaptureMethod;
	provenanceStatus: ProvenanceStatus;
	reason?: string;
	operationId?: string;
	operationIds?: string[];
	relatedPrompts?: Array<{operationId:string;prompt:string;model?:string}>;
}

const consumedClaudeOperations = new Set<string>();

function asTextContent(value: unknown): string {
	if (typeof value === 'string') {return value;}
	if (Array.isArray(value)) {
		return value.map((item) => {
			if (typeof item === 'string') {return item;}
			if (item && typeof item === 'object') {
				const record = item as Record<string, unknown>;
				return asTextContent(record.text ?? record.content ?? record.input ?? record.message ?? '');
			}
			return '';
		}).filter(Boolean).join('\n');
	}
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return asTextContent(record.text ?? record.content ?? record.input ?? record.message ?? '');
	}
	return '';
}

function hasClaudeToolResultContent(value: unknown): boolean {
	if (!value) {return false;}
	if (Array.isArray(value)) {
		return value.some((item) => hasClaudeToolResultContent(item));
	}
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		const type = typeof record.type === 'string' ? record.type.toLowerCase() : '';
		if (type === 'tool_result' || type === 'tool_use') {return true;}
		return hasClaudeToolResultContent(record.content ?? record.message ?? record.input);
	}
	return false;
}

function looksLikeClaudeToolResultText(text: string): boolean {
	const normalized = text.trim().toLowerCase();
	if (!normalized) {return true;}

	return (
		normalized.includes('has been updated successfully') ||
		normalized.includes('file state is current in your context') ||
		normalized.includes('no need to read it back') ||
		normalized.startsWith('the file ') ||
		normalized.startsWith('file ') && normalized.includes('updated successfully') ||
		normalized.includes('created successfully') && normalized.includes('file')
	);
}

function extractClaudeUserPrompt(record: Record<string, unknown>): string | undefined {
	const message = record.message as Record<string, unknown> | undefined;
	const role = record.role ?? message?.role ?? record.type;
	if (role !== 'user') {return undefined;}

	const content = record.content ?? message?.content ?? record.message;
	if (hasClaudeToolResultContent(content)) {return undefined;}

	const text = asTextContent(content).trim();

	const cleanedPrompt = text
		.replace(
			/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi,
			''
		)
		.trim();

	if (
		!cleanedPrompt ||
		looksLikeClaudeToolResultText(cleanedPrompt)
	) {
		return undefined;
	}

	return cleanedPrompt;
}

function extractModelFromJson(value: unknown): string | undefined {
	if (!value || typeof value !== 'object') {return undefined;}
	const record = value as Record<string, unknown>;
	const direct = record.model ?? record.modelId ?? record.model_id;
	if (typeof direct === 'string' && direct.trim()) {return direct.trim();}
	return (
		extractModelFromJson(record.message) ??
		extractModelFromJson(record.request) ??
		extractModelFromJson(record.response) ??
		extractModelFromJson(record.options)
	);
}

function extractTimestampMs(value: unknown, fallback: number): number {
	if (!value || typeof value !== 'object') {return fallback;}
	const record = value as Record<string, unknown>;
	const raw = record.timestamp ?? record.createdAt ?? record.created_at ?? record.time;
	if (typeof raw === 'number') {return raw > 10_000_000_000 ? raw : raw * 1000;}
	if (typeof raw === 'string') {
		const parsed = Date.parse(raw);
		if (!Number.isNaN(parsed)) {return parsed;}
	}
	return fallback;
}

function readTailText(filePath: string, maxBytes = 1_000_000): string {
	const stat = fs.statSync(filePath);
	const length = Math.min(stat.size, maxBytes);
	const fd = fs.openSync(filePath, 'r');
	try {
		const buffer = Buffer.alloc(length);
		fs.readSync(fd, buffer, 0, length, Math.max(0, stat.size - length));
		return buffer.toString('utf8');
	} finally {
		fs.closeSync(fd);
	}
}

function findRecentJsonlFiles(root: string, maxAgeMs: number, maxFiles = 10): string[] {
	const results: Array<{ file: string; mtime: number }> = [];
	const cutoff = Date.now() - maxAgeMs;

	function visit(dir: string, depth: number): void {
		if (depth > 5) {return;}
		let entries: fs.Dirent[];
		try {entries = fs.readdirSync(dir, { withFileTypes: true });} catch {return;}

		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				visit(full, depth + 1);
				continue;
			}
			if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) {continue;}
			try {
				const stat = fs.statSync(full);
				if (stat.mtimeMs >= cutoff) {results.push({ file: full, mtime: stat.mtimeMs });}
			} catch {
				// ignore files that disappear while scanning
			}
		}
	}

	visit(root, 0);
	return results.sort((a, b) => b.mtime - a.mtime).slice(0, maxFiles).map((item) => item.file);
}

function textSimilarityHint(source: string, insertedText: string): boolean {
	const inserted = normalizeForSourceDetection(insertedText);
	const body = normalizeForSourceDetection(source);
	if (!inserted || !body) {return false;}
	const snippet = inserted.slice(0, Math.min(120, inserted.length));
	if (snippet.length >= 40 && body.includes(snippet)) {return true;}
	const firstCodeLine = inserted.split('\n').find((line) => line.trim().length >= 12)?.trim();
	return !!firstCodeLine && body.includes(firstCodeLine);
}


// The deterministic matcher lives outside VS Code so it can be regression-tested.
import { matchClaudeOperationTrace, ClaudeFileOperation } from './claudeOperationTrace';
import { planObservedDiskCapture } from './diskCaptureDecision';


async function loadClaudeTranscriptEvidence(document: vscode.TextDocument): Promise<ClaudeFileOperation[][]> {
    const config = process.env.CLAUDE_CONFIG_DIR;
    const root = path.join(config && path.isAbsolute(config) ? config : path.join(os.homedir(), '.claude'), 'projects');
    if (!fs.existsSync(root)||!vscode.workspace.isTrusted||!vscode.workspace.getWorkspaceFolder(document.uri)) {return [];}
    const canonical=(p:string)=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
    const target = canonical(document.uri.fsPath);
    const files = findRecentJsonlFiles(root, 10 * 60 * 1000, 20);
    const candidates:ClaudeFileOperation[][]=[];
    for (const file of files) {
        let content: string;
        try {content = readTailText(file, 5_000_000);} catch {continue;}
        const prompts=new Map<string,string>();
        const sessions=new Map<string,string>();
        const requests=new Map<string,ClaudeFileOperation>();
        const successes=new Map<string,ClaudeFileOperation>();
        const conflicts=new Set<string>();
        for (const line of content.split(/\r?\n/)) {
            if (!line.trim()) {continue;}
            let record: Record<string, unknown>;
            try {record = JSON.parse(line);} catch {continue;}
            const session=typeof record.sessionId==='string'?record.sessionId:undefined;
            const prompt = extractClaudeUserPrompt(record);
            if (prompt&&session) {prompts.set(session,prompt);}
            const message = record.message as Record<string, unknown> | undefined;
            if (!Array.isArray(message?.content)||!session) {continue;}
            for (const block of message.content) {
                if (!block || typeof block !== 'object') {continue;}
                const tool = block as Record<string, unknown>;
                if(record.type==='user'&&tool.type==='tool_result'&&typeof tool.tool_use_id==='string'){
                    const id='claude:'+createHash('sha256').update(JSON.stringify([session,tool.tool_use_id])).digest('hex');
                    const request=requests.get(id),timestamp=extractTimestampMs(record,0);
                    if(!request||!timestamp||timestamp<request.timestamp||Math.abs(Date.now()-timestamp)>180_000)continue;
                    if(tool.is_error===true||tool.isError===true){conflicts.add(id);continue;}
                    successes.set(id,{...request,timestamp});continue;
                }
                if(record.type!=='assistant'||tool.type!=='tool_use'||!['Write','Edit','MultiEdit'].includes(String(tool.name)))continue;
                const input = tool.input as Record<string, unknown> | undefined;
                const filePath = input?.file_path;
                if (!input||typeof filePath !== 'string' || !path.isAbsolute(filePath) || canonical(filePath) !== target) continue;
                const timestamp=extractTimestampMs(record,0);
                if(!timestamp||typeof tool.id!=='string'||!tool.id)continue;
                const id='claude:'+createHash('sha256').update(JSON.stringify([session,tool.id])).digest('hex');
                if(consumedClaudeOperations.has(id)||consumedClaudeOperations.has(`${file}:${tool.id}`))continue;
                const model=typeof message.model==='string'?message.model:undefined;
                const op={id,timestamp,prompt:prompts.get(session)??'',model,toolName:String(tool.name),input};
                sessions.set(id,session);
                if(requests.has(id)&&JSON.stringify(requests.get(id))!==JSON.stringify(op))conflicts.add(id);
                requests.set(id,op);
            }
        }
        for(const session of new Set(sessions.values())){
            const bySession=[...successes.values()].filter(op=>!conflicts.has(op.id)&&sessions.get(op.id)===session);
            if(bySession.length)candidates.push(bySession);
        }
    }
    return candidates;
}

function matchClaudeTranscriptEvidence(candidates:readonly ClaudeFileOperation[][],beforeText:string,afterText:string,observedAt?:number,conflict?:()=>void):AdapterAttribution|undefined{
    let blocked=false;
    const matches=candidates.map(ops=>matchClaudeOperationTrace(beforeText,afterText,ops.filter(op=>!consumedClaudeOperations.has(op.id)&&(observedAt===undefined||op.timestamp>=observedAt-5000)),6,()=>{blocked=true;})).filter((m):m is NonNullable<typeof m>=>!!m);
    if(blocked){conflict?.();return undefined;}
    if(matches.length!==1){if(matches.length>1)conflict?.();return undefined;}
    const trace=matches[0];

    const last = trace.operations[trace.operations.length - 1];
    return {
        operationId: last.id,
        operationIds: trace.operations.map(op=>op.id),
        relatedPrompts: trace.operations.map(op=>({operationId:op.id,prompt:op.prompt,model:op.model})),
        tool:'Claude', model:commonTranscriptModel(trace.operations), prompt:last.prompt, confidence:0.9,
        captureMethod:'extension-log-parser', provenanceStatus:'inferred-by-correlation',
        reason:`Replayed ${trace.operations.length} Claude file operation(s) against exact observed file contents.`,
    };
}


async function findRecentClaudeAttribution(insertedText: string, document?: vscode.TextDocument): Promise<AdapterAttribution | undefined> {
	const claudeRoot = path.join(os.homedir(), '.claude', 'projects');
	if (!fs.existsSync(claudeRoot)) {return undefined;}

	const recentFiles = findRecentJsonlFiles(claudeRoot, 5 * 60 * 1000, 8);
	if (recentFiles.length === 0) {return undefined;}

	const relativePath = document ? vscode.workspace.asRelativePath(document.uri) : undefined;
	const baseName = document ? path.basename(document.uri.fsPath) : undefined;
	let best: AdapterAttribution | undefined;
	let bestScore = 0;

	for (const file of recentFiles) {
		let text = '';
		try {text = readTailText(file);} catch {continue;}
		const lines = text.split(/\r?\n/).filter(Boolean).slice(-800);
		let latestPrompt: string | undefined;
		let latestModel: string | undefined;
		let latestTs = fs.statSync(file).mtimeMs;
		const joined = lines.join('\n');

		for (const line of lines) {
			let obj: unknown;
			try {obj = JSON.parse(line);} catch {continue;}
			const record = obj as Record<string, unknown>;
			latestTs = Math.max(latestTs, extractTimestampMs(obj, latestTs));
			latestModel = extractModelFromJson(obj) ?? latestModel;

			const promptText = extractClaudeUserPrompt(record);
			if (promptText) {latestPrompt = promptText;}
		}

		const hasInsertedTextEvidence = textSimilarityHint(joined, insertedText);

		// Important: when Claude, VS Code Chat, and Copilot are open at the same time,
		// a recent Claude log may mention the same file but may not be responsible for
		// the current edit. Do not attribute an edit to Claude unless the Claude log
		// actually contains the inserted code or a strong snippet from it. This prevents
		// VS Code Chat edits from being mislabeled as Claude just because Claude was
		// used recently in the same file.
		if (!hasInsertedTextEvidence) {continue;}

		const secondsOld = Math.abs(Date.now() - latestTs) / 1000;
		let score = secondsOld <= 60 ? 0.45 : secondsOld <= 180 ? 0.3 : 0.15;
		if (logTextContainsPath(joined, relativePath)) {score += 0.25;}
		if (logTextContainsPath(joined, baseName)) {score += 0.2;}
		score += 0.35;
		if (latestModel) {score += 0.05;}

		if (score > bestScore) {
			bestScore = score;
			best = {
				tool: 'Claude',
				model: latestModel,
				prompt: latestPrompt,
				confidence: Math.min(score, 0.95),
				captureMethod: 'extension-log-parser',
				provenanceStatus: 'inferred-by-correlation',
				reason: 'A recent Claude log contains similar inserted code; this alone does not prove who applied the edit.',
			};
		}
	}

	return best && bestScore >= 0.75 ? best : undefined;
}


function getVSCodeUserDataRoots(): string[] {
	return getVSCodeUserDataCandidates(process.platform, process.env, os.homedir())
		.filter((root) => fs.existsSync(root));
}

function findRecentTextFiles(roots: string[], maxAgeMs: number, maxFiles = 20): string[] {
	const results: Array<{ file: string; mtime: number }> = [];
	const cutoff = Date.now() - maxAgeMs;
	const allowedExtensions = new Set(['.json', '.jsonl', '.log', '.txt', '.md']);

	function shouldVisitDirectory(dirPath: string, depth: number): boolean {
		if (depth > 7) {return false;}
		const lower = dirPath.toLowerCase();
		if (lower.includes(`${path.sep}node_modules${path.sep}`)) {return false;}
		return true;
	}

	function visit(dir: string, depth: number): void {
		if (!shouldVisitDirectory(dir, depth)) {return;}
		let entries: fs.Dirent[];
		try {entries = fs.readdirSync(dir, { withFileTypes: true });} catch {return;}

		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				visit(full, depth + 1);
				continue;
			}

			if (!entry.isFile()) {continue;}
			const ext = path.extname(entry.name).toLowerCase();
			if (!allowedExtensions.has(ext)) {continue;}

			try {
				const stat = fs.statSync(full);
				if (stat.mtimeMs >= cutoff && stat.size > 0 && stat.size <= 20_000_000) {
					results.push({ file: full, mtime: stat.mtimeMs });
				}
			} catch {
				// ignore files that disappear while scanning
			}
		}
	}

	for (const root of roots) {visit(root, 0);}
	return results.sort((a, b) => b.mtime - a.mtime).slice(0, maxFiles).map((item) => item.file);
}

function extractPromptFromJsonRecord(record: Record<string, unknown>): string | undefined {
	const role = String(record.role ?? record.type ?? record.kind ?? '').toLowerCase();
	const directPrompt = record.prompt ?? record.query ?? record.request ?? record.input;
	const message = record.message as Record<string, unknown> | undefined;
	const messageRole = String(message?.role ?? '').toLowerCase();
	const content = record.content ?? record.text ?? record.markdown ?? message?.content ?? message?.text;

	if (role.includes('user') || messageRole.includes('user') || directPrompt) {
		const text = asTextContent(directPrompt ?? content).trim();
		if (text && !looksLikeClaudeToolResultText(text)) {return text;}
	}

	return undefined;
}

function extractPromptFromText(text: string): string | undefined {
	const lines = text.split(/\r?\n/).filter(Boolean).slice(-1000);
	let latestPrompt: string | undefined;

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) {continue;}

		try {
			const obj = JSON.parse(trimmed) as Record<string, unknown>;
			latestPrompt = extractPromptFromJsonRecord(obj) ?? latestPrompt;
			continue;
		} catch {
			// Not JSON; fall through to regex extraction.
		}

		const promptMatch = trimmed.match(/(?:prompt|user|request|input)\s*[:=]\s*["']?(.+?)["']?$/i);
		if (promptMatch?.[1]) {
			const candidate = promptMatch[1].trim();
			if (candidate && !looksLikeClaudeToolResultText(candidate)) {latestPrompt = candidate;}
		}
	}

	return latestPrompt;
}

function extractModelFromText(text: string): string | undefined {
	const lines = text.split(/\r?\n/).filter(Boolean).slice(-1000);
	let latestModel: string | undefined;

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) {continue;}

		try {
			const obj = JSON.parse(trimmed);
			latestModel = extractModelFromJson(obj) ?? latestModel;
			continue;
		} catch {
			// Not JSON; fall through to regex extraction.
		}

		const modelMatch = trimmed.match(/(?:model|modelId|model_id)\s*[:=]\s*["']?([A-Za-z0-9_.:\/-]+)["']?/i);
		if (modelMatch?.[1]) {latestModel = modelMatch[1].trim();}
	}

	return latestModel;
}

function scoreLogAttribution(text: string, insertedText: string, document?: vscode.TextDocument): number {
	let score = 0;
	if (textSimilarityHint(text, insertedText)) {score += 0.55;}

	if (document) {
		const relativePath = vscode.workspace.asRelativePath(document.uri);
		const baseName = path.basename(document.uri.fsPath);
		if (logTextContainsPath(text, relativePath)) {score += 0.2;}
		if (logTextContainsPath(text, baseName)) {score += 0.15;}
	}

	return score;
}

async function findRecentLogAttribution(options: {
	tool: string;
	roots: string[];
	insertedText: string;
	document?: vscode.TextDocument;
	captureMethod: CaptureMethod;
	maxAgeMs?: number;
	maxFiles?: number;
}): Promise<AdapterAttribution | undefined> {
	const roots = options.roots.filter((root) => fs.existsSync(root));
	if (roots.length === 0) {return undefined;}

	const files = findRecentTextFiles(roots, options.maxAgeMs ?? 5 * 60 * 1000, options.maxFiles ?? 20);
	let best: AdapterAttribution | undefined;
	let bestScore = 0;

	for (const file of files) {
		let text = '';
		try {text = readTailText(file, 1_500_000);} catch {continue;}
		const score = scoreLogAttribution(text, options.insertedText, options.document);
		if (score <= bestScore) {continue;}

		const prompt = extractPromptFromText(text);
		const model = extractModelFromText(text);
		const finalScore = Math.min(score + (prompt ? 0.05 : 0) + (model ? 0.05 : 0), 0.95);

		if (finalScore > bestScore) {
			bestScore = finalScore;
			best = {
				tool: options.tool,
				model,
				prompt,
				confidence: finalScore,
				captureMethod: options.captureMethod,
				provenanceStatus: 'inferred-by-correlation',
				reason: `Recent ${options.tool} history mentions matching text; this does NOT prove which agent modified the file.`,
			};
		}
	}

	return best && bestScore >= 0.65 ? best : undefined;
}

function getGlobalStorageRoots(extensionIds: string[]): string[] {
	const roots: string[] = [];
	for (const base of getVSCodeUserDataRoots()) {
		for (const extensionId of extensionIds) {
			roots.push(path.join(base, 'User', 'globalStorage', extensionId));
		}
		roots.push(path.join(base, 'logs'));
	}
	return roots;
}

async function findRecentVSCodeChatAttribution(insertedText: string, document?: vscode.TextDocument): Promise<AdapterAttribution | undefined> {
	const roots = getGlobalStorageRoots([
		'github.copilot-chat',
		'github.copilot',
		'microsoft.vscode-copilot-chat',
	]);

	const result = await findRecentLogAttribution({
		tool: 'VS Code Chat',
		roots,
		insertedText,
		document,
		captureMethod: 'vscode-chat-adapter',
		maxAgeMs: 5 * 60 * 1000,
		maxFiles: 25,
	});

	if (!result) {return undefined;}
	return {
		...result,
		model: result.model ?? inferVSCodeChatModel(),
	};
}

async function findRecentContinueAttribution(insertedText: string, document?: vscode.TextDocument): Promise<AdapterAttribution | undefined> {
	const roots = [
		path.join(os.homedir(), '.continue'),
		...getGlobalStorageRoots(['continue.continue', 'Continue.continue']),
	];

	const result = await findRecentLogAttribution({
		tool: 'Continue',
		roots,
		insertedText,
		document,
		captureMethod: 'extension-log-parser',
		maxAgeMs: 5 * 60 * 1000,
		maxFiles: 25,
	});

	if (!result) {return undefined;}
	return {
		...result,
		model: result.model ?? inferContinueModel(),
	};
}

async function findRecentCodyAttribution(insertedText: string, document?: vscode.TextDocument): Promise<AdapterAttribution | undefined> {
	const roots = [
		path.join(os.homedir(), '.sourcegraph-cody'),
		...getGlobalStorageRoots(['sourcegraph.cody-ai']),
	];

	return findRecentLogAttribution({
		tool: 'Cody',
		roots,
		insertedText,
		document,
		captureMethod: 'extension-log-parser',
		maxAgeMs: 5 * 60 * 1000,
		maxFiles: 25,
	});
}

async function findRecentCodeiumAttribution(insertedText: string, document?: vscode.TextDocument): Promise<AdapterAttribution | undefined> {
	const roots = [
		path.join(os.homedir(), '.codeium'),
		...getGlobalStorageRoots(['codeium.codeium']),
	];

	return findRecentLogAttribution({
		tool: 'Codeium',
		roots,
		insertedText,
		document,
		captureMethod: 'extension-log-parser',
		maxAgeMs: 5 * 60 * 1000,
		maxFiles: 25,
	});
}

async function findBestAdapterAttribution(insertedText: string, document: vscode.TextDocument | undefined, installedTools: string[]): Promise<AdapterAttribution | undefined> {
	const candidates: AdapterAttribution[] = [];

	if (installedTools.includes('Claude')) {
		const claude = await findRecentClaudeAttribution(insertedText, document);
		if (claude) {candidates.push(claude);}
	}

	if (installedTools.includes('VS Code Chat')) {
		const vscodeChat = await findRecentVSCodeChatAttribution(insertedText, document);
		if (vscodeChat) {candidates.push(vscodeChat);}
	}

	if (installedTools.includes('Continue')) {
		const cont = await findRecentContinueAttribution(insertedText, document);
		if (cont) {candidates.push(cont);}
	}

	if (installedTools.includes('Cody')) {
		const cody = await findRecentCodyAttribution(insertedText, document);
		if (cody) {candidates.push(cody);}
	}

	if (installedTools.includes('Codeium')) {
		const codeium = await findRecentCodeiumAttribution(insertedText, document);
		if (codeium) {candidates.push(codeium);}
	}

	return candidates.sort((a, b) => b.confidence - a.confidence)[0];
}

function readConfigString(section: string, keys: string[]): string | undefined {
	const config = vscode.workspace.getConfiguration(section);
	for (const key of keys) {
		const value = config.get<unknown>(key);
		if (typeof value === 'string' && value.trim()) {return value.trim();}
	}
	return undefined;
}

function inferVSCodeChatModel(): string | undefined {
	return (
		readConfigString('github.copilot.chat', ['model', 'selectedModel', 'defaultModel']) ??
		readConfigString('chat', ['model', 'selectedModel']) ??
		readConfigString('workbench.chat', ['model', 'selectedModel'])
	);
}

function inferContinueModel(): string | undefined {
	const configPath = path.join(os.homedir(), '.continue', 'config.json');
	try {
		const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>;
		const models = parsed.models;
		if (Array.isArray(models) && models.length > 0) {
			const first = models[0] as Record<string, unknown>;
			const value = first.model ?? first.name ?? first.title;
			if (typeof value === 'string' && value.trim()) {return value.trim();}
		}
	} catch {
		// Continue config is optional and may not exist.
	}
	return undefined;
}

async function inferAISourceFromEnvironment(
	document: vscode.TextDocument,
	change: vscode.TextDocumentContentChangeEvent
): Promise<SourceMetadata> {
	return inferAISourceFromInsertedText(change.text, document);
}

async function inferAISourceFromInsertedText(insertedText: string, document?: vscode.TextDocument): Promise<SourceMetadata> {
	const installedTools = getInstalledAITools();
	const inserted = String(insertedText || '').trim();
	const lineCount = inserted.split(/\r?\n/).filter(Boolean).length;

	let clipboardText = '';
	try {
		clipboardText = await vscode.env.clipboard.readText();
	} catch {
		clipboardText = '';
	}

	const cameFromClipboard = isClipboardPaste(insertedText, clipboardText);

	let tool = 'Unknown AI';
	let model: string | undefined;
	let prompt: string | undefined;
	let confidence = 0.35;
	let captureMethod: CaptureMethod = 'code-watcher';
	let provenanceStatus: ProvenanceStatus = 'unknown';

	if (cameFromClipboard) {
		// Manual paste from a website or external app. Keep the old manual workflow:
		// default to ChatGPT, and the user can change it to Claude/Gemini/Other.
		tool = 'ChatGPT';
		confidence = 0.9;
		captureMethod = 'clipboard';
		provenanceStatus = 'unknown';
	} else {
		// Re-check every adapter on every code edit. This prevents stale attribution when
		// the user switches from Claude to VS Code Chat, or from VS Code Chat to another
		// extension. An adapter wins only when its own logs/history contain evidence of
		// the inserted code.
		const adapterAttribution = await findBestAdapterAttribution(insertedText, document, installedTools);

		if (adapterAttribution) {
			tool = adapterAttribution.tool;
			model = adapterAttribution.model;
			prompt = adapterAttribution.prompt;
			confidence = adapterAttribution.confidence;
			captureMethod = adapterAttribution.captureMethod;
			provenanceStatus = adapterAttribution.provenanceStatus;
		} else if (installedTools.length === 1) {
			// Only one AI tool is available, so this is a reasonable source prefill.
			tool = installedTools[0];
			model = tool === 'Continue' ? inferContinueModel() : tool === 'VS Code Chat' ? inferVSCodeChatModel() : undefined;
			confidence = 0.6;
			captureMethod = 'extension-detection';
			provenanceStatus = 'inferred-by-correlation';
		} else if (installedTools.includes('VS Code Chat')) {
			// Best-effort fallback for VS Code Chat apply/insert: programmatic edits usually
			// do not match the clipboard. Keep this lower-confidence so users can correct it.
			tool = 'VS Code Chat';
			model = inferVSCodeChatModel();
			confidence = 0.55;
			captureMethod = 'vscode-chat-adapter';
			provenanceStatus = 'inferred-by-correlation';
		} else if (installedTools.length > 1) {
			tool = 'Unknown AI';
			confidence = 0.4;
			captureMethod = 'code-watcher';
			provenanceStatus = 'unknown';
		}
	}

	if (lineCount >= 8 || inserted.length >= 300) {
		confidence = Math.min(confidence + 0.1, 0.95);
	}

	return {
		sourceType: 'ai',
		tool,
		model,
		prompt,
		notes: undefined,
		captureMethod,
		provenanceStatus,
		confidence,
		confirmedByUser: false,
		verificationStatus: 'Untested',
	};
}

function shouldOpenAutoAnnotationForText(text: string): boolean {
	const trimmed = String(text || '').trim();
	if (!trimmed) {return false;}

	const lineCount = trimmed.split(/\r?\n/).filter(Boolean).length;
	if (lineCount >= 2) {return true;}
	if (trimmed.length >= 80) {return true;}

	return false;
}

const AI_POPUP_SETTING_KEY = 'sourcedoc.settings.showPopupForDetectedAI';

// =========================
// MODAL POPUP UI
// =========================
async function openAnnotationModal(
	context: vscode.ExtensionContext,
	existing?: SourceMetadata,
	existingRange?: vscode.Range | readonly vscode.Range[],
	study?: { log: StudyLog; trigger: 'automatic' | 'manual' | 'edit'; annotation?: string }
): Promise<(SourceMetadata & { startLine?: number; endLine?: number; ranges?: Array<{ startLine: number; endLine: number }> }) | undefined> {
	return new Promise((resolve) => {
		const showPopupForDetectedAI = context.workspaceState.get<boolean>(AI_POPUP_SETTING_KEY, false);
		const logPopup = (action: string, fields: Record<string, unknown> = {}) => {
			study?.log.append('feature-use', { action, trigger: study.trigger, annotation: study.annotation, ...fields });
		};
		let answered = false;

		const panel = vscode.window.createWebviewPanel(
			'aiAnnotation',
			'Vibe-It · Annotate',
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true
			}
		);

		const nonce = randomBytes(16).toString('hex');
		panel.webview.html = getModalHtml(existing, existingRange, showPopupForDetectedAI, nonce);
		logPopup('popup-shown');

		// Closing the popup's tab counts as dismissing it. Without this the promise never
		// settled, and automatic capture waited for it until VS Code was reloaded.
		panel.onDidDispose(() => {
			if (answered) {return;}
			answered = true;
			logPopup('popup-dismissed', { how: 'closed' });
			resolve(undefined);
		});

		panel.webview.onDidReceiveMessage(async (msg) => {
			if (msg.type === 'setAiPopupPreference') {
				await context.workspaceState.update(AI_POPUP_SETTING_KEY, !!msg.enabled);
				study?.log.append('feature-use', { action: 'setting-changed', setting: 'aiPopupForDetectedAI', value: !!msg.enabled });
				return;
			}

			if (msg?.type === 'submit') {
				if (typeof msg.tool !== 'string' || msg.tool.length > 200 ||
					(typeof msg.prompt === 'string' && msg.prompt.length > 200000) ||
					(typeof msg.notes === 'string' && msg.notes.length > 20000)) { return; }
				answered = true;
				logPopup('popup-submitted');
				resolve({
					sourceType: 'ai',
					tool: msg.tool,
					model: msg.model,
					prompt: msg.prompt,
					notes: msg.notes,
					captureMethod: msg.captureMethod,
					provenanceStatus: msg.provenanceStatus,
					confidence: typeof msg.confidence === 'number' ? msg.confidence : Number(msg.confidence ?? 1),
					confirmedByUser: true,
					verificationStatus: msg.verificationStatus,
					startLine: msg.startLine,
					endLine: msg.endLine,
					ranges: Array.isArray(msg.ranges) ? msg.ranges : undefined,
				});
				panel.dispose();
			}

			if (msg.type === 'cancel') {
				answered = true;
				logPopup('popup-dismissed', { how: 'cancel' });
				resolve(undefined);
				panel.dispose();
			}
		});
	});
}

// =========================
// MODAL HTML
// =========================
function getModalHtml(
	existing?: SourceMetadata,
	existingRange?: vscode.Range | readonly vscode.Range[],
	showPopupForDetectedAI = false,
	nonce = ''
): string {
	const existingRanges = existingRange ? (Array.isArray(existingRange) ? [...existingRange] : [existingRange]) : [];
	const initialRanges = existingRanges.length ? existingRanges.map((range) => ({ startLine: range.start.line + 1, endLine: range.end.line + 1 })) : [{ startLine: '', endLine: '' }];
	const tool = existing?.tool || 'ChatGPT';
	const model = existing?.model || '';
	const prompt = existing?.prompt || '';
	const notes = existing?.notes || '';
	const captureMethod = existing?.captureMethod || 'manual-entry';
	const provenanceStatus = existing?.provenanceStatus || 'verified-by-user';
	const confidence = existing?.confidence ?? 1;
	const verificationStatus = existing?.verificationStatus || 'Untested';
	// Escape user-controlled text before embedding it in the HTML or inline JS.
	const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	const safeJsString = (value: string): string => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

	return `
	<!DOCTYPE html>
	<html>
	<head>
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
	<style nonce="${nonce}">
		:root {
			color-scheme: light dark;
			--sd-bg: var(--vscode-editor-background);
			--sd-fg: var(--vscode-editor-foreground);
			--sd-muted: var(--vscode-descriptionForeground);
			--sd-border: var(--vscode-panel-border, rgba(127,127,127,.3));
			--sd-surface: var(--vscode-input-background);
			--sd-accent: var(--vscode-button-background);
			--sd-accentFg: var(--vscode-button-foreground);
		}
		body.vscode-light { color-scheme: light; }
		body.vscode-dark { color-scheme: dark; }

		body {
			font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
			padding: 16px;
			background: var(--sd-bg);
			color: var(--sd-fg);
		}

		.header {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 12px;
			margin-bottom: 12px;
		}

		.header-actions {
			display: flex;
			align-items: center;
			justify-content: flex-end;
			gap: 6px;
			flex-shrink: 0;
		}

		.header-actions .save,
		.header-actions .cancel {
			height: 32px;
			padding: 0 12px;
			white-space: nowrap;
		}

		h2 {
			margin: 0;
			font-size: 18px;
		}

		.icon-btn {
			border: 1px solid var(--sd-border);
			background: transparent;
			color: var(--sd-fg);
			border-radius: 8px;
			width: 32px;
			height: 32px;
			display: inline-flex;
			align-items: center;
			justify-content: center;
			cursor: pointer;
			font-size: 18px;
			line-height: 1;
		}

		label {
			font-size: 12px;
			color: var(--sd-muted);
		}

		input, textarea, select {
			width: 100%;
			margin-top: 4px;
			margin-bottom: 12px;
			padding: 6px;
			border-radius: 6px;
			border: 1px solid var(--sd-border);
			background: var(--sd-surface);
			color: var(--sd-fg);
		}

		.row {
			display: flex;
			gap: 8px;
		}

		.row > div {
			flex: 1;
		}

		.actions {
			display: flex;
			justify-content: flex-end;
			gap: 8px;
		}

		button {
			padding: 6px 12px;
			border-radius: 6px;
			border: none;
			cursor: pointer;
		}

		.save {
			background: var(--sd-accent);
			color: var(--sd-accentFg);
		}

		.cancel {
			background: transparent;
			color: var(--sd-fg);
			border: 1px solid var(--sd-border);
		}

		.quick-tools button {
			margin-right: 6px;
			margin-bottom: 6px;
			background: transparent;
			color: var(--sd-fg);
			border: 1px solid var(--sd-border);
			border-radius: 6px;
			padding: 4px 8px;
		}

		.quick-btn {
			border: 1px solid var(--sd-border);
		}

		.quick-btn.selected {
			background: var(--sd-accent);
			color: var(--sd-accentFg);
			border-color: var(--sd-accent);
		}

		.selection-box {
			padding: 8px;
			border-radius: 6px;
			border: 1px solid var(--sd-border);
			background: var(--sd-surface);
			color: var(--sd-fg);
			margin-bottom: 12px;
			font-size: 13px;
		}

		.range-list { margin-bottom: 12px; }
		.range-row { display: grid; grid-template-columns: 1fr 1fr auto; gap: 8px; align-items: end; }
		.range-row input { margin-bottom: 8px; }
		.remove-range { background: transparent; color: var(--sd-fg); border: 1px solid var(--sd-border); margin-bottom: 8px; }
		.add-range { background: transparent; color: var(--sd-fg); border: 1px dashed var(--sd-border); margin-bottom: 12px; }
		.range-help { color: var(--sd-muted); font-size: 12px; margin: -4px 0 8px; }

		.preference-card {
			display: flex;
			align-items: flex-start;
			gap: 10px;
			padding: 10px 12px;
			margin: 0 0 14px;
			border: 1px solid var(--sd-border);
			border-radius: 8px;
			background: var(--sd-surface);
		}

		.preference-card input[type="checkbox"] {
			width: auto;
			margin: 2px 0 0;
			padding: 0;
			flex: 0 0 auto;
		}

		.preference-copy {
			min-width: 0;
		}

		.preference-title {
			display: block;
			font-size: 13px;
			font-weight: 600;
			color: var(--sd-fg);
			cursor: pointer;
		}

		.preference-help {
			margin-top: 3px;
			font-size: 11px;
			line-height: 1.4;
			color: var(--sd-muted);
		}

		.selection-input[readonly] {
			opacity: 0.95;
		}

	</style>
	</head>

	<body>
	<div class="header">
		<h2>Annotate code</h2>
		<div class="header-actions">
			<button class="save" type="button" id="submitAnnotation">Save</button>
			<button class="cancel" type="button" id="cancelAnnotation">Cancel</button>
			<button class="icon-btn" type="button" aria-label="Close" title="Close" id="closeAnnotation">×</button>
		</div>
	</div>

	<div class="preference-card">
		<input id="showAiPopup" type="checkbox" ${showPopupForDetectedAI ? 'checked' : ''}  />
		<div class="preference-copy">
			<label class="preference-title" for="showAiPopup">Show this window when detected AI inserts code</label>
			<div class="preference-help">Off = detected AI code is saved automatically without interruption. On = detected AI code opens this window before saving. Manual clipboard paste always opens this window.</div>
		</div>
	</div>

	<label>Quick Select Tool</label>
	<div class="quick-tools">
		<button class="quick-btn tool-btn" type="button" data-tool="ChatGPT">ChatGPT</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Cursor">Cursor</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Copilot">Copilot</button>
		<button class="quick-btn tool-btn" type="button" data-tool="GitHub Copilot">GitHub Copilot</button>
		<button class="quick-btn tool-btn" type="button" data-tool="VS Code Chat">VS Code Chat</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Claude">Claude</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Gemini">Gemini</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Gemini CLI">Gemini CLI</button>
		<button class="quick-btn tool-btn" type="button" data-tool="OpenCode">OpenCode</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Stack Overflow">StackOverflow</button>
		<button class="quick-btn tool-btn" type="button" data-tool="GeeksforGeeks">GFG</button>
		<button class="quick-btn tool-btn" type="button" data-tool="GitHub">GitHub</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Continue">Continue</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Codeium">Codeium</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Cody">Cody</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Unknown AI">Unknown AI</button>
		<button class="quick-btn tool-btn" type="button" data-tool="Other">Other</button>
	</div>



	<label>Quick Select Model</label>
	<div id="modelButtons" class="quick-tools"></div>

	<label>Selected Tool</label>
	<input id="selectedTool" class="selection-box selection-input" type="text" value="None" readonly />

	<label>Selected Model</label>
	<input id="selectedModel" class="selection-box selection-input" type="text" value="None" readonly />

	<label>Prompt</label>
	<textarea id="prompt" placeholder="Paste prompt (optional)...">${escapeHtml(prompt)}</textarea>

	<label>Notes</label>
	<textarea id="notes" placeholder="Any notes...">${escapeHtml(notes)}</textarea>

	<label>Code Ranges</label>
	<div class="range-help">Add as many separate start/end line pairs as needed. Gaps between ranges will not be annotated.</div>
	<div id="rangeList" class="range-list"></div>
	<button class="add-range" type="button" id="addRangeAnnotation">+ Add another range</button>

	<label>Verification Status</label>
	<select id="verificationStatus">
		<option value="Untested" ${verificationStatus === 'Untested' ? 'selected' : ''}>Untested</option>
		<option value="Tests passed" ${verificationStatus === 'Tests passed' ? 'selected' : ''}>Tests passed</option>
		<option value="Tests failed" ${verificationStatus === 'Tests failed' ? 'selected' : ''}>Tests failed</option>
		<option value="Manually reviewed" ${verificationStatus === 'Manually reviewed' ? 'selected' : ''}>Manually reviewed</option>
		<option value="Needs review" ${verificationStatus === 'Needs review' ? 'selected' : ''}>Needs review</option>
		<option value="Not sure" ${verificationStatus === 'Not sure' ? 'selected' : ''}>Not sure</option>
	</select>
	<input id="captureMethod" type="hidden" value="${escapeHtml(captureMethod)}" />
	<input id="provenanceStatus" type="hidden" value="${escapeHtml(provenanceStatus)}" />
	<input id="confidence" type="hidden" value="${escapeHtml(String(confidence))}" />


	<script nonce="${nonce}">
	const vscode = acquireVsCodeApi();
	document.getElementById('submitAnnotation').addEventListener('click', () => submit());
	document.getElementById('cancelAnnotation').addEventListener('click', () => cancel());
	document.getElementById('closeAnnotation').addEventListener('click', () => cancel());
	document.getElementById('addRangeAnnotation').addEventListener('click', () => addRange());
	document.getElementById('showAiPopup').addEventListener('change', event => setAiPopupPreference(event.target.checked));
	for (const btn of document.querySelectorAll('.tool-btn')) {
		btn.addEventListener('click', () => setTool(btn.dataset.tool));
	}
	const initialRanges = ${JSON.stringify(initialRanges)};

	function setAiPopupPreference(enabled) {
		vscode.postMessage({ type: 'setAiPopupPreference', enabled: !!enabled });
	}

	function addRange(startLine = '', endLine = '') {
		const list = document.getElementById('rangeList');
		const row = document.createElement('div');
		row.className = 'range-row';
		row.innerHTML =
			'<div><label>Start Line</label><input class="range-start" type="number" min="1" value="' + startLine + '" /></div>' +
			'<div><label>End Line</label><input class="range-end" type="number" min="1" value="' + endLine + '" /></div>' +
			'<button class="remove-range" type="button" title="Remove range">Remove</button>';
		row.querySelector('.remove-range').addEventListener('click', () => {
			if (list.children.length > 1) row.remove();
		});
		list.appendChild(row);
	}

	initialRanges.forEach((range) => addRange(range.startLine, range.endLine));

	// =========================
	// MODEL MAP
	// =========================
	const MODEL_MAP = {
		"ChatGPT": ["GPT-4o", "GPT-4.1", "GPT-5", "o3", "o4-mini", "Other"],
		"Cursor": ["Auto", "Claude 3.5 Sonnet", "GPT-4.1/o3-mini", "Gemini 2.5 Pro", "Other"],
		"Claude": ["Claude 3 Haiku", "Claude 3 Sonnet", "Claude 3.5 Sonnet", "Claude 3.7 Sonnet", "Other"],
		"Gemini": ["Auto", "Other"],
		"Gemini CLI": ["Auto", "Other"],
		"OpenCode": ["Auto", "Other"],
		"Copilot": ["Copilot GPT-4", "Copilot GPT-4o", "Copilot Workspace", "Copilot Chat", "Other"],
		"GitHub Copilot": ["Copilot Chat", "Copilot Inline", "Other"],
		"VS Code Chat": ["Auto", "Copilot Chat", "Other"],
		"Continue": ["Auto", "Claude", "GPT", "Gemini", "Other"],
		"Codeium": ["Auto", "Other"],
		"Cody": ["Auto", "Claude", "GPT", "Other"],
		"Unknown AI": [],
		"Stack Overflow": ["Human Answer", "Community Answer", "Accepted Answer", "AI-generated Answer", "Other"],
		"GeeksforGeeks": [],
		"GitHub": [],
		"Other": []
	};

	// =========================
	// RENDER MODEL BUTTONS
	// =========================
	function renderModelButtons(tool) {
		const container = document.getElementById("modelButtons");
		if (!container) return;

		container.innerHTML = "";

		const models = MODEL_MAP[tool] || [];

		models.forEach(m => {
			const btn = document.createElement("button");
			btn.type = "button"; 
			btn.className = "quick-btn model-btn";
			btn.dataset.model = m;
			btn.textContent = m;

			btn.onclick = () => setModel(m);

			container.appendChild(btn);
		});

		// If a model is already selected (e.g. editing), reflect it in the buttons.
		const modelBox = document.getElementById('selectedModel');
		const currentModel = modelBox ? modelBox.value : '';
		if (currentModel && currentModel !== 'None') {
			for (const btn of document.querySelectorAll('.model-btn')) {
				btn.classList.toggle('selected', btn.dataset.model === currentModel);
			}
		}
	}

	// =========================
	// SET TOOL
	// =========================
	function setTool(t) {
		const toolBox = document.getElementById('selectedTool');
		if (toolBox) {
			if (t === 'Other') {
				toolBox.value = '';
				toolBox.placeholder = 'Other';
				toolBox.readOnly = false;
				toolBox.focus();
			} else {
				toolBox.value = t;
				toolBox.placeholder = '';
				toolBox.readOnly = true;
			}
		}

		for (const btn of document.querySelectorAll('.tool-btn')) {
			btn.classList.toggle('selected', btn.dataset.tool === t);
		}

		renderModelButtons(t);

		// reset model when tool changes
		const modelBox = document.getElementById('selectedModel');
		if (modelBox) {
			modelBox.value = "None";
			modelBox.placeholder = "";
			modelBox.readOnly = true;
		}

		for (const btn of document.querySelectorAll('.model-btn')) {
			btn.classList.remove('selected');
		}
	}

	// =========================
	// SET MODEL
	// =========================
	function setModel(m) {
	const modelBox = document.getElementById('selectedModel');
		if (modelBox) {
			if (m === 'Other') {
				modelBox.value = '';
				modelBox.placeholder = 'Other';
				modelBox.readOnly = false;
				modelBox.focus();
			} else {
				modelBox.value = m;
				modelBox.placeholder = '';
				modelBox.readOnly = true;
			}
		}

		for (const btn of document.querySelectorAll('.model-btn')) {
			btn.classList.toggle('selected', btn.dataset.model === m);
		}
	}

	// =========================
	// INIT ON LOAD
	// =========================
	window.addEventListener('DOMContentLoaded', () => {
		const initialTool = ${safeJsString(tool)} || "ChatGPT";
		const knownTools = new Set(Array.from(document.querySelectorAll('.tool-btn')).map((b) => b.dataset.tool));
		const toolIsKnown = knownTools.has(initialTool);

		if (toolIsKnown) {
			setTool(initialTool);
		} else {
			// Treat persisted custom values as "Other" so the field stays editable.
			setTool('Other');
			const toolBox = document.getElementById('selectedTool');
			if (toolBox) {
				toolBox.value = initialTool;
				toolBox.placeholder = 'Other';
				toolBox.readOnly = false;
			}
		}

		// Preselect model if editing existing annotation.
		const initialModel = ${safeJsString(model)} || "";
		if (initialModel) {
			// Only treat the model as "known" if it exists in the currently rendered model list.
			const knownModels = new Set(Array.from(document.querySelectorAll('.model-btn')).map((b) => b.dataset.model));
			if (knownModels.has(initialModel)) {
				setModel(initialModel);
			} else {
				setModel('Other');
				const modelBox = document.getElementById('selectedModel');
				if (modelBox) {
					modelBox.value = initialModel;
					modelBox.placeholder = 'Other';
					modelBox.readOnly = false;
				}
			}
		}
	});

	window.addEventListener('keydown', (e) => {
		if (e && e.key === 'Escape') {
			cancel();
		}
	});

	// =========================
	// SUBMIT
	// =========================
	function submit() {
		const ranges = Array.from(document.querySelectorAll('.range-row')).map((row) => ({
			startLine: Number(row.querySelector('.range-start').value),
			endLine: Number(row.querySelector('.range-end').value),
		})).filter((range) => Number.isFinite(range.startLine) && Number.isFinite(range.endLine) && range.startLine > 0 && range.endLine >= range.startLine);
		const startLine = ranges[0]?.startLine;
		const endLine = ranges[0]?.endLine;

		vscode.postMessage({
			type: 'submit',
			tool: document.getElementById('selectedTool').value || document.getElementById('selectedTool').placeholder,
			model: document.getElementById('selectedModel').value || document.getElementById('selectedModel').placeholder,
			prompt: document.getElementById('prompt').value,
			notes: document.getElementById('notes').value,
			captureMethod: document.getElementById('captureMethod').value,
			provenanceStatus: document.getElementById('provenanceStatus').value,
			confidence: Number(document.getElementById('confidence').value || 1),
			verificationStatus: document.getElementById('verificationStatus').value,
			startLine,
			endLine,
			ranges
		});
	}

	// =========================
	// CANCEL
	// =========================
	function cancel() {
		vscode.postMessage({ type: 'cancel' });
	}
</script>

	</body>
	</html>
	`;
}

// =========================
// SELECTION CHECK
// =========================
function getNonEmptySelection(editor: vscode.TextEditor): vscode.Selection | undefined {
	const selection = editor.selection;
	if (selection.isEmpty) {return undefined;}
	return selection;
}

function getBestEditor(): vscode.TextEditor | undefined {
	const active = vscode.window.activeTextEditor;
	if (active && active.document.uri.scheme === 'file') {
		return active;
	}
	return vscode.window.visibleTextEditors.find((editor) => editor.document.uri.scheme === 'file');
}


function getRangeFromManualLines(
	document: vscode.TextDocument,
	startLine?: number,
	endLine?: number
): vscode.Range | undefined {
	if (
		typeof startLine !== 'number' ||
		typeof endLine !== 'number' ||
		!Number.isFinite(startLine) ||
		!Number.isFinite(endLine)
	) {
		return undefined;
	}

	const startZero = Math.floor(startLine) - 1;
	const endZero = Math.floor(endLine) - 1;

	if (startZero < 0 || endZero < 0 || endZero < startZero) {
		return undefined;
	}

	const safeStart = Math.max(0, Math.min(document.lineCount - 1, startZero));
	const safeEnd = Math.max(safeStart, Math.min(document.lineCount - 1, endZero));

	const endChar = document.lineAt(safeEnd).text.length;

	return new vscode.Range(
		new vscode.Position(safeStart, 0),
		new vscode.Position(safeEnd, endChar)
	);
}


function getRangesFromManualLines(
	document: vscode.TextDocument,
	lineRanges?: Array<{ startLine: number; endLine: number }>
): vscode.Range[] | undefined {
	if (!Array.isArray(lineRanges) || !lineRanges.length) { return undefined; }
	const ranges = lineRanges
		.map(({ startLine, endLine }) => getRangeFromManualLines(document, startLine, endLine))
		.filter((range): range is vscode.Range => !!range)
		.sort((a, b) => a.start.compareTo(b.start) || a.end.compareTo(b.end));
	return ranges.length ? ranges : undefined;
}

function textForRanges(document: vscode.TextDocument, ranges: readonly vscode.Range[]): string {
	return ranges.map((range) => document.getText(range)).join('\n\n');
}

function lineStartOffsets(text: string): number[] {
	const starts = [0];
	for (let index = 0; index < text.length; index += 1) {
		if (text.charCodeAt(index) === 10) { starts.push(index + 1); }
	}
	return starts;
}

function offsetAtSnapshotPosition(text: string, position: vscode.Position): number {
	const starts = lineStartOffsets(text);
	const safeLine = Math.max(0, Math.min(starts.length - 1, position.line));
	const lineStart = starts[safeLine];
	const nextLineStart = safeLine + 1 < starts.length ? starts[safeLine + 1] : text.length;
	const rawLineEnd = nextLineStart > lineStart && text.charCodeAt(nextLineStart - 1) === 10
		? nextLineStart - 1
		: nextLineStart;
	const lineEnd = rawLineEnd > lineStart && text.charCodeAt(rawLineEnd - 1) === 13
		? rawLineEnd - 1
		: rawLineEnd;
	return Math.min(lineEnd, lineStart + Math.max(0, position.character));
}

function snapshotTextForRange(text: string, range: vscode.Range): string {
	const start = offsetAtSnapshotPosition(text, range.start);
	const end = offsetAtSnapshotPosition(text, range.end);
	return text.slice(Math.min(start, end), Math.max(start, end));
}



/** Writes out pending study events; VS Code gives deactivate() a few seconds on shutdown. */
let shutdownStudyLogging: (() => Promise<void>) | undefined;

// =========================
// ACTIVATE
// =========================
export function activate(context: vscode.ExtensionContext): void {

	const consumedKey = 'sourcedoc.consumedClaudeOperations';

	for (const id of context.workspaceState.get<string[]>(consumedKey, [])) {
		consumedClaudeOperations.add(id);
	}

	async function markClaudeOperationsConsumed(ids: readonly string[] | undefined): Promise<void> {
		if (!ids?.length) {return;}
		for (const id of ids) {consumedClaudeOperations.add(id);}
		await context.workspaceState.update(consumedKey, [...consumedClaudeOperations].slice(-2000));
	}

	const captureDiagnostics = vscode.window.createOutputChannel('Vibe-It Capture');
	context.subscriptions.push(captureDiagnostics);
	const agentCapture = new AgentCaptureService(context, captureDiagnostics);
	const captureStartedAt=Date.now();
	registerAgentCaptureCommands(context,agentCapture,captureDiagnostics);
	void agentCapture.refreshOriginalCursorRunner();
	const autoDetectSettingKey = 'sourcedoc.settings.autoAnnotationDetection';
	// Keep the original automatic popup workflow enabled on activation.
	// This restores VS Code Chat capture and manual clipboard-paste annotation behavior.
	//void context.workspaceState.update(autoDetectSettingKey, true);

	if (
		context.workspaceState.get<boolean>(
			autoDetectSettingKey
		) === undefined
	) {
		void context.workspaceState.update(
			autoDetectSettingKey,
			true
		);
	}

	const studyLog = new StudyLog(context);
	const model = new SourcePasteModel(context, studyLog);
	const contributionJournal = new ContributionJournal(context.workspaceState);
	const journalError=(error:unknown)=>captureDiagnostics.appendLine(`Capture/provenance: ${String(error)}. Check history and capture status.`);
	// Recover completed IDs if the separate adapter checkpoint write was interrupted.
	const completedRecords=contributionJournal.records().filter(r=>r.actor==='ai'&&(r.outcome==='applied'||r.outcome==='historical-only'));
	for(const r of completedRecords)if(r.tool==='Claude')for(const id of r.operationIds)consumedClaudeOperations.add(id);
	void agentCapture.recordConsumed(completedRecords.flatMap(r=>r.operationIds)).catch(journalError);
	context.subscriptions.push(model);
	context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(document => model.rememberDocument(document)));

	// Registered before the model's change listener so it sees annotation ranges as they
	// were before each change.
	const studyChanges = new StudyChangeLogger(studyLog, model);
	context.subscriptions.push(studyChanges);
	shutdownStudyLogging = async () => {
		studyChanges.finishAllTyping();
		await studyLog.whenWritten();
		await contributionJournal.whenWritten();
	};

	const recentEdits=new RecentEdits();
	const priorEditorClaims=new WeakMap<vscode.TextDocumentChangeEvent,PriorClaim[]>();
	function snapshotAIClaims(uri:vscode.Uri,before:string):PriorClaim[]{
		if(before.length>1_000_000)return [];
		const claims:PriorClaim[]=[];
		for(const a of model.getAnnotations(uri)){
			const source={tool:a.source.tool,model:a.source.model,modelIdentity:a.source.modelIdentity?{...a.source.modelIdentity}:undefined};
			for(const span of getCurrentLiveSpans(a,before))claims.push({span,source});
			if(claims.length>20000)return [];
		}
		return claims;
	}
	const markers = new SourceMarkers(model,recentEdits);
	context.subscriptions.push(markers,vscode.window.onDidChangeVisibleTextEditors(()=>markers.refreshAllVisibleEditors()));

	const localHistory = new LocalHistoryService(context, model);
	context.subscriptions.push(localHistory);
	context.subscriptions.push(vscode.workspace.onDidRenameFiles(async (event) => {
		for (const file of event.files) {
			recentEdits.clear(file.oldUri.toString());recentEdits.clear(file.newUri.toString());
			await model.renameAnnotations(file.oldUri, file.newUri);

		}
	}));
	const studio = new StudioPanel(context, model, localHistory);
	context.subscriptions.push(studio);
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openStudio', (annotationId?: string) => studio.open(typeof annotationId === 'string' ? annotationId : undefined)));
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openLocalHistory', () => studio.openHistory()));
	const changeContracts=registerContracts(context,model);
	const dashboardChanged=new vscode.EventEmitter<void>();context.subscriptions.push(dashboardChanged);
	const getDecisions=registerDecisionCommands(context,model,changeContracts,()=>dashboardChanged.fire());
	const contextReceipts=registerContext(context,model,getDecisions,()=>dashboardChanged.fire());
	registerWorkflowCommands(context,model);
	const reviewPackageStore = new ReviewPackageStore(context);
	context.subscriptions.push(reviewPackageStore);
	const publishReview = new PublishReviewPanel(context, model, reviewPackageStore);
	context.subscriptions.push(publishReview);
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openPublishReview', () => publishReview.open()));
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.repairAnnotationLocations', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor || editor.document.uri.scheme !== 'file') {
			void vscode.window.showWarningMessage('Vibe-It: Open the affected code file before repairing annotations.');
			return;
		}
		if (!model.getAnnotations(editor.document.uri).length) {
			void vscode.window.showInformationMessage('Vibe-It: No annotations to repair in this file.');
			return;
		}
		const confirmed = await vscode.window.showWarningMessage(
			'Vibe-It will attempt to relink existing annotations using their original code snapshots. Unmatched annotations will be flagged for manual review. Make a project checkpoint first if you want an additional safety backup.',
			{ modal: true }, 'Relink annotations'
		);
		if (confirmed !== 'Relink annotations') {return;}
		const report = await model.repairAnnotationLocations(editor.document.uri);
		void vscode.window.showInformationMessage(`Vibe-It: ${report.repaired} relinked, ${report.unchanged} unchanged, ${report.unresolved} need manual review.`);
	}));
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.checkpointProject', () => localHistory.checkpointProject()));
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.clearLocalHistory', () => localHistory.clearWorkspaceHistory()));
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.checkpointCurrentFile', async () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {void vscode.window.showInformationMessage('Vibe-It: Open a source file first.');return;}
		if (await localHistory.makeManualCheckpoint(editor.document.uri)) {void vscode.window.showInformationMessage('Vibe-It: Local restore point saved.');}
	}));

	const webviewProvider = new SourceWebviewViewProvider(context.extensionUri, model, context, markers, studyLog, changeContracts, getDecisions, contextReceipts, dashboardChanged.event);
	context.subscriptions.push(webviewProvider);

	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(
			'sourcedoc.sourcePanel',
			webviewProvider,
			{ webviewOptions: { retainContextWhenHidden: true } }
		)
	);

	context.subscriptions.push(
		vscode.workspace.onDidChangeTextDocument(async (event) => {
			if (event.document.uri.scheme !== 'file') {return;}

			const appliedText=event.document.getText();
			const preText=documentSnapshots.get(event.document.uri.toString());
			if(preText!==undefined&&event.contentChanges.length&&vscode.workspace.isTrusted)priorEditorClaims.set(event,snapshotAIClaims(event.document.uri,preText));
			observedEditorModelChanges.set(event.document.uri.toString(),appliedText);
			await model.updateAnnotationsForDocumentChange(event.document, event.contentChanges);
			for (const change of event.contentChanges) {

				if (shouldRecordCodeEdit(change)) {
					const startLine = change.range.start.line + 1;
					const insertedLineCount = Math.max(1, change.text.split(/\r?\n/).length);
					await model.addTrackerEvent({
						type: 'code-edit',
						uri: event.document.uri.toString(),
						relativePath: vscode.workspace.asRelativePath(event.document.uri),
						startLine,
						endLine: startLine + insertedLineCount - 1,
						insertedText: change.text || undefined,
						tool: undefined,
						captureMethod: 'unknown',
						provenanceStatus: 'unknown',
						confidence: 0,
					});
				}
			}

			for (const editor of vscode.window.visibleTextEditors) {
				if (editor.document.uri.toString() === event.document.uri.toString()) {
					markers.refreshEditor(editor);
				}
			}
		})
	);

	markers.refreshAllVisibleEditors();

	// =========================
	// AUTO POPUP ON PASTE / AI APPLY
	// =========================
	let autoPopupInProgress = false;
	const activeCaptureFiles = new Set<string>();
	const AUTO_CAPTURE_DEBOUNCE_MS = 1300;
	const AUTO_CAPTURE_MIN_INTERVAL_MS = 250;
	let lastAutoPopupTime = 0;

	const documentSnapshots = new Map<string, string>();
	// Last contents actually processed by the model's VS Code text-change listener.
	// An off-screen Claude disk edit may never fire that listener.
	const observedEditorModelChanges = new Map<string, string>();
	for (const document of vscode.workspace.textDocuments) {
		if (document.uri.scheme === 'file') {
			documentSnapshots.set(document.uri.toString(), document.getText());
			observedEditorModelChanges.set(document.uri.toString(), document.getText());
		}
	}
	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument((document) => {
			if (document.uri.scheme === 'file') { documentSnapshots.set(document.uri.toString(), document.getText()); }
		}),
		vscode.workspace.onDidCloseTextDocument((document) => { documentSnapshots.delete(document.uri.toString()); observedEditorModelChanges.delete(document.uri.toString()); recentEdits.clear(document.uri.toString()); })
	);

	const pendingAutoCaptures = new Map<
		string,
		{
			document: vscode.TextDocument;
			/** Snapshot from before the first edit in this AI response burst. */
			baseText: string;
			ranges: Array<{ startLine: number; endLine: number }>;
			textParts: string[];
			timer: ReturnType<typeof setTimeout>;
			attributionAttempts?: number;
			firstSeenAt?: number;
			observations: Observation[];
		}
	>();

	context.subscriptions.push(vscode.workspace.onDidCloseTextDocument(doc=>{const key=doc.uri.toString(),p=pendingAutoCaptures.get(key);if(p){clearTimeout(p.timer);pendingAutoCaptures.delete(key);}}));
	// Retire the old confirmation workflow without deleting its historical records.
	// Keep a harmless compatibility handler for old user keybindings.
	for(const command of ['sourcedoc.confirmHumanSelection','sourcedoc.confirmRecentHumanEdits']){
		context.subscriptions.push(vscode.commands.registerCommand(command,()=>vscode.window.showInformationMessage('Vibe-It now tracks AI attribution only. Unattributed text remains unknown; human confirmation is no longer used.')));
	}
	context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openContributionHistory',async()=>{
		const editor=vscode.window.activeTextEditor;if(!editor||editor.document.uri.scheme!=='file')return;
		const doc=editor.document,text=doc.getText(),key=doc.uri.toString();
		const ai=model.getAnnotations(doc.uri).flatMap(a=>getCurrentLiveSpans(a,text));
		const summary=creditSummary(text,ai,[]);
		const continuity=model.getAnnotations(doc.uri).filter(a=>a.liveProvenance?.continuityOnly).flatMap(a=>getCurrentLiveSpans(a,text));
		const direct=model.getAnnotations(doc.uri).filter(a=>!a.liveProvenance?.continuityOnly).flatMap(a=>getCurrentLiveSpans(a,text));
		const counts={total:summary.total,aiAttributed:summary.verifiedAI,conflict:summary.conflict,unknown:summary.unknown,continuitySpanUnits:visibleSpans(text,continuity).reduce((n,r)=>n+text.slice(r.start,r.end).replace(/\s/gu,'').length,0),directSpanUnits:visibleSpans(text,direct).reduce((n,r)=>n+text.slice(r.start,r.end).replace(/\s/gu,'').length,0)};
		const records=contributionJournal.records(key).sort((a,b)=>a.at-b.at);
		const lines=['Vibe-It — contribution history','File: '+vscode.workspace.asRelativePath(doc.uri),'Surviving non-whitespace UTF-16 units (not effort): '+JSON.stringify(counts),'Direct/continuity span units are raw coverage before conflict exclusion; continuity does not identify the generating operation.','Unknown text may be human, uncaptured AI or another tool. Legacy developer confirmations below are historical assertions only; they do not affect live ownership.','Grouped operations share one observed transition; intermediate boundaries are not claimed. Delta counts are conservative text-alignment estimates.','Historical credit is independent of live ownership.',''];
		for(const r of records){lines.push(`${new Date(r.at).toISOString()} | ${r.tool}${r.modelConflict?' / conflicting model evidence':r.model?' / '+r.model+' ('+(r.modelKind??'unqualified')+')':''} | ${r.outcome} | ${r.operationIds.length} operation IDs${r.grouped?' (grouped)':''} | added-span units=${r.added??'unknown'} unmatched previous units=${r.removed??'unknown'}`,`  ${r.beforeHash.slice(0,12)} → ${r.afterHash.slice(0,12)}`);if(r.beforeExcerpt!==undefined&&r.afterExcerpt!==undefined)lines.push('  Before: '+JSON.stringify(r.beforeExcerpt),'  After: '+JSON.stringify(r.afterExcerpt));}
		if(!records.length)lines.push('No newly recorded operations for this file. Existing annotations remain in Studio.');
		await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({language:'plaintext',content:lines.join('\n')}),{preview:true});
	}));

	function rangesIntersectStrict(left: vscode.Range, right: vscode.Range): boolean {
		return left.start.isBefore(right.end) && right.start.isBefore(left.end);
	}


	function changeTouchesTrackedAnnotation(
		document: vscode.TextDocument,
		change: vscode.TextDocumentContentChangeEvent
	): boolean {
		return model.getAnnotations(document.uri).some((annotation) => {
			const existingRanges = annotation.ranges?.length ? annotation.ranges : [annotation.range];
			return existingRanges.some((range) => {
				if (change.range.isEmpty) {
					return change.range.start.isAfter(range.start) && change.range.start.isBefore(range.end);
				}
				return rangesIntersectStrict(range, change.range);
			});
		});
	}

	function shouldQueueAutoCapture(change: vscode.TextDocumentContentChangeEvent): boolean {
		return change.rangeLength>0||change.text.length>0;
	}

	function mergePendingLineRange(
		ranges: Array<{ startLine: number; endLine: number }>,
		next: { startLine: number; endLine: number }
	): void {
		let merged = { ...next };
		const kept: Array<{ startLine: number; endLine: number }> = [];
		for (const range of ranges) {
			if (merged.startLine <= range.endLine + 1 && merged.endLine >= range.startLine - 1) {
				merged.startLine = Math.min(merged.startLine, range.startLine);
				merged.endLine = Math.max(merged.endLine, range.endLine);
			} else {
				kept.push(range);
			}
		}
		kept.push(merged);
		kept.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
		ranges.splice(0, ranges.length, ...kept);
	}

	function transformPendingRangesForChanges(
		ranges: Array<{ startLine: number; endLine: number }>,
		changes: readonly vscode.TextDocumentContentChangeEvent[]
	): void {
		// Existing pending ranges refer to the document before this event. Move them
		// through every edit so later streamed AI edits do not make earlier ranges
		// point at the wrong lines.
		const ordered = [...changes].sort((a, b) => b.range.start.compareTo(a.range.start));
		for (const change of ordered) {
			const insertedLines = Math.max(0, change.text.split(/\r?\n/).length - 1);
			const removedLines = change.range.end.line - change.range.start.line;
			const delta = insertedLines - removedLines;
			for (const range of ranges) {
				if (range.startLine > change.range.end.line) {
					range.startLine += delta;
					range.endLine += delta;
				} else if (range.endLine >= change.range.start.line) {
					range.startLine = Math.min(range.startLine, change.range.start.line);
					range.endLine = Math.max(range.startLine, range.endLine + delta, change.range.start.line + insertedLines);
				}
			}
		}
	}

	function queueAutoCaptureBatch(
		document: vscode.TextDocument,
		changes: readonly vscode.TextDocumentContentChangeEvent[],
		preChangeText?: string,
		projectionOnly=false,
		priorClaims?:PriorClaim[]
	): void {
		if (document.uri.scheme !== 'file' || changes.length === 0) { return; }

		const key = document.uri.toString();
		let existing = pendingAutoCaptures.get(key);
		if(preChangeText===undefined||preChangeText===document.getText())return;
		if(existing&&existing.observations.at(-1)?.after!==preChangeText){captureDiagnostics.appendLine("Observation discontinuity; prior pending sequence cannot be safely bridged.");clearTimeout(existing.timer);pendingAutoCaptures.delete(key);existing=undefined;}
		if(existing)existing.attributionAttempts=0;
		if (existing) {
			clearTimeout(existing.timer);
			transformPendingRangesForChanges(existing.ranges, changes);
		}


		const queued = existing ?? {
			document,
			baseText: preChangeText,
			firstSeenAt: Date.now(),
			observations: [],
			ranges: [],
			textParts: [],
			timer: setTimeout(() => undefined, 0),
		};
		if (!existing) { clearTimeout(queued.timer); }

		// contentChanges use positions from the pre-change document. Convert each
		// start line to its location in the final document by accounting for edits
		// located before it in the same batch.
		const ascending = [...changes].sort((a, b) => a.range.start.compareTo(b.range.start));
		let cumulativeLineDelta = 0;
		for (const change of ascending) {

			const insertedText = change.text || '';
			const insertedLines = Math.max(0, insertedText.split(/\r?\n/).length - 1);
			const removedLines = change.range.end.line - change.range.start.line;
			if (!shouldQueueAutoCapture(change)) {
				cumulativeLineDelta += insertedLines - removedLines;
				continue;
			}
			const finalBaseLine = Math.max(0, change.range.start.line + cumulativeLineDelta);

			const oldSegment = preChangeText === undefined
				? undefined
				: snapshotTextForRange(preChangeText, change.range);
			const preciseRuns = oldSegment === undefined
				? []
				: changedLineRuns(oldSegment, insertedText);

			if (preciseRuns.length) {
				for (const run of preciseRuns) {
					mergePendingLineRange(queued.ranges, {
						startLine: finalBaseLine + run.startLine,
						endLine: finalBaseLine + run.endLine,
					});
				}
			} else if (oldSegment === undefined || oldSegment !== insertedText) {
				// Snapshot unavailable: retain the prior safe behavior. Pure deletions do
				// not create a code annotation because there is no resulting code to mark.
				if (insertedText.length) {
					const endLine = Math.max(finalBaseLine, finalBaseLine + insertedLines);
					mergePendingLineRange(queued.ranges, { startLine: finalBaseLine, endLine });
				} else {
					// Preserve deletion-only tool operation evidence for existing tracked code.
					// This anchor is NOT an annotation range: flushAutoCapture reconciles
					// each affected annotation without claiming the whole file.
					mergePendingLineRange(queued.ranges, { startLine: finalBaseLine, endLine: finalBaseLine });
				}
			}

			if (insertedText.trim()) { queued.textParts.push(insertedText); }
			while(queued.textParts.length>128)queued.textParts.shift();
			cumulativeLineDelta += insertedLines - removedLines;
		}

		queued.observations=appendObservation(queued.observations,{before:preChangeText,after:document.getText(),at:Date.now(),projectionOnly,priorClaims:queued.observations.length?undefined:priorClaims,edits:changes.map(c=>({rangeOffset:c.rangeOffset,rangeLength:c.rangeLength,text:c.text}))},()=>captureDiagnostics.appendLine("Observation limit or gap: older unverified transitions may be unavailable."));
		if(!queued.observations.length||queued.observations.at(-1)?.after!==document.getText()){pendingAutoCaptures.delete(key);return;}
		queued.baseText=queued.observations[0].before;queued.firstSeenAt=queued.observations[0].at;
		if (queued.ranges.length === 0) { queued.ranges.push({startLine:0,endLine:0}); }
		queued.document = document;
		queued.timer = setTimeout(() => { void flushAutoCapture(key); }, AUTO_CAPTURE_DEBOUNCE_MS);
		pendingAutoCaptures.set(key, queued);
	}

	function retainPendingObservations(key:string,previous:NonNullable<ReturnType<typeof pendingAutoCaptures.get>>):void{
		const newer=pendingAutoCaptures.get(key);if(!newer||previous.document!==newer.document||previous.observations.at(-1)?.after!==newer.observations[0]?.before)return;
		let observations=[...previous.observations];for(const observation of newer.observations)observations=appendObservation(observations,observation,()=>captureDiagnostics.appendLine("Observation limit or gap during pending reconciliation."));
		if(!observations.length)return;
		newer.observations=observations;newer.baseText=observations[0].before;newer.firstSeenAt=observations[0].at;
	}
	async function flushAutoCapture(key: string): Promise<void> {
		const pending = pendingAutoCaptures.get(key);
		if (!pending) {return;}
		if(!vscode.workspace.isTrusted||!context.workspaceState.get<boolean>(autoDetectSettingKey,true)){pendingAutoCaptures.delete(key);return;}

		const popupRequested=context.workspaceState.get<boolean>(AI_POPUP_SETTING_KEY,false);
		if (activeCaptureFiles.has(key) || (popupRequested&&(autoPopupInProgress||Date.now()-lastAutoPopupTime<AUTO_CAPTURE_MIN_INTERVAL_MS))) {
			pending.timer = setTimeout(() => { void flushAutoCapture(key); }, AUTO_CAPTURE_DEBOUNCE_MS);
			return;
		}

		pendingAutoCaptures.delete(key);
		const document = pending.document;
		const observedAfterText = document.getText(),observedVersion=document.version;
		const isCurrent=()=>!document.isClosed&&document.version===observedVersion&&document.getText()===observedAfterText&&vscode.workspace.isTrusted&&context.workspaceState.get<boolean>(autoDetectSettingKey,true)&&vscode.workspace.textDocuments.includes(document);
		if(!isCurrent())return;
		if (document.uri.scheme !== 'file' || document.lineCount === 0) {return;}

		// All ownership ranges are derived after exact observation matching. A
		// whole-file line diff is only useful as a diagnostic, not a capture gate.
		if(!pending.observations.length||pending.observations.at(-1)?.after!==observedAfterText)return;

		activeCaptureFiles.add(key);
		const needsPopup=context.workspaceState.get<boolean>(AI_POPUP_SETTING_KEY,false);
		if(needsPopup)autoPopupInProgress=true;
		lastAutoPopupTime = Date.now();

		try {


			const transcriptEvidence=await loadClaudeTranscriptEvidence(document);
			const blocked=new WeakSet<Observation>();
			const matchObservation=async(o:Observation):Promise<AdapterAttribution|undefined>=>{
				let conflict=false;
				const claudeMatch=matchClaudeTranscriptEvidence(transcriptEvidence,o.before,o.after,o.at,()=>{conflict=true;});
				const hookTrace=agentCapture.match(o.before,o.after,document.uri.fsPath,o.at,()=>{conflict=true;});
				if(conflict){blocked.add(o);return undefined;}
				const hookMatch:AdapterAttribution|undefined=hookTrace?{tool:hookTrace.tool,model:hookTrace.model,modelIdentity:hookTrace.modelIdentity,prompt:hookTrace.prompt,confidence:0.98,captureMethod:'agent-hook',provenanceStatus:'verified-by-adapter',operationId:hookTrace.operationId,operationIds:hookTrace.operationIds,relatedPrompts:hookTrace.relatedPrompts,reason:hookTrace.reason}:undefined;
				const sameClaude=claudeMatch&&hookMatch?.tool==='Claude'&&claudeMatch.operationIds?.length&&JSON.stringify(claudeMatch.operationIds)===JSON.stringify(hookMatch.operationIds);
				if(sameClaude&&hookMatch&&claudeMatch)return {...hookMatch,...reconcileCaptureModel(hookMatch,claudeMatch),prompt:claudeMatch.prompt||hookMatch.prompt};
				if(hookTrace?.checkpointVerified&&hookMatch?.tool==='Claude')return hookMatch;
				if(claudeMatch&&hookMatch){blocked.add(o);return undefined;}return claudeMatch??hookMatch;
			};
			const planned=await planCaptureSpans(pending.observations,observedAfterText,matchObservation,o=>blocked.has(o));
			if(!isCurrent()){retainPendingObservations(key,pending);return;}
			const groups=planned.map(group=>({...group,ranges:group.ranges.map(r=>new vscode.Range(r.startLine,0,r.endLine,document.lineAt(r.endLine).text.length))}));
			// Allow delayed evidence before writing provisional history.
			if(groups.length&&planned.reduce((n,g)=>n+g.endIndex-g.startIndex+1,0)<pending.observations.length&&(pending.attributionAttempts??0)<12&&!pendingAutoCaptures.has(key)){
				pending.attributionAttempts=(pending.attributionAttempts??0)+1;pending.timer=setTimeout(()=>{void flushAutoCapture(key);},1100);pendingAutoCaptures.set(key,pending);return;
			}
			if (groups.length&&planned.reduce((n,g)=>n+g.endIndex-g.startIndex+1,0)<pending.observations.length){
				captureDiagnostics.appendLine(`[${new Date().toISOString()}] Partial attribution: ${planned.reduce((n,g)=>n+g.endIndex-g.startIndex+1,0)}/${pending.observations.length} observed transitions matched in ${vscode.workspace.asRelativePath(document.uri)}. Unmatched changes remain unknown.`);
			}
			if (!groups.length) {
				// Claude may write its transcript after VS Code applies the edit. Retry
				// a bounded number of times without losing the original before snapshot.
				// Do not override a newer queued burst or attribute unrelated typing.
				const attempts = pending.attributionAttempts || 0;
				if (attempts < 12 && !pendingAutoCaptures.has(key) && isCurrent()) {
					pending.attributionAttempts = attempts + 1;
					pending.timer = setTimeout(() => {void flushAutoCapture(key);}, 1100);
					pendingAutoCaptures.set(key, pending);
					return;
				}
				captureDiagnostics.appendLine(`[${new Date().toISOString()}] No matching confirmed AI file operation: ${vscode.workspace.asRelativePath(document.uri)}. ${pending.ranges.length} observed line-context range(s); no AI annotation created; unmatched changes remain unknown. Claude transcripts or configured agent hooks must exactly replay the observed file contents. Unsupported shell or patch formats, ambiguous agents, and unobserved chat modes require manual annotation.`);
				return;
			}

			for(const group of groups){
			const matchedOperation=group.match;const ranges=group.ranges;
			// Preserve every confirmed transition before projection or consumption, even if its text was overwritten.
			if(!isCurrent()){retainPendingObservations(key,pending);return;}
			const journalId=await contributionJournal.recordAI(key,group.observation.before,group.observation.after,group.observation.at,matchedOperation);
			if(!isCurrent()){retainPendingObservations(key,pending);return;}
			const finishOperation=async(outcome:'applied'|'historical-only')=>{
				await contributionJournal.finish(journalId,outcome);
				const ids=matchedOperation.operationIds??(matchedOperation.operationId?[matchedOperation.operationId]:[]);
				await markClaudeOperationsConsumed(matchedOperation.tool==='Claude'?ids:undefined);
				await agentCapture.recordConsumed(ids);
			};
			if(group.unresolvedLines.length&&isCurrent()){
				recentEdits.noteVerified(key,observedAfterText,observedVersion,group.unresolvedLines,matchedOperation.tool+' · '+modelIdentityLabel(matchedOperation));markers.refreshAllVisibleEditors();
			}
			if(!ranges.length){await finishOperation('historical-only');captureDiagnostics.appendLine('Verified operation recorded in contribution history; no confidently surviving visible spans. Exact single-line locations may display an unresolved-edit notice.');continue;}
			if(!isCurrent())return;
			const inferred: SourceMetadata = {
				...matchedOperation,
				sourceType: 'ai',
				verificationStatus: 'Untested',
			};



			// Human clipboard paste keeps the existing confirmation/edit popup. Detected AI
			// insertions are saved automatically so Claude/VS Code Chat can work without
			// interrupting the coding flow. Unknown/ambiguous attribution still asks the
			// user instead of silently recording potentially human typing as AI code.
			const isManualClipboardPaste = inferred.captureMethod === 'clipboard';
			const isDetectedAI = !!matchedOperation?.operationId && !isManualClipboardPaste && !!inferred.tool && inferred.tool !== 'Unknown AI';
			let metadata: SourceMetadata & { startLine?: number; endLine?: number; ranges?: Array<{ startLine: number; endLine: number }> };

			const showPopupForDetectedAI = context.workspaceState.get<boolean>(AI_POPUP_SETTING_KEY, false);

			if (isDetectedAI && (!showPopupForDetectedAI||groups.length>1)) {
				metadata = {
					...inferred,
					confirmedByUser: false,
					verificationStatus: inferred.verificationStatus || 'Untested',
				};
			} else {
				const confirmed = await openAnnotationModal(context, inferred, ranges, { log: studyLog, trigger: 'automatic' });
				if (!confirmed||!isCurrent()) {return;}
				metadata = confirmed;
				// Preserve the exact operation correlation when the confirmed agent still matches.
				// A user changing the agent in the popup must not inherit Claude's operation ID.
				metadata.operationId = metadata.tool === matchedOperation.tool ? matchedOperation.operationId : undefined;
				metadata.relatedPrompts = metadata.tool === matchedOperation.tool ? matchedOperation.relatedPrompts : undefined;
				metadata.modelIdentity = metadata.tool === matchedOperation.tool && (metadata.model?.trim()||undefined) === matchedOperation.model ? matchedOperation.modelIdentity : undefined;
				metadata.confirmedByUser = true;
				metadata.provenanceStatus = 'verified-by-user';
				metadata.captureMethod = metadata.captureMethod || 'user-confirmation';
				metadata.confidence = 1;
				metadata.verificationStatus = metadata.verificationStatus || 'Untested';
			}


			if(!isCurrent())return;
			const manualRanges = getRangesFromManualLines(document, metadata.ranges);
			const finalRanges = manualRanges ?? ranges;
			const allowedOffsets=finalRanges.flatMap(r=>{const start=positionOffset(observedAfterText,r.start),end=positionOffset(observedAfterText,r.end);return start!==undefined&&end!==undefined?[{start,end}]:[];});
			const spans=intersectSpans(group.spans,allowedOffsets);
			const continuity=sameCaptureSource(metadata,matchedOperation)?subtractSpans(intersectSpans(group.continuitySpans,allowedOffsets),model.getAnnotations(document.uri).flatMap(a=>getCurrentLiveSpans(a,observedAfterText))):[];
			if(!spans.length&&!continuity.length){await finishOperation('historical-only');captureDiagnostics.appendLine('Verified operation retained; no supported surviving ownership.');continue;}
			const applied=await applyCaptureOwnership(model,document,observedAfterText,metadata,spans,continuity,finalRanges,isCurrent);
			if(!applied)return;
			await finishOperation('applied');
			captureDiagnostics.appendLine(`[${new Date().toISOString()}] Captured ${metadata.tool || 'AI'} operation in ${vscode.workspace.asRelativePath(document.uri)} (${finalRanges.length} line-context range(s); ${spans.length} observed-text span(s); ${continuity.length} source-continuity span(s)).`);
			}
		} catch(error) {
			journalError(error);
		} finally {
			activeCaptureFiles.delete(key);
			if(needsPopup)autoPopupInProgress = false;
		}
	}

	context.subscriptions.push(
		vscode.workspace.onDidChangeTextDocument((event) => {
			if (event.document.uri.scheme !== 'file') {return;}

			const key = event.document.uri.toString();
			const preChangeText = documentSnapshots.get(key);
			if(preChangeText!==undefined&&event.contentChanges.length){
				if(vscode.workspace.isTrusted&&vscode.workspace.getWorkspaceFolder(event.document.uri))recentEdits.observe(key,preChangeText,event.document.getText(),event.contentChanges,event.document.version,Date.now(),event.reason!==vscode.TextDocumentChangeReason.Undo&&event.reason!==vscode.TextDocumentChangeReason.Redo);
				markers.refreshAllVisibleEditors();
			}
			const autoDetectEnabled = context.workspaceState.get<boolean>(
				autoDetectSettingKey,
				true
			);
			if (autoDetectEnabled && vscode.workspace.isTrusted && vscode.workspace.getWorkspaceFolder(event.document.uri)) {
				queueAutoCaptureBatch(event.document,event.contentChanges,preChangeText,event.reason===vscode.TextDocumentChangeReason.Undo||event.reason===vscode.TextDocumentChangeReason.Redo,priorEditorClaims.get(event));
			}

			// Always advance the snapshot, including while auto detection is disabled,
			// so the next AI edit is compared with the correct document version.
			documentSnapshots.set(key, event.document.getText());
		})
	);





	// Claude commonly writes directly to disk. VS Code does not guarantee that
	// onDidChangeTextDocument fires for an off-screen file. Keep baselines for
	// files we have actually observed and compare subsequent disk changes.
	// Never infer an AI author merely from the fact that a file changed.
	const diskSnapshots = new Map<string, string>();
	const diskCaptureTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const newlyCreated = new Set<string>();
	const knownDiskFiles=new Set<string>();
	let initialInventoryComplete=false;
	const diskRefreshRetries = new Map<string, number>();
	const diskWatcher = vscode.workspace.createFileSystemWatcher('**/*');
	context.subscriptions.push(diskWatcher);

	function eligibleDiskFile(uri: vscode.Uri): boolean {
		if (uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(uri)) { return false; }
		const relative = vscode.workspace.asRelativePath(uri).replace(/\\/g, '/');
		return !/(^|\/)(node_modules|\.git|dist|build|out|coverage)\//.test(relative);
	}

	// Seed baselines at startup, including files annotated in a prior session.
	// The baseline is not treated as a Claude change and cannot create an
	// annotation on activation.
	for (const doc of vscode.workspace.textDocuments) {
		if (eligibleDiskFile(doc.uri)) { diskSnapshots.set(doc.uri.toString(), doc.getText()); knownDiskFiles.add(doc.uri.toString()); }
	}
	for (const annotated of model.getAnnotatedFiles()) {
		try {
			const uri = vscode.Uri.parse(annotated.uri);
			if (eligibleDiskFile(uri) && !diskSnapshots.has(uri.toString())) {
				diskSnapshots.set(uri.toString(), fs.readFileSync(uri.fsPath, 'utf8'));
			}
		} catch { /* A tracked file may have been moved or deleted. */ }
	}

	void (async()=>{
		if(!vscode.workspace.isTrusted)return;
		try{
			const files=await vscode.workspace.findFiles('**/*','**/{node_modules,.git,dist,build,out,coverage}/**',1001);
			initialInventoryComplete=files.length<=1000;
			for(const uri of files)knownDiskFiles.add(uri.toString());
			let bytes=0;
			for(const uri of files){
				if(!eligibleDiskFile(uri)||diskSnapshots.has(uri.toString())||newlyCreated.has(uri.toString())||diskCaptureTimers.has(uri.toString()))continue;
				try{
					const stat=fs.statSync(uri.fsPath);if(!stat.isFile()||stat.size>250_000||bytes+stat.size>20_000_000)continue;
					const raw=fs.readFileSync(uri.fsPath);if(raw.includes(0))continue;
					const after=fs.statSync(uri.fsPath);if(after.mtimeMs!==stat.mtimeMs||after.size!==stat.size)continue;
					bytes+=raw.length;diskSnapshots.set(uri.toString(),raw.toString('utf8'));
				}catch{/* unavailable file */}
			}
		}catch{/* provider cannot enumerate workspace */}
	})();

	function queueObservedDiskChange(document: vscode.TextDocument, before: string, observedAt=Date.now(),priorClaims?:PriorClaim[]): void {
		const key = document.uri.toString();
		const after = document.getText();
		if (before === after) { return; }
		const runs = changedLineRuns(before, after);
		
		// Keep a safe anchor for deletion-only changes; never use a broad
		// full-file replacement range as annotation ownership.
		if (!runs.length) {runs.push({startLine:0,endLine:0});}
		const existing = pendingAutoCaptures.get(key);
		if (existing) {
			// The editor listener already owns this burst. Avoid duplicate writes.
			return;
		}
		const timer = setTimeout(() => { void flushAutoCapture(key); }, AUTO_CAPTURE_DEBOUNCE_MS);
		pendingAutoCaptures.set(key, {
			document,
			baseText: before,
			firstSeenAt: observedAt,
			observations:[{before,after,at:observedAt,priorClaims}],
			ranges: runs,
			textParts: runs.map(run => document.lineAt(Math.max(0, Math.min(run.startLine, document.lineCount - 1))).text),
			timer,
		});
	}

	function scheduleDiskCapture(uri: vscode.Uri, created: boolean): void {
		if (!eligibleDiskFile(uri)) { return; }
		const key = uri.toString();
		if (created) {
			newlyCreated.add(key);
			// Explorer's New File action can create a zero-byte file first.
			// Preserve that empty baseline for a later Claude Write event.
			if (!diskSnapshots.has(key)||(initialInventoryComplete&&!knownDiskFiles.has(key))) { diskSnapshots.set(key, ''); }
			knownDiskFiles.add(key);
		}
		clearTimeout(diskCaptureTimers.get(key));
		diskCaptureTimers.set(key, setTimeout(async () => {
			diskCaptureTimers.delete(key);
			const wasCreated = newlyCreated.delete(key);
			if (!context.workspaceState.get<boolean>(autoDetectSettingKey, true) || !vscode.workspace.isTrusted) { return; }
			try {
				const stat = await vscode.workspace.fs.stat(uri);
				if (stat.type !== vscode.FileType.File || stat.size > 1_000_000) { return; }
				const raw=fs.readFileSync(uri.fsPath);if(raw.includes(0))return;
				const diskText=raw.toString('utf8');
				
				const previous = diskSnapshots.get(key);
				const observation = planObservedDiskCapture(previous, diskText, wasCreated);
				// Unknown prior contents are a baseline, never an AI annotation.
				if (!observation) {
					if (previous === undefined) { diskSnapshots.set(key, diskText); }
					return;
				}
				const {before} = observation;
				const openDoc = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === key);
				// A dirty buffer is not necessarily the version Claude wrote to
				// disk. Reset the disk baseline but do not invent attribution.
				if (openDoc?.isDirty) { diskSnapshots.set(key, diskText); return; }
				const document = openDoc ?? await vscode.workspace.openTextDocument(uri);
				if (document.getText() !== diskText) {
					// VS Code sometimes delivers filesystem events before refreshing an
					// already-open editor. Keep the old baseline and retry shortly.
					const attempts = diskRefreshRetries.get(key) ?? 0;
					if (attempts < 3) {
						diskRefreshRetries.set(key, attempts + 1);
						scheduleDiskCapture(uri, wasCreated);
					} else {
						// Do not repeatedly attribute this stale buffer on later events.
						diskSnapshots.set(key, diskText);
						diskRefreshRetries.delete(key);
					}
					return;
				}
				diskRefreshRetries.delete(key);
				// An external writer can modify an off-screen file without VS Code
				// emitting a text-document change. Reconcile its existing annotation
				// ranges before the Claude attribution worker runs.
				const priorClaims=snapshotAIClaims(document.uri,before);
				if (observedEditorModelChanges.get(key) !== diskText) {
					await model.reconcileExternalDocumentChange(document,before);

					markers.refreshAllVisibleEditors();
					observedEditorModelChanges.set(key,diskText);
				}
				// Update the baseline even when attribution cannot be established,
				// so ordinary edits do not contaminate the next Claude match.
				diskSnapshots.set(key, diskText);
				queueObservedDiskChange(document,before,Date.now(),priorClaims);
			} catch (error) {
				console.error('Vibe-It disk capture failed:', error);
			}
		}, 900));
	}
	context.subscriptions.push(
		diskWatcher.onDidCreate(uri => scheduleDiskCapture(uri, true)),
		diskWatcher.onDidChange(uri => scheduleDiskCapture(uri, false)),
		diskWatcher.onDidDelete(uri=>{const key=uri.toString();recentEdits.clear(key);knownDiskFiles.delete(key);diskSnapshots.delete(key);newlyCreated.delete(key);clearTimeout(diskCaptureTimers.get(key));diskCaptureTimers.delete(key);}),
		vscode.workspace.onDidSaveTextDocument(doc => {
			if (eligibleDiskFile(doc.uri)) { diskSnapshots.set(doc.uri.toString(), doc.getText()); }
		}),
		vscode.workspace.onDidOpenTextDocument(doc => {
			if (eligibleDiskFile(doc.uri) && !diskSnapshots.has(doc.uri.toString())) {
				diskSnapshots.set(doc.uri.toString(), doc.getText());
			}
		}),
		vscode.workspace.onDidRenameFiles(event => {
			for (const item of event.files) {
				const oldKey = item.oldUri.toString();
				const snapshot = diskSnapshots.get(oldKey);
				diskSnapshots.delete(oldKey);
				if (snapshot !== undefined) { diskSnapshots.set(item.newUri.toString(), snapshot); }
			}
		}),
		{dispose: () => {
			for (const timer of diskCaptureTimers.values()) { clearTimeout(timer); }
			diskCaptureTimers.clear();
			newlyCreated.clear();
			diskRefreshRetries.clear();
		}}
	);

	// Independently ingest fresh verified native Claude checkpoints. The
	// editor/watcher remains the preferred source of observed transitions,
	// but no longer the only way to discover a supported file operation.
	const checkpointQueued=new Set<string>();let checkpointScanBusy=false;
	const checkpointTimer=setInterval(()=>{void (async()=>{
		if(checkpointScanBusy||!vscode.workspace.isTrusted||!context.workspaceState.get<boolean>(autoDetectSettingKey,true))return;
		checkpointScanBusy=true;
		try{
			const checkpoints=agentCapture.freshClaudeCheckpoints(captureStartedAt);
			for(const checkpoint of checkpoints.slice(-64)){
				if(checkpointQueued.has(checkpoint.id))continue;
				const uri=vscode.Uri.file(checkpoint.file),key=uri.toString();
				if(!eligibleDiskFile(uri)||pendingAutoCaptures.has(key)||activeCaptureFiles.has(key))continue;
				try{
					// Only recover a current exact post-state. Never resurrect stale
					// checkpoints or overwrite a dirty buffer's human edits.
					const document=vscode.workspace.textDocuments.find(d=>d.uri.toString()===key)??await vscode.workspace.openTextDocument(uri);
					if(document.isDirty||document.getText()!==checkpoint.after||pendingAutoCaptures.has(key)||activeCaptureFiles.has(key))continue;
					const priorClaims=snapshotAIClaims(document.uri,checkpoint.before);
					if(observedEditorModelChanges.get(key)!==checkpoint.after){
						await model.reconcileExternalDocumentChange(document,checkpoint.before);

						markers.refreshAllVisibleEditors();
						if(document.getText()!==checkpoint.after||pendingAutoCaptures.has(key)||activeCaptureFiles.has(key))continue;
						observedEditorModelChanges.set(key,checkpoint.after);
					}
					diskSnapshots.set(key,checkpoint.after);
					queueObservedDiskChange(document,checkpoint.before,checkpoint.at,priorClaims);
					if(pendingAutoCaptures.has(key)){checkpointQueued.add(checkpoint.id);captureDiagnostics.appendLine(`[${new Date().toISOString()}] Queued verified native Claude checkpoint for ${vscode.workspace.asRelativePath(uri)} (editor-independent recovery).`);}
				}catch{/* unavailable or changed file; do not infer a source */}
			}
			// Keep only current bounded evidence IDs; old events cannot be replayed.
			const current=new Set(checkpoints.map(x=>x.id));for(const id of checkpointQueued)if(!current.has(id))checkpointQueued.delete(id);
		}finally{checkpointScanBusy=false;}
	})().catch(error=>captureDiagnostics.appendLine('Vibe-It checkpoint scan failed: '+String(error)));},1200);
	context.subscriptions.push({dispose:()=>clearInterval(checkpointTimer)});



	// =========================
	// MANUAL ANNOTATE
	// =========================
	context.subscriptions.push(
		vscode.commands.registerCommand('sourcedoc.annotateSelection', async () => {
			const editor = getBestEditor();
			if (!editor) {
				vscode.window.showWarningMessage('Vibe-It: Open a code file first.');
				return;
			}

			const selection = getNonEmptySelection(editor);
			if (!selection) {
				vscode.window.showWarningMessage('Select code first.');
				return;
			}

			const metadata = await openAnnotationModal(context, undefined, selection, { log: studyLog, trigger: 'manual' });
			if (!metadata) {return;}

			const manualRanges = getRangesFromManualLines(editor.document, metadata.ranges);
			const finalRanges = manualRanges ?? [selection];
			const text = textForRanges(editor.document, finalRanges);
			await model.addAnnotation(editor.document.uri, finalRanges, text, metadata);
		})
	);

	// =========================
	// EDIT ANNOTATION
	// =========================
	context.subscriptions.push(
		vscode.commands.registerCommand(
			'sourcedoc.annotateExisting',
			async (
				arg?:
					| string
					| {
							annotationId?: string;
							uri?: string;
					}
			) => {
				let annotationId =
					typeof arg === 'string' ? arg : arg?.annotationId;

				let expectedUri =
					typeof arg === 'object' && arg?.uri ? arg.uri : undefined;

				if (!annotationId) {
					const editor = getBestEditor();
					if (!editor) {
						vscode.window.showWarningMessage('Vibe-It: Open an annotated code file first.');
						return;
					}
					const candidates = model.getAnnotations(editor.document.uri);
					if (!candidates.length) {
						vscode.window.showWarningMessage('Vibe-It: No annotations in the current file.');
						return;
					}
					const picked = await vscode.window.showQuickPick(
						candidates.map((item) => ({
							label: `${item.source.tool || 'Unspecified tool'} • Lines ${(item.ranges?.length ? item.ranges : [item.range]).map((range) => `${range.start.line + 1}–${range.end.line + 1}`).join(', ')}`,
							description: modelIdentityLabel(item.source,'') || undefined,
							detail: item.source.prompt || item.textPreview || undefined,
							id: item.id,
						})),
						{ placeHolder: 'Choose the AI annotation to edit' }
					);
					if (!picked) { return; }
					annotationId = picked.id;
					expectedUri = editor.document.uri.toString();
				}

				const annotation = model.getAnnotationById(annotationId);
				if (!annotation) {
					vscode.window.showWarningMessage(
						'Vibe-It: Could not find this annotation.'
					);
					return;
				}

				// Safety check: prevents wrong-file editing if old duplicate IDs still exist.
				if (expectedUri && annotation.uri !== expectedUri) {
					vscode.window.showWarningMessage(
						'Vibe-It: Annotation/file mismatch detected. Please reload the Extension Development Host once to repair old annotation IDs.'
					);
					return;
				}

				const targetUri = vscode.Uri.parse(annotation.uri);

				let document: vscode.TextDocument;

				try {
					document = await vscode.workspace.openTextDocument(targetUri);
					await vscode.window.showTextDocument(document, { preview: false });
				} catch {
					vscode.window.showWarningMessage(
						'Vibe-It: Could not open the file for this annotation.'
					);
					return;
				}

				const result = await openAnnotationModal(
					context,
					{
						...annotation.source,
						verificationStatus: annotation.verificationStatus,
					},
					annotation.ranges?.length ? annotation.ranges : [annotation.range],
					{ log: studyLog, trigger: 'edit', annotation: annotation.id }
				);

				if (!result) {return;}

				await model.updateAnnotation(annotationId, result);

				if (result.ranges?.length) {
					const ok = await model.updateAnnotationRanges(
						annotationId,
						result.ranges.map((range) => ({ startLine: range.startLine - 1, endLine: range.endLine - 1 }))
					);

					if (!ok) {
						vscode.window.showWarningMessage(
							'Vibe-It: Could not update annotation range.'
						);
						return;
					}
				}
			}
		)
	);

	// =========================
	// DELETE
	// =========================
	context.subscriptions.push(
		vscode.commands.registerCommand('sourcedoc.deleteAnnotation', async (annotationId?: string) => {
			if (!annotationId) {
				const editor = getBestEditor();
				if (!editor) {
					vscode.window.showWarningMessage('Vibe-It: Open an annotated code file first.');
					return;
				}
				const candidates = model.getAnnotations(editor.document.uri);
				if (!candidates.length) {
					vscode.window.showWarningMessage('Vibe-It: No annotations in the current file.');
					return;
				}
				const picked = await vscode.window.showQuickPick(
					candidates.map((item) => ({
						label: `${item.source.tool || 'Unspecified tool'} • Lines ${(item.ranges?.length ? item.ranges : [item.range]).map((range) => `${range.start.line + 1}–${range.end.line + 1}`).join(', ')}`,
						description: modelIdentityLabel(item.source,'') || undefined,
						detail: item.textPreview || undefined,
						id: item.id,
					})),
					{ placeHolder: 'Choose the AI annotation to delete' }
				);
				if (!picked) { return; }
				annotationId = picked.id;
				const confirmed = await vscode.window.showWarningMessage(
					'Delete this AI annotation and its stored history?',
					{ modal: true },
					'Delete'
				);
				if (confirmed !== 'Delete') { return; }
			}

			await model.deleteAnnotation(annotationId);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('sourcedoc.clearAnnotationsInFile', async () => {
			const editor = getBestEditor();
			if (!editor) {
				vscode.window.showWarningMessage('Vibe-It: Open an annotated code file first.');
				return;
			}
			const count = model.getAnnotations(editor.document.uri).length;
			if (!count) {
				vscode.window.showInformationMessage('Vibe-It: No annotations in the current file.');
				return;
			}
			const confirmed = await vscode.window.showWarningMessage(
				`Clear all ${count} AI annotation${count === 1 ? '' : 's'} from this file?`,
				{ modal: true },
				'Clear All'
			);
			if (confirmed !== 'Clear All') { return; }
			await model.clearAnnotationsForUri(editor.document.uri);
		})
	);

	// Backward-compatible aliases retained from the original SourceDoc manifest.
	// They now route to the tracker operations instead of producing "command not found".
	context.subscriptions.push(
		vscode.commands.registerCommand('sourcedoc.source', async () => {
			await vscode.commands.executeCommand('sourcedoc.annotateSelection');
		}),
		vscode.commands.registerCommand('sourcedoc.generate', async () => {
			await vscode.commands.executeCommand('sourcedoc.exportPdf');
		})
	);

	// =========================
	// STUDY PARTICIPANT ID
	// =========================
	context.subscriptions.push(
		vscode.commands.registerCommand('sourcedoc.participantId', async () => {
			const { participantId, created } = await getOrCreateParticipantId(context.globalState);
			studyLog.append('feature-use', { action: 'participant-id-shown', created });
			const choice = await vscode.window.showInformationMessage(
				`Your Vibe-It participant ID is ${participantId}`,
				'Copy'
			);
			if (choice === 'Copy') {
				await vscode.env.clipboard.writeText(participantId);
				vscode.window.showInformationMessage(`Copied ${participantId} to the clipboard.`);
			}
		}),
		vscode.commands.registerCommand('sourcedoc.exportStudyLog', () => exportStudyLog(context, studyLog, studyChanges, model))
	);

	// =========================
	// EXPORT PDF
	// =========================
	context.subscriptions.push(
		vscode.commands.registerCommand('sourcedoc.exportPdf', async (args?: unknown) => {
			const editor = vscode.window.activeTextEditor;

			const exportArgs = args as
				| {
						filename?: string;
						scope?: 'file' | 'project';
						selectedUris?: string[];
						charts?: {
							tools?: string;
							models?: string;
						};
				}
				| undefined;

			const exportScope = exportArgs?.scope === 'project' ? 'project' : 'file';

			const selectedUris = Array.isArray(exportArgs?.selectedUris)
				? [...new Set(exportArgs.selectedUris.filter((value): value is string => typeof value === 'string' && value.length > 0))]
				: [];

			const allProjectAnnotations = model.getAllAnnotations();
			const uri = editor?.document.uri;
			if (exportScope === 'file' && !uri) {
				vscode.window.showWarningMessage('No active editor to export.');
				return;
			}
			const annotations = exportScope === 'project'
				? (selectedUris.length
					? allProjectAnnotations.filter((annotation) => selectedUris.includes(annotation.uri))
					: allProjectAnnotations)
				: model.getAnnotations(uri!);

			if (!annotations.length) {
				vscode.window.showWarningMessage('Vibe-It: No annotations are available for the selected file(s).');
				return;
			}

			const stats = exportScope === 'project'
				? (selectedUris.length ? model.getStatsForUris(selectedUris) : model.getProjectStats())
				: model.getStats(uri!);

			type ChartMode = 'bar' | 'pie' | 'donut' | 'none';
			const normalizeChartMode = (v: unknown): ChartMode | undefined => {
				return v === 'bar' || v === 'pie' || v === 'donut' || v === 'none' ? v : undefined;
			};

			const toolsChart =
				normalizeChartMode(exportArgs?.charts?.tools) ??
				context.workspaceState.get<ChartMode>('sourcedoc.export.chart.tools', 'donut');
			const modelsChart =
				normalizeChartMode(exportArgs?.charts?.models) ??
				context.workspaceState.get<ChartMode>('sourcedoc.export.chart.models', 'donut');

			const fileLabel =
				exportScope === 'project'
					? selectedUris.length
						? `${selectedUris.length} selected file${selectedUris.length === 1 ? '' : 's'}`
						: vscode.workspace.name || 'Whole Project'
					: vscode.workspace.asRelativePath(uri!);
			const editedFileName = path.basename(fileLabel || 'sourcedoc');
			const editedBaseName = path.basename(editedFileName, path.extname(editedFileName)) || 'sourcedoc';

			const now = new Date();
			const pad2 = (n: number): string => String(n).padStart(2, '0');
			const stampDate = `${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}-${now.getFullYear()}`;
			const stampTime = `${pad2(now.getHours())}-${pad2(now.getMinutes())}-${pad2(now.getSeconds())}`;
			const computedDefaultName = `${editedBaseName} ${stampDate} ${stampTime}.pdf`;
			const requestedName =
				typeof exportArgs?.filename === 'string' && exportArgs.filename.trim()
					? exportArgs.filename.trim()
					: undefined;
			const defaultName = requestedName || computedDefaultName;

			const selectedFileUri = selectedUris.length ? vscode.Uri.parse(selectedUris[0]) : undefined;
			const exportWorkspaceFolder =
				(selectedFileUri ? vscode.workspace.getWorkspaceFolder(selectedFileUri) : undefined) ??
				(uri ? vscode.workspace.getWorkspaceFolder(uri) : undefined) ??
				vscode.workspace.workspaceFolders?.[0];
			const homeDownloads = path.join(os.homedir(), 'Downloads');
			const homeDocuments = path.join(os.homedir(), 'Documents');
			const fallbackSaveFolder = fs.existsSync(homeDownloads)
				? homeDownloads
				: fs.existsSync(homeDocuments)
					? homeDocuments
					: os.homedir();
			const defaultSaveUri = exportWorkspaceFolder
				? vscode.Uri.joinPath(exportWorkspaceFolder.uri, defaultName)
				: vscode.Uri.file(path.join(fallbackSaveFolder, defaultName));

			const saveUri = await vscode.window.showSaveDialog({
				defaultUri: defaultSaveUri,
				filters: { PDF: ['pdf'] },
				saveLabel: 'Export PDF',
			});
			if (!saveUri) {
				studyLog.append('feature-use', { action: 'pdf-export', outcome: 'cancelled' });
				return;
			}

			try {
				await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: 'Vibe-It: exporting PDF…' },
					async () => {
						const doc = new PDFDocument({ size: 'LETTER', margin: 48 });
						const out = fs.createWriteStream(saveUri.fsPath);

						const completed = new Promise<void>((resolve, reject) => {
							let settled = false;
							const done = (err?: unknown) => {
								if (settled) {return;}
								settled = true;
								err ? reject(err) : resolve();
							};

							out.on('close', () => done());
							out.on('finish', () => done()); // fallback
							out.on('error', (e) => done(e));
							doc.on('error', (e) => done(e));
						});

						doc.pipe(out);

						doc.fontSize(18).text('Vibe-It Export');
						doc.moveDown(0.4);
						doc.fontSize(12).fillColor('#444444').text('File: ' + fileLabel);
						doc.fillColor('#000000');
						doc.moveDown(1);

						// File Stats
						doc.fontSize(14).text('File Stats');
						doc.moveDown(0.3);
						doc.fillColor('#000000');

						doc.fontSize(11).text(`Total annotations: ${stats.totalAnnotations}`);
						doc.fontSize(11).text(`Annotated lines: ${stats.annotatedLines}`);
						doc.fontSize(11).text(`Avg edit ratio: ${((stats.avgEditRatio ?? 0) * 100).toFixed(1)}%`);
						doc.moveDown(0.6);

						function palette(i: number): string {
							const colors = [
								'#78dcaa',
								'#96c8ff',
								'#bea0ff',
								'#ffb478',
								'#ffdc78',
								'#ff9678',
								'#d2d2dc',
								'#96ebaa',
								'#a0a0aa',
							];
							return colors[i % colors.length]!;
						}

						function ensureSpace(height: number): void {
							const bottom = doc.page.height - doc.page.margins.bottom;
							if (doc.y + height > bottom) {
								doc.addPage();
							}
						}

						function normalizeForDiff(text: string): string {
							// Ignore whitespace-only differences (indentation/newlines).
							const lf = String(text || '').replace(/\r\n?/g, '\n');
							const trimmedLines = lf
								.split('\n')
								.map((line) => line.replace(/\s+$/g, ''))
								.join('\n');
							return trimmedLines.replace(/\s+/g, ' ').trim();
						}

						function isMeaningfullyChanged(original: string, current: string): boolean {
							return normalizeForDiff(original) !== normalizeForDiff(current);
						}

						function addCodeBlockPageIfNeeded(minHeight: number): void {
							ensureSpace(minHeight);
						}

						function renderPaginatedCodeBlock(title: string, code: string, opts?: { bg?: string; fg?: string }): void {
							const left = doc.page.margins.left;
							const pageBottom = doc.page.height - doc.page.margins.bottom;
							const boxLeft = left;
							const boxWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
							const outerPad = 8;
							const innerPadX = 10;
							const innerPadY = 8;
							const labelGap = 4;

							const bg = opts?.bg ?? '#2d2a2e';
							const fg = opts?.fg ?? '#fcfcfa';

							// Label
							addCodeBlockPageIfNeeded(18);
							doc.x = left + 8;
							doc.font('Helvetica').fontSize(9).fillColor('#444444').text(title);
							doc.moveDown(0.15);

							const lines = String(code || '').replace(/\r\n?/g, '\n').split('\n');
							if (lines.length === 0 || (lines.length === 1 && !lines[0])) {
								// Render an empty-ish block to keep layout consistent.
								const minH = 22;
								addCodeBlockPageIfNeeded(minH + outerPad);
								const boxTop = doc.y + labelGap;
								doc.save();
								doc.rect(boxLeft, boxTop, boxWidth, minH).fill(bg);
								doc.restore();
								doc.fillColor(fg).font('Courier').fontSize(9);
								doc.text('(empty)', boxLeft + innerPadX, boxTop + innerPadY, { width: boxWidth - innerPadX * 2 });
								doc.fillColor('#000000').font('Helvetica').fontSize(11);
								doc.y = boxTop + minH + 6;
								doc.x = left + 8;
								return;
							}

							// Configure code font once for measurements.
							doc.font('Courier').fontSize(9).fillColor(fg);

							let idx = 0;
							while (idx < lines.length) {
								// Page-aware sizing: leave room for padding + a tiny minimum box height.
								const minBoxH = 22;
								const minNeeded = minBoxH + outerPad;
								if (doc.y + minNeeded > pageBottom) {
									doc.addPage();
									doc.x = left + 8;
								}

								const boxTop = doc.y + labelGap;
								const availableH = pageBottom - boxTop - outerPad;
								const contentW = boxWidth - innerPadX * 2;
								const contentH = Math.max(0, availableH - innerPadY * 2);

								// Find the largest chunk (in whole lines) that fits, using PDFKit measurement (accounts for wrapping).
								let lo = 1;
								let hi = lines.length - idx;
								let best = 1;

								while (lo <= hi) {
									const mid = (lo + hi) >> 1;
									const candidate = lines.slice(idx, idx + mid).join('\n');
									const h = doc.heightOfString(candidate, { width: contentW });
									if (h <= contentH) {
										best = mid;
										lo = mid + 1;
									} else {
										hi = mid - 1;
									}
								}

								// Safety: if even 1 line doesn't fit (very small remaining space), page break and retry.
								const candidate = lines.slice(idx, idx + best).join('\n');
								const measuredH = doc.heightOfString(candidate, { width: contentW });
								if (measuredH > contentH && contentH > 0) {
									doc.addPage();
									doc.x = left + 8;
									continue;
								}

								const boxH = Math.max(minBoxH, Math.min(availableH, measuredH + innerPadY * 2));

								doc.save();
								doc.rect(boxLeft, boxTop, boxWidth, boxH).fill(bg);
								doc.restore();

								// pdfkit's .fill(bg) changes the current fill color; ensure code stays white-on-black.
								doc.fillColor(fg);
								doc.text(candidate, boxLeft + innerPadX, boxTop + innerPadY, { width: contentW });

								doc.y = boxTop + boxH + 6;
								doc.x = left + 8;

								idx += best;

								// If we still have remaining lines, add a page to keep the flow clear.
								if (idx < lines.length && doc.y > pageBottom - 40) {
									doc.addPage();
									doc.x = left + 8;
								}
							}

							// Restore normal font/color for subsequent sections.
							doc.fillColor('#000000').font('Helvetica').fontSize(11);
						}

						function drawBarChart(items: Array<{ label: string; value: number }>, width = 300): number {
							const left = doc.page.margins.left;
							const rowH = 14;
							const barH = 8;
							const labelW = 110;
							const valueW = 34;
							const barW = Math.max(80, width - labelW - valueW - 16);
							const max = Math.max(...items.map((d) => d.value), 1);
							const rows = items.slice(0, 8);

							const startY = doc.y;
							for (let i = 0; i < rows.length; i++) {
								const y = startY + i * rowH;
								const item = rows[i]!;
								doc.fontSize(9).fillColor('#444444').text(String(item.label), left, y, { width: labelW, lineBreak: false });

								const bx = left + labelW + 8;
								const by = y + 2;
								doc.save();
								doc
									.rect(bx, by, barW, barH)
									.fillOpacity(0.25)
									.fill('#777777');
								doc.restore();

								const w = Math.round((item.value / max) * barW);
								doc.rect(bx, by, w, barH).fill(palette(i));

								doc.fontSize(9).fillColor('#111111').text(String(item.value), bx + barW + 8, y, { width: valueW });
							}

							doc.fillColor('#000000');
							doc.y = startY + rows.length * rowH + 6;
							doc.x = left;
							return doc.y - startY;
						}

						function arcPath(cx: number, cy: number, rOuter: number, rInner: number, a0: number, a1: number): string {
							const large = a1 - a0 > Math.PI ? 1 : 0;
							const x0 = cx + Math.cos(a0) * rOuter;
							const y0 = cy + Math.sin(a0) * rOuter;
							const x1 = cx + Math.cos(a1) * rOuter;
							const y1 = cy + Math.sin(a1) * rOuter;
							const x2 = cx + Math.cos(a1) * rInner;
							const y2 = cy + Math.sin(a1) * rInner;
							const x3 = cx + Math.cos(a0) * rInner;
							const y3 = cy + Math.sin(a0) * rInner;
							return `M ${x0} ${y0} A ${rOuter} ${rOuter} 0 ${large} 1 ${x1} ${y1} L ${x2} ${y2} A ${rInner} ${rInner} 0 ${large} 0 ${x3} ${y3} Z`;
						}

						function drawPieLike(items: Array<{ label: string; value: number }>, donut: boolean): number {
							const left = doc.page.margins.left;
							const size = 140;
							const cx = left + 70;
							const cy = doc.y + 70;
							const rOuter = 60;
							const rInner = donut ? 34 : 0.001;

							const data = items.slice(0, 8);
							const total = data.reduce((s, d) => s + d.value, 0) || 1;
							let angle = -Math.PI / 2;

							for (let idx = 0; idx < data.length; idx++) {
								const d = data[idx]!;
								const slice = (d.value / total) * Math.PI * 2;
								const a0 = angle;
								const a1 = angle + slice;
								angle = a1;

								const path = arcPath(cx, cy, rOuter, rInner, a0, a1);
								doc.path(path).fill(palette(idx));
							}

							if (donut) {
								// PDF background is white; fill center to avoid weird overlaps
								doc.circle(cx, cy, 28).fill('#ffffff');
							}

							doc.y = doc.y + size + 6;
							doc.x = left;
							return size + 6;
						}

						function renderStatsSection(
							title: string,
							mode: ChartMode,
							items: Array<{ label: string; value: number }>
						): void {
							const left = doc.page.margins.left;
							doc.x = left;
							doc.fontSize(12).fillColor('#000000').text(title);
							doc.moveDown(0.2);

							if (mode !== 'none' && items.length > 0) {
								ensureSpace(mode === 'bar' ? 130 : 160);
								if (mode === 'bar') {
									drawBarChart(items);
								} else if (mode === 'pie') {
									drawPieLike(items, false);
								} else {
									drawPieLike(items, true);
								}
							}

							doc.x = left;
							for (const row of items) {
								doc.fontSize(10).fillColor('#000000').text(`- ${row.label}: ${row.value}`);
							}
							doc.moveDown(0.4);
						}

						function renderStatsColumn(
							x: number,
							y: number,
							width: number,
							title: string,
							mode: ChartMode,
							items: Array<{ label: string; value: number }>
						): number {
							const left = doc.page.margins.left;
							const startY = y;
							const total = items.reduce((s, d) => s + (d?.value || 0), 0) || 1;

							doc.x = x;
							doc.y = startY;
							doc.fontSize(12).fillColor('#000000').text(title, x, doc.y, { width });
							doc.moveDown(0.2);

							if (mode !== 'none' && items.length > 0) {
								if (mode === 'bar') {
									const priorLeft = doc.page.margins.left;
									doc.page.margins.left = x;
									drawBarChart(items, width);
									doc.page.margins.left = priorLeft;
								} else if (mode === 'pie') {
									const priorLeft = doc.page.margins.left;
									doc.page.margins.left = x;
									drawPieLike(items, false);
									doc.page.margins.left = priorLeft;
								} else {
									const priorLeft = doc.page.margins.left;
									doc.page.margins.left = x;
									drawPieLike(items, true);
									doc.page.margins.left = priorLeft;
								}
							}

							doc.x = x;
							for (const row of items) {
								const pct = (row.value / total) * 100;
								doc.fontSize(10)
									.fillColor('#000000')
									.text(`- ${row.label}: ${row.value} (${pct.toFixed(1)}%)`, x, doc.y, { width });
							}

							doc.fillColor('#000000');
							doc.x = left;
							return doc.y;
						}

						// Tools + Models side-by-side
						ensureSpace(260);
						{
							const left = doc.page.margins.left;
							const right = doc.page.width - doc.page.margins.right;
							const gap = 18;
							const colW = (right - left - gap) / 2;
							const rowTop = doc.y;

							const toolsEndY = renderStatsColumn(left, rowTop, colW, 'Tools', toolsChart, stats.toolsBreakdown || []);
							const modelsEndY = renderStatsColumn(left + colW + gap, rowTop, colW, 'Models', modelsChart, stats.modelsBreakdown || []);

							doc.x = left;
							doc.y = Math.max(toolsEndY, modelsEndY);
							doc.moveDown(0.2);
						}

						doc.moveDown(0.6);

						// Separator between File Stats and Tracked Code Blocks
						{
							const left = doc.page.margins.left;
							const right = doc.page.width - doc.page.margins.right;
							const yLine = doc.y;
							doc.save();
							doc
								.moveTo(left, yLine)
								.lineTo(right, yLine)
								.strokeColor('rgba(0,0,0,0.15)')
								.lineWidth(1)
								.stroke();
							doc.restore();
							doc.moveDown(0.8);
						}

						function getRelativePathForAnnotation(a: { uri: string }): string {
							const parsed = vscode.Uri.parse(a.uri);

							if (parsed.scheme === 'file') {
								return vscode.workspace.asRelativePath(parsed);
							}

							if (parsed.scheme === 'untitled') {
								return 'Untitled';
							}

							return parsed.toString();
						}

						function groupAnnotationsByFolderAndFile(items: readonly typeof annotations[number][]) {
							const folderMap = new Map<
								string,
								Map<string, typeof annotations[number][]>
							>();

							for (const item of items) {
								const relativePath = getRelativePathForAnnotation(item);
								const folder = path.dirname(relativePath);
								const file = path.basename(relativePath);

								const folderLabel = folder === '.' ? '(project root)' : folder;

								let fileMap = folderMap.get(folderLabel);
								if (!fileMap) {
									fileMap = new Map<string, typeof annotations[number][]>();
									folderMap.set(folderLabel, fileMap);
								}

								const list = fileMap.get(file) ?? [];
								list.push(item);
								fileMap.set(file, list);
							}

							return [...folderMap.entries()]
								.sort(([a], [b]) => a.localeCompare(b))
								.map(([folder, fileMap]) => ({
									folder,
									files: [...fileMap.entries()]
										.sort(([a], [b]) => a.localeCompare(b))
										.map(([file, items]) => ({
											file,
											items: items.sort((a, b) => {
												if (a.range.start.line !== b.range.start.line) {
													return a.range.start.line - b.range.start.line;
												}
												return a.recordedAt.getTime() - b.recordedAt.getTime();
											}),
										})),
								}));
						}

						// Tracked blocks
						doc.fontSize(14).text('Tracked Code Blocks');
						doc.moveDown(0.5);

						const grouped = groupAnnotationsByFolderAndFile(annotations);
						let annotationIdx = 0;

						for (const folderGroup of grouped) {
							ensureSpace(40);

							doc.fontSize(13)
								.fillColor('#000000')
								.text(`Folder: ${folderGroup.folder}`);

							doc.moveDown(0.3);

							for (const fileGroup of folderGroup.files) {
								ensureSpace(36);

								doc.fontSize(12)
									.fillColor('#222222')
									.text(`File: ${fileGroup.file}`);

								doc.moveDown(0.25);

								for (const a of fileGroup.items) {
									const left = doc.page.margins.left;
									const right = doc.page.width - doc.page.margins.right;
									doc.x = left;

									const tagColor = palette(annotationIdx);
									const tagY = doc.y;

									doc.save();
									doc.rect(left, tagY, 4, 22).fill(tagColor);
									doc.restore();

									doc.x = left + 8;

									const relativePath = getRelativePathForAnnotation(a);
									const header = `${a.source.tool || 'Unspecified tool'} • ${modelIdentityLabel(a.source)}`;

									doc.fontSize(11).fillColor('#000000').text(header);
									doc.fontSize(10).fillColor('#444444').text(
										`${relativePath} • Lines ${a.range.start.line + 1}–${a.range.end.line + 1} • ${a.recordedAt.toISOString()}`
									);

									doc.fillColor('#000000');
									doc.moveDown(0.2);

									const versions = [...(a.versions || [])].sort((first, second) => first.version - second.version);
									const renderVersionMetadata = (label: string, version: (typeof versions)[number] | undefined, fallbackSource: typeof a.source): void => {
										doc.fontSize(10).fillColor('#444444').text(label);
										const source = version?.source ?? fallbackSource;
										if (source.prompt) {
											doc.fontSize(10).fillColor('#444444').text('Prompt:');
											doc.fillColor('#000000').fontSize(10).text(source.prompt);
										}
										if (source.notes) {
											doc.fontSize(10).fillColor('#444444').text('Notes:');
											doc.fillColor('#000000').fontSize(10).text(source.notes);
										}
										doc.moveDown(0.2);
									};

									if (!versions.length) {
										renderPaginatedCodeBlock('Version 1 — First & Latest', a.originalText || a.fullText || '');
										renderVersionMetadata('Version 1 metadata', undefined, a.source);
									} else {
										for (let versionIndex = 0; versionIndex < versions.length; versionIndex += 1) {
											const version = versions[versionIndex];
											const isFirst = versionIndex === 0;
											const isLatest = versionIndex === versions.length - 1;
											const suffix = isFirst && isLatest ? ' — First & Latest' : isFirst ? ' — First' : isLatest ? ' — Latest' : '';
											const versionText = version.version === 1 && a.originalText
												? a.originalText
												: (version.changedText || version.fullText);
											const displayedRanges = version.version === 1
												? version.ranges
												: (version.changedRanges?.length ? version.changedRanges : version.ranges);
											const rangeLabel = displayedRanges
												.map((range) => range.start.line === range.end.line
													? `${range.start.line + 1}`
													: `${range.start.line + 1}–${range.end.line + 1}`)
												.join(', ');
											renderPaginatedCodeBlock(`Version ${version.version}${suffix} — ${version.version === 1 ? 'Original' : 'Changed'} lines ${rangeLabel}`, versionText || '');
											renderVersionMetadata(`Version ${version.version} metadata`, version, a.source);
										}
									}

									doc.moveDown(0.8);

									const yLine = doc.y;
									doc.save();
									doc
										.moveTo(left, yLine)
										.lineTo(right, yLine)
										.strokeColor('rgba(0,0,0,0.15)')
										.lineWidth(1)
										.stroke();
									doc.restore();

									doc.moveDown(0.6);

									if (doc.y > doc.page.height - 120) {
										doc.addPage();
									}

									annotationIdx++;
								}

								doc.moveDown(0.4);
							}

							doc.moveDown(0.6);
						}

						doc.end();
						await completed;
					}
				);
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e);
				vscode.window.showErrorMessage('Vibe-It: PDF export failed: ' + message);
				studyLog.append('feature-use', { action: 'pdf-export', outcome: 'failed' });
				return;
			}

			studyLog.append('feature-use', { action: 'pdf-export', outcome: 'saved' });
			const picked = await vscode.window.showInformationMessage('Vibe-It: PDF exported.', 'Open PDF');
			if (picked === 'Open PDF') {
				await vscode.env.openExternal(saveUri);
			}
		})
	);





}

export function deactivate(): Promise<void> | undefined {
	return shutdownStudyLogging?.();
}
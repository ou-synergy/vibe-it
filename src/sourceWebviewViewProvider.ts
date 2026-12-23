import {mergeProjectFiles,ProjectFile} from './ui/projectFiles/projectFiles';
import {modelIdentityLabel} from './providers/modelIdentity';
import {ReviewHistoryStore,reviewFingerprint,ReviewEntry} from './features/review/ReviewHistoryStore';
import type {ChangeContractService} from './contracts/ChangeContractService';
import type {DecisionService} from './features/decisions/DecisionService';
import type {ContextReceiptStore} from './features/context/ContextReceiptStore';
import {latest} from './features/decisions/decisionCore';
import {aggregateReviews,contributionPriority,ReviewConcern,ReviewGroup} from './features/review/reviewCore';
import {buildAnalytics,MetricRecord} from './features/analytics/analyticsCore';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import {
	formatTime,
	SourcePasteModel,
	AIAnnotation,
	TrackerStats,
	buildExportData,        
	ExportAnnotation,
	VerificationStatus,
	getAnnotationRanges
} from './sourcePasteModel';
import type { StudyLog } from './studyLog';
import { isLightTheme, setLightThemeForVSCode } from './ui/ThemePreference';

type ViewMode = 'annotations' | 'review' | 'stats' | 'export' | 'settings';

interface WebviewSettingsState {
	autoHideMarkers: boolean;
	autoAnnotationDetection: boolean;
	lightMode: boolean;
	showAIPopup: boolean;
	localHistoryEnabled: boolean;
	captureIdleEdits: boolean;
}

interface WebviewRecordRow {
	needsRelink?: boolean;
	id: string;
	uri: string;
	fileLabel: string;
	startLine: number;
	endLine: number;
	startChar: number;
	endChar: number;
	ranges: Array<{ startLine: number; endLine: number; startChar: number; endChar: number }>;
	time: string;
	tool: string;
	model: string;
	preview: string;
	hasPrompt: boolean;
	hasNotes: boolean;
	prompt?: string;
	notes?: string;
	verificationStatus: string;
	reviewReasons: string[];
	//captureMethod?: string;
	provenanceStatus?: string;
	confidence?: number;
	confirmedByUser?: boolean;
	versions: Array<{ version: number; time: string; ranges: Array<{ startLine: number; endLine: number }>; changedRanges: Array<{ startLine: number; endLine: number }>; tool: string; model: string; prompt: string; preview: string; fullText: string; changedText: string; verificationStatus: string }>;
}

interface WebviewUpdateMessage {
	type: 'update';
	view: ViewMode;
	fileLabel: string;
	records: WebviewRecordRow[];
	stats?: TrackerStats;
	dashboard?: {groups:ReviewGroup[];reviewHistory:Record<string,{latest:ReviewEntry;current:boolean}>;analytics:ReturnType<typeof buildAnalytics>;agents:string[];period:string;agent:string;context:{active:number;attention:number;prepared:number;copied:number};warnings:string[]};
	exportData?: ExportAnnotation[];
	settings?: WebviewSettingsState;
	exportChartPrefs?: {
		tools: 'bar' | 'pie' | 'donut' | 'none';
		models: 'bar' | 'pie' | 'donut' | 'none';
	};
	files?: Array<{
		uri: string;
		label: string;
		count: number;
	}>;
	selectedUri?: string;
	projectFiles?: ProjectFile[];
	projectFilesLimited?: boolean;
}

function fileLabelForUri(uri: vscode.Uri): string {
	const folder = vscode.workspace.getWorkspaceFolder(uri);
	if (folder) {
		return vscode.workspace.asRelativePath(uri);
	}
	if (uri.scheme === 'untitled') {
		return 'Untitled';
	}
	return path.basename(uri.fsPath);
}

function sortAnnotations(items: readonly AIAnnotation[]): AIAnnotation[] {
	return [...items].sort((a, b) => {
		if (a.range.start.line !== b.range.start.line) {
			return a.range.start.line - b.range.start.line;
		}

		if (a.range.end.line !== b.range.end.line) {
			return a.range.end.line - b.range.end.line;
		}

		return a.recordedAt.getTime() - b.recordedAt.getTime();
	});
}

function serializeRecords(items: readonly AIAnnotation[], model: SourcePasteModel, includeHistoryText=true): WebviewRecordRow[] {
	return items.map((item) => {
		const uri = vscode.Uri.parse(item.uri);
		const reviewReasons = model.getReviewReasons(item);

		return {
			needsRelink: item.rangeTrackingStatus === 'needs-relink',
			id: item.id,
			uri: item.uri,
			fileLabel: fileLabelForUri(uri),

			startLine: item.range.start.line + 1,
			endLine: item.range.end.line + 1,

			startChar: item.range.start.character,
			endChar: item.range.end.character,
			ranges: getAnnotationRanges(item).map((range) => ({
				startLine: range.start.line + 1,
				endLine: range.end.line + 1,
				startChar: range.start.character,
				endChar: range.end.character,
			})),

			time: formatTime(item.recordedAt),
			tool: item.source.tool || 'Unspecified tool',
			model: modelIdentityLabel(item.source),
			preview: item.textPreview,
			hasPrompt: !!item.source.prompt,
			hasNotes: !!item.source.notes,
			prompt: item.source.prompt || '',
			notes: item.source.notes || '',
			verificationStatus: item.verificationStatus || 'Untested',
			reviewReasons,
			//captureMethod: item.source.captureMethod,
			//provenanceStatus: item.source.provenanceStatus,
			confidence: item.source.confidence,
			confirmedByUser: item.source.confirmedByUser,
			versions: (item.versions || []).map((version) => {
				const completeText = version.version === 1 && item.originalText
					? item.originalText
					: version.fullText;
				return {
					version: version.version,
					time: formatTime(version.recordedAt),
					ranges: version.ranges.map((range) => ({ startLine: range.start.line + 1, endLine: range.end.line + 1 })),
					changedRanges: version.changedRanges.map((range) => ({ startLine: range.start.line + 1, endLine: range.end.line + 1 })),
					tool: version.source.tool || 'Unspecified tool',
					model: version.origin==='editor-unknown'?'No model':modelIdentityLabel(version.source),
					prompt: version.source.prompt || '',
					preview: completeText ? completeText.replace(/\s+/g, ' ').trim().slice(0, 160) : version.textPreview,
					fullText: includeHistoryText?completeText:'',
					changedText: includeHistoryText?(version.version === 1 ? completeText : (version.changedText || version.fullText)):'',
					verificationStatus: version.verificationStatus,
				};
			}),
		};
	});
}


function formatRangesForClipboard(ranges: readonly vscode.Range[]): string {
	return ranges.map((range) => {
		const start = range.start.line + 1;
		const end = range.end.line + 1;
		return start === end ? String(start) : `${start}-${end}`;
	}).join(', ');
}

function buildAnnotationHistoryClipboardText(annotation: AIAnnotation): string {
	const file = fileLabelForUri(vscode.Uri.parse(annotation.uri));
	const versions = [...(annotation.versions || [])].sort((a, b) => a.version - b.version);
	const sections = versions.map((version) => {
		const fullRanges = version.ranges?.length ? version.ranges : getAnnotationRanges(annotation);
		const changedRanges = version.version === 1
			? fullRanges
			: version.changedRanges;
		const lines = version.version === 1 ? 'Original lines' : 'Changed lines';
		const source = [version.source.tool || 'Unspecified tool', version.origin==='editor-unknown'?'No model':modelIdentityLabel(version.source)].join(' • ');
		const prompt = version.source.prompt?.trim() ? `Prompt:
${version.source.prompt.trim()}
` : '';
		const changed = version.version > 1 && version.changedText?.trim()
			? `Changed code:
\`\`\`
${version.changedText}
\`\`\`
`
			: '';
		return [
			`## Version ${version.version} — ${formatTime(version.recordedAt)}`,
			`Source: ${source}`,
			`${lines}: ${formatRangesForClipboard(changedRanges)}`,
			`Verification: ${version.verificationStatus}`,
			prompt.trimEnd(),
			changed.trimEnd(),
			`Complete snapshot:
\`\`\`
${version.fullText || '(No code snapshot)'}
\`\`\``,
		].filter(Boolean).join('\n');
	});

	return [
		'# AI Code Annotation History',
		`File: ${file}`,
		`Current ranges: ${formatRangesForClipboard(getAnnotationRanges(annotation))}`,
		'',
		...sections,
	].join('\n\n');
}

function buildHtml(
	webview: vscode.Webview,
	styleUri: vscode.Uri,
	scriptUri: vscode.Uri,
	nonce: string,
	dashboardUri: vscode.Uri
): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource} 'nonce-${nonce}';" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>Vibe-It</title>
	<link rel="stylesheet" href="${styleUri}" />
</head>
<body>
	<div class="header">
		<div class="title">Vibe-It</div>
		<div class="file" id="file">No active editor</div>
	</div>

	<div class="quick-actions"><button class="primary-btn" id="openStudioBtn">↗ Open Studio</button><button class="secondary-btn" id="annotateBtn">+ Annotate Code</button><button class="secondary-btn" id="decisionsBtn">Decisions</button><button class="secondary-btn" id="workflowBtn">More actions…</button></div>

	<div class="tabs">
		<button class="tab" id="tab-annotations" data-view="annotations">Annotations</button>
		<button class="tab" id="tab-review" data-view="review">Review Queue</button>
		<button class="tab" id="tab-stats" data-view="stats">Stats</button>
		<button class="tab" id="tab-export" data-view="export">Export</button>
		<button class="tab" id="tab-settings" data-view="settings">Settings</button>
	</div>

	<div id="content"><div class="empty">Loading Vibe-It…</div></div>
	<script nonce="${nonce}" src="${dashboardUri}"></script>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export class SourceWebviewViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	private webviewView?: vscode.WebviewView;
	private currentView: ViewMode = 'annotations';
	private selectedUri: string | undefined;
	private dashboardPeriod='all';
	private dashboardAgent='';
	private reviewHistory?:ReviewHistoryStore;
	private reviewBusy=false;
	private readonly disposables: vscode.Disposable[] = [];
	private settings: WebviewSettingsState = { autoHideMarkers: false, autoAnnotationDetection: true, lightMode: false, showAIPopup: false, localHistoryEnabled: true, captureIdleEdits: true };
	private exportChartPrefs: { tools: 'bar' | 'pie' | 'donut' | 'none'; models: 'bar' | 'pie' | 'donut' | 'none' } = {
		tools: 'donut',
		models: 'donut',
	};

	private static readonly SETTINGS_AUTO_HIDE = 'sourcedoc.settings.autoHideMarkers';
	private static readonly SETTINGS_AUTO_DETECT = 'sourcedoc.settings.autoAnnotationDetection';
	private static readonly SETTINGS_AI_POPUP = 'sourcedoc.settings.showPopupForDetectedAI';
	private static readonly EXPORT_CHART_TOOLS = 'sourcedoc.export.chart.tools';
	private static readonly EXPORT_CHART_MODELS = 'sourcedoc.export.chart.models';

	constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly model: SourcePasteModel,
		private readonly context: vscode.ExtensionContext,
		private readonly markers: import('./sourceMarkers').SourceMarkers,
		private readonly studyLog?: StudyLog,
		private readonly contracts?: ChangeContractService,
		private readonly getDecisions?: ()=>DecisionService|undefined,
		private readonly receipts?: ContextReceiptStore,
		private readonly dashboardChanged?: vscode.Event<void>
	) {}

	private buildDashboard(annotations:readonly AIAnnotation[]):NonNullable<WebviewUpdateMessage['dashboard']> {
        const concerns:{annotationId?:string;concern:ReviewConcern}[]=[];
        const metrics:MetricRecord[]=annotations.map(a=>{const reviewReasons=this.model.getReviewReasons(a);for(const reason of reviewReasons)concerns.push({annotationId:a.id,concern:{source:'contribution',id:a.id,reason,priority:contributionPriority(reason)}});return {id:a.id,uri:a.uri,fileLabel:fileLabelForUri(vscode.Uri.parse(a.uri)),recordedAt:a.recordedAt.getTime(),tool:a.source.tool||'Unknown',model:modelIdentityLabel(a.source,'Unknown'),reviewReasons,versions:a.versions.map(v=>({recordedAt:v.recordedAt.getTime(),origin:v.origin,tool:v.source.tool||'Unknown',model:v.origin==='editor-unknown'?'Unknown':modelIdentityLabel(v.source,'Unknown')}))};});
        const warnings:string[]=[];const reviewHistory:Record<string,{latest:ReviewEntry;current:boolean}>=Object.create(null);
        try{this.reviewHistory??=new ReviewHistoryStore(this.context.workspaceState);for(const entry of this.reviewHistory.list()){const current=this.model.getAnnotationById(entry.annotationId);reviewHistory[entry.annotationId]={latest:entry,current:!!current&&current.rangeTrackingStatus!=='needs-relink'&&reviewFingerprint(current)===entry.fingerprint};}}catch{warnings.push('Review history unavailable.');}
        const context={active:0,attention:0,prepared:0,copied:0};
        for(const c of this.contracts?.list()??[]){const status=this.contracts!.assessment(c).status;if(status==='possible-conflict'||status==='review-required'||(status==='unknown'&&!this.contracts!.annotation(c)))concerns.push({annotationId:c.annotationId,concern:{source:'contract',id:c.id,reason:`${c.title}: ${status}`,priority:status==='possible-conflict'?'high':'medium'}});}
        const service=this.getDecisions?.();if(!service)warnings.push('Decision data unavailable.');else for(const d of service.heads()){if(d.state!=='active')continue;context.active++;const status=service.status(d);if(status==='reviewed')continue;context.attention++;const r=latest(d);for(const a of r.anchors)concerns.push({annotationId:a.annotationId,concern:{source:'decision',id:d.id,reason:`${r.requirement}: ${status}`,priority:status==='review-required'?'high':'medium'}});}
        try{for(const r of this.receipts?.list()??[]){if(r.state==='prepared')context.prepared++;else context.copied++;}}catch{warnings.push('Context receipt data unavailable.');}
        const agents=[...new Set(metrics.map(r=>r.tool))].sort();
        if(this.dashboardAgent&&!agents.includes(this.dashboardAgent))this.dashboardAgent='';
        const since=this.dashboardPeriod==='all'?undefined:Date.now()-Number(this.dashboardPeriod)*86400000;
        return {groups:aggregateReviews(concerns),reviewHistory,analytics:buildAnalytics(metrics,{since,agent:this.dashboardAgent}),agents,period:this.dashboardPeriod,agent:this.dashboardAgent,context,warnings};
    }

    private logFeatureUse(action: string, fields: Record<string, unknown> = {}, uri?: vscode.Uri): void {
		this.studyLog?.append('feature-use', { action, ...fields }, uri);
	}

	dispose(): void {
		while (this.disposables.length > 0) {
			this.disposables.pop()?.dispose();
		}
	}

	resolveWebviewView(
		webviewView: vscode.WebviewView,
		_context: vscode.WebviewViewResolveContext,
		_token: vscode.CancellationToken
	): void {
		this.webviewView = webviewView;
		// VS Code resolves the view when it is first shown; later changes arrive via onDidChangeVisibility.
		this.logFeatureUse('panel-shown');

		const { webview } = webviewView;

		webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
		};

		const mediaRoot = vscode.Uri.joinPath(this.extensionUri, 'media');
		const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'webview.css'));
		const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'webview.js'));
		const nonce = randomBytes(18).toString('base64');

		try {
			webview.html = buildHtml(webview, styleUri, scriptUri, nonce, webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'dashboard', 'dashboard.js')));
		} catch (error) {
			console.error('Vibe-It: failed to build webview HTML', error);
			webview.html = '<!DOCTYPE html><html><body><h2>Vibe-It failed to load</h2><pre>' +
				String(error).replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[character] ?? character)) +
				'</pre></body></html>';
			return;
		}

		const emptyStats: TrackerStats = {
			totalAnnotations: 0,
			annotatedLines: 0,
			filesWithAnnotations: 0,
			untestedRegions: 0,
			needsReviewRegions: 0,
			testsFailedRegions: 0,
			notSureRegions: 0,
			testsPassedRegions: 0,
			manuallyReviewedRegions: 0,
			missingPrompts: 0,
			missingSources: 0,
			toolsBreakdown: [],
			modelsBreakdown: [],
			verificationBreakdown: [],
			fileBreakdown: [],
			avgEditRatio: 0,
		};

		let inventory:Omit<ProjectFile,'count'>[]=[];
		let inventoryLimited=false;
		let inventoryGeneration=0;
		let inventoryTimer:ReturnType<typeof setTimeout>|undefined;
		let inventoryDisposed=false;
		const refreshInventory=async()=>{
			const generation=++inventoryGeneration;
			try{
				const found=await vscode.workspace.findFiles('**/*','**/{node_modules,.git,dist,out,build,coverage}/**',3001);
				if(inventoryDisposed||generation!==inventoryGeneration)return;
				inventoryLimited=found.length>3000;
				inventory=found.slice(0,3000).map(uri=>({uri:uri.toString(),label:fileLabelForUri(uri)}));
				postUpdate();
			}catch{/* retain existing inventory */}
		};
		const queueInventoryRefresh=()=>{clearTimeout(inventoryTimer);inventoryTimer=setTimeout(()=>{void refreshInventory();},300);};
		const postUpdate = (): void => {
			if (!this.webviewView) {
				return;
			}

			const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
			const activeUri = editor?.document.uri;

			const selectedUri = this.selectedUri
				? vscode.Uri.parse(this.selectedUri)
				: undefined;

			const currentUri = selectedUri ?? activeUri;

			const currentFileAnnotations = currentUri
				? sortAnnotations(this.model.getAnnotations(currentUri))
				: [];

			const projectAnnotations = sortAnnotations(this.model.getAllAnnotations());

			const useProjectView =
				this.currentView === 'stats' || this.currentView === 'export' || this.currentView === 'review';

			const annotationsToShow = useProjectView
				? projectAnnotations
				: currentFileAnnotations;

			const statsToShow = useProjectView
				? this.model.getProjectStats()
				: currentUri
					? this.model.getStats(currentUri)
					: emptyStats;

			const fileLabel = useProjectView
				? 'Whole Project'
				: currentUri
					? fileLabelForUri(currentUri)
					: 'No active editor';

			const files = this.model.getAnnotatedFiles().map((file) => {
				const fileUri = vscode.Uri.parse(file.uri);

				return {
					uri: file.uri,
					label: fileLabelForUri(fileUri),
					count: file.count,
				};
			});

			const exportData = this.currentView==='export'?buildExportData(annotationsToShow):undefined;

			this.settings.lightMode = isLightTheme();
			this.settings.showAIPopup = this.context.workspaceState.get<boolean>(SourceWebviewViewProvider.SETTINGS_AI_POPUP, false);
			const history = vscode.workspace.getConfiguration('vibeit.history');
			this.settings.localHistoryEnabled = history.get<boolean>('enabled', true);
			this.settings.captureIdleEdits = history.get<boolean>('captureIdleEdits', true);

			const message: WebviewUpdateMessage = {
				type: 'update',
				view: this.currentView,
				fileLabel,
				records: serializeRecords(annotationsToShow, this.model, this.currentView!=='review'&&this.currentView!=='stats'),
				dashboard: this.currentView==='review'||this.currentView==='stats'?this.buildDashboard(projectAnnotations):undefined,
				stats: statsToShow,
				exportData,
				settings: this.settings,
				exportChartPrefs: this.exportChartPrefs,
				files,
				projectFiles: this.currentView==='annotations'?mergeProjectFiles(inventory,files):undefined,
				projectFilesLimited: inventoryLimited,
				selectedUri: currentUri?.toString(),
			};

			void webview.postMessage(message).then(
				(delivered) => {
					if (!delivered) {
						console.warn('Vibe-It: webview update was not delivered.');
					}
				},
				(error) => {
					console.error('Vibe-It: failed to post webview update:', error);
				}
			);
		};

		if(this.contracts)this.disposables.push(this.contracts.onDidChange(postUpdate));
        if(this.dashboardChanged)this.disposables.push(this.dashboardChanged(postUpdate));
        const inventoryWatcher=vscode.workspace.createFileSystemWatcher('**/*',false,true,false);
		this.disposables.push(inventoryWatcher,inventoryWatcher.onDidCreate(queueInventoryRefresh),inventoryWatcher.onDidDelete(queueInventoryRefresh),vscode.workspace.onDidChangeWorkspaceFolders(queueInventoryRefresh),{dispose:()=>{inventoryDisposed=true;clearTimeout(inventoryTimer);}});
		void refreshInventory();
		this.disposables.push(
			this.model.onDidChange(() => postUpdate()),
			vscode.window.onDidChangeActiveColorTheme(() => postUpdate()),
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration('vibeit.history') || event.affectsConfiguration('workbench.colorTheme')) {
					postUpdate();
				}
			}),

			vscode.window.onDidChangeActiveTextEditor(() => postUpdate()),

			webviewView.onDidChangeVisibility(() => {
				this.logFeatureUse(webviewView.visible ? 'panel-shown' : 'panel-hidden');
				if (webviewView.visible) {
					postUpdate();
				}
			}),

			webview.onDidReceiveMessage(async (msg) => {
				if (!msg || typeof msg.type !== 'string') {
					return;
				}

				if(msg.type==='refreshProjectFiles'){void refreshInventory();return;}
				if (msg.type === 'ready' || msg.type === 'refresh') {
					postUpdate();
					return;
				}

				if (msg.type === 'chooseVSCodeTheme') {
					await vscode.commands.executeCommand('workbench.action.selectTheme');
					postUpdate();
					return;
				}

				if (msg.type === 'showWarning' && typeof msg.message === 'string') {
					void vscode.window.showWarningMessage(msg.message);
					return;
				}

				if (msg.type === 'selectFile' && typeof msg.uri === 'string') {
					try {
						const targetUri = vscode.Uri.parse(msg.uri);
						if(!inventory.some(f=>f.uri===msg.uri)&&!this.model.getAnnotatedFiles().some(f=>f.uri===msg.uri))return;
						this.selectedUri=msg.uri;
						const document = await vscode.workspace.openTextDocument(targetUri);
						await vscode.window.showTextDocument(document, { preview: false });
					} catch {
						vscode.window.showWarningMessage('Vibe-It: Could not open selected file.');
					}

					postUpdate();
					return;
				}

				if (msg.type === 'setView') {
					if (
						msg.view === 'annotations' ||
						msg.view === 'review' ||
						msg.view === 'stats' ||
						msg.view === 'export' ||
						msg.view === 'settings'
					) {
						this.currentView = msg.view;
						this.logFeatureUse('view-switched', { view: msg.view });
						postUpdate();
					}
					return;
				}

				if(msg.type==='inspectReview'&&typeof msg.annotationId==='string'){
                    if(this.currentView!=='review'||this.reviewBusy)return;
                    const id=msg.annotationId;const initial=this.model.getAnnotationById(id);if(!initial||initial.rangeTrackingStatus==='needs-relink'){void vscode.window.showWarningMessage('Relink the contribution before recording inspection.');return;}
                    const fingerprint=reviewFingerprint(initial);this.reviewBusy=true;
                    try{
                        await vscode.commands.executeCommand('sourcedoc.openStudio',id);
                        const note=await vscode.window.showInputBox({prompt:'After inspecting the current contribution in Studio, enter an optional review note. Press Escape to cancel.',validateInput:value=>value.length>1000?'Maximum 1000 characters.':undefined});if(note===undefined)return;
                        if(await vscode.window.showWarningMessage('Record that you inspected this code snapshot? This does not pass tests, resolve contracts, or remove pending concerns.',{modal:true},'Record inspection')!=='Record inspection')return;
                        this.reviewHistory??=new ReviewHistoryStore(this.context.workspaceState);
                        await this.reviewHistory.record(id,fingerprint,note,annotationId=>this.model.getAnnotationById(annotationId));
                    }catch(error){void vscode.window.showErrorMessage('Vibe-It review: '+(error instanceof Error?error.message:String(error)));}finally{this.reviewBusy=false;postUpdate();}return;
                }
                if(msg.type==='dashboardFilter'){
                    if(this.currentView!=='stats')return;
                    if(typeof msg.period==='string'&&['all','7','30'].includes(msg.period))this.dashboardPeriod=msg.period;
                    if(typeof msg.agent==='string'&&msg.agent.length<=256)this.dashboardAgent=msg.agent;
                    postUpdate();return;
                }
                if (msg.type === 'dashboardAction') {
                    const commands:Record<string,string>={contracts:'sourcedoc.openChangeContracts',decisions:'sourcedoc.openDecisionReview',context:'sourcedoc.prepareContext',receipts:'sourcedoc.openContextReceipts'};
                    if(typeof msg.action==='string'&&Object.prototype.hasOwnProperty.call(commands,msg.action))await vscode.commands.executeCommand(commands[msg.action]);
                    postUpdate();return;
                }
                if (msg.type === 'openDecisions' || msg.type === 'openWorkflow') {
					await vscode.commands.executeCommand(msg.type === 'openDecisions' ? 'sourcedoc.openDecisions' : 'sourcedoc.openWorkflow');
					return;
				}

				if (msg.type === 'openStudio' && (msg.annotationId === undefined || typeof msg.annotationId === 'string')) {
					await vscode.commands.executeCommand('sourcedoc.openStudio', msg.annotationId);
					return;
				}

				if (msg.type === 'historyToggled' && typeof msg.annotationId === 'string') {
					this.logFeatureUse(msg.open ? 'history-opened' : 'history-closed', { annotation: msg.annotationId });
					return;
				}

				if (
					msg.type === 'updateVerificationStatus' &&
					typeof msg.annotationId === 'string' &&
					typeof msg.status === 'string'
				) {
					await this.model.updateVerificationStatus(
						msg.annotationId,
						msg.status as VerificationStatus
					);
					postUpdate();
					return;
				}

				if (msg.type === 'setSetting' && typeof msg.key === 'string') {
					const value = !!msg.value;
					this.logFeatureUse('setting-changed', { setting: msg.key, value });

					if (msg.key === 'autoHideMarkers') {
						this.settings.autoHideMarkers = value;

						await this.context.workspaceState.update(
							SourceWebviewViewProvider.SETTINGS_AUTO_HIDE,
							value
						);

						this.markers.setAutoHide(value);
						postUpdate();
					} else if (msg.key === 'autoAnnotationDetection') {
						this.settings.autoAnnotationDetection = value;

						await this.context.workspaceState.update(
							SourceWebviewViewProvider.SETTINGS_AUTO_DETECT,
							value
						);

						postUpdate();
					} else if (msg.key === 'lightMode') {
						// Change VS Code itself. Studio and Publish & Review inherit its theme.
						await setLightThemeForVSCode(this.context, value);
						postUpdate();
					} else if (msg.key === 'showAIPopup') {
						await this.context.workspaceState.update(SourceWebviewViewProvider.SETTINGS_AI_POPUP, value);
						postUpdate();
					} else if (msg.key === 'localHistoryEnabled' || msg.key === 'captureIdleEdits') {
						// User setting, not a repository file. The existing history service reads it live.
						const key = msg.key === 'localHistoryEnabled' ? 'enabled' : 'captureIdleEdits';
						try {
							const history = vscode.workspace.getConfiguration('vibeit.history');
							const setting = history.inspect<boolean>(key);
							if (setting?.workspaceValue !== undefined || setting?.workspaceFolderValue !== undefined) {
								void vscode.window.showWarningMessage('This workspace overrides the Local History setting. Change it in VS Code Workspace Settings first.');
							} else {
								await history.update(key, value, vscode.ConfigurationTarget.Global);
							}
						} catch (error) {
							void vscode.window.showErrorMessage(`Vibe-It: Could not change Local History settings: ${String(error)}`);
						}
						postUpdate();
					}

					return;
				}

				if (
					msg.type === 'setExportChart' &&
					typeof msg.target === 'string' &&
					typeof msg.value === 'string'
				) {
					const value =
						msg.value === 'bar' ||
						msg.value === 'pie' ||
						msg.value === 'donut' ||
						msg.value === 'none'
							? msg.value
							: undefined;

					if (!value) {
						return;
					}
					this.logFeatureUse('setting-changed', { setting: `exportChart.${msg.target}`, value });

					if (msg.target === 'tools') {
						this.exportChartPrefs.tools = value;

						await this.context.workspaceState.update(
							SourceWebviewViewProvider.EXPORT_CHART_TOOLS,
							value
						);

						postUpdate();
					} else if (msg.target === 'models') {
						this.exportChartPrefs.models = value;

						await this.context.workspaceState.update(
							SourceWebviewViewProvider.EXPORT_CHART_MODELS,
							value
						);

						postUpdate();
					}

					return;
				}

				if (msg.type === 'annotateSelection') {
					await vscode.commands.executeCommand('sourcedoc.annotateSelection');
					postUpdate();
					return;
				}


				if (msg.type === 'copyAnnotationHistory' && typeof msg.annotationId === 'string') {
					const annotation = this.model.getAnnotationById(msg.annotationId);
					if (!annotation) {
						void vscode.window.showWarningMessage('Vibe-It: Annotation no longer exists.');
						return;
					}
					await vscode.env.clipboard.writeText(buildAnnotationHistoryClipboardText(annotation));
					this.logFeatureUse(
						'history-copied',
						{ annotation: annotation.id, versions: annotation.versions.length },
						vscode.Uri.parse(annotation.uri)
					);
					void vscode.window.showInformationMessage(`Vibe-It: Copied ${annotation.versions.length} version${annotation.versions.length === 1 ? '' : 's'} to clipboard.`);
					return;
				}

				if (msg.type === 'editAnnotation' && typeof msg.annotationId === 'string') {
					if (typeof msg.uri === 'string') {
						this.selectedUri = msg.uri;

						try {
							const targetUri = vscode.Uri.parse(msg.uri);
							const document = await vscode.workspace.openTextDocument(targetUri);
							await vscode.window.showTextDocument(document, { preview: false });
						} catch {
							vscode.window.showWarningMessage('Vibe-It: Could not open annotation file.');
							return;
						}
					}

					await vscode.commands.executeCommand('sourcedoc.annotateExisting', {
						annotationId: msg.annotationId,
						uri: typeof msg.uri === 'string' ? msg.uri : undefined,
					});

					postUpdate();
					return;
				}

				if (msg.type === 'deleteAnnotation' && typeof msg.annotationId === 'string') {
					await vscode.commands.executeCommand(
						'sourcedoc.deleteAnnotation',
						msg.annotationId
					);

					postUpdate();
					return;
				}

				if (msg.type === 'revealRange' || msg.type === 'revealRanges') {
					let editor = vscode.window.activeTextEditor;

					if (typeof msg.uri === 'string') {
						try {
							const targetUri = vscode.Uri.parse(msg.uri);
							const document = await vscode.workspace.openTextDocument(targetUri);
							editor = await vscode.window.showTextDocument(document, { preview: false });
							this.selectedUri = msg.uri;
						} catch {
							vscode.window.showWarningMessage('Vibe-It: Could not open annotation file.');
							return;
						}
					}

					if (!editor) {
						return;
					}

					const rawRanges = Array.isArray(msg.ranges) && msg.ranges.length
						? msg.ranges
						: [{ startLine: msg.startLine, endLine: msg.endLine, startChar: msg.startChar, endChar: msg.endChar }];

					const ranges: vscode.Range[] = rawRanges.map((raw: any) => {
						const startLine = Math.max(0, Math.min(editor!.document.lineCount - 1, Number(raw.startLine) - 1));
						const endLine = Math.max(startLine, Math.min(editor!.document.lineCount - 1, Number(raw.endLine) - 1));
						const startChar = Math.max(0, Math.min(editor!.document.lineAt(startLine).text.length, Number(raw.startChar) || 0));
						const defaultEndChar = editor!.document.lineAt(endLine).text.length;
						const endChar = Math.max(0, Math.min(defaultEndChar, Number.isFinite(Number(raw.endChar)) ? Number(raw.endChar) : defaultEndChar));
						return new vscode.Range(new vscode.Position(startLine, startChar), new vscode.Position(endLine, endChar));
					});

					if (!ranges.length) { return; }
					editor.selections = ranges.map((range) => new vscode.Selection(range.start, range.end));
					editor.revealRange(ranges[0], vscode.TextEditorRevealType.InCenter);
					this.logFeatureUse(
						'jumped-to-code',
						{ annotation: typeof msg.annotationId === 'string' ? msg.annotationId : undefined },
						editor.document.uri
					);

					if (this.settings.autoHideMarkers) {
						this.markers.revealRangesOnce(editor.document.uri, ranges);
					}

					postUpdate();
					return;
				}

				if (msg.type === 'exportPdf') {
					const selectedUris = Array.isArray(msg.selectedUris)
						? msg.selectedUris.filter((uri: unknown): uri is string => typeof uri === 'string')
						: undefined;
					await vscode.commands.executeCommand('sourcedoc.exportPdf', {
						filename: typeof msg.filename === 'string' ? msg.filename : undefined,
						scope: 'project',
						selectedUris,
						charts: msg.charts,
					});

					return;
				}
			})
		);

		webviewView.onDidDispose(() => {
			this.webviewView = undefined;
		});

		this.settings = {
			autoHideMarkers: this.context.workspaceState.get<boolean>(
				SourceWebviewViewProvider.SETTINGS_AUTO_HIDE,
				false
			),
			autoAnnotationDetection: this.context.workspaceState.get<boolean>(
				SourceWebviewViewProvider.SETTINGS_AUTO_DETECT,
				true
			),
			lightMode: isLightTheme(),
			showAIPopup: this.context.workspaceState.get<boolean>(SourceWebviewViewProvider.SETTINGS_AI_POPUP, false),
			localHistoryEnabled: vscode.workspace.getConfiguration('vibeit.history').get<boolean>('enabled', true),
			captureIdleEdits: vscode.workspace.getConfiguration('vibeit.history').get<boolean>('captureIdleEdits', true),
		};

		this.exportChartPrefs = {
			tools: this.context.workspaceState.get<'bar' | 'pie' | 'donut' | 'none'>(
				SourceWebviewViewProvider.EXPORT_CHART_TOOLS,
				'donut'
			),
			models: this.context.workspaceState.get<'bar' | 'pie' | 'donut' | 'none'>(
				SourceWebviewViewProvider.EXPORT_CHART_MODELS,
				'donut'
			),
		};

		this.markers.setAutoHide(this.settings.autoHideMarkers);

		postUpdate();
	}
}
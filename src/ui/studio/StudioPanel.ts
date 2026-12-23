import {modelIdentityLabel} from '../../providers/modelIdentity';
import * as path from 'node:path';
import { buildPromptTrail } from '../../promptTrail';
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { LocalHistoryService } from '../../localHistory/LocalHistoryService';
import { SourcePasteModel, getAnnotationRanges, VERIFICATION_STATUSES, VerificationStatus, hashTrackedContent } from '../../sourcePasteModel';
import { annotationComparisonChoices, localHistoryComparisonChoices, resolveComparison } from './comparisonCore';

type StudioMessage = { type: string; id?: string; prompt?: string; notes?: string; status?: string; version?: number; operationIndex?: number; query?: string; fileUri?: string; checkpointId?: string; from?: string; to?: string };

/** A single reusable, CSP-protected contribution workspace. All content is sent as data. */
export class StudioPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private selectedId: string | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly snapshots = new Map<string, string>();
  private serial = 0;
  private historyFileUri: string | undefined;
  private historyRequested = false;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly scheme = 'vibeit-snapshot';

  constructor(private readonly context: vscode.ExtensionContext, private readonly model: SourcePasteModel, private readonly history: LocalHistoryService) {
    const provider: vscode.TextDocumentContentProvider = {
      provideTextDocumentContent: uri => this.snapshots.get(uri.toString()) ?? '(Snapshot unavailable)',
    };
    this.disposables.push(vscode.workspace.registerTextDocumentContentProvider(this.scheme, provider));
    this.disposables.push(this.history.onDidChange(() => this.refresh()));
    this.disposables.push(this.model.onDidChange(() => { if (this.refreshTimer) {clearTimeout(this.refreshTimer);} this.refreshTimer = setTimeout(() => { this.refreshTimer = undefined; this.refresh(); }, 220); }));
  }

  dispose(): void {
    if (this.refreshTimer) {clearTimeout(this.refreshTimer);}
    this.panel?.dispose();
    for (const item of this.disposables) {item.dispose();}
    this.snapshots.clear();
  }

  openHistory(): void { this.historyRequested = true; this.open(); this.refresh(); }

  open(id?: string): void {
    if (id && this.model.getAnnotationById(id)) {this.selectedId = id;}
    if (!this.selectedId || !this.model.getAnnotationById(this.selectedId)) {
      this.selectedId = this.model.getAllAnnotations()[0]?.id;
    }
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active);
      this.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel('vibeit.studio', 'Vibe-It · Studio', vscode.ViewColumn.Active, {
      enableScripts: true,
      enableFindWidget: true,
      retainContextWhenHidden: false,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media', 'studio')],
    });
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.svg');
    const nonce = randomBytes(16).toString('hex');
    const css = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'studio', 'studio.css'));
    const js = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'studio', 'studio.js'));
    panel.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';"><title>Vibe-It Studio</title><link rel="stylesheet" href="${css}"></head><body><div id="app"><p class="loading">Loading Vibe-It Studio…</p></div><script nonce="${nonce}" src="${js}"></script></body></html>`;
    panel.onDidDispose(() => { if (this.panel === panel) {this.panel = undefined;} });
    panel.webview.onDidReceiveMessage(async (message: StudioMessage) => {
      if (!message || typeof message.type !== 'string') {return;}
      if (message.type === 'ready' || message.type === 'refresh') { this.refresh(); return; }
      if (message.type === 'rememberDecision' && typeof message.id==='string' && message.id===this.selectedId && this.model.getAnnotationById(message.id)) { await vscode.commands.executeCommand('sourcedoc.rememberDecision',message.id); return; }
      if (message.type === 'openPublishReview') { await vscode.commands.executeCommand('sourcedoc.openPublishReview'); return; }
      if (message.type === 'historySelect' && typeof message.fileUri === 'string') {
        const files = await this.history.listFiles();
        if (files.some(file => file.fileUri === message.fileUri)) {this.historyFileUri = message.fileUri; this.refresh();}
        return;
      }
      if (message.type === 'historyDeleteFile' && typeof message.fileUri === 'string') {await this.history.deleteFileHistory(message.fileUri);this.refresh();return;}
      if (message.type === 'historyProjectCheckpoint') { await this.history.checkpointProject(); this.refresh(); return; }
      if (message.type === 'historyCheckpoint') {
        const uri = this.historyFileUri ? vscode.Uri.parse(this.historyFileUri) : vscode.window.activeTextEditor?.document.uri;
        if (!uri) {void vscode.window.showInformationMessage('Vibe-It: Open a source file to create a restore point.');return;}
        if (await this.history.makeManualCheckpoint(uri)) {this.historyFileUri = uri.toString();this.refresh();}
        return;
      }
      if (message.type === 'historyOpenAnnotation' && typeof message.id === 'string' && this.model.getAnnotationById(message.id)) {
        this.selectedId = message.id; this.refresh();
        void this.panel?.webview.postMessage({type:'goStory'});
        return;
      }
      // Both selectors are checked against currently retained checkpoints, never arbitrary paths or IDs.
      if (message.type === 'historyCompareVersions' && typeof message.fileUri === 'string') {
        try {
          const files = await this.history.listFiles();
          if (message.fileUri !== this.historyFileUri || !files.some(file => file.fileUri === message.fileUri)) {return;}
          const entries = await this.history.listCheckpoints(message.fileUri);
          const pair = resolveComparison(localHistoryComparisonChoices(entries), message.from, message.to);
          if (!pair) {void vscode.window.showWarningMessage('Vibe-It: Select two different available checkpoints.');return;}
          const endpoint = async (id: string): Promise<vscode.Uri | undefined> => {
            if (id === 'current') {return vscode.Uri.parse(message.fileUri!);}
            const checkpoint = entries.find(entry => `checkpoint:${entry.id}` === id);
            if (!checkpoint) {return undefined;}
            const snapshot = await this.history.readCheckpoint(message.fileUri!, checkpoint.id);
            return snapshot ? this.virtualSnapshot(`history-${checkpoint.id}`, snapshot.text, message.fileUri) : undefined;
          };
          const fromUri = await endpoint(pair.from.id);
          const toUri = await endpoint(pair.to.id);
          if (!fromUri || !toUri) {void vscode.window.showWarningMessage('Vibe-It: One of the selected snapshots is no longer available.');return;}
          await vscode.commands.executeCommand('vscode.diff', fromUri, toUri, `Vibe-It History: ${pair.from.label} ↔ ${pair.to.label}`, {preview:true});
        } catch (error) {void vscode.window.showErrorMessage(`Vibe-It: Comparison failed: ${String(error)}`);}
        return;
      }
      if (message.type === 'historyComparePrevious' && typeof message.fileUri === 'string' && typeof message.checkpointId === 'string') {
        try {
          const entries = await this.history.listCheckpoints(message.fileUri);
          const i = entries.findIndex(x=>x.id===message.checkpointId);
          if (i<0 || !entries[i+1]) {return;}
          const newer = await this.history.readCheckpoint(message.fileUri, entries[i].id);
          const older = await this.history.readCheckpoint(message.fileUri, entries[i+1].id);
          if (!newer||!older) {return;}
          await vscode.commands.executeCommand('vscode.diff', this.virtualSnapshot(`history-${older.entry.id}`,older.text,message.fileUri), this.virtualSnapshot(`history-${newer.entry.id}`,newer.text,message.fileUri), 'Vibe-It: Two local checkpoints', {preview:true});
        } catch(error) {void vscode.window.showErrorMessage(`Vibe-It: Comparison failed: ${String(error)}`);}
        return;
      }
      if (message.type === 'historyCompare' && typeof message.fileUri === 'string' && typeof message.checkpointId === 'string') {
        try {
          const snapshot = await this.history.readCheckpoint(message.fileUri, message.checkpointId);
          if (!snapshot) {return;}
          const before = this.virtualSnapshot(`history-${snapshot.entry.id}`, snapshot.text, message.fileUri);
          await vscode.commands.executeCommand('vscode.diff', before, vscode.Uri.parse(message.fileUri), `Vibe-It History: ${new Date(snapshot.entry.recordedAt).toLocaleString()} ↔ Current`, { preview: true });
        } catch(error) {void vscode.window.showErrorMessage(`Vibe-It: Comparison failed: ${String(error)}`);}
        return;
      }
      if (message.type === 'historyRestore' && typeof message.fileUri === 'string' && typeof message.checkpointId === 'string') {
        try {await this.history.restore(message.fileUri, message.checkpointId);} catch(error) {void vscode.window.showErrorMessage(`Vibe-It: Restore failed: ${String(error)}`);}
        return;
      }
      if (message.type === 'historyOpen' && typeof message.fileUri === 'string') {
        const files = await this.history.listFiles();
        if (!files.some(file => file.fileUri === message.fileUri)) {return;}
        await vscode.window.showTextDocument(vscode.Uri.parse(message.fileUri), {preview:false, viewColumn:vscode.ViewColumn.Beside});
        return;
      }
      if (message.type === 'select' && typeof message.id === 'string' && this.model.getAnnotationById(message.id)) {
        this.selectedId = message.id; this.refresh(); return;
      }
      const annotation = this.selectedId ? this.model.getAnnotationById(this.selectedId) : undefined;
      if (!annotation) {return;}
      if (message.type === 'notes' && typeof message.notes === 'string' && message.notes.length <= 20000) {
        await this.model.updateAnnotationNotes(annotation.id, message.notes);
      } else if (message.type === 'status' && typeof message.status === 'string' && VERIFICATION_STATUSES.includes(message.status as VerificationStatus)) {
        await this.model.updateVerificationStatus(annotation.id, message.status as VerificationStatus);
      } else if (message.type === 'reveal') {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(annotation.uri));
        const editor = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
        const ranges = getAnnotationRanges(annotation);
        if (ranges.length) { editor.selection = new vscode.Selection(ranges[0].start, ranges[0].end); editor.revealRange(ranges[0], vscode.TextEditorRevealType.InCenter); }
      } else if (message.type === 'runTask') {
        await this.runTaskForAnnotation(annotation.id);
      } else if (message.type === 'compareVersions') {
        // Validate the selected annotation as well as both revision IDs: the Webview is untrusted input.
        if (message.id !== annotation.id) {return;}
        const options = annotationComparisonChoices(annotation.originalText, annotation.versions, annotation.fullText);
        const pair = resolveComparison(options, message.from, message.to);
        if (!pair) {void vscode.window.showWarningMessage('Vibe-It: Choose two different available code versions.');return;}
        const before = this.virtualSnapshot(`${annotation.id}-${pair.from.id}`, pair.from.content, annotation.uri);
        const after = this.virtualSnapshot(`${annotation.id}-${pair.to.id}`, pair.to.content, annotation.uri);
        const shortLabel = (item: {id:string;label:string}) => item.id.startsWith('revision:') ? `Revision ${item.id.slice(9)}` : item.label;
        await vscode.commands.executeCommand('vscode.diff', before, after, `Vibe-It: ${shortLabel(pair.from)} ↔ ${shortLabel(pair.to)}`, {preview:true});
      } else if (message.type === 'compare' && Number.isInteger(message.version)) {
        const version = annotation.versions.find(v => v.version === message.version);
        if (!version) {return;}
        const oldUri = this.virtualSnapshot(`${annotation.id}-${version.version}-before`, version.fullText, annotation.uri);
        const latest = annotation.fullText;
        const newUri = this.virtualSnapshot(`${annotation.id}-current`, latest, annotation.uri);
        await vscode.commands.executeCommand('vscode.diff', oldUri, newUri, `Vibe-It: Revision ${version.version} ↔ Current`, { preview: true });
      } else if (message.type === 'linkPrompt' && Number.isInteger(message.version) && typeof message.prompt === 'string') {
        const original = annotation.versions.find(v => v.version === message.version);
        if (!original || original.origin !== 'editor-unknown' || !message.prompt.trim() || message.prompt.length > 20000) {return;}
        const answer = await vscode.window.showWarningMessage(
          'Vibe-It will associate the supplied Claude prompt with this revision based on your confirmation. This does not prove that Claude made the edit. Continue?',
          {modal:true}, 'Link as user-confirmed'
        );
        if (answer !== 'Link as user-confirmed') {return;}
        await this.model.linkPromptToUnknownRevision(annotation.id, message.version!, message.prompt!);
        this.refresh();
      } else if (message.type === 'copyOperationPrompt' && Number.isInteger(message.version) && Number.isInteger(message.operationIndex)) {
        const revision = annotation.versions.find(v=>v.version===message.version);
        const index = message.operationIndex!;
        const operation = revision?.origin === 'editor-unknown' ? undefined : revision?.source.relatedPrompts?.[index];
        if (!operation || index < 0 || index >= 8) {return;}
        await vscode.env.clipboard.writeText(operation.prompt);
        void vscode.window.showInformationMessage(`Vibe-It: Copied prompt for Claude operation ${index+1}.`);
      } else if (message.type === 'copyPrompt' && Number.isInteger(message.version)) {
        const entry = buildPromptTrail(annotation.versions).find(item => item.version === message.version);
        if (!entry?.prompt) {return;}
        await vscode.env.clipboard.writeText(entry.prompt);
        void vscode.window.showInformationMessage(`Vibe-It: Prompt for revision ${entry.version} copied. It may contain private project information.`);
      } else if (message.type === 'copy') {
        const report = { annotationId: annotation.id, file: vscode.workspace.asRelativePath(vscode.Uri.parse(annotation.uri)), origin: annotation.source, status: annotation.verificationStatus, recordedAt: annotation.recordedAt.toISOString(), versions: annotation.versions.map(v => ({ version: v.version, recordedAt: v.recordedAt.toISOString(), origin: v.origin || 'legacy-unknown', source: v.source, fullText: v.fullText })), notes: annotation.source.notes };
        await vscode.env.clipboard.writeText(JSON.stringify(report, null, 2));
        void vscode.window.showInformationMessage('Vibe-It: Contribution record copied to clipboard. Review it before sharing; prompts and code may be sensitive.');
      }
    });
  }

  private async runTaskForAnnotation(id: string): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage('Vibe-It: Workspace must be trusted before executing tasks.');
      return;
    }
    const annotation = this.model.getAnnotationById(id);
    if (!annotation) {return;}
    const tasks = await vscode.tasks.fetchTasks();
    if (!tasks.length) {
      void vscode.window.showInformationMessage('Vibe-It: No VS Code tasks found. Add a test task to .vscode/tasks.json first.');
      return;
    }
    const picked = await vscode.window.showQuickPick(tasks.map((task, index) => ({
      label: task.name, description: `${task.source} · ${task.definition.type || 'task'}`, index
    })), { placeHolder: 'Choose a workspace task to execute and record (task relevance is not verified)' });
    if (!picked) {return;}
    const selected = tasks[picked.index];
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(annotation.uri));
    if (document.isDirty) {
      const saved = await document.save();
      if (!saved) {
        void vscode.window.showWarningMessage('Vibe-It: Save the document before recording task evidence.');
        return;
      }
    }
    const snapshot = hashTrackedContent(annotation.fullText);
    const execution = await vscode.tasks.executeTask(selected);
    let recorded = false;
    const finish = async (outcome: 'passed' | 'failed' | 'unknown') => {
      if (recorded) {return;}
      recorded = true;
      processListener.dispose();
      endListener.dispose();
      await this.model.recordTaskEvidence(id, selected.name, outcome, snapshot);
      void vscode.window.showInformationMessage(`Vibe-It: Recorded task “${selected.name}” (${outcome}). Task coverage of this contribution is not established.`);
    };
    const processListener = vscode.tasks.onDidEndTaskProcess(event => {
      if (event.execution === execution) {void finish(event.exitCode === 0 ? 'passed' : typeof event.exitCode === 'number' ? 'failed' : 'unknown');}
    });
    const endListener = vscode.tasks.onDidEndTask(event => {
      if (event.execution === execution) {void finish('unknown');}
    });
    this.disposables.push(processListener, endListener);
  }

  private virtualSnapshot(label: string, content: string, sourceUri?: string): vscode.Uri {
    // Match the source extension so VS Code's diff editor can apply language-aware highlighting.
    const ext = sourceUri ? path.extname(vscode.Uri.parse(sourceUri).fsPath).toLowerCase() : '';
    const suffix = /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : '.txt';
    const uri = vscode.Uri.from({ scheme: this.scheme, path: `/${++this.serial}-${encodeURIComponent(label)}${suffix}` });
    this.snapshots.set(uri.toString(), content);
    if (this.snapshots.size > 80) {this.snapshots.delete(this.snapshots.keys().next().value!);}
    return uri;
  }

  private refresh(): void { void this.sendRefresh(); }

  private async sendRefresh(): Promise<void> {
    if (!this.panel) {return;}
    const all = this.model.getAllAnnotations().slice().sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
    const selected = this.selectedId && this.model.getAnnotationById(this.selectedId);
    const chosen = selected || all[0];
    this.selectedId = chosen?.id;
    const rows = all.map(a => ({ id: a.id, file: path.basename(vscode.Uri.parse(a.uri).fsPath), location: a.rangeTrackingStatus === 'needs-relink' ? 'Needs relinking' : `${a.range.start.line + 1}–${a.range.end.line + 1}`, tool: a.source.tool || 'Unknown', model: modelIdentityLabel(a.source,''), status: a.verificationStatus, preview: a.textPreview, prompt: a.source.prompt || '', notes: a.source.notes || '', versions: a.versions.length,
      searchHistory: buildPromptTrail(a.versions).map(item => [item.prompt || '', item.tool, item.model].join(' ')).join(' ') }));
    const detail = chosen ? {
      id: chosen.id, file: vscode.workspace.asRelativePath(vscode.Uri.parse(chosen.uri)), location: chosen.rangeTrackingStatus === 'needs-relink' ? 'Needs relinking · last known location only' : getAnnotationRanges(chosen).map(r => `${r.start.line + 1}–${r.end.line + 1}`).join(', '), tool: chosen.source.tool || 'Unknown', model: modelIdentityLabel(chosen.source,'Not recorded'), prompt: chosen.source.prompt || '', notes: chosen.source.notes || '', status: chosen.verificationStatus, recordedAt: chosen.recordedAt.toISOString(), provenance: chosen.source.provenanceStatus || 'unknown', captureMethod: chosen.source.captureMethod || 'unknown', confidence: chosen.source.confidence, confirmed: chosen.source.confirmedByUser || false,
      latestCode: chosen.fullText, originalCode: chosen.originalText,
      statusCurrent: chosen.verificationClaimHash ? chosen.verificationClaimHash === hashTrackedContent(chosen.fullText) : null,
      evidence: (chosen.verificationEvidence || []).map(e => ({ id: e.id, time: e.recordedAt.toISOString(), taskName: e.taskName, outcome: e.outcome, current: e.contentHash === hashTrackedContent(chosen.fullText), coverage: e.coverage })),
      reviews: this.model.getReviewReasons(chosen),
      needsRelink: chosen.rangeTrackingStatus === 'needs-relink',
      hasUntrackedEdits: chosen.versions.length > 0 && chosen.versions[chosen.versions.length - 1].fullText !== chosen.fullText,
      revisions: chosen.versions.map(v => ({ version: v.version, time: v.recordedAt.toISOString(), origin: v.origin || 'legacy-unknown', tool: v.origin === 'editor-unknown' ? 'Editor change · actor unknown' : (v.source.tool || 'Unknown'), prompt: v.origin === 'editor-unknown' ? '' : (v.source.prompt || ''), model: v.origin === 'editor-unknown' ? '' : modelIdentityLabel(v.source,''), changedText: v.changedText, fullText: v.fullText })),
      promptTrail: buildPromptTrail(chosen.versions),
      comparisonOptions: annotationComparisonChoices(chosen.originalText, chosen.versions, chosen.fullText).map(({id,label}) => ({id,label})),
    } : null;
    const reviewCount = all.filter(a => this.model.getReviewReasons(a).length > 0).length;
    const currentTasks = all.filter(a => (a.verificationEvidence || []).some(e => e.outcome === 'passed' && e.contentHash === hashTrackedContent(a.fullText))).length;
    const unknownSource = all.filter(a => !a.source.provenanceStatus || a.source.provenanceStatus === 'unknown').length;
    const withPrompt = all.filter(a => !!a.source.prompt?.trim()).length;
    const edited = all.filter(a => a.versions.some(v => v.origin === 'editor-unknown')).length;
    const insights = { total: all.length, reviewCount, currentTasks, unknownSource, withPrompt, edited,
      tools: Object.entries(all.reduce<Record<string, number>>((acc, a) => { const name = a.source.tool || 'Unknown'; acc[name] = (acc[name] || 0) + 1; return acc; }, {})).sort((a,b) => b[1]-a[1]).slice(0, 8) };
    const historyFiles = await this.history.listFiles();
    if (!this.historyFileUri || !historyFiles.some(f => f.fileUri === this.historyFileUri)) {
      this.historyFileUri = historyFiles[0]?.fileUri;
    }
    const rawCheckpoints = this.historyFileUri ? await this.history.listCheckpoints(this.historyFileUri) : [];
    const fileCheckpoints = rawCheckpoints.map(c => ({...c, linked: c.annotationIds.map(id=>this.model.getAnnotationById(id)).filter(a=>!!a).map(a=>({id:a.id, tool:a.source.tool || 'Unknown', status:a.verificationStatus})).slice(0,8)}));
    const projectSets = await this.history.listProjectSets();
    if (!this.panel) {return;}
    void this.panel.webview.postMessage({ type: 'snapshot', selectedId: this.selectedId, rows, detail, insights,
      history: {files: historyFiles, selectedFile: this.historyFileUri || null, checkpoints: fileCheckpoints, comparisonOptions: localHistoryComparisonChoices(rawCheckpoints), projectSets}, openHistory: this.historyRequested });
    this.historyRequested = false;
  }
}

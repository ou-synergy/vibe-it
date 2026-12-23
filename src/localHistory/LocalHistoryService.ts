import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { SourcePasteModel } from '../sourcePasteModel';
import { appendCheckpoint, CheckpointReason, EMPTY_HISTORY, FileCheckpoint, FileHistoryInfo, hashBuffer, HistoryIndex, isEligibleRelativeFile, relocateUri, safeHistoryIndex } from './historyCore';

/** Private local history. Never writes to a project or to Git and never uploads files. */
export class LocalHistoryService implements vscode.Disposable {
  private index: HistoryIndex = { ...EMPTY_HISTORY, checkpoints: [] };
  private readonly folder: string;
  private readonly objectsDir: string;
  private readonly indexPath: string;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private chain: Promise<unknown> = Promise.resolve();
  private loading: Promise<void>;
  private loadError: Error | undefined;
  private readonly onChangeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.onChangeEmitter.event;
  private disposed = false;
  private saveCount = 0;
  private warned = false;

  constructor(private readonly context: vscode.ExtensionContext, private readonly model: SourcePasteModel) {
    const identity = (vscode.workspace.workspaceFolders || []).map(x => x.uri.toString()).sort().join('|') || 'no-workspace';
    this.folder = path.join(context.globalStorageUri.fsPath, 'local-history', hashBuffer(identity).slice(0, 24));
    this.objectsDir = path.join(this.folder, 'objects');
    this.indexPath = path.join(this.folder, 'index.json');
    this.loading = this.load().catch(error => {this.loadError = error instanceof Error ? error : new Error(String(error));});
    this.disposables.push(this.onChangeEmitter);
    this.disposables.push(vscode.workspace.onDidOpenTextDocument(doc => { void this.checkpointDocument(doc, 'opened'); }));
    this.disposables.push(vscode.workspace.onDidChangeTextDocument(e => {
      if (!this.enabled() || !vscode.workspace.getConfiguration('vibeit.history').get('captureIdleEdits', true)) { return; }
      if (e.contentChanges.length === 0 || !this.allowed(e.document.uri)) { return; }
      const key = e.document.uri.toString();
      clearTimeout(this.timers.get(key));
      this.timers.set(key, setTimeout(() => {
        this.timers.delete(key);
        void this.checkpointDocument(e.document, 'edit-idle');
      }, 2600));
    }));
    this.disposables.push(vscode.workspace.onDidRenameFiles(event => { void this.handleRenames(event.files); }));
    this.disposables.push(vscode.workspace.onDidSaveTextDocument(doc => {
      clearTimeout(this.timers.get(doc.uri.toString()));
      this.timers.delete(doc.uri.toString());
      void this.checkpointDocument(doc, 'saved');
    }));
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    this.disposables.push(watcher);
    const scheduleExternal = (uri: vscode.Uri) => {
      if (!this.allowed(uri)) {return;}
      const key = uri.toString();
      clearTimeout(this.timers.get(key));
      this.timers.set(key, setTimeout(() => {
        this.timers.delete(key);
        void this.checkpointDisk(uri);
      }, 1400));
    };
    this.disposables.push(watcher.onDidCreate(scheduleExternal));
    this.disposables.push(watcher.onDidChange(scheduleExternal));
    // Open documents might already exist at activation. Save baseline when first seen.
    for (const doc of vscode.workspace.textDocuments) { void this.checkpointDocument(doc, 'opened'); }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) { clearTimeout(timer); }
    this.timers.clear();
    for (const item of this.disposables) { item.dispose(); }
  }

  private enabled(): boolean {return vscode.workspace.getConfiguration('vibeit.history').get('enabled', true);}
  private maxBytes(): number {return vscode.workspace.getConfiguration('vibeit.history').get<number>('maxFileKB', 512) * 1024;}
  private allowed(uri: vscode.Uri, forCapture = true): boolean {
    if ((forCapture && !this.enabled()) || uri.scheme !== 'file') { return false; }
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) {return false;}
    const rel = path.relative(folder.uri.fsPath, uri.fsPath);
    if (rel.startsWith('..') || path.isAbsolute(rel) || !isEligibleRelativeFile(rel)) {return false;}
    const exclusions = vscode.workspace.getConfiguration('vibeit.history').get<string[]>('excludedPaths', []);
    const normalized = rel.replace(/\\/g, '/');
    return !exclusions.some(p => p && (normalized === p.replace(/\\/g, '/') || normalized.startsWith(p.replace(/\\/g, '/').replace(/\/$/, '') + '/')));
  }

  /** Follows renames initiated through VS Code (external command-line moves require a later reconciliation). */
  async handleRenames(files: readonly {oldUri:vscode.Uri; newUri:vscode.Uri}[]): Promise<void> {
    await this.enqueue(async()=>{
      let modified=false;
      const before=this.index;
      let next:HistoryIndex={version:1,checkpoints:[...before.checkpoints]};
      for(const {oldUri,newUri} of files){
        const old=oldUri.toString(), fresh=newUri.toString();
        if(old===fresh){continue;}
        const matching=next.checkpoints.filter(e=>relocateUri(e.fileUri,old,fresh) && this.allowed(vscode.Uri.parse(relocateUri(e.fileUri,old,fresh)!),false));
        if(!matching.length){continue;}
        let changed=next.checkpoints.map(entry=>{
          const target=relocateUri(entry.fileUri,old,fresh);
          return target && this.allowed(vscode.Uri.parse(target),false) ? {...entry,fileUri:target,originalFileUri:entry.originalFileUri||entry.fileUri} : entry;
        });
        for(const from of new Set(matching.map(x=>x.fileUri))) {
          const target=relocateUri(from,old,fresh)!;
          const last=matching.filter(x=>x.fileUri===from).slice(-1)[0];
          const marker:FileCheckpoint={...last,id:randomUUID(),fileUri:target,recordedAt:new Date().toISOString(),reason:'renamed',label:`Renamed from ${vscode.workspace.asRelativePath(vscode.Uri.parse(from))}`,groupId:undefined,originalFileUri:from};
          const cap=Math.max(5,vscode.workspace.getConfiguration('vibeit.history').get<number>('maxSnapshotsPerFile',40));
          changed=appendCheckpoint({version:1,checkpoints:changed},marker,cap).index.checkpoints;
          modified=true;
        }
        next={version:1,checkpoints:changed};
      }
      if(!modified){return;}
      this.index=next;
      try{await this.persistIndex();}catch(error){this.index=before;throw error;}
      this.onChangeEmitter.fire();
    });
  }

  private async load(): Promise<void> {
    await fs.mkdir(this.objectsDir, { recursive: true });
    try {
      const contents = await fs.readFile(this.indexPath, 'utf8');
      this.index = safeHistoryIndex(JSON.parse(contents));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return; }
      // Corrupt indices must not be overwritten by later checkpoints: preserve for recovery.
      this.warn(`History index could not be read; checkpoint recording has been disabled for safety. ${String(error)}`);
      throw error;
    }
  }

  private warn(message: string): void {
    if (!this.warned) { this.warned = true; void vscode.window.showWarningMessage(`Vibe-It: ${message}`); }
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const task = this.chain.then(async () => { await this.loading; if (this.loadError) {throw this.loadError;} return action(); });
    this.chain = task.catch(error => {this.warn(`Local history could not save: ${String(error)}`);});
    return task;
  }

  async checkpointDocument(document: vscode.TextDocument, reason: CheckpointReason, label?: string): Promise<boolean> {
    if (!this.allowed(document.uri) || document.isClosed) {return false;}
    const encoded = Buffer.from(document.getText(), 'utf8');
    if (encoded.length > this.maxBytes() || encoded.includes(0)) {return false;}
    return this.store(document.uri, encoded, reason, label);
  }

  async checkpointDisk(uri: vscode.Uri): Promise<boolean> {
    if (!this.allowed(uri)) { return false; }
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type !== vscode.FileType.File || stat.size > this.maxBytes()) { return false; }
      const buffer = await vscode.workspace.fs.readFile(uri);
      if (buffer.byteLength > this.maxBytes() || buffer.includes(0)) {return false;}
      return this.store(uri, buffer, 'external-change');
    } catch { return false; } // Deleted or inaccessible file; never invent a checkpoint.
  }

  private store(uri: vscode.Uri, bytes: Uint8Array, reason: CheckpointReason, label?: string, groupId?: string): Promise<boolean> {
    const fileUri = uri.toString();
    const hash = hashBuffer(bytes);
    return this.enqueue(async () => {
      if (this.disposed) {return false;}
      const prior = [...this.index.checkpoints].reverse().find(x => x.fileUri === fileUri);
      if (prior?.hash === hash && reason !== 'manual' && reason !== 'before-restore') { return false; }
      const objectPath = path.join(this.objectsDir, `${hash}.gz`);
      try { await fs.access(objectPath); }
      catch {
        const temporary = `${objectPath}.${randomUUID()}.tmp`;
        try { await fs.writeFile(temporary, gzipSync(bytes)); await fs.rename(temporary, objectPath); }
        finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
      }
      const entry: FileCheckpoint = {
        id: randomUUID(), fileUri, recordedAt: new Date().toISOString(), hash,
        byteSize: bytes.byteLength, reason, label: label?.slice(0, 120),
        annotationIds: this.model.getAnnotations(uri).map(x => x.id).slice(0, 100), groupId
      };
      const cap = Math.max(5, vscode.workspace.getConfiguration('vibeit.history').get<number>('maxSnapshotsPerFile', 40));
      const result = appendCheckpoint(this.index, entry, cap);
      if (!result.added) { return false; }
      const previous = this.index;
      this.index = result.index;
      try { await this.persistIndex(); }
      catch (error) { this.index = previous; throw error; }
      this.onChangeEmitter.fire();
      // Remove pruned blobs only after the index has been safely committed.
      if (++this.saveCount % 25 === 0) {await this.pruneOrphans().catch(() => undefined);}
      return true;
    });
  }

  private async pruneOrphans(): Promise<void> {
    const used = new Set(this.index.checkpoints.map(x => `${x.hash}.gz`));
    const files = await fs.readdir(this.objectsDir);
    await Promise.all(files.filter(x => /^[0-9a-f]{64}\.gz$/.test(x) && !used.has(x)).map(name => fs.rm(path.join(this.objectsDir, name), {force:true})));
  }

  private async persistIndex(): Promise<void> {
    const temp = `${this.indexPath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify(this.index), 'utf8');
      await fs.rename(temp, this.indexPath);
    } finally { await fs.rm(temp, { force: true }).catch(() => undefined); }
  }

  async listFiles(): Promise<FileHistoryInfo[]> {
    await this.chain; await this.loading;
    if (this.loadError) {return [];}
    const counts = new Map<string, FileHistoryInfo>();
    for (const entry of this.index.checkpoints) {
      const uri = vscode.Uri.parse(entry.fileUri);
      const item = counts.get(entry.fileUri);
      if (item) {item.count++; item.latest = entry.recordedAt;}
      else { counts.set(entry.fileUri, {fileUri: entry.fileUri, relativePath: vscode.workspace.asRelativePath(uri), count: 1, latest: entry.recordedAt}); }
    }
    return [...counts.values()].sort((a, b) => b.latest.localeCompare(a.latest));
  }

  async listCheckpoints(fileUri: string): Promise<FileCheckpoint[]> {
    await this.chain; await this.loading;
    if (this.loadError) {return [];}
    return this.index.checkpoints.filter(x => x.fileUri === fileUri).slice().reverse();
  }

  async readCheckpoint(fileUri: string, checkpointId: string): Promise<{entry: FileCheckpoint; text: string} | undefined> {
    const checkpoint = (await this.listCheckpoints(fileUri)).find(x => x.id === checkpointId);
    if (!checkpoint || !this.allowed(vscode.Uri.parse(fileUri),false)) { return undefined; }
    const compressed = await fs.readFile(path.join(this.objectsDir, `${checkpoint.hash}.gz`));
    // Readability must not depend on the user's *current* capture-size setting.
    if (checkpoint.byteSize < 0 || checkpoint.byteSize > 4 * 1024 * 1024) { throw new Error('Saved checkpoint exceeds the safe decompression limit.'); }
    const content = gunzipSync(compressed, { maxOutputLength: checkpoint.byteSize + 1 });
    if (content.length !== checkpoint.byteSize || hashBuffer(content) !== checkpoint.hash) { throw new Error('Checkpoint integrity check failed.'); }
    return {entry: checkpoint, text: content.toString('utf8')};
  }

  async makeManualCheckpoint(uri: vscode.Uri): Promise<boolean> {
    if (!this.allowed(uri)) {void vscode.window.showWarningMessage('Vibe-It: Only supported workspace source files can be checkpointed.'); return false;}
    const label = await vscode.window.showInputBox({title:'Save a Vibe-It restore point', prompt:'Optional name (e.g. “Before refactor”)', value:'Restore point', validateInput:value => value.length > 120 ? 'Use at most 120 characters.' : undefined});
    if (label === undefined) {return false;}
    const doc = await vscode.workspace.openTextDocument(uri);
    return this.checkpointDocument(doc, 'manual', label);
  }

  /** A named multi-file restore point. Files remain independently restorable; no Git commits. */
  async checkpointProject(): Promise<void> {
    if (!this.enabled()) {void vscode.window.showWarningMessage('Vibe-It: Enable Local History in settings first.');return;}
    if (!vscode.workspace.workspaceFolders?.length) {void vscode.window.showWarningMessage('Vibe-It: Open a workspace folder first.');return;}
    const label = await vscode.window.showInputBox({title:'Create a project restore point',prompt:'Name this checkpoint set (source files only, up to 200 files)',value:'Before major changes',validateInput:x=>x.length > 100?'Use at most 100 characters.':undefined});
    if (label===undefined) {return;}
    const proceed = await vscode.window.showInformationMessage('Vibe-It will save local snapshots for up to 200 eligible source files. Excluded and oversized files are skipped. This is not a full project backup or Git commit.',{modal:true},'Create checkpoints');
    if (proceed!=='Create checkpoints') {return;}
    const uris = await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,out,build,coverage,.venv,venv,vendor,target}/**', 201);
    if (uris.length>200) {void vscode.window.showWarningMessage('Vibe-It: More than 200 candidate files. Use a smaller workspace or adjust exclusions before creating a project checkpoint.');return;}
    const groupId = randomUUID();
    let saved=0, skipped=0;
    for(const uri of uris) {
      if (!this.allowed(uri)) {skipped++;continue;}
      try {
        const stat=await vscode.workspace.fs.stat(uri);
        if (stat.type!==vscode.FileType.File||stat.size>this.maxBytes()) {skipped++;continue;}
        const opened=vscode.workspace.textDocuments.find(d=>d.uri.toString()===uri.toString());
        const bytes=opened&&!opened.isClosed?Buffer.from(opened.getText(),'utf8'):await vscode.workspace.fs.readFile(uri);
        if(bytes.length>this.maxBytes()||bytes.includes(0)){skipped++;continue;}
        if(await this.store(uri,bytes,'manual',`Project: ${label}`,groupId)){saved++;}
      }catch{skipped++;}
    }
    void vscode.window.showInformationMessage(`Vibe-It: Project checkpoint saved for ${saved} files (${skipped} skipped). Use Studio → Local History to compare or recover each file.`);
  }

  async listProjectSets(): Promise<Array<{id:string; label:string; recordedAt:string; files:number}>> {
    await this.chain;await this.loading;
    if (this.loadError) {return [];}
    const sets=new Map<string,{id:string; label:string; recordedAt:string; files:number}>();
    for(const entry of this.index.checkpoints){if(!entry.groupId){continue;}const current=sets.get(entry.groupId);if(current){current.files++;}else{sets.set(entry.groupId,{id:entry.groupId,label:entry.label||'Project checkpoint',recordedAt:entry.recordedAt,files:1});}}
    return [...sets.values()].sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt));
  }

  /** Remove saved code and metadata for a file, then prune now-unreferenced blobs. */
  async deleteFileHistory(fileUri: string): Promise<void> {
    const uri=vscode.Uri.parse(fileUri);
    if(!this.allowed(uri,false)){return;}
    const files=await this.listFiles();
    if(!files.some(f=>f.fileUri===fileUri)){return;}
    const answer=await vscode.window.showWarningMessage(`Permanently delete Vibe-It local history for ${vscode.workspace.asRelativePath(uri)}? This cannot be undone.`,{modal:true},'Delete history');
    if(answer!=='Delete history'){return;}
    await this.enqueue(async()=>{
      const previous=this.index;
      this.index={version:1,checkpoints:this.index.checkpoints.filter(x=>x.fileUri!==fileUri)};
      try{await this.persistIndex();}catch(error){this.index=previous;throw error;}
      await this.pruneOrphans();
      this.onChangeEmitter.fire();
    });
  }

  async clearWorkspaceHistory(): Promise<void> {
    const answer=await vscode.window.showWarningMessage('Permanently delete ALL Vibe-It local checkpoints for the current workspace? This cannot be undone and does not delete project files or AI annotations.',{modal:true},'Delete all checkpoints');
    if(answer!=='Delete all checkpoints'){return;}
    await this.enqueue(async()=>{
      const previous=this.index;
      this.index={version:1,checkpoints:[]};
      try{await this.persistIndex();}catch(error){this.index=previous;throw error;}
      await this.pruneOrphans();
      this.onChangeEmitter.fire();
    });
  }

  async restore(fileUri: string, checkpointId: string): Promise<void> {
    const uri = vscode.Uri.parse(fileUri);
    const snapshot = await this.readCheckpoint(fileUri, checkpointId);
    if (!snapshot) {void vscode.window.showWarningMessage('Vibe-It: Restore point unavailable.'); return;}
    // A full-file replacement would invalidate or delete existing AI annotation ranges.
    // Until annotation-aware recovery is implemented, do not silently damage provenance.
    if (this.model.getAnnotations(uri).length) {
      void vscode.window.showWarningMessage('Vibe-It: This file has tracked AI annotations. Automatic full-file restore is blocked to protect annotation history. Use Compare to recover specific changes manually.');
      return;
    }
    let doc: vscode.TextDocument | undefined;
    let deleted = false;
    try { await vscode.workspace.fs.stat(uri); }
    catch (error) {
      if ((error as vscode.FileSystemError).code === 'FileNotFound') { deleted=true; }
      else { throw error; }
    }
    if (!deleted) {
      doc = await vscode.workspace.openTextDocument(uri);
      if (doc.isDirty) {void vscode.window.showWarningMessage('Vibe-It: Save or discard your unsaved edits before restoring a checkpoint.');return;}
      if (doc.getText()===snapshot.text) {void vscode.window.showInformationMessage('Vibe-It: The file already matches this checkpoint.');return;}
    }
    const choice=await vscode.window.showWarningMessage(
      `${deleted?'Recreate deleted file':'Restore file'} ${vscode.workspace.asRelativePath(uri)} from ${new Date(snapshot.entry.recordedAt).toLocaleString()}? ${deleted?'The file will be recreated.':'A safety checkpoint will be saved first.'} Review the result before saving.`,
      {modal:true},'Restore into editor'
    );
    if(choice!=='Restore into editor'){return;}
    if(doc){await this.checkpointDocument(doc,'before-restore','Before restore');}
    const edit=new vscode.WorkspaceEdit();
    if(deleted){
      edit.createFile(uri,{overwrite:false,ignoreIfExists:false});
      edit.insert(uri,new vscode.Position(0,0),snapshot.text);
    }else if(doc){
      edit.replace(uri,new vscode.Range(new vscode.Position(0,0),doc.positionAt(doc.getText().length)),snapshot.text);
    }
    if(!await vscode.workspace.applyEdit(edit)){throw new Error('VS Code refused to apply the restore edit.');}
    const updated=await vscode.workspace.openTextDocument(uri);
    const editor=await vscode.window.showTextDocument(updated,{preview:false});
    editor.revealRange(new vscode.Range(new vscode.Position(0,0),new vscode.Position(0,0)));
    await this.checkpointDocument(updated,'restored',`Restored from ${snapshot.entry.recordedAt}`);
    void vscode.window.showInformationMessage('Vibe-It: Recovered into the editor. Inspect the diff and save when ready (Ctrl/Cmd+S).');
  }
}

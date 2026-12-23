import { randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SourcePasteModel, hashTrackedContent } from '../sourcePasteModel';
import { buildPromptTrail } from '../promptTrail';
import { ReviewPackageStore } from '../publish/ReviewPackageStore';
import { assessReview, buildReviewMarkdown, detectPossibleSensitiveText, ReviewAnnotation, ReviewDraft } from '../publish/reviewPackageCore';
import { GitContext, readGitContext } from '../publish/GitReadOnly';
import { ReviewCapsule, serializeCapsule } from '../git/capsuleCore';
import {viewCapsuleHistory} from '../git/capsuleViewer';
import { assembleCapsule, checkAgainstCommit, fetchCapsules, GitCheckResult, listFetchedCapsules, listLocalCapsules, listRemotes, mergeFetchedCapsules, pushCapsules, saveCapsuleLocally } from '../git/GitCapsuleService';
import { executePublishAll, formatPublishAllPreview, preparePublishAll, PublishAllSnapshot } from '../git/PublishAllService';
import { GitHubPrService } from '../github/GitHubPrService';
import { GitHubRepository, parseGitHubRemote } from '../github/prCommentCore';

const run = promisify(execFile);

type Message = {type?:unknown; id?:unknown; title?:unknown; purpose?:unknown; constraints?:unknown; annotationIds?:unknown; detail?:unknown; prompts?:unknown; revisionCode?:unknown; suggestedRange?:unknown};

/** Optional, local-first handoff workspace; Git publishing requires explicit approval. */
export class PublishReviewPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private selectedDraftId: string | undefined;
  private readonly disposables:vscode.Disposable[]=[];
  private refreshTimer:ReturnType<typeof setTimeout>|undefined;
  private sending=0;
  private lastGitCheck:GitCheckResult|undefined;
  private gitOperation:Promise<void>=Promise.resolve();
  private readonly pendingGitActions=new Set<string>();

  constructor(private readonly context:vscode.ExtensionContext,
              private readonly model:SourcePasteModel,
              private readonly store:ReviewPackageStore) {
    this.disposables.push(store.onDidChange(()=>this.refresh()));
    this.disposables.push(model.onDidChange(()=>{
      if(this.refreshTimer){clearTimeout(this.refreshTimer);}
      this.refreshTimer=setTimeout(()=>{this.refreshTimer=undefined;this.lastGitCheck=undefined;this.refresh();},250);
    }));
  }

  dispose():void {
    if(this.refreshTimer){clearTimeout(this.refreshTimer);}
    this.panel?.dispose();
    this.disposables.forEach(d=>d.dispose());
  }

  open():void {
    if(this.panel){this.panel.reveal(vscode.ViewColumn.Active);this.refresh();return;}
    const panel=vscode.window.createWebviewPanel('vibeit.publish','Vibe-It · Publish & Review',vscode.ViewColumn.Active,{
      enableScripts:true,enableFindWidget:true,retainContextWhenHidden:false,
      localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media','publish')]
    });
    this.panel=panel;
    panel.iconPath=vscode.Uri.joinPath(this.context.extensionUri,'media','icon.svg');
    const nonce=randomBytes(16).toString('hex');
    const css=panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri,'media','publish','publish.css'));
    const js=panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri,'media','publish','publish.js'));
    panel.webview.html=`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';"><title>Vibe-It Publish &amp; Review</title><link rel="stylesheet" href="${css}"></head><body><div id="app">Loading Publish &amp; Review…</div><script nonce="${nonce}" src="${js}"></script></body></html>`;
    panel.onDidDispose(()=>{if(this.panel===panel){this.panel=undefined;}});
    panel.webview.onDidReceiveMessage(async(raw:Message)=>{
      try{await this.handle(raw);}catch(error){void vscode.window.showErrorMessage(`Vibe-It Publish & Review: ${error instanceof Error?error.message:String(error)}`);}
    });
  }

  private annotations():ReviewAnnotation[] {
    return this.model.getAllAnnotations().map(a=>{
      const trail=buildPromptTrail(a.versions);
      return {id:a.id,file:vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)),tool:a.source.tool||'Unknown',model:a.source.model||'',
        provenance:a.source.provenanceStatus||'unknown',verificationStatus:a.verificationStatus,
        needsRelink:a.rangeTrackingStatus==='needs-relink',promptCount:trail.filter(t=>t.prompt).length,
        prompts:trail.flatMap(t=>[...new Set([t.prompt,...(t.relatedPrompts||[]).map(x=>x.prompt)])]).filter((value): value is string => typeof value === 'string' && !!value.trim()).slice(0,30),
        contentHash:hashTrackedContent(a.fullText),
        evidence:(a.verificationEvidence||[]).map(e=>({taskName:e.taskName,outcome:e.outcome,contentHash:e.contentHash,coverage:e.coverage})),
        reviewReasons:this.model.getReviewReasons(a)};
    });
  }

  private async handle(message:Message):Promise<void> {
    if(!message || typeof message.type!=='string'){return;}
    if(message.type==='ready'||message.type==='refresh'){await this.refreshData();return;}
    if(message.type==='selectDraft') {
      if(typeof message.id!=='string'||!this.store.list().some(d=>d.id===message.id)){return;}
      this.selectedDraftId=message.id;this.lastGitCheck=undefined;await this.refreshData();return;
    }
    if(message.type==='newDraft') {this.selectedDraftId=undefined;this.lastGitCheck=undefined;await this.refreshData();return;}
    if(message.type==='openStudio' && typeof message.id==='string' && this.model.getAnnotationById(message.id)) {
      await vscode.commands.executeCommand('sourcedoc.openStudio',message.id);return;
    }
    if(message.type==='openCapsuleExplorer') {await vscode.commands.executeCommand('sourcedoc.openCapsuleExplorer');return;}
    if(message.type==='openGit') {await vscode.commands.executeCommand('workbench.view.scm');return;}
    if(message.type==='relinkExact' && typeof message.id==='string') {
      const proposed=this.lastGitCheck?.checks.find(c=>c.id===message.id && c.status==='relocation-available');
      if(!proposed?.suggestedRange || JSON.stringify(message.suggestedRange)!==JSON.stringify(proposed.suggestedRange)) {throw Error('Relink suggestion expired. Run Check against HEAD again.');}
      const gitContext=await this.gitContext();
      if(!gitContext.root||!gitContext.head||gitContext.head!==this.lastGitCheck?.commit) {throw Error('HEAD changed. Run Check against HEAD again.');}
      const annotation=this.model.getAnnotationById(message.id);
      if(!annotation){throw Error('Annotation no longer exists.');}
      const verified=await checkAgainstCommit(gitContext.root,gitContext.head,[annotation],{[annotation.id]:vscode.Uri.parse(annotation.uri).fsPath});
      const current=verified.checks[0];
      if(current.status!=='relocation-available'||JSON.stringify(current.suggestedRange)!==JSON.stringify(proposed.suggestedRange)) {throw Error('The code changed. Recheck before relinking.');}
      const range=current.suggestedRange!;
      const approved=await vscode.window.showWarningMessage(`The recorded text matches exactly once at line ${range.startLine+1}. Relink this annotation to that code? Existing prompts and revision history will be preserved.`,{modal:true},'Relink annotation');
      if(approved!=='Relink annotation'){return;}
      const success=await this.model.relinkAnnotationExactRange(annotation.id,range);
      if(!success){throw Error('The working code no longer matches the proposed location. Nothing was changed.');}
      this.lastGitCheck=undefined;
      void vscode.window.showInformationMessage('Vibe-It: Location updated. Check against HEAD again to verify.');
      await this.refreshData();return;
    }
    if(['checkCapsule','previewCapsule','saveCapsule','pushCapsules','fetchCapsules','openCapsules','mergeCapsules','copyCapsulePR','publishGitHubPR','publishAll'].includes(message.type)) {
      // Serialize writes, and ignore duplicate clicks while an action is pending.
      if(this.pendingGitActions.has(message.type)){return;}
      const kind=message.type;this.pendingGitActions.add(kind);
      const run=this.gitOperation.then(()=>this.handleGitCapsule(message)).finally(()=>this.pendingGitActions.delete(kind));
      this.gitOperation=run.then(()=>undefined,()=>undefined);
      await run;
      return;
    }

    if(message.type==='saveDraft') {
      if(typeof message.title!=='string'||typeof message.purpose!=='string'||typeof message.constraints!=='string'||!Array.isArray(message.annotationIds)){return;}
      if(!message.annotationIds.every((id:unknown)=>typeof id==='string')){return;}
      const available=this.annotations();
      const known=new Map(available.map(a=>[a.id,a]));
      const selected=[...new Set(message.annotationIds as string[])];
      if(selected.some(id=>!known.has(id))){throw new Error('Selection contains contributions that are not available. Refresh and try again.');}
      const hashes:Record<string,string>=Object.create(null);
      for(const id of selected){hashes[id]=known.get(id)!.contentHash;}
      const id=await this.store.save({id:this.selectedDraftId,title:message.title,purpose:message.purpose,
        constraints:message.constraints,annotationIds:selected,recordedHashes:hashes});
      this.selectedDraftId=id;this.lastGitCheck=undefined;
      void this.panel?.webview.postMessage({type:'saved',id});
      await this.refreshData();
      void vscode.window.setStatusBarMessage('Vibe-It: Review Package saved locally.',2500);
      return;
    }
    if(message.type==='deleteDraft') {
      if(!this.selectedDraftId){return;}
      const choice=await vscode.window.showWarningMessage('Delete this local Review Package? The original annotations and local snapshots will remain unchanged.',{modal:true},'Delete package');
      if(choice!=='Delete package'){return;}
      await this.store.remove(this.selectedDraftId);this.selectedDraftId=undefined;this.lastGitCheck=undefined;await this.refreshData();return;
    }
    if(message.type==='refreshBaseline') {
      if(!this.selectedDraftId){return;}
      const draft=this.store.list().find(d=>d.id===this.selectedDraftId);
      if(!draft){return;}
      const all=this.annotations();
      const assessment=assessReview(draft,all);
      if(!assessment.changedSinceDraft.length){return;}
      const approved=await vscode.window.showWarningMessage('Update the comparison baseline for modified contributions? Only do this after inspecting their changes. This does NOT mark code reviewed, tested, or approved.',{modal:true},'Update comparison baseline');
      if(approved!=='Update comparison baseline'){return;}
      const hashes:Record<string,string>=Object.fromEntries(assessment.selected.map(a=>[a.id,a.contentHash]));
      await this.store.updateBaselines(this.selectedDraftId,hashes);this.lastGitCheck=undefined;
      await this.refreshData();return;
    }
    if(message.type==='linkCommit') {
      if(!this.selectedDraftId||!vscode.workspace.isTrusted){return;}
      const git=await this.gitContext();
      if(!git.available||!git.head){throw new Error('No local HEAD commit found. Commit through Source Control first.');}
      const answer=await vscode.window.showWarningMessage('Associate this local Review Package with the current Git HEAD? This records a reference only; it does not verify that the commit contains all selected changes. No Git data will be modified.',{modal:true},'Link reference');
      if(answer==='Link reference'){await this.store.linkCommit(this.selectedDraftId,git.head);await this.refreshData();}
      return;
    }
    if(message.type==='copySummary') {
      if(!this.selectedDraftId){return;}
      const draft=this.store.list().find(d=>d.id===this.selectedDraftId);
      if(!draft){return;}
      const assessment=assessReview(draft,this.annotations());
      if(!assessment.selected.length){return;}
      const report=buildReviewMarkdown(draft,assessment,'summary');
      await vscode.env.clipboard.writeText(report);
      void vscode.window.showInformationMessage('Vibe-It: Review summary copied. Inspect it before pasting into a pull request or sharing.');
      return;
    }
    if(message.type==='export') {
      if(!this.selectedDraftId || (message.detail!=='summary'&&message.detail!=='prompts')){return;}
      const draft=this.store.list().find(d=>d.id===this.selectedDraftId);
      if(!draft){return;}
      const assessment=assessReview(draft,this.annotations());
      if(!assessment.selected.length){throw new Error('Select at least one contribution before exporting.');}
      const isDetailed=message.detail==='prompts';
      if(isDetailed){
        const allPrompts=assessment.selected.flatMap(a=>a.prompts).join('\n');
        const signals=detectPossibleSensitiveText(allPrompts);
        const privacyMessage='Detailed export includes recorded raw prompts. These may contain secrets, private data, or instructions unrelated to the final change. Inspect the generated document before committing or sharing.' + (signals.length?' Potential sensitive content: '+signals.join(', ')+'.':' Automated scanning cannot guarantee safety.');
        const confirm=await vscode.window.showWarningMessage(privacyMessage,{modal:true},'Prepare detailed export');
        if(confirm!=='Prepare detailed export'){return;}
      }
      const content=buildReviewMarkdown(draft,assessment,isDetailed?'prompts':'summary');
      const reportSignals=detectPossibleSensitiveText(content);
      if(reportSignals.length){
        const approved=await vscode.window.showWarningMessage(`The report may contain sensitive information (${reportSignals.join(', ')}). Check the content before sharing. Continue saving locally?`,{modal:true},'Save after review');
        if(approved!=='Save after review'){return;}
      }
      const suggested=vscode.Uri.file(path.join(require('node:os').homedir(),`vibeit-review-${draft.id.slice(0,8)}.md`));
      const uri=await vscode.window.showSaveDialog({title:'Save Review Package locally (no Git push)',defaultUri:suggested,filters:{'Markdown':['md']}});
      if(!uri){return;}
      // SaveDialog is an explicit write action. Warn when it would write inside a Git project.
      const git=await this.gitContext();
      if(git.available && git.root && (uri.fsPath===git.root || uri.fsPath.startsWith(git.root+path.sep))){
        const approved=await vscode.window.showWarningMessage('This file will be saved inside your Git repository and could be included in a future commit. Confirm that it contains no sensitive information.',{modal:true},'Save in repository');
        if(approved!=='Save in repository'){return;}
      }
      await vscode.workspace.fs.writeFile(uri,new TextEncoder().encode(content));
      const reveal=await vscode.window.showInformationMessage('Review Package saved locally. Nothing was pushed or uploaded.', 'Open document');
      if(reveal==='Open document'){await vscode.window.showTextDocument(uri,{preview:false});}
    }
  }

  private async checkedCapsule(options:{prompts:boolean;revisionCode:boolean}):Promise<ReviewCapsule> {
    if(!vscode.workspace.isTrusted){throw new Error('Trust this workspace before using Git.');}
    const draft=this.store.list().find(d=>d.id===this.selectedDraftId);
    if(!draft || !draft.annotationIds.length){throw new Error('Save a review package with selected contributions first.');}
    const actual=new Map(this.model.getAllAnnotations().map(a=>[a.id,a]));
    if(draft.annotationIds.some(id=>!actual.has(id))){throw new Error('Some saved contributions are missing. Repair your selection first.');}
    const assessment=assessReview(draft,this.annotations());
    if(assessment.changedSinceDraft.length||assessment.missing.length){throw new Error('The saved selection is out of date. Inspect changes and update the baseline before publishing.');}
    const gitContext=await this.gitContext();
    if(!gitContext.available||!gitContext.root||!gitContext.head){throw new Error('Open a local Git repository with at least one commit.');}
    const annotations=draft.annotationIds.map(id=>actual.get(id)!);
    const filePaths:Record<string,string>=Object.fromEntries(annotations.map(a=>[a.id,vscode.Uri.parse(a.uri).fsPath]));
    const checked=await checkAgainstCommit(gitContext.root,gitContext.head,annotations,filePaths);
    this.lastGitCheck=checked;
    if(checked.checks.some(check=>check.status!=='matched')){
      await this.refreshData();
      throw new Error('Some annotations do not match HEAD. See the Git checks in the Share tab.');
    }
    await this.refreshData();
    const capsule=assembleCapsule(draft,checked,annotations,options);
    serializeCapsule(capsule); // Enforce the size bound before opening or saving a preview.
    return capsule;
  }

  private async chooseGitRemote(root:string):Promise<string|undefined> {
    const choices=await listRemotes(root);
    if(!choices.length){throw new Error('No Git remote is configured. Add a remote in Git first.');}
    return vscode.window.showQuickPick(choices,{placeHolder:'Choose the Git remote (authentication uses your existing Git setup)'});
  }

  /** GitHub is optional. Only read local remote URLs here; never contact a remote. */
  private async knownGitHubRemotes(root:string):Promise<GitHubRepository[]> {
    const names=await listRemotes(root);
    const repos:GitHubRepository[]=[];
    for(const name of names){
      const {stdout}=await run('git',['-C',root,'remote','get-url',name],
        {encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:64*1024});
      const repo=parseGitHubRemote(stdout);
      if(repo && !repos.some(x=>x.owner.toLowerCase()===repo.owner.toLowerCase()&&x.repo.toLowerCase()===repo.repo.toLowerCase())){
        repos.push(repo);
      }
    }
    return repos;
  }

  /** Reconfirm local records before putting even their summaries on GitHub. */
  private async verifySavedCapsule(root:string,capsule:ReviewCapsule):Promise<void> {
    const actual=new Map(this.model.getAllAnnotations().map(a=>[a.id,a]));
    const selected=capsule.contributions.map(c=>actual.get(c.id));
    if(selected.some(a=>!a)){throw new Error('A saved capsule refers to annotations not available locally. Open the original project and review the package.');}
    const annotations=selected.filter((a):a is NonNullable<typeof a>=>!!a);
    const filePaths:Record<string,string>=Object.fromEntries(annotations.map(a=>[a.id,vscode.Uri.parse(a.uri).fsPath]));
    const checked=await checkAgainstCommit(root,capsule.commit,annotations,filePaths);
    if(checked.checks.some(c=>c.status!=='matched')){
      throw new Error('Some selected code has changed or cannot be matched to the current commit. Recheck and save a new capsule.');
    }
    const result=new Map(checked.checks.map(c=>[c.id,c]));
    for(const contribution of capsule.contributions){
      const item=actual.get(contribution.id)!;
      const checkedItem=result.get(contribution.id)!;
      const currentHash=createHash('sha256').update(item.fullText).digest('hex');
      if(checkedItem.path!==contribution.path || checkedItem.blob!==contribution.blob || currentHash!==contribution.contentHash ||
         JSON.stringify(checkedItem.ranges)!==JSON.stringify(contribution.ranges) ||
         (item.source.tool||'Unknown')!==contribution.agent ||
         (item.source.model||null)!==contribution.model ||
         (item.source.provenanceStatus||'unknown')!==contribution.provenance ||
         item.verificationStatus!==contribution.verificationStatus ||
         item.versions.length!==contribution.revisionCount ||
         item.versions.filter(v=>!!v.source.prompt).length!==contribution.promptCount){
        throw new Error('A saved capsule is no longer consistent with the current annotation records. Inspect the changes and save a new capsule.');
      }
    }
  }

  private async publishToGitHub(root:string,commit:string):Promise<void> {
    const capsules=await listLocalCapsules(root,commit);
    if(!capsules.length){throw new Error('Save a Review Capsule at HEAD before posting a PR summary.');}
    const selection=await vscode.window.showQuickPick(capsules.map(c=>({
      label:c.title,description:`${c.contributions.length} contribution(s) · ${c.createdAt}`,capsule:c
    })),{placeHolder:'Choose the saved capsule to summarize on GitHub'});
    if(!selection){return;}
    const capsule=selection.capsule;
    await this.verifySavedCapsule(root,capsule);
    const remotes=await this.knownGitHubRemotes(root);
    if(!remotes.length){throw new Error('Add a github.com Git remote to this local project before publishing to a GitHub PR.');}
    const prUrl=await vscode.window.showInputBox({title:'Publish Vibe-It summary to GitHub',
      prompt:'Paste the open GitHub pull request URL for the code at HEAD.',
      placeHolder:'https://github.com/owner/repository/pull/42',ignoreFocusOut:true});
    if(!prUrl){return;}
    // VS Code manages the session. Never store or log the access token.
    const authApproval=await vscode.window.showWarningMessage(
      'Vibe-It will request your existing VS Code GitHub sign-in with the repo scope to read this PR and publish a comment. Only the approved summary will be sent; no raw prompts or saved code versions are included. Continue?',
      {modal:true},'Continue to GitHub');
    if(authApproval!=='Continue to GitHub'){return;}
    const session=await vscode.authentication.getSession('github',['repo'],{createIfNone:true});
    if(!session){return;}
    const service=new GitHubPrService(session.accessToken);
    const plan=await service.prepare(prUrl,capsule,remotes);
    const preview=await vscode.workspace.openTextDocument({language:'markdown',content:plan.commentBody});
    await vscode.window.showTextDocument(preview,{preview:true,viewColumn:vscode.ViewColumn.Beside});
    const message=plan.action==='create'?'Create one Vibe-It comment':
      plan.action==='update'?'Update your existing Vibe-It comment':'Confirm that the existing Vibe-It comment is current';
    const answer=await vscode.window.showWarningMessage(
      `${message} on ${plan.url} as ${plan.currentUser}? Check the opened summary first. It contains package text, file paths and recorded evidence labels. GitHub may retain copies. The code and Git notes will not be pushed by this action.`,
      {modal:true},'Publish approved summary');
    if(answer!=='Publish approved summary'){return;}
    if(preview.getText()!==plan.commentBody){
      throw new Error('The summary preview was edited. Restart publication so you can approve the exact content being shared.');
    }
    await this.verifySavedCapsule(root,capsule);
    const result=await service.publish(plan,capsule,remotes);
    const choice=await vscode.window.showInformationMessage(
      result.action==='unchanged'?'Vibe-It: The GitHub PR comment is already up to date.':`Vibe-It: GitHub PR comment ${result.action}. Git notes must be pushed separately if you want teammates to fetch the detailed capsule.`,
      'Open GitHub comment');
    if(choice==='Open GitHub comment'){await vscode.env.openExternal(vscode.Uri.parse(result.url));}
  }

  /** All current workspace annotations, not the selected draft or filtered UI list. */
  private allPublishSnapshot(root:string):PublishAllSnapshot {
    const folders=vscode.workspace.workspaceFolders;
    if(!vscode.workspace.isTrusted||!folders||folders.length!==1||folders[0].uri.scheme!=='file'){
      throw new Error('Publish all requires one trusted local workspace folder.');
    }
    if(vscode.workspace.textDocuments.some(doc=>doc.isDirty&&doc.uri.scheme==='file'&&vscode.workspace.getWorkspaceFolder(doc.uri))){
      throw new Error('Save all modified workspace editors before publishing all.');
    }
    const annotations=this.model.getAllAnnotations();
    const filePaths:Record<string,string>=Object.create(null);
    for(const annotation of annotations){
      const uri=vscode.Uri.parse(annotation.uri);
      if(uri.scheme!=='file'||!vscode.workspace.getWorkspaceFolder(uri)){
        throw new Error('All annotations must be in the current local workspace. Use selective sharing for other records.');
      }
      const relative=path.relative(root,uri.fsPath);
      if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)){
        throw new Error('An annotation is outside the repository.');
      }
      filePaths[annotation.id]=uri.fsPath;
    }
    return {annotations,filePaths};
  }

  private async publishAll(root:string):Promise<void> {
    this.allPublishSnapshot(root);
    const remote=await this.chooseGitRemote(root);if(!remote){return;}
    const disclosure=await vscode.window.showQuickPick([
      {label:'Summary only (recommended)',description:'All annotations; no raw prompts or historical code',prompts:false,revisionCode:false},
      {label:'Include recorded prompts',description:'May contain private information',prompts:true,revisionCode:false},
      {label:'Include historical code',description:'May contain private source',prompts:false,revisionCode:true},
      {label:'Include prompts and historical code',description:'Review all contents before approving',prompts:true,revisionCode:true}
    ],{placeHolder:'Choose how much information to include for every annotation'});
    if(!disclosure){return;}
    const readSnapshot=()=>this.allPublishSnapshot(root);
    const plan=await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Vibe-It: Preparing publish-all preview'},()=>preparePublishAll(root,remote,readSnapshot(),{prompts:disclosure.prompts,revisionCode:disclosure.revisionCode}));
    const content=formatPublishAllPreview(plan);
    const doc=await vscode.workspace.openTextDocument({language:'plaintext',content});
    await vscode.window.showTextDocument(doc,{preview:true,viewColumn:vscode.ViewColumn.Beside});
    const signals=detectPossibleSensitiveText(content);
    const confirm=await vscode.window.showWarningMessage(
      `Commit ${plan.changedPaths.length} full file(s) if needed and push ${plan.capsule.contributions.length} annotation(s) to ${remote}/${plan.branchRef.slice('refs/heads/'.length)}? Review the exact code diff and capsule in the open preview. Full files can include human edits. Git notes can be read by repository members. ${signals.length?'Possible sensitive text: '+signals.join(', ')+'. ':''}No pull request is created.`,
      {modal:true},'Commit and push all');
    if(confirm!=='Commit and push all'){return;}
    if(doc.getText().replace(/\r\n/g,'\n')!==content.replace(/\r\n/g,'\n')){throw new Error('The preview was edited. Prepare it again before publishing.');}
    const result=await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'Vibe-It: Publishing approved annotations'},()=>executePublishAll(plan,readSnapshot));
    this.lastGitCheck=undefined;
    void vscode.window.showInformationMessage(`Vibe-It: Published all ${plan.capsule.contributions.length} annotations at ${result.commit.slice(0,12)}. ${result.codeCommitted?'Code commit and capsule pushed.':'Existing code commit reused; capsule pushed.'}`);
    await this.refreshData();
  }

  private async handleGitCapsule(message:Message):Promise<void> {
    if(!vscode.workspace.isTrusted){throw new Error('Git publishing is available only in trusted workspaces.');}
    const gitContext=await this.gitContext();
    if(!gitContext.available||!gitContext.root||!gitContext.head){throw new Error('Open a local Git repository and commit your code first.');}
    const root=gitContext.root;
    if(message.type==='publishAll'){await this.publishAll(root);return;}
    const options={prompts:message.prompts===true,revisionCode:message.revisionCode===true};
    if(['checkCapsule','previewCapsule','saveCapsule'].includes(String(message.type))){
      const capsule=await this.checkedCapsule(options);
      if(message.type==='checkCapsule'){
        void vscode.window.showInformationMessage(`Vibe-It: ${capsule.contributions.length} contribution(s) match the code at HEAD. This is not proof of AI authorship.`);
        return;
      }
      const serialized=JSON.stringify(capsule,null,2);
      const detected=detectPossibleSensitiveText(serialized);
      // All sharing content can contain private file names or user-written text;
      // always allow the developer to view the actual JSON before approving it.
      const doc=await vscode.workspace.openTextDocument({language:'json',content:serialized});
      await vscode.window.showTextDocument(doc,{preview:true,viewColumn:vscode.ViewColumn.Beside});
      if(message.type==='previewCapsule'){return;}
      const detailed=options.prompts||options.revisionCode;
      const warning=`Save this capsule in local Git notes? It includes file paths, source labels, and review text.${detailed?' You selected raw prompts or historical code.':''} ${detected.length?'Possible sensitive information: '+detected.join(', ')+'. ':''}Git notes can be pushed later and may be accessible to everyone with repository access. Review the open JSON carefully. No source files or branches will change.`;
      const approve=await vscode.window.showWarningMessage(warning,{modal:true},'Save capsule in Git');
      if(approve!=='Save capsule in Git'){return;}
      await saveCapsuleLocally(root,capsule);
      void vscode.window.showInformationMessage('Vibe-It: Capsule saved in local Git notes. Nothing has been uploaded.');
      await this.refreshData();return;
    }
    if(message.type==='pushCapsules'){
      const remote=await this.chooseGitRemote(root);if(!remote){return;}
      const approval=await vscode.window.showWarningMessage(`Push Vibe-It review capsules to '${remote}'? All saved capsules in the local notes ref may be shared, not just the current package. Remote readers may retain copies even if you later delete a note. The code branch is NOT pushed.`,{modal:true},'Push Git notes');
      if(approval!=='Push Git notes'){return;}
      const outcome=await pushCapsules(root,remote);
      void vscode.window.showInformationMessage(`Vibe-It: Git note push completed to ${remote}. ${outcome.slice(0,120)}`);return;
    }
    if(message.type==='fetchCapsules'){
      const remote=await this.chooseGitRemote(root);if(!remote){return;}
      await fetchCapsules(root,remote);
      void vscode.window.showInformationMessage(`Vibe-It: Fetched capsule notes from ${remote} into a separate local ref. Source files and local notes were not changed.`);
      return;
    }
    if(message.type==='mergeCapsules'){
      const remote=await this.chooseGitRemote(root);if(!remote){return;}
      const approval=await vscode.window.showWarningMessage(`Merge previously fetched capsules from '${remote}' into your local capsule notes? This changes only the local Git notes ref, not source files. Fetch first if needed.`,{modal:true},'Merge fetched capsules');
      if(approval!=='Merge fetched capsules'){return;}
      await mergeFetchedCapsules(root,remote);
      void vscode.window.showInformationMessage('Vibe-It: Fetched capsule notes merged into local notes. Review before pushing.');return;
    }
    if(message.type==='publishGitHubPR'){
      await this.publishToGitHub(root,gitContext.head);return;
    }
    if(message.type==='copyCapsulePR'){
      const capsules=await listLocalCapsules(root,gitContext.head);
      if(!capsules.length){throw new Error('No capsule is saved at HEAD. Save one locally before preparing the PR summary.');}
      const chosen=await vscode.window.showQuickPick(capsules.map(c=>({label:c.title,description:c.createdAt,capsule:c})),
        {placeHolder:'Choose the saved capsule to summarize for your pull request'});
      if(!chosen){return;}
      const capsule:ReviewCapsule=chosen.capsule;
      const result=['### Vibe-It Review Capsule','',
        `**Commit:** ${capsule.commit}`,
        `**Review package:** ${capsule.title}`,'',
        capsule.purpose?`**Purpose:** ${capsule.purpose}`:'',
        capsule.constraints?`**Review questions:** ${capsule.constraints}`:'',
        '', '**Included code:**',
        ...capsule.contributions.map(c=>`- ${c.path} — ${c.revisionCount} recorded revision(s); source: ${c.provenance}; agent: ${c.agent}`),
        '', `Capsule ID: ${capsule.id}. To inspect selected history, fetch Git notes from refs/notes/vibeit in Vibe-It and open the same commit.`,
        '', '_Recorded attribution is not proof of authorship or test coverage._']
        .filter(Boolean).join('\n');
      const doc=await vscode.workspace.openTextDocument({language:'markdown',content:result});
      await vscode.window.showTextDocument(doc,{preview:true,viewColumn:vscode.ViewColumn.Beside});
      const approval=await vscode.window.showInformationMessage('Copy this capsule summary to the clipboard for a pull request? It does not upload anything.',{modal:true},'Copy PR summary');
      if(approval==='Copy PR summary'){await vscode.env.clipboard.writeText(result);}
      return;
    }
    if(message.type==='openCapsules'){
      const choices=[{label:'Local Git notes',ref:'local'},...(await listRemotes(root)).map(label=>({label:`Fetched from ${label}`,ref:label}))];
      const pick=await vscode.window.showQuickPick(choices,{placeHolder:'Where should Vibe-It look for capsules linked to HEAD?'});
      if(!pick){return;}
      const results=pick.ref==='local'?await listLocalCapsules(root,gitContext.head):await listFetchedCapsules(root,pick.ref,gitContext.head);
      if(!results.length){void vscode.window.showInformationMessage('No shared capsules were found for the current HEAD. Fetch from a remote if needed.');return;}
      const selected=await vscode.window.showQuickPick(results.map(a=>({label:a.title,description:a.createdAt,detail:`${a.contributions.length} contribution(s)`,capsule:a})),{placeHolder:'Choose a capsule to inspect'});
      if(!selected){return;}
      const doc=await vscode.workspace.openTextDocument({language:'markdown',content:viewCapsuleHistory(selected.capsule)});
      await vscode.window.showTextDocument(doc,{preview:false});return;
    }
  }

  private async gitContext():Promise<GitContext> {
    if(!vscode.workspace.isTrusted){return {available:false,changedFiles:[],error:'Workspace is not trusted. Git inspection is disabled.'};}
    const folders=vscode.workspace.workspaceFolders;
    if(!folders?.length||folders[0].uri.scheme!=='file'){return {available:false,changedFiles:[],error:'Open a local folder to inspect Git.'};}
    return readGitContext(folders[0].uri.fsPath);
  }

  private refresh():void {void this.refreshData().catch(error => {void vscode.window.showWarningMessage(`Vibe-It: Unable to refresh Publish & Review: ${String(error)}`);});}
  private async refreshData():Promise<void> {
    if(!this.panel){return;}
    const requestId=++this.sending;
    const annotations=this.annotations();
    const drafts=this.store.list();
    const draft=drafts.find(d=>d.id===this.selectedDraftId);
    const git=await this.gitContext();
    if(!this.panel||requestId!==this.sending){return;}
    const selected=draft?assessReview(draft,annotations):undefined;
    void this.panel.webview.postMessage({type:'snapshot',drafts:drafts.map(d=>({id:d.id,title:d.title,updatedAt:d.updatedAt,selectedCount:d.annotationIds.length})),
      draft:draft||null,annotations:annotations.map(a=>({id:a.id,file:a.file,tool:a.tool,model:a.model,provenance:a.provenance,
        verificationStatus:a.verificationStatus,promptCount:a.promptCount,needsRelink:a.needsRelink,contentHash:a.contentHash})),
      findings:selected?.findings||[],changedSinceDraft:selected?.changedSinceDraft||[],missing:selected?.missing||[],gitCheck:this.lastGitCheck?.commit===git.head?this.lastGitCheck:null,
      currentTaskPasses:selected?.currentTaskPasses||0,unverified:selected?.unverified||0,git});
  }
}

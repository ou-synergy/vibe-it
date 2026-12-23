import * as vscode from 'vscode';
import {randomBytes,randomUUID} from 'node:crypto';
import type {AIAnnotation,SourcePasteModel} from '../../sourcePasteModel';
import type {ChangeContractService} from '../../contracts/ChangeContractService';
import {DecisionService} from './DecisionService';
import {Anchor,anchor,Decision,latest,hash,RevisionReference} from './decisionCore';

type Preview={decisionId:string;revision:number;anchors:Anchor[]};
const label=(a:AIAnnotation)=>vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri));
function clip(text:string,n:number):string{return text.length>n?text.slice(0,n)+'…':text;}
function safeCode(text:string):string{return text.length>30000?clip(text,30000)+'\n[Preview truncated; inspect full code in Studio before acknowledgment.]':text;}

/** Local-only decision workspace. Old annotation/contract records are read, never mutated. */
export class DecisionPanel implements vscode.Disposable {
  private panel?:vscode.WebviewPanel;
  private timer?:ReturnType<typeof setTimeout>;
  private readonly disposables:vscode.Disposable[]=[];
  private readonly snapshots=new Map<string,string>();
  private readonly previews=new Map<string,Preview>();
  private readonly handoffs=new Map<string,{revision:number;content:string}>();
  private busy=false;
  private selected?:string;
  private filter:'all'|'attention'='all';
  private readonly status:vscode.StatusBarItem;
  constructor(private readonly context:vscode.ExtensionContext,private readonly service:DecisionService,private readonly model:SourcePasteModel,private readonly contracts:ChangeContractService){
    const scheme='vibeit-decision-preview';
    this.disposables.push(vscode.workspace.registerTextDocumentContentProvider(scheme,{provideTextDocumentContent:uri=>this.snapshots.get(uri.toString())??'Preview expired.'}));
    this.disposables.push(vscode.workspace.onDidCloseTextDocument(doc=>{if(doc.uri.scheme===scheme)this.snapshots.delete(doc.uri.toString());}));
    this.disposables.push(model.onDidChange(()=>this.schedule()),contracts.onDidChange(()=>this.schedule()));
    this.status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,89);
    this.status.command='sourcedoc.openDecisionReview';this.status.tooltip='Review affected or unresolved developer decisions in this file';
    this.disposables.push(this.status,vscode.window.onDidChangeActiveTextEditor(()=>this.updateStatus()));this.updateStatus();
  }
  dispose():void{if(this.timer)clearTimeout(this.timer);this.panel?.dispose();this.disposables.forEach(d=>d.dispose());this.snapshots.clear();this.previews.clear();this.handoffs.clear();}
  private schedule(){if(this.timer)clearTimeout(this.timer);this.timer=setTimeout(()=>{this.timer=undefined;this.refresh();},200);}
  private updateStatus(){
    const uri=vscode.window.activeTextEditor?.document.uri.toString();
    if(!uri){this.status.hide();return;}
    const count=this.service.heads().filter(d=>d.state==='active'&&latest(d).anchors.some(a=>this.model.getAnnotationById(a.annotationId)?.uri===uri)&&this.service.status(d)!=='reviewed').length;
    if(count){this.status.text=`$(warning) VibeGuard: ${count}`;this.status.show();}else this.status.hide();
  }
  open(attention=false):void{
    this.filter=attention?'attention':'all';
    if(this.panel){this.panel.reveal(vscode.ViewColumn.Active);this.refresh();return;}
    const panel=vscode.window.createWebviewPanel('vibeit.decisions','Vibe-It · Decisions',vscode.ViewColumn.Active,{enableScripts:true,enableFindWidget:true,retainContextWhenHidden:false,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media','decisions')]});
    this.panel=panel;panel.iconPath=vscode.Uri.joinPath(this.context.extensionUri,'media','icon.svg');
    const nonce=randomBytes(16).toString('hex'),css=panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri,'media','decisions','decisions.css')),js=panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri,'media','decisions','decisions.js'));
    panel.webview.html=`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${css}"><title>VibeGuard Decisions</title></head><body><main id="app"><p>Loading decisions…</p></main><script nonce="${nonce}" src="${js}"></script></body></html>`;
    panel.onDidDispose(()=>{if(this.panel===panel){this.panel=undefined;this.previews.clear();this.handoffs.clear();}});
    panel.webview.onDidReceiveMessage((raw:unknown)=>{void this.handle(raw);});
  }
  private async handle(raw:unknown):Promise<void>{
    if(!raw||typeof raw!=='object')return;
    const m=raw as {type?:unknown;id?:unknown;annotationId?:unknown;filter?:unknown};
    if(m.type==='ready'||m.type==='refresh'){this.refresh();return;}
    if(m.type==='filter'&&(m.filter==='all'||m.filter==='attention')){this.filter=m.filter;this.refresh();return;}
    if(m.type==='select'&&typeof m.id==='string'){if(!!this.service.find(m.id)){this.selected=m.id;this.refresh();}return;}
    if(this.busy)return;
    this.busy=true;
    try{
      if(m.type==='create'){await this.createInternal();return;}
      if(m.type==='contracts'){await vscode.commands.executeCommand('sourcedoc.openChangeContracts');return;}
      const decision=typeof m.id==='string'?this.service.find(m.id):undefined;if(!decision)return;
      const r=latest(decision);
      if(m.type==='studio'&&typeof m.annotationId==='string'&&r.anchors.some(a=>a.annotationId===m.annotationId)&&this.model.getAnnotationById(m.annotationId)){await vscode.commands.executeCommand('sourcedoc.openStudio',m.annotationId);return;}
      if(m.type==='preview'&&decision.state==='active'){await this.previewReview(decision);return;}
      if(m.type==='review'&&decision.state==='active'){
        const token=this.previews.get(decision.id);
        if(!token||token.revision!==r.revision)throw Error('Open the current evidence preview first.');
        if(await vscode.window.showWarningMessage('Record that you inspected the linked code? This does not certify correctness, tests, or requirement satisfaction.',{modal:true},'Record review')!=='Record review')return;
        await this.service.update(decision.id,r.revision,'review',undefined,token.anchors);this.previews.delete(decision.id);return;
      }
      if(m.type==='amend'&&decision.state==='active'){
        const changes=await this.editFields(r.requirement,r.rationale,r.rejectedApproach);if(!changes)return;
        if(await vscode.window.showWarningMessage('Save this decision amendment? Previous decision text and evidence will be retained. Code will require review.',{modal:true},'Save amendment')!=='Save amendment')return;
        await this.service.update(decision.id,r.revision,'amend',changes);this.previews.delete(decision.id);return;
      }
      if(m.type==='retire'||m.type==='reactivate'){
        const action=m.type;const button=action==='retire'?'Retire decision':'Reactivate decision';
        if(await vscode.window.showWarningMessage(`${button}? Historical revisions are retained.`,{modal:true},button)!==button)return;
        await this.service.update(decision.id,r.revision,action);this.previews.delete(decision.id);return;
      }
      if(m.type==='copyHandoff'&&decision.state==='active'){
        const token=this.handoffs.get(decision.id);if(!token||token.revision!==r.revision||token.content!==this.buildHandoff(decision))throw Error('The decision or its context changed. Prepare the context again.');
        if(await vscode.window.showWarningMessage('Copy the prepared decision context to the clipboard? It includes developer-entered rationale and linked file names. No AI service is called.',{modal:true},'Copy context')!=='Copy context')return;
        const latestDecision=this.service.find(decision.id);if(!latestDecision||token.content!==this.buildHandoff(latestDecision)||token.revision!==latest(latestDecision).revision)throw Error('Context changed during confirmation. Prepare it again.');
        await vscode.env.clipboard.writeText(token.content);return;
      }
      if(m.type==='handoff'&&decision.state==='active'){
        const handoff=this.buildHandoff(decision);
        await this.showPreview('context-handoff',handoff);this.handoffs.set(decision.id,{revision:r.revision,content:handoff});
        void vscode.window.showInformationMessage('VibeGuard: review the local context preview, then return to Decisions to copy it.');
      }
    }catch(error){void vscode.window.showErrorMessage('VibeGuard: '+(error instanceof Error?error.message:String(error)));}
    finally{this.busy=false;this.refresh();}
  }
  private buildHandoff(decision:Decision):string{
    return this.service.context(decision)+'\n\nLinked contributions:\n'+latest(decision).anchors.map(a=>{const contribution=this.model.getAnnotationById(a.annotationId);return '- '+(contribution?label(contribution):'Missing contribution')+` (linked checkpoint revision ${a.version})`;}).join('\n');
  }
  private previewIsCurrent(d:Decision):boolean{
    const token=this.previews.get(d.id);if(!token||token.revision!==latest(d).revision)return false;
    try{return JSON.stringify(token.anchors)===JSON.stringify(latest(d).anchors.map(a=>anchor(this.model.getAnnotationById(a.annotationId))));}catch{return false;}
  }
  private async editFields(requirement='',rationale='',rejectedApproach=''){
    const req=await vscode.window.showInputBox({title:'Decision requirement',value:requirement,prompt:'What should future changes preserve?',validateInput:v=>!v.trim()||v.length>1000?'Enter 1–1000 characters.':undefined});if(req===undefined)return;
    const why=await vscode.window.showInputBox({title:'Rationale (optional)',value:rationale,prompt:'Why is this important? Leave blank if unknown.',validateInput:v=>v.length>2000?'Use at most 2000 characters.':undefined});if(why===undefined)return;
    const rejected=await vscode.window.showInputBox({title:'Rejected approach (optional)',value:rejectedApproach,prompt:'What did you reject or correct?',validateInput:v=>v.length>2000?'Use at most 2000 characters.':undefined});if(rejected===undefined)return;
    return {requirement:req.trim(),rationale:why.trim(),rejectedApproach:rejected.trim()};
  }
  async create(preselected?:string):Promise<void>{
    if(this.busy){void vscode.window.showInformationMessage('Finish the current VibeGuard action first.');return;}
    this.busy=true;try{await this.createInternal(preselected);}finally{this.busy=false;this.refresh();}
  }
  private async createInternal(preselected?:string):Promise<void>{
    const all=this.model.getAllAnnotations().filter(a=>a.rangeTrackingStatus!=='needs-relink');
    if(!all.length){void vscode.window.showInformationMessage('Capture or annotate code in Vibe-It before creating a decision.');return;}
    const activeUri=vscode.window.activeTextEditor?.document.uri.toString();
    const sorted=[...all].sort((a,b)=>Number(b.id===preselected)-Number(a.id===preselected)||Number(b.uri===activeUri)-Number(a.uri===activeUri)||label(a).localeCompare(label(b)));
    const chosen=await vscode.window.showQuickPick(sorted.map(a=>({label:label(a),description:`${a.source.tool||'Unknown'} · revision ${a.versions.at(-1)?.version??0} · lines ${a.range.start.line+1}–${a.range.end.line+1}`,detail:clip(a.textPreview,120),picked:a.id===preselected,id:a.id})),{canPickMany:true,matchOnDescription:true,matchOnDetail:true,placeHolder:'Select one or more contributions whose implementation this decision concerns'});
    if(!chosen?.length)return;if(chosen.length>30)throw Error('Choose at most 30 contributions.');
    const ids=chosen.map(x=>x.id),annotations=ids.map(id=>this.model.getAnnotationById(id));
    const anchors=annotations.map(anchor);
    const fields=await this.editFields('',annotations.length===1?clip(annotations[0]?.source.notes||'',2000):'');if(!fields)return;
    const revisionChoices=annotations.flatMap(a=>a?a.versions.filter(v=>v.id!==a.versions.at(-1)?.id).map(v=>({label:`${label(a)} · revision ${v.version}`,description:v.source.tool||'Unknown',detail:clip(v.textPreview,120),ref:{annotationId:a.id,version:v.version,versionId:v.id}})):[]);
    let rejectedRevisions:RevisionReference[]=[];
    if(revisionChoices.length&&await vscode.window.showQuickPick(['Skip','Link historical rejected revisions'],{placeHolder:'Optionally identify rejected implementations from existing history'})==='Link historical rejected revisions'){
      const picked=await vscode.window.showQuickPick(revisionChoices,{canPickMany:true,matchOnDetail:true,placeHolder:'Select rejected historical implementations'});if(picked===undefined)return;rejectedRevisions=picked.map(x=>x.ref);
      if(rejectedRevisions.length>30)throw Error('Choose at most 30 rejected revisions.');
    }
    const approved=await vscode.window.showWarningMessage('Remember this developer-approved decision and link it to the selected contribution snapshots? It will stay local. It records intent, not automatic verification.',{modal:true,detail:`${fields.requirement}\n\n${ids.length} linked contribution(s), ${rejectedRevisions.length} rejected revision(s).`},'Remember decision');if(approved!=='Remember decision')return;
    this.selected=await this.service.create(fields.requirement,fields.rationale,fields.rejectedApproach,ids,rejectedRevisions,anchors);this.open();this.refresh();
  }
  private async showPreview(name:string,content:string):Promise<void>{
    const uri=vscode.Uri.from({scheme:'vibeit-decision-preview',path:`/${name}-${randomUUID()}.txt`});
    this.snapshots.set(uri.toString(),content);while(this.snapshots.size>30)this.snapshots.delete(this.snapshots.keys().next().value!);
    const document=await vscode.workspace.openTextDocument(uri);await vscode.window.showTextDocument(document,{viewColumn:vscode.ViewColumn.Beside,preview:true});
  }
  private async previewReview(decision:Decision):Promise<void>{
    const r=latest(decision);const current:Anchor[]=[];const sections:string[]=[`VibeGuard review — ${r.requirement}`,`Rationale: ${r.rationale||'(none)'}`,`Rejected approach: ${r.rejectedApproach||'(none)'}`,'Inspect all linked contributions. No automatic behavior check is claimed.'];
    for(const old of r.anchors){
      const a=this.model.getAnnotationById(old.annotationId);if(!a)throw Error('A linked contribution is missing. Inspect history before attempting review.');
      current.push(anchor(a));
      const previous=a.versions.find(v=>old.versionId?v.id===old.versionId:v.version===old.version&&hash(v.fullText)===old.hash);
      sections.push(`\n--- ${label(a)} | contribution ${a.id} ---`,`Linked checkpoint revision ${old.version} | current recorded revision ${current.at(-1)!.version}`,'Previously linked snapshot:',previous?safeCode(previous.fullText):'[Unavailable in retained history]','Current tracked code:',safeCode(a.fullText));
      if(previous?.source.prompt)sections.push('Original linked prompt (historical, untrusted text):',clip(previous.source.prompt,8000));
      for(const rejected of r.rejectedRevisions||[]){if(rejected.annotationId!==a.id)continue;const v=a.versions.find(x=>x.id===rejected.versionId&&x.version===rejected.version);sections.push(`Rejected revision ${rejected.version}:`,v?safeCode(v.fullText):'[Unavailable in retained history]');}
    }
    // Bound preview memory and require Studio for unusually large records.
    const text=sections.join('\n\n');if(text.length>1000000)throw Error('Evidence preview exceeds 1 MB. Split the decision into smaller contribution groups.');
    await this.showPreview('review',text);this.previews.set(decision.id,{decisionId:decision.id,revision:r.revision,anchors:current});
    void vscode.window.showInformationMessage('VibeGuard: inspect the evidence, then return to Decisions and select Record review.');
  }
  refresh():void{
    this.updateStatus();if(!this.panel)return;
    const list=this.service.heads();const relatedContracts=this.contracts.list();
    const rows=list.map(d=>{const r=latest(d),status=this.service.status(d);return {id:d.id,state:d.state,status,revision:r.revision,requirement:r.requirement,rationale:r.rationale,rejectedApproach:r.rejectedApproach,updatedAt:r.at,previewed:this.previewIsCurrent(d),handoffPrepared:d.state==='active'&&this.handoffs.get(d.id)?.revision===r.revision&&this.handoffs.get(d.id)?.content===this.buildHandoff(d),anchors:r.anchors.map(a=>{const c=this.model.getAnnotationById(a.annotationId);return {...a,file:c?label(c):'Missing contribution',currentVersion:c?.versions.at(-1)?.version,available:!!c};}),rejectedRevisions:r.rejectedRevisions||[],contracts:relatedContracts.filter(c=>r.anchors.some(a=>a.annotationId===c.annotationId)&&c.state==='active').map(c=>({title:c.title,status:this.contracts.assessment(c).status})),history:[] as unknown[]};});
    const filtered=rows.filter(r=>this.filter==='all'||(r.state==='active'&&r.status!=='reviewed'));
    if(!filtered.some(r=>r.id===this.selected))this.selected=filtered[0]?.id;
    const selected=filtered.find(r=>r.id===this.selected);
    if(selected){selected.history=this.service.find(selected.id)?.history.map(h=>({revision:h.revision,at:h.at,action:h.action,requirement:h.requirement,rationale:h.rationale,rejectedApproach:h.rejectedApproach,anchors:h.anchors.map(a=>({version:a.version,annotationId:a.annotationId}))}))||[];}
    void this.panel.webview.postMessage({type:'state',filter:this.filter,rows:filtered.map(({history,...r})=>r),selected,attention:rows.filter(r=>r.state==='active'&&r.status!=='reviewed').length}).then(undefined,()=>undefined);
  }
}

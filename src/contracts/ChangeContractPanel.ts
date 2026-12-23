import * as vscode from 'vscode';
import {randomBytes,createHash} from 'node:crypto';
import {ChangeContractService} from './ChangeContractService';
import type {ContractRuleKind} from './contractCore';
import type {SourcePasteModel} from '../sourcePasteModel';

type Message={type:string;id?:string;ruleId?:string;state?:string;kind?:string;annotationId?:string};
export class ChangeContractPanel implements vscode.Disposable {
  private panel?:vscode.WebviewPanel;
  private disposables:vscode.Disposable[]=[];
  constructor(private readonly context:vscode.ExtensionContext,private readonly service:ChangeContractService,private readonly model:SourcePasteModel){
    this.disposables.push(service.onDidChange(()=>this.refresh()));
  }
  dispose():void {this.disposables.forEach(x=>x.dispose());this.panel?.dispose();}
  open():void {
    if(this.panel){this.panel.reveal();this.refresh();return;}
    const p=vscode.window.createWebviewPanel('vibeit.contracts','Vibe-It · Change Contracts',vscode.ViewColumn.Active,{enableScripts:true,enableFindWidget:true,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media','contracts')]});
    this.panel=p;p.iconPath=vscode.Uri.joinPath(this.context.extensionUri,'media','icon.svg');
    const nonce=randomBytes(16).toString('hex');
    const css=p.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri,'media','contracts','contracts.css'));
    const js=p.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri,'media','contracts','contracts.js'));
    p.webview.html=`<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${p.webview.cspSource}; script-src 'nonce-${nonce}'"><title>Vibe-It Change Contracts</title><link rel="stylesheet" href="${css}"></head><body><main id="app">Loading Change Contracts…</main><script nonce="${nonce}" src="${js}"></script></body></html>`;
    p.onDidDispose(()=>{if(this.panel===p){this.panel=undefined;}});
    p.webview.onDidReceiveMessage(async (raw:Message)=>{try{await this.handle(raw);}catch(e){void vscode.window.showErrorMessage(`Vibe-It Change Contracts: ${e instanceof Error?e.message:String(e)}`);}});
    this.refresh();
  }
  private refresh():void {
    if(!this.panel){return;}
    const contracts=this.service.list().map(c=>{const a=this.service.annotation(c);return {...c,
      file:a?vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)):'Missing annotation',
      status:this.service.assessment(c)};});
    void this.panel.webview.postMessage({type:'data',contracts,annotations:this.model.getAllAnnotations().map(a=>({
      id:a.id,file:vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)),tool:a.source.tool||'Unknown',
      preview:a.textPreview.slice(0,100)}))});
  }
  private async handle(m:Message):Promise<void> {
    if(!m || typeof m.type!=='string'){return;}
    if(m.type==='ready'||m.type==='refresh'){this.refresh();return;}
    if(m.type==='create') {
      const list=this.model.getAllAnnotations();
      if(!list.length){throw Error('Capture or annotate a code contribution before creating a contract.');}
      const item=await vscode.window.showQuickPick(list.map(a=>({label:vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)),description:(a.source.tool||'Unknown')+' · '+a.id.slice(0,8),detail:a.textPreview.slice(0,120),id:a.id})),{placeHolder:'Choose the contribution whose intent you want to preserve'});
      if(!item){return;}
      const title=await vscode.window.showInputBox({prompt:'Name the developer-approved requirement group',placeHolder:'Preserve retry limits and protect tokens',validateInput:v=>!v.trim()?'Enter a title':v.length>200?'Maximum 200 characters':undefined});
      if(!title){return;}
      await this.service.create(item.id,title);this.refresh();return;
    }
    if(!m.id||!this.service.list().some(c=>c.id===m.id)){return;}
    if(m.type==='addRule') {
      const kind=await vscode.window.showQuickPick<vscode.QuickPickItem & {ruleKind:ContractRuleKind}>([{label:'Required literal text',description:'Warn if this exact text disappears',ruleKind:'must-contain'},{label:'Forbidden literal text',description:'Warn if this exact text appears',ruleKind:'must-not-contain'},{label:'Developer intent / manual review',description:'Preserve natural-language requirements for review and handoff',ruleKind:'manual-review'}],{placeHolder:'Choose a deterministic rule type'});
      if(!kind){return;}
      const text=await vscode.window.showInputBox({prompt:kind.ruleKind==='manual-review'?'Describe the requirement in plain language. This will be preserved for human review, not automatically verified.':'Enter a literal code phrase to check within the tracked contribution. This is not semantic or behavioral verification.',validateInput:v=>!v.trim()?'Enter an exact phrase':v.length>500?'Maximum 500 characters':undefined});
      if(!text){return;}
      const approved=await vscode.window.showWarningMessage(`Activate this check? Vibe-It will ${kind.ruleKind==='manual-review'?'preserve this requirement for review and handoff':kind.ruleKind==='must-contain'?'warn if the phrase is missing':'warn if the phrase is present'}. It will not verify runtime behavior.`,{modal:true},'Approve rule');
      if(approved==='Approve rule'){await this.service.addRule(m.id,kind.ruleKind,text);}return;
    }
    if(m.type==='deleteRule'&&typeof m.ruleId==='string') {
      const yes=await vscode.window.showWarningMessage('Remove this contract rule? Original annotations and previous code revisions are unaffected.',{modal:true},'Remove rule');
      if(yes==='Remove rule'){await this.service.deleteRule(m.id,m.ruleId);}return;
    }
    if(m.type==='setState'&&(m.state==='active'||m.state==='retired')) {
      const yes=await vscode.window.showWarningMessage(`${m.state==='retired'?'Retire':'Reactivate'} this Change Contract?`,{modal:true},m.state==='retired'?'Retire':'Reactivate');
      if(yes){await this.service.setState(m.id,m.state);}return;
    }
    if(m.type==='acknowledge') {
      const c=this.service.list().find(c=>c.id===m.id);
      if(!c){return;}
      const a=this.service.annotation(c);
      if(!a){throw Error('The linked annotation is not available.');}
      const expectedHash=createHash('sha256').update(a.fullText.replace(/\r\n?/g,'\n')).digest('hex');
      await vscode.commands.executeCommand('sourcedoc.openStudio',a.id);
      const yes=await vscode.window.showWarningMessage('After inspecting the linked contribution and its requirements, record that you reviewed this code revision? This is not a test result, approval of behavior, or proof of AI authorship.',{modal:true},'I reviewed this revision');
      if(yes==='I reviewed this revision')await this.service.acknowledgeCurrentRevision(m.id,expectedHash);
      return;
    }
    if(m.type==='handoff') {
      const content=await this.service.makeHandoff(m.id);
      const doc=await vscode.workspace.openTextDocument({language:'markdown',content});
      await vscode.window.showTextDocument(doc,{preview:true,viewColumn:vscode.ViewColumn.Beside});
      const answer=await vscode.window.showWarningMessage('Copy these developer-approved constraints to the clipboard? Review the preview first. This will not send them to any AI service.',{modal:true},'Copy handoff');
      if(answer==='Copy handoff'){await vscode.env.clipboard.writeText(content);void vscode.window.showInformationMessage('Vibe-It: Contract handoff copied. Paste it only where you choose.');}
      return;
    }
    if(m.type==='openStudio'){
      const contract=this.service.list().find(c=>c.id===m.id);
      if(contract){await vscode.commands.executeCommand('sourcedoc.openStudio',contract.annotationId);}return;
    }
  }
}

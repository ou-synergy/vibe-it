import * as vscode from 'vscode';
import type {SourcePasteModel} from '../sourcePasteModel';
import {ChangeContractService} from './ChangeContractService';
import {ChangeContractPanel} from './ChangeContractPanel';
export function registerContracts(context:vscode.ExtensionContext,model:SourcePasteModel):ChangeContractService {
  const service=new ChangeContractService(context,model);context.subscriptions.push(service);
  const panel=new ChangeContractPanel(context,service,model);context.subscriptions.push(panel);
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openChangeContracts',()=>panel.open()));
  const status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,90);
  status.command='sourcedoc.openChangeContracts';status.tooltip='Review developer-approved Change Contracts for the current file';context.subscriptions.push(status);
  const update=()=>{
    const file=vscode.window.activeTextEditor?.document.uri.toString();
    const active=service.list().filter(c=>c.state==='active'&&service.annotation(c)?.uri===file);
    if(!active.length){status.hide();return;}
    const issues=active.filter(c=>['possible-conflict','review-required'].includes(service.assessment(c).status)).length;
    status.text=issues?`$(warning) Vibe-It: ${issues} contract review`:`$(shield) Vibe-It: ${active.length} contract(s)`;
    status.tooltip=issues?'Potential conflicts with approved literal requirements. Click to review.':'Developer-approved literal requirements are recorded; passing them does not prove correctness.';status.show();
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(update),service.onDidChange(update));update();return service;
}

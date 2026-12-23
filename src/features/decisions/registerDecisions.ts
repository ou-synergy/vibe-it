import * as vscode from 'vscode';
import type {SourcePasteModel} from '../../sourcePasteModel';
import type {ChangeContractService} from '../../contracts/ChangeContractService';
import {DecisionPanel} from './DecisionPanel';
import {DecisionRepository} from './DecisionRepository';
import {DecisionService} from './DecisionService';
export function registerDecisionCommands(context:vscode.ExtensionContext,model:SourcePasteModel,contracts:ChangeContractService,onChange:()=>void=()=>{}):()=>DecisionService|undefined{
  let panel:DecisionPanel|undefined;
  let service:DecisionService|undefined;
  const get=()=>{
    if(!panel){const repo=new DecisionRepository(context.workspaceState);service=new DecisionService(repo,id=>model.getAnnotationById(id),onChange);panel=new DecisionPanel(context,service,model,contracts);context.subscriptions.push(panel);}
    return panel;
  };
  const report=(error:unknown)=>{void vscode.window.showErrorMessage('VibeGuard: '+(error instanceof Error?error.message:String(error)));};
  // Do not prevent extension activation when decision storage is invalid.
  try{get();}catch(error){report(error);}
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openDecisions',()=>{try{get().open();}catch(error){report(error);}}));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openDecisionReview',()=>{try{get().open(true);}catch(error){report(error);}}));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.rememberDecision',async(id?:unknown)=>{try{await get().create(typeof id==='string'?id:undefined);}catch(error){report(error);}}));
  return ()=>service;
}

import * as vscode from 'vscode';
import {randomUUID} from 'node:crypto';
import type {SourcePasteModel} from '../../sourcePasteModel';
import type {DecisionService} from '../decisions/DecisionService';
import {ContextReceiptStore} from './ContextReceiptStore';
import {selectContext,renderContext,contextDigest} from './contextCore';
export function registerContext(context:vscode.ExtensionContext,model:SourcePasteModel,getDecisions:()=>DecisionService|undefined,onChange:()=>void):ContextReceiptStore {
 const store=new ContextReceiptStore(context.workspaceState);let busy=false;
 const report=(e:unknown)=>void vscode.window.showErrorMessage('VibeContext: '+(e instanceof Error?e.message:String(e)));
 context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.prepareContext',async()=>{
  if(busy)return;busy=true;try{
   const service=getDecisions();if(!service)throw Error('Decision storage is unavailable.');
   const items=model.getAllAnnotations().map(a=>({label:vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)),description:`Lines ${a.range.start.line+1}–${a.range.end.line+1}`,id:a.id}));
   const chosen=await vscode.window.showQuickPick(items,{canPickMany:true,placeHolder:'Select contributions relevant to your next task'});if(!chosen?.length)return;
   if(chosen.length>100)throw Error('Choose at most 100 contributions.');const scope=chosen.map(x=>x.id);
   const select=()=>selectContext(service.heads(),id=>model.getAnnotationById(id),scope);const selection=select();
   if(!selection.included.length){void vscode.window.showInformationMessage(`No reviewed decisions in this scope. ${selection.excluded.length} excluded; inspect Decisions first.`);return;}
   const text=renderContext(selection);const signature=JSON.stringify(selection);
   const doc=await vscode.workspace.openTextDocument({language:'markdown',content:text});await vscode.window.showTextDocument(doc,{preview:true});
   const base={id:randomUUID(),at:new Date().toISOString(),scope,included:selection.included.map(({id,revision})=>({id,revision})),excluded:selection.excluded,digest:contextDigest(text)};
   await store.append({...base,state:'prepared'});onChange();
   if(await vscode.window.showWarningMessage(`Copy ${selection.included.length} reviewed decisions? ${selection.excluded.length} excluded. Clipboard only; no AI delivery is established.`,{modal:true},'Copy context')!=='Copy context')return;
   if(JSON.stringify(select())!==signature)throw Error('Context changed after preview; prepare it again.');
   await vscode.env.clipboard.writeText(text);
   await store.append({...base,id:randomUUID(),preparedId:base.id,at:new Date().toISOString(),state:'copied'});onChange();
  }catch(e){report(e);}finally{busy=false;}
 }));
 context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openContextReceipts',async()=>{try{
  const records=store.list().reverse();const chosen=await vscode.window.showQuickPick(records.map(r=>({label:`${r.state} · ${r.included.length} decisions`,description:r.at,receipt:r})),{placeHolder:'Local context receipts — model delivery unverified'});if(!chosen)return;
  const doc=await vscode.workspace.openTextDocument({language:'json',content:JSON.stringify(chosen.receipt,null,2)});await vscode.window.showTextDocument(doc,{preview:true});
 }catch(e){report(e);}}));return store;
}

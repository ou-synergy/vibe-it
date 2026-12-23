/** VS Code registration and consent dialogs for opt-in agent capture.
 * Kept separate from the 3k-line legacy extension activation module so future
 * provider adapters can be added without editing unrelated annotation logic.
 */
import * as vscode from 'vscode';
import {AgentCaptureService,AgentProvider} from './AgentCaptureService';
import {providerChoices} from '../providers/registry';

export function registerAgentCaptureCommands(context:vscode.ExtensionContext, agentCapture:AgentCaptureService, diagnostic:vscode.OutputChannel):void {
  const providers=providerChoices();
  async function choose():Promise<AgentProvider|undefined>{
    const picked=await vscode.window.showQuickPick(providers,{placeHolder:'Select an agent to configure for this workspace'});
    return picked?.value;
  }
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.setupAgentCapture',async()=>{
    if(!agentCapture.enabled){void vscode.window.showWarningMessage('Vibe-It agent capture requires a trusted single-folder local workspace.');return;}
    const selected=await vscode.window.showQuickPick(providers,{canPickMany:true,placeHolder:'Select the coding agents you use (choose Cursor for its built-in models)'});
    if(!selected?.length)return;
    const approved=await vscode.window.showWarningMessage(
      `Enable local capture for ${selected.map(p=>p.label).join(', ')}? This writes provider configuration into your project and records prompts and file-tool arguments privately in VS Code extension storage. Some content may be sensitive. Hooks do not approve tools or upload data. Do not commit the local hook configuration without reviewing its absolute paths.`,
      {modal:true},'Enable local capture');
    if(approved!=='Enable local capture'){return;}
    const successes:string[]=[], failures:string[]=[];
    for(const {value:provider} of selected){
      try{await agentCapture.install(provider);successes.push(provider);}
      catch(error){failures.push(provider+': '+String(error));}
    }
    if(successes.length)void vscode.window.showInformationMessage('Vibe-It configured '+successes.join(', ')+'. Restart the agents; Codex also needs /hooks trust. Make a test edit and check capture status.');
    if(failures.length)void vscode.window.showErrorMessage('Vibe-It setup incomplete: '+failures.join('; '));
  }));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.removeAgentCapture',async()=>{
    const provider=await choose();if(!provider){return;}
    if(await vscode.window.showWarningMessage('Remove Vibe-It local capture for '+provider+'? Private history is kept until you delete it manually.',{modal:true},'Remove capture')!=='Remove capture'){return;}
    try{await agentCapture.remove(provider);void vscode.window.showInformationMessage('Vibe-It local '+provider+' hooks removed. Restart the agent to unload them.');}
    catch(error){void vscode.window.showErrorMessage('Vibe-It removal failed: '+String(error));}
  }));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.agentCaptureStatus',async()=>{
    diagnostic.appendLine(await agentCapture.diagnostics());diagnostic.show(true);
  }));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.showCaptureDiagnostics',()=>diagnostic.show(true)));
  const status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left,15);
  status.text='$(plug) Vibe-It Capture';status.tooltip='Connect or refresh AI agent integrations. Configuration is not proof of capture.';status.command='sourcedoc.setupAgentCapture';status.show();context.subscriptions.push(status);
}

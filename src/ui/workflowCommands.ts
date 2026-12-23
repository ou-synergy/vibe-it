import * as vscode from 'vscode';
import type {SourcePasteModel} from '../sourcePasteModel';
import {openCapsuleExplorer} from '../git/capsuleExplorer';
/** Native Quick Pick navigation; fixed command allowlist, no dynamic execution from notes. */
export function registerWorkflowCommands(context:vscode.ExtensionContext,model:SourcePasteModel):void{
  const handle=(error:unknown)=>{void vscode.window.showErrorMessage('Vibe-It: '+(error instanceof Error?error.message:String(error)));};
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openCapsuleExplorer',async()=>{try{await openCapsuleExplorer();}catch(error){handle(error);}}));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openWorkflow',async()=>{
    const items=[
      {label:'$(layers) Prepare task context',description:'Select reviewed decisions for a manual handoff',command:'sourcedoc.prepareContext'},
      {label:'$(history) Context receipts',description:'Inspect prepared and copied context evidence',command:'sourcedoc.openContextReceipts'},
      {label:'$(history) File contribution history',description:'Matched AI operations and surviving attribution',command:'sourcedoc.openContributionHistory'},
      {label:'$(symbol-file) Contribution Studio',description:'Prompts, evolution, rationale and code comparison',command:'sourcedoc.openStudio'},
      {label:'$(shield) Decisions needing attention',description:'Previously approved decisions affected by code changes',command:'sourcedoc.openDecisionReview'},
      {label:'$(checklist) Contribution review queue',description:`${model.getReviewQueue().length} contribution(s) to inspect`,command:'sourcedoc.openContributionReview'},
      {label:'$(bookmark) Change Contracts',description:'Manage approved literal and manual-review requirements',command:'sourcedoc.openChangeContracts'},
      {label:'$(history) Local history',description:'Inspect or compare existing restore points',command:'sourcedoc.openLocalHistory'},
      {label:'$(git-commit) Publish & Review',description:'Prepare and selectively share contribution history',command:'sourcedoc.openPublishReview'},
      {label:'$(git-branch) Browse historical capsules',description:'Inspect local or fetched Git notes across commits',command:'sourcedoc.openCapsuleExplorer'},
      {label:'$(plug) Connect an AI agent',description:'Opt-in local hook configuration',command:'sourcedoc.setupAgentCapture'},
      {label:'$(pulse) Capture status',description:'Inspect captured events, model IDs and unsupported operations',command:'sourcedoc.agentCaptureStatus'},
    ];
    const item=await vscode.window.showQuickPick(items,{matchOnDescription:true,placeHolder:'What would you like to do in Vibe-It?'});if(!item)return;
    try{await vscode.commands.executeCommand(item.command);}catch(error){handle(error);}
  }));
  context.subscriptions.push(vscode.commands.registerCommand('sourcedoc.openContributionReview',async()=>{
    const pending=model.getReviewQueue();
    if(!pending.length){void vscode.window.showInformationMessage('Vibe-It: No contribution review items.');return;}
    const pick=await vscode.window.showQuickPick(pending.map(a=>({label:vscode.workspace.asRelativePath(vscode.Uri.parse(a.uri)),description:a.verificationStatus,detail:model.getReviewReasons(a).join(' · '),id:a.id})),{matchOnDescription:true,matchOnDetail:true,placeHolder:'Choose a contribution requiring review'});
    if(pick&&model.getAnnotationById(pick.id))await vscode.commands.executeCommand('sourcedoc.openStudio',pick.id);
  }));
}

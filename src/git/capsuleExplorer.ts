import * as vscode from 'vscode';
import {readGitContext} from '../publish/GitReadOnly';
import {inspectCapsulesAtCommit,listCapsuleCommits,listRemotes} from './GitCapsuleService';
import {viewCapsuleHistory} from './capsuleViewer';
/** A read-only explorer across note targets, including previously fetched notes. */
export async function openCapsuleExplorer():Promise<void>{
  if(!vscode.workspace.isTrusted)throw Error('Open a trusted workspace to inspect Git capsules.');
  const folders=(vscode.workspace.workspaceFolders||[]).filter(f=>f.uri.scheme==='file');
  if(!folders.length)throw Error('Open a local Git workspace first.');
  const folder=folders.length===1?folders[0]:(await vscode.window.showQuickPick(folders.map(f=>({label:f.name,description:f.uri.fsPath,folder:f})),{placeHolder:'Choose a workspace folder'}))?.folder;
  if(!folder)return;
  const ctx=await readGitContext(folder.uri.fsPath);if(!ctx.available||!ctx.root)throw Error(ctx.error||'No local Git repository.');
  const root=ctx.root;
  const sources:Array<{label:string;description:string;remote?:string}>=[{label:'Local Review Capsules',description:'Read local Git notes'}];
  for(const remote of await listRemotes(root))sources.push({label:`Fetched: ${remote}`,description:'Read previously fetched notes (no network access)',remote});
  const source=await vscode.window.showQuickPick(sources,{placeHolder:'Choose the capsule source'});if(!source)return;
  const result=await listCapsuleCommits(root,source.remote);
  if(!result.commits.length){void vscode.window.showInformationMessage('No capsule notes found here. Use Publish & Review to save or explicitly fetch capsules.');return;}
  const selected=await vscode.window.showQuickPick(result.commits.map(c=>({label:c.subject||c.commit.slice(0,12),description:`${c.commit.slice(0,12)}${c.date?' · '+c.date:''}${c.commit===ctx.head?' · HEAD':''}`,detail:c.commit,commit:c.commit})),{matchOnDescription:true,matchOnDetail:true,placeHolder:result.omitted?`Choose a commit (showing ${result.commits.length}; ${result.omitted} additional note targets not listed)`:'Choose a commit containing review capsules'});
  if(!selected)return;
  const capsules=await inspectCapsulesAtCommit(root,selected.commit,source.remote);
  if(!capsules.length){void vscode.window.showInformationMessage('The selected note is no longer available. Refresh the explorer.');return;}
  const pick=await vscode.window.showQuickPick(capsules.map(c=>({label:c.title,description:`${c.contributions.length} contribution(s) · ${c.createdAt}`,capsule:c})),{placeHolder:'Inspect recorded contribution history'});
  if(!pick)return;
  // Display as plain markdown source, not a trusted command-enabled webview.
  const doc=await vscode.workspace.openTextDocument({language:'markdown',content:viewCapsuleHistory(pick.capsule)});
  await vscode.window.showTextDocument(doc,{preview:true});
}

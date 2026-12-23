import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
export interface GitContext { available:boolean; root?:string; branch?:string; head?:string; changedFiles:string[]; error?:string; }
/** Read-only Git discovery. No staging, committing, pushing, or network access. */
export async function readGitContext(folder:string):Promise<GitContext> {
  const git = async (args:string[]) => (await run('git',['-C',folder,...args], {timeout:4000,maxBuffer:1024*1024,windowsHide:true})).stdout.trim();
  try {
    const root=await git(['rev-parse','--show-toplevel']);
    if(!path.isAbsolute(root)){return {available:false,changedFiles:[],error:'Unexpected repository path'};}
    const [branch,head,changes]=await Promise.all([
      git(['symbolic-ref','--quiet','--short','HEAD']).catch(()=>'(detached HEAD)'),
      git(['rev-parse','HEAD']).catch(()=>''),
      git(['status','--porcelain=v1','--untracked-files=normal']).catch(()=>'')
    ]);
    // Git porcelain - names are informational only, never used as file write paths.
    const changedFiles=changes.split(/\r?\n/).filter(Boolean).map(line=>line.slice(3)).slice(0,500);
    return {available:true,root,branch,head,changedFiles};
  } catch {
    return {available:false,changedFiles:[],error:'No usable local Git repository (Git integration is optional).'};
  }
}

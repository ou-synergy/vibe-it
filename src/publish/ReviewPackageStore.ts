import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { parseDrafts, ReviewDraft } from './reviewPackageCore';

const KEY = 'vibeit.reviewPackages.v1';
/** Independent from the existing annotation store. No implicit publication or Git writes. */
export class ReviewPackageStore implements vscode.Disposable {
  private readonly onChangeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.onChangeEmitter.event;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly context: vscode.ExtensionContext) {}
  dispose():void {this.onChangeEmitter.dispose();}
  list():ReviewDraft[] {return parseDrafts(this.context.workspaceState.get<unknown>(KEY,[])).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
  private async mutate(fn:(drafts:ReviewDraft[])=>ReviewDraft[]):Promise<void> {
    const task = this.queue.then(async()=>{
      const result=fn(this.list());
      await this.context.workspaceState.update(KEY,result);
      this.onChangeEmitter.fire();
    });
    this.queue=task.catch(()=>undefined);
    await task;
  }
  async save(input:{id?:string;title:string;purpose:string;constraints:string;annotationIds:string[];recordedHashes:Record<string,string>}):Promise<string> {
    if(!input.title.trim() || input.title.length>120 || input.purpose.length>4000 || input.constraints.length>4000 || input.annotationIds.length>250){throw new Error('Invalid package details or size.');}
    const id=input.id || randomUUID();
    await this.mutate(drafts=>{
      const existing=drafts.find(d=>d.id===id);
      if(input.id && !existing){throw new Error('Review package no longer exists.');}
      const now=new Date().toISOString();
      const draft:ReviewDraft={id,title:input.title.trim(),purpose:input.purpose.trim(),constraints:input.constraints.trim(),
        annotationIds:[...new Set(input.annotationIds)],recordedHashes:Object.fromEntries([...new Set(input.annotationIds)].map(id=>[id,existing?.recordedHashes[id] || input.recordedHashes[id]])),createdAt:existing?.createdAt || now,updatedAt:now,linkedCommit:existing?.linkedCommit};
      return [draft,...drafts.filter(d=>d.id!==id)].slice(0,100);
    });
    return id;
  }
  /** Explicitly accept a new comparison baseline, without claiming test/review approval. */
  async updateBaselines(id:string, hashes:Record<string,string>):Promise<void>{
    await this.mutate(drafts=>drafts.map(d=>d.id!==id?d:{...d,
      recordedHashes:Object.fromEntries(d.annotationIds.map(key=>[key,hashes[key] || d.recordedHashes[key]]).filter(([,hash])=>typeof hash==='string')) as Record<string,string>,
      updatedAt:new Date().toISOString()}));
  }
  async linkCommit(id:string,sha:string):Promise<void>{
    if(!/^[a-f0-9]{40,64}$/i.test(sha)){throw new Error('Invalid Git commit identifier');}
    await this.mutate(drafts=>drafts.map(d=>d.id===id?{...d,linkedCommit:sha,updatedAt:new Date().toISOString()}:d));
  }
  async remove(id:string):Promise<void>{await this.mutate(drafts=>drafts.filter(d=>d.id!==id));}
}

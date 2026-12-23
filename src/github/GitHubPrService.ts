/**
 * Opt-in GitHub PR comment publishing. No network activity is performed until
 * called by an explicit UI action. Requests are restricted to api.github.com.
 * Every network operation is injectable for deterministic offline tests.
 */
import type { ReviewCapsule } from '../git/capsuleCore';
import {
  GitHubPullRequest, GitHubRepository, parsePullRequestUrl, sameRepository,
  renderPullRequestComment, containsCapsuleMarker, isUnmodifiedCapsuleComment
} from './prCommentCore';

export type Transport = (input:string, init?:RequestInit)=>Promise<Response>;
interface Identity { id:number; login:string; }
interface RemotePull { state:string; title:string; head:{sha:string;repo:{full_name:string}|null}; base:{repo:{full_name:string}}; }
interface ChangedFile { filename:string; }
interface IssueComment { id:number; body:string|null; user:{id:number}|null; }
export interface PrPublishPlan {
  target:GitHubPullRequest;
  url:string;
  title:string;
  currentUser:string;
  capsuleId:string;
  commentBody:string;
  action:'create'|'update'|'unchanged';
  existing?:{id:number;body:string};
  headRepository:GitHubRepository;
}
const MAX_RESPONSE=4*1024*1024;
function splitName(value:string):GitHubRepository|undefined {
  const m=/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/.exec(value);
  if(!m||m[1]==='.'||m[1]==='..'||m[2]==='.'||m[2]==='..'){return undefined;}
  return {owner:m[1],repo:m[2]};
}
function assertInteger(value:unknown):value is number {return typeof value==='number'&&Number.isSafeInteger(value)&&value>0;}
export class GitHubPrService {
  private readonly transport:Transport;
  constructor(private readonly token:string, transport?:Transport){
    if(!token||!token.trim()){throw new Error('Sign in to GitHub before publishing.');}
    this.transport=transport||((input,init)=>fetch(input,init));
  }
  private async request(method:string,path:string,body?:unknown):Promise<any> {
    if(!/^\/(?:repos\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/|user$)/.test(path) || path.includes('..')||path.includes('//')) {
      throw new Error('Invalid GitHub API route.');
    }
    let response:Response;
    try {
      response=await this.transport('https://api.github.com'+path,{
        method, headers:{'Accept':'application/vnd.github+json','Authorization':`Bearer ${this.token}`,'X-GitHub-Api-Version':'2022-11-28',
          ...(body===undefined?{}:{'Content-Type':'application/json'})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),
        signal:AbortSignal.timeout(15000), redirect:'error',
      });
    }catch {
      throw new Error('Cannot reach GitHub. Check your connection; a timed-out publication may still have succeeded. Retry will check for an existing Vibe-It comment.');
    }
    if(!response.ok) {
      const detail=response.status===401?'Sign in again.':response.status===403?'Check repository access and PR comment permissions.':
        response.status===404?'Check that the PR exists and that your GitHub account can access it.':
        response.status===422?'GitHub rejected the comment data.':response.status===429?'GitHub rate limit reached.':
        response.status>=500?'GitHub is temporarily unavailable.':'Review the target PR and your GitHub permissions.';
      throw new Error(`GitHub returned HTTP ${response.status}. ${detail}`);
    }
    const text=await response.text();
    if(Buffer.byteLength(text,'utf8')>MAX_RESPONSE){throw new Error('GitHub response is too large to verify safely.');}
    try{return JSON.parse(text);}catch{throw new Error('GitHub returned an unexpected response. No further changes were made.');}
  }
  private async pages(path:string,maxPages:number):Promise<any[]> {
    const collected:any[]=[];
    for(let page=1;page<=maxPages;page++){
      const result=await this.request('GET',`${path}${path.includes('?')?'&':'?'}per_page=100&page=${page}`);
      if(!Array.isArray(result)){throw new Error('Unexpected GitHub list response.');}
      collected.push(...result);
      if(result.length<100){return collected;}
    }
    throw new Error('The PR has too many entries for a safe complete check. Narrow the PR or use manual review.');
  }
  async prepare(prUrl:string,capsule:ReviewCapsule,remotes:GitHubRepository[]):Promise<PrPublishPlan> {
    const target=parsePullRequestUrl(prUrl);
    if(!remotes.length){throw new Error('Connect a GitHub remote to this local repository before publishing a PR summary.');}
    const base=`/repos/${target.owner}/${target.repo}`;
    const [identity,pr]=await Promise.all([
      this.request('GET','/user') as Promise<Identity>,
      this.request('GET',`${base}/pulls/${target.number}`) as Promise<RemotePull>
    ]);
    if(!assertInteger(identity?.id)||typeof identity.login!=='string'||!identity.login){throw new Error('GitHub did not confirm the signed-in account.');}
    const baseRepo=splitName(pr?.base?.repo?.full_name||'');
    const headRepo=splitName(pr?.head?.repo?.full_name||'');
    if(!baseRepo||!sameRepository(baseRepo,target)||!headRepo){throw new Error('GitHub returned incomplete PR repository information.');}
    if(!remotes.some(r=>sameRepository(r,baseRepo)||sameRepository(r,headRepo))){
      throw new Error('This pull request is not linked to any GitHub remote configured for the current project.');
    }
    if(pr.state!=='open'){throw new Error('Only open pull requests can receive Vibe-It summaries.');}
    if(pr.head.sha.toLowerCase()!==capsule.commit.toLowerCase()){
      throw new Error('The PR head commit differs from the saved capsule commit. Push your source branch and save a new capsule at the PR head before publishing.');
    }
    const files=await this.pages(`${base}/pulls/${target.number}/files`,30) as ChangedFile[];
    if(!files.every(f=>f&&typeof f.filename==='string')){throw new Error('The PR file list contains unexpected entries.');}
    const changed=new Set(files.map(f=>f.filename));
    const missing=capsule.contributions.filter(c=>!changed.has(c.path));
    if(missing.length){throw new Error(`${missing.length} selected contribution(s) are not in this PR's changed-file list. Select only contributions changed by this PR.`);}
    const content=renderPullRequestComment(capsule,target,headRepo);
    const comments=await this.pages(`${base}/issues/${target.number}/comments`,20) as IssueComment[];
    const marked=comments.filter(c=>typeof c?.body==='string'&&containsCapsuleMarker(c.body,capsule.id));
    if(marked.some(c=>!c.user||c.user.id!==identity.id)){
      throw new Error('This capsule is already referenced by another GitHub account. Vibe-It will not overwrite its comment.');
    }
    if(marked.length>1){throw new Error('Multiple PR comments refer to this capsule. Resolve the duplicates manually before continuing.');}
    const old=marked[0];
    if(old && !isUnmodifiedCapsuleComment(old.body!,capsule.id)){
      throw new Error('This Vibe-It PR comment was edited outside the extension. Vibe-It will not overwrite it. Resolve the comment manually.');
    }
    if(old && (!assertInteger(old.id)||typeof old.body!=='string')){throw new Error('The previous Vibe-It comment could not be verified.');}
    const action:PrPublishPlan['action']=old?(old.body===content?'unchanged':'update'):'create';
    return {target,url:`https://github.com/${target.owner}/${target.repo}/pull/${target.number}`,
      title:typeof pr.title==='string'?pr.title.slice(0,200):'',currentUser:identity.login,
      capsuleId:capsule.id,commentBody:content,action,
      ...(old?{existing:{id:old.id,body:old.body!}}:{}),headRepository:headRepo};
  }
  /** Recheck everything after confirmation: PR head, contents, author and duplicates. */
  async publish(approved:PrPublishPlan,capsule:ReviewCapsule,remotes:GitHubRepository[]):Promise<{action:'created'|'updated'|'unchanged';url:string}> {
    const latest=await this.prepare(approved.url,capsule,remotes);
    if(latest.commentBody!==approved.commentBody || latest.action!==approved.action ||
      latest.currentUser!==approved.currentUser ||latest.existing?.id!==approved.existing?.id ||
      latest.existing?.body!==approved.existing?.body){
      throw new Error('The PR or Vibe-It comment changed since the preview. Review the current information before publishing again.');
    }
    if(latest.action==='unchanged'){return {action:'unchanged',url:latest.url+`#issuecomment-${latest.existing!.id}`};}
    const repo=`/repos/${latest.target.owner}/${latest.target.repo}`;
    const result=latest.action==='update'?
      await this.request('PATCH',`${repo}/issues/comments/${latest.existing!.id}`,{body:latest.commentBody}):
      await this.request('POST',`${repo}/issues/${latest.target.number}/comments`,{body:latest.commentBody});
    if(!assertInteger(result?.id)||typeof result?.body!=='string'||result.body!==latest.commentBody){
      throw new Error('GitHub did not return the expected comment. Check the PR before attempting again.');
    }
    return {action:latest.action==='update'?'updated':'created',url:latest.url+`#issuecomment-${result.id}`};
  }
}

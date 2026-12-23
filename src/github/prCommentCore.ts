/**
 * GitHub Pull Request handoff: pure parsing, consent boundaries, and Markdown.
 * Kept separate from VS Code and network code so it can be unit tested.
 */
import type { ReviewCapsule } from '../git/capsuleCore';
import { createHash } from 'node:crypto';

export interface GitHubRepository { owner: string; repo: string; }
export interface GitHubPullRequest extends GitHubRepository { number: number; }
const SEGMENT = /^[a-zA-Z0-9_.-]{1,100}$/;
function validSegment(s: string): boolean {
  return SEGMENT.test(s) && s !== '.' && s !== '..' && !s.includes('..') && !s.endsWith('.');
}

/** Accept only a genuine github.com PR URL, never arbitrary hosts or API URLs. */
export function parsePullRequestUrl(raw: string): GitHubPullRequest {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new Error('Enter a GitHub pull request URL such as https://github.com/owner/repo/pull/42.'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) {
    throw new Error('Only standard https://github.com/owner/repo/pull/NUMBER URLs are supported.');
  }
  const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]*)\/?$/.exec(url.pathname);
  if (!match || !validSegment(match[1]) || !validSegment(match[2]) || !Number.isSafeInteger(Number(match[3])) || Number(match[3]) > 2147483647) {
    throw new Error('Use a GitHub pull request URL with its owner, repository, and positive PR number.');
  }
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

/** Match common HTTPS and SSH Git remotes without accepting credentials or untrusted hosts. */
export function parseGitHubRemote(raw: string): GitHubRepository | undefined {
  const value=raw.trim();
  let owner:string|undefined, repo:string|undefined;
  const scp=/^(?:git@)github\.com:([^/]+)\/([^/]+)$/.exec(value);
  if (scp) { [,owner,repo]=scp; }
  else {
    let url:URL;
    try {url=new URL(value);} catch {return undefined;}
    if (!['https:', 'ssh:'].includes(url.protocol) || url.hostname.toLowerCase()!=='github.com' || url.port || url.search || url.hash || url.password) {return undefined;}
    if (url.protocol==='ssh:' && url.username!=='git') {return undefined;}
    if (url.protocol==='https:' && url.username) {return undefined;}
    const match=/^\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
    if(!match){return undefined;}
    [,owner,repo]=match;
  }
  if(!owner||!repo){return undefined;}
  repo=repo.replace(/\.git$/i,'');
  return validSegment(owner)&&validSegment(repo)?{owner,repo}:undefined;
}
export function sameRepository(a:GitHubRepository,b:GitHubRepository):boolean {
  return a.owner.toLowerCase()===b.owner.toLowerCase() && a.repo.toLowerCase()===b.repo.toLowerCase();
}
export function capsuleMarker(id:string):string {
  if (!/^[a-z0-9-]{8,80}$/i.test(id)){throw new Error('Invalid capsule identifier.');}
  return `<!-- vibe-it:review-capsule:${id.toLowerCase()} -->`;
}
export function containsCapsuleMarker(body:string,id:string):boolean {
  return body.startsWith(capsuleMarker(id).replace(' -->',';digest:'));
}
/** A user may modify a PR comment. Never silently overwrite such edits. */
export function isUnmodifiedCapsuleComment(body:string,id:string):boolean {
  if(!containsCapsuleMarker(body,id)){return false;}
  const match=/^<!-- vibe-it:review-capsule:[a-f0-9-]{8,80};digest:([a-f0-9]{64}) -->\n/.exec(body);
  if(!match){return false;}
  const rest=body.slice(match[0].length);
  return createHash('sha256').update(rest).digest('hex')===match[1];
}

/** No raw prompts, source code, or past revisions are embedded in PR comments. */
function plain(value:string,max:number,label:string):string {
  const cleaned=value.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim();
  if(cleaned.length>max){throw new Error(`The ${label} is too long for a GitHub comment. Shorten it in the Review Package first.`);}
  return cleaned.replace(/\\/g,'\\\\').replace(/([`*_{}\[\]()#+.!|<>~])/g,'\\$1').replace(/@/g,'＠');
}
function code(value:string):string {
  // Escaped Markdown, not an untrusted fenced code block.
  return '`'+value.replace(/`/g,'ˋ').replace(/[\r\n]/g,' ' ).slice(0,220)+'`';
}
function repoPath(path:string):string {
  if (!path || path.length>500 || path.startsWith('/') || path.split('/').some(s=>s===''||s==='.'||s==='..')) {
    throw new Error('Capsule contains an unsafe repository path.');
  }
  return path.split('/').map(encodeURIComponent).join('/');
}

/** Keep the note useful in the GitHub UI and explicit about evidential limits. */
export function renderPullRequestComment(capsule:ReviewCapsule, target:GitHubPullRequest, headRepo:GitHubRepository):string {
  if(capsule.contributions.length===0 || capsule.contributions.length>250){throw new Error('Invalid number of capsule contributions.');}
  const marker=capsuleMarker(capsule.id);
  const title=plain(capsule.title,120,'package title');
  const purpose=plain(capsule.purpose,700,'purpose');
  const focus=plain(capsule.constraints,700,'review questions');
  const commit=capsule.commit.toLowerCase();
  if(!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit)){throw new Error('Invalid capsule commit.');}
  const linkRepo=`${encodeURIComponent(headRepo.owner)}/${encodeURIComponent(headRepo.repo)}`;
  const lines=['### Vibe-It · Recorded Code History','',
    `**Review package:** ${title}`,
    `**Commit:** [${commit.slice(0,12)}](https://github.com/${linkRepo}/commit/${commit})`,
    ...(purpose?[`**Purpose:** ${purpose}`]:[]),
    ...(focus?[`**Review focus:** ${focus}`]:[]),
    '',`**Contributions (${capsule.contributions.length})**`,''];
  for(const item of capsule.contributions){
    const path=repoPath(item.path);
    const label=code(item.path);
    lines.push(`- [${label}](https://github.com/${linkRepo}/blob/${commit}/${path}) — ${item.revisionCount} recorded revision(s); ${item.promptCount} recorded prompt link(s); agent: ${plain(item.agent||'Unknown',90,'agent')}; evidence: ${plain(item.provenance||'unknown',90,'evidence')}`);
  }
  lines.push('',
    '**About this record:** These labels come from Vibe-It records and do not prove AI authorship or that tests passed. Selected regions were checked against the linked commit, and their files appear in this PR, but the check does not establish which lines this PR introduced.',
    '',
    'Raw prompts and historical code are not included in this comment. Detailed capsules are stored separately in Git notes (`refs/notes/vibeit`) and are available to teammates only if the notes have also been pushed and fetched.',
    '',`_Capsule ID: ${capsule.id}. Posted with approval in Vibe-It._`);
  const body=lines.join('\n');
  if(Buffer.byteLength(body,'utf8')>16000){throw new Error('The PR summary exceeds 16 KB. Select fewer contributions.');}
  // The target is passed through validation by the publishing service; keep it
  // as an explicit argument to prevent callers from losing PR context.
  if(!validSegment(target.owner)||!validSegment(target.repo)||!Number.isSafeInteger(target.number)||target.number<1){throw new Error('Invalid PR target.');}
  return marker.replace(' -->',`;digest:${createHash('sha256').update(body).digest('hex')} -->`)+'\n'+body;
}

/**
 * Pure, versioned Review Package functions. No VS Code or Git writes.
 * A package is an explicit developer selection, NEVER an inferred agent task.
 */
export interface ReviewDraft {
  id: string;
  title: string;
  purpose: string;
  constraints: string;
  annotationIds: string[];
  recordedHashes: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  linkedCommit?: string;
}

export interface ReviewAnnotation {
  id: string;
  file: string;
  tool: string;
  model: string;
  provenance: string;
  verificationStatus: string;
  needsRelink: boolean;
  promptCount: number;
  prompts: string[];
  contentHash: string;
  evidence: Array<{outcome: 'passed'|'failed'|'unknown'; taskName: string; contentHash: string; coverage: 'not-established'}>;
  reviewReasons: string[];
}

export interface ReviewFinding {
  id: string;
  severity: 'needs-attention' | 'information';
  label: string;
  detail: string;
}

export interface ReviewAssessment {
  selected: ReviewAnnotation[];
  missing: string[];
  changedSinceDraft: string[];
  findings: ReviewFinding[];
  files: string[];
  currentTaskPasses: number;
  unverified: number;
}

/** Data migration must never turn malformed/untrusted input into a published package. */
export function parseDrafts(input: unknown): ReviewDraft[] {
  if (!Array.isArray(input)) {return [];}
  return input.slice(0, 100).flatMap((raw): ReviewDraft[] => {
    if (!raw || typeof raw !== 'object') {return [];}
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[\w-]{8,80}$/.test(r.id) || typeof r.title !== 'string' ||
      !Array.isArray(r.annotationIds) || typeof r.createdAt !== 'string') {return [];}
    const ids = [...new Set(r.annotationIds.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length < 160))].slice(0, 250);
    const hashes: Record<string,string> = Object.create(null);
    if (r.recordedHashes && typeof r.recordedHashes === 'object') {
      for (const id of ids) {
        const hash = (r.recordedHashes as Record<string,unknown>)[id];
        if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) {hashes[id] = hash;}
      }
    }
    return [{id:r.id,title:r.title.slice(0,120),purpose:typeof r.purpose==='string'?r.purpose.slice(0,4000):'',
      constraints:typeof r.constraints==='string'?r.constraints.slice(0,4000):'',annotationIds:ids,recordedHashes:hashes,
      createdAt:r.createdAt,updatedAt:typeof r.updatedAt==='string'?r.updatedAt:r.createdAt,
      linkedCommit:typeof r.linkedCommit==='string' && /^[0-9a-f]{40,64}$/i.test(r.linkedCommit) ? r.linkedCommit : undefined}];
  });
}

export function assessReview(draft: ReviewDraft, available: readonly ReviewAnnotation[]): ReviewAssessment {
  const map = new Map(available.map(a=>[a.id,a]));
  const selected = draft.annotationIds.map(id=>map.get(id)).filter((a):a is ReviewAnnotation=>!!a);
  const missing = draft.annotationIds.filter(id=>!map.has(id));
  const changedSinceDraft = selected.filter(a=>draft.recordedHashes[a.id] && draft.recordedHashes[a.id]!==a.contentHash).map(a=>a.id);
  const findings:ReviewFinding[]=[];
  if (!selected.length) {findings.push({id:'empty',severity:'needs-attention',label:'No contributions selected',detail:'Choose tracked contributions before preparing a handoff.'});}
  if(missing.length) {findings.push({id:'missing',severity:'needs-attention',label:`${missing.length} contribution(s) no longer available`,detail:'Some selected annotation IDs cannot be found. Review the selection.'});}
  if(changedSinceDraft.length) {findings.push({id:'changed',severity:'needs-attention',label:`${changedSinceDraft.length} contribution(s) changed since selection`,detail:'Inspect the latest revisions before sharing this package.'});}
  for(const a of selected) {
    if(a.needsRelink) {findings.push({id:`relink:${a.id}`,severity:'needs-attention',label:`Location uncertain: ${a.file}`,detail:'The current annotation location needs relinking.'});}
    if(a.provenance === 'unknown' || a.provenance === 'inferred-by-correlation') {
      findings.push({id:`provenance:${a.id}`,severity:'information',label:`Attribution not confirmed: ${a.file}`,detail:'This code must not be presented as definitely authored by an AI agent.'});
    }
    const currentPass = a.evidence.some(e=>e.outcome==='passed' && e.contentHash===a.contentHash);
    const oldPass = a.evidence.some(e=>e.outcome==='passed' && e.contentHash!==a.contentHash);
    if(!currentPass) {findings.push({id:`tests:${a.id}`,severity:'information',label:`No passing task on current snapshot: ${a.file}`,
      detail:oldPass?'An earlier recorded task passed before the tracked code changed.':'No passing VS Code task is recorded for the current code.'});}
    if(a.reviewReasons.length) {findings.push({id:`review:${a.id}`,severity:'needs-attention',label:`Review requested: ${a.file}`,detail:a.reviewReasons.slice(0,4).join('; ').slice(0,320)});}
  }
  return {selected,missing,changedSinceDraft,findings,files:[...new Set(selected.map(a=>a.file))],
    currentTaskPasses:selected.filter(a=>a.evidence.some(e=>e.outcome==='passed'&&e.contentHash===a.contentHash)).length,
    unverified:selected.filter(a=>!a.evidence.some(e=>e.outcome==='passed'&&e.contentHash===a.contentHash)).length};
}

const SAFE_TEXT='Not provided';
function safe(text:string):string {return text.replace(/\r/g,'').replace(/\u0000/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').trim();}
/**
 * Explicit privacy boundary. Summary never includes raw prompts/code/absolute paths.
 * Full prompts are only included when the developer selects detailed export.
 */
export function buildReviewMarkdown(draft:ReviewDraft, assessment:ReviewAssessment, detail:'summary'|'prompts'='summary'):string {
  const out=[`# Vibe-It Review Package: ${safe(draft.title)||'Untitled'}`,'',
    '**Prepared locally. This document is not evidence that a change is safe or correct.**','',
    '## Purpose','',safe(draft.purpose)||SAFE_TEXT,'',
    '## Constraints to review','',safe(draft.constraints)||SAFE_TEXT,'',
    '## Included contributions',''];
  if(!assessment.selected.length) {out.push('_No contributions selected._','');}
  for(const a of assessment.selected) {
    out.push(`### ${safe(a.file)} — ${a.id}`,'',
      `- Recorded tool/model: ${safe(a.tool) || 'Unknown'} / ${safe(a.model) || 'Unknown'}`,
      `- Attribution confidence category: ${safe(a.provenance)||'unknown'}`,
      `- Review label (developer-selected): ${safe(a.verificationStatus)}`,
      `- Captured prompts associated with revisions: ${a.promptCount}`,
      `- Current snapshot passing VS Code tasks recorded: ${a.evidence.filter(e=>e.outcome==='passed'&&e.contentHash===a.contentHash).length}`,
      '- Test coverage for this contribution: **not established**','');
    if(detail==='prompts' && a.prompts.length) {
      out.push('**Developer-selected recorded prompts**','');
      for(const prompt of a.prompts) {out.push('```text',prompt.replace(/```/g,'` ` `').slice(0,20000),'```','');}
    }
  }
  out.push('## Review attention','');
  if(!assessment.findings.length){out.push('_No issues identified by the limited available checks. This is not an approval._','');}
  for(const f of assessment.findings){out.push(`- **${safe(f.label)}** — ${safe(f.detail)}`);}
  if(draft.linkedCommit){out.push('','## Local Git reference','',`Commit: \`${draft.linkedCommit}\` (developer-linked; inclusion of selected changes is not verified).`,'');}
  out.push('','## Publication notes','',
    '- Local snapshots and complete AI conversations are not included.',
    detail==='prompts'?'- Selected raw recorded prompts are included; review them for confidential information before publishing.':'- Raw prompts, source code, and developer notes are excluded from this summary.',
    '- Recorded passing tasks do not establish that the specific contribution was tested.',
    '- Git association, if any, is a user-selected reference and not verified code ownership.','',
    `Created from package ID: \`${draft.id}\``,'');
  return out.join('\n');
}

/** Conservative advisory check; users must still inspect content themselves. */
export function detectPossibleSensitiveText(text:string):string[] {
  const warnings:string[]=[];
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i.test(text)) {warnings.push('Possible private key');}
  if (/\b(?:sk-[A-Za-z0-9_-]{18,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b/.test(text)) {warnings.push('Possible credential/token');}
  if (/(?:password|secret|api[_-]?key)\s*[:=]\s*['"][^'"\s]{6,}['"]/i.test(text)) {warnings.push('Possible embedded secret');}
  if (/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/.test(text)) {warnings.push('Email address');}
  return warnings;
}

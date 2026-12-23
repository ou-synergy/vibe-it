/**
 * Pure Review Capsule schema and serialization. No code is copied unless the
 * developer explicitly selects it; the default record is a small summary.
 * This module can be tested without a VS Code extension host.
 */
export type CapsuleEvidence = 'verified-by-adapter' | 'verified-by-user' | 'inferred-by-correlation' | 'unknown';
export interface CapsuleRange { startLine: number; startCharacter: number; endLine: number; endCharacter: number; }
export interface CapsuleRevision {
  version: number;
  recordedAt: string;
  source: string;
  model?: string;
  provenance: string;
  prompt?: string;
  code?: string;
}
export interface CapsuleContribution {
  id: string;
  path: string;
  blob: string;
  ranges: CapsuleRange[];
  contentHash: string;
  agent: string;
  model: string | null;
  provenance: string;
  verificationStatus: string;
  promptCount: number;
  revisionCount: number;
  prompts?: string[];
  revisions?: CapsuleRevision[];
}
export interface ReviewCapsule {
  schema: 'vibeit.review-capsule';
  version: 1;
  id: string;
  packageId: string;
  createdAt: string;
  commit: string;
  title: string;
  purpose: string;
  constraints: string;
  contributions: CapsuleContribution[];
  disclosure: { prompts: boolean; revisionCode: boolean };
  warning: string;
}
export function isGitSha(value: string): boolean { return /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(value); }
export function isCapsule(value: unknown): value is ReviewCapsule {
  if (!value || typeof value !== 'object') {return false;}
  const r = value as Partial<ReviewCapsule>;
  return r.schema === 'vibeit.review-capsule' && r.version === 1 &&
    typeof r.id === 'string' && /^[a-f0-9-]{8,80}$/i.test(r.id) &&
    typeof r.packageId === 'string' && typeof r.title === 'string' &&
    typeof r.createdAt === 'string' && typeof r.commit === 'string' && isGitSha(r.commit) &&
    !!r.disclosure && typeof r.disclosure.prompts === 'boolean' && typeof r.disclosure.revisionCode === 'boolean' &&
    Array.isArray(r.contributions) && r.contributions.length > 0 && r.contributions.length <= 250 &&
    r.contributions.every(a=>a && typeof a.id==='string' && typeof a.path==='string' &&
      !a.path.startsWith('/') && !a.path.split('/').includes('..') && typeof a.blob==='string' && isGitSha(a.blob) &&
      typeof a.contentHash==='string' && /^[a-f0-9]{64}$/.test(a.contentHash) && Array.isArray(a.ranges) &&
      a.ranges.every(range=>range && [range.startLine,range.startCharacter,range.endLine,range.endCharacter].every(n=>Number.isSafeInteger(n)&&n>=0) && range.endLine>=range.startLine && (range.endLine>range.startLine||range.endCharacter>=range.startCharacter)) &&
      (a.prompts===undefined||(r.disclosure!.prompts&&Array.isArray(a.prompts)&&a.prompts.every(p=>typeof p==='string'))) &&
      (a.revisions===undefined||(Array.isArray(a.revisions)&&a.revisions.every(v=>v&&Number.isSafeInteger(v.version)&&typeof v.recordedAt==='string'&&typeof v.source==='string'&&typeof v.provenance==='string'&&
        (v.prompt===undefined||(r.disclosure!.prompts&&typeof v.prompt==='string'))&&(v.code===undefined||(r.disclosure!.revisionCode&&typeof v.code==='string'))))));
}
/** Git notes are newline-separated JSON objects. Append never overwrites a note. */
export function parseCapsules(note: string): ReviewCapsule[] {
  if (Buffer.byteLength(note, 'utf8') > 2 * 1024 * 1024) {throw new Error('Shared review note exceeds the 2 MB safety limit.');}
  const found: ReviewCapsule[] = [];
  const seen = new Set<string>();
  for (const line of note.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)) {
    let parsed: unknown;
    try {parsed = JSON.parse(line);} catch {throw new Error('This Git note is not a Vibe-It capsule record. It was not modified.');}
    if (!isCapsule(parsed)) {throw new Error('Unsupported or damaged Vibe-It capsule record. The note was not modified.');}
    if (!seen.has(parsed.id)) {found.push(parsed);seen.add(parsed.id);}
  }
  return found;
}
export function serializeCapsule(capsule: ReviewCapsule): string {
  if (!isCapsule(capsule)) {throw new Error('Invalid Review Capsule.');}
  const output = JSON.stringify(capsule);
  if (Buffer.byteLength(output,'utf8') > 256 * 1024) {throw new Error('Capsule exceeds 256 KB. Share fewer revisions or exclude raw code and prompts.');}
  return output;
}
export function describeCapsule(capsule: ReviewCapsule): string {
  const lines = [`# Vibe-It Review Capsule: ${capsule.title}`, '',
    `Commit: ${capsule.commit}`, `Saved: ${capsule.createdAt}`, '',
    `Purpose: ${capsule.purpose || 'Not provided'}`, `Review questions: ${capsule.constraints || 'None specified'}`, '',
    '## Selected contributions', ''];
  for (const entry of capsule.contributions) {
    lines.push(`- ${entry.path} (${entry.ranges.length} region(s), ${entry.revisionCount} recorded revision(s))`,
      `  - Agent: ${entry.agent || 'Unknown'}; model: ${entry.model || 'Unknown'}; source evidence: ${entry.provenance}`,
      `  - Recorded prompts: ${entry.promptCount}; verification label: ${entry.verificationStatus}`);
  }
  lines.push('', 'The capsule links recorded content to a committed file snapshot. It does not prove authorship, test coverage, or that a change was introduced by that commit.');
  if (capsule.disclosure.prompts) {lines.push('Raw prompts were intentionally included in the Git note.');}
  if (capsule.disclosure.revisionCode) {lines.push('Earlier code revisions were intentionally included in the Git note.');}
  return lines.join('\n');
}

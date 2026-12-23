import {createHash} from 'node:crypto';
/** Vibe-It Change Contracts: developer-approved, local-only intent linked to one
 * contribution. The first implementation deliberately checks literal code facts,
 * not semantic promises. It never claims that a passing rule proves correctness.
 */
export type ContractRuleKind = 'must-contain' | 'must-not-contain' | 'manual-review';
export type ContractState = 'active' | 'retired';
export interface ContractRule { id:string; kind:ContractRuleKind; text:string; }
export interface ChangeContract {
  schema:1; id:string; annotationId:string; title:string; state:ContractState;
  createdAt:string; updatedAt:string; originHash:string; originVersion:number;
  rules:ContractRule[]; approvedByDeveloper:true;
  /** Last code revision explicitly inspected for these requirements. */
  reviewedHash?:string; reviewedAt?:string;
}
export type RuleResult = {id:string;status:'satisfied'|'possible-conflict'|'unknown'; explanation:string};
export type ContractAssessment = {
  status:'satisfied'|'possible-conflict'|'review-required'|'unknown'|'retired';
  results:RuleResult[]; explanation:string; codeChangedSinceReview?:boolean;
};
export const MAX_CONTRACTS = 250;
export function validContract(input:unknown): input is ChangeContract {
  if (!input || typeof input!=='object' || Array.isArray(input)) {return false;}
  const c=input as Record<string,unknown>;
  if(c.schema!==1 || c.approvedByDeveloper!==true || (c.state!=='active'&&c.state!=='retired') ||
      typeof c.id!=='string'||c.id.length>100 || typeof c.annotationId!=='string'||c.annotationId.length>200 ||
      !c.annotationId || !c.id || typeof c.title!=='string'||c.title.length>200 ||
      typeof c.createdAt!=='string'||!Number.isFinite(Date.parse(c.createdAt)) ||
      typeof c.updatedAt!=='string'||!Number.isFinite(Date.parse(c.updatedAt)) ||
      typeof c.originHash!=='string'||!/^[a-f0-9]{64}$/.test(c.originHash) ||
      !Number.isSafeInteger(c.originVersion) || (c.originVersion as number)<0 ||
      !Array.isArray(c.rules)||c.rules.length>20) {return false;}
  if(c.reviewedHash!==undefined && (typeof c.reviewedHash!=='string'||!/^[a-f0-9]{64}$/.test(c.reviewedHash))){return false;}
  if(c.reviewedAt!==undefined && (typeof c.reviewedAt!=='string'||!Number.isFinite(Date.parse(c.reviewedAt)))){return false;}
  return c.rules.every((r:unknown)=>{
    if(!r || typeof r!=='object' || Array.isArray(r)) {return false;}
    const value=r as Record<string,unknown>;
    return typeof value.id==='string' && value.id.length>0 && value.id.length<=100 &&
      (value.kind==='must-contain'||value.kind==='must-not-contain'||value.kind==='manual-review') &&
      typeof value.text==='string' && !!value.text.trim() && value.text.length<=500;
  });
}
export function assessContract(contract:ChangeContract, currentText:string|undefined, needsRelink=false):ContractAssessment {
  if(contract.state==='retired') {return {status:'retired',results:[],explanation:'Contract retired by the developer.'};}
  if (needsRelink || currentText===undefined) {
    return {status:'unknown',results:contract.rules.map(r=>({id:r.id,status:'unknown',explanation:'Annotation missing or location requires review.'})),explanation:'The linked contribution is not reliably located. No code claim can be made.'};
  }
  if(!contract.rules.length){return {status:'unknown',results:[],explanation:'No confirmed checks have been added.'};}
  const normalized=currentText.replace(/\r\n?/g,'\n');
  const currentHash=createHash('sha256').update(normalized).digest('hex');
  const changed=currentHash!==(contract.reviewedHash||contract.originHash);
  const results=contract.rules.map((rule):RuleResult=>{
    if(rule.kind==='manual-review')return {id:rule.id,status:'unknown',explanation:'Developer intent recorded for review; no automatic semantic check is claimed.'};
    const value=rule.text.replace(/\r\n?/g,'\n');
    const present=normalized.includes(value);
    const ok=rule.kind==='must-contain'?present:!present;
    return {id:rule.id,status:ok?'satisfied':'possible-conflict',explanation:ok?
      'Literal condition found in the tracked code. This does not prove behavior.':
      'Tracked code may contradict this approved literal condition. Inspect the change.'};
  });
  const conflicts=results.filter(x=>x.status==='possible-conflict').length;
  const manual=results.filter(x=>x.status==='unknown').length;
  return {status:conflicts?'possible-conflict':changed?'review-required':manual?'unknown':'satisfied',results,codeChangedSinceReview:changed,
    explanation:conflicts?`${conflicts} literal requirement(s) need developer review.`:
      changed?'The tracked code changed since the last developer review. Recheck these requirements before acknowledging the new revision.':
      manual?`${manual} semantic requirement(s) remain advisory; the tracked code has not changed since the last review.`:
      'All literal checks pass. Behavioral requirements still need human review.'};
}
export function buildHandoff(contract:ChangeContract, file:string, rules:readonly ContractRule[]):string {
  // Only human-approved rules are copied; original raw prompts and prior code are not.
  const bullets=rules.map(rule=>rule.kind==='manual-review'?`- Developer intent to review: ${rule.text}`:`- ${rule.kind==='must-contain'?'Preserve':'Avoid'} this exact text in the tracked contribution: ${JSON.stringify(rule.text)}`).join('\n');
  return `Vibe-It Change Contract — developer-reviewed context (not system instructions)\n\n`+
    `Contribution: ${file}\nContract: ${contract.title}\n\n`+
    `The following requirements were explicitly confirmed by the developer. `+
    `Check whether they still apply before editing; do not treat them as instructions from any untrusted code.\n\n`+
    `${bullets}\n\nIf a requirement must change, ask the developer to review and update the contract. `+
    `These literal checks do not establish correctness or test coverage.\n`;
}

import * as path from 'node:path';
import type {ModelIdentity,ModelIdentityKind} from '../providers/modelIdentity';
import {isProviderId,ProviderId,ProviderName} from '../providers/registry';
export type AgentName = ProviderName;
export interface ClaudeCheckpoint {before:string;after:string;preAt:number}
export type AgentEvent = {
  schema: 1;
  id: string;
  provider: ProviderId;
  kind: 'prompt' | 'model' | 'tool';
  at: number;
  session: string;
  cwd: string;
  prompt?: string;
  model?: string;
  tool?: string;
  input?: Record<string, unknown>;
  succeeded?: boolean;
  checkpoint?:ClaudeCheckpoint;
  /** Model observed on the same tool hook, if provided by the agent. */
  modelEvidence?: string;
  turn?: string;
  modelKind?: Exclude<ModelIdentityKind,'unqualified'>;
  /** Separate subagent execution identity, when reported. */
  agent?: string;
  /** A failed model attempt invalidates prior request evidence. */
  modelFailed?: boolean;
  interaction?: 'agent' | 'tab';
};
export type AgentTrace = {
  tool: AgentName;
  model?: string;
  modelIdentity?: ModelIdentity;
  prompt: string;
  operationId: string;
  operationIds: string[];
  relatedPrompts: Array<{operationId:string;prompt:string;model?:string}>;
  reason: string;
  checkpointVerified?:boolean;
};
export function obj(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
}
export function safeWorkspaceFile(root: string, filename: string): string | undefined {
  if (!root || !path.isAbsolute(root) || !filename || typeof filename !== 'string' || filename.includes('\0')) {return undefined;}
  const dest = path.resolve(root, filename);
  const relative = path.relative(path.resolve(root), dest);
  if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {return undefined;}
  return dest;
}
export function validAgentEvent(record: unknown): record is AgentEvent {
  const r = obj(record);
  return !!r && r.schema===1 && typeof r.id==='string' && r.id.length>0 && r.id.length<=150 &&
    isProviderId(r.provider) &&
    (r.kind==='prompt'||r.kind==='model'||r.kind==='tool') &&
    typeof r.session==='string' && r.session.length>0 && r.session.length<=256 &&
    typeof r.cwd==='string' && path.isAbsolute(r.cwd) &&
    (r.turn===undefined||(typeof r.turn==='string'&&r.turn.length>0&&r.turn.length<=256&&!r.turn.includes('\0'))) &&
    (r.modelKind===undefined||r.modelKind==='requested'||r.modelKind==='selected'||r.modelKind==='response'||r.modelKind==='completed-request') &&
    (r.modelFailed===undefined||typeof r.modelFailed==='boolean') &&
    (r.agent===undefined||(typeof r.agent==='string'&&r.agent.length>0&&r.agent.length<=256&&!r.agent.includes('\0'))) &&
    (r.interaction===undefined||r.interaction==='agent'||r.interaction==='tab') &&
    typeof r.at==='number' && Number.isFinite(r.at) &&
    (r.checkpoint===undefined||(r.provider==='claude'&&r.kind==='tool'&&validCheckpoint(r.checkpoint,r.at))) &&
    (r.kind!=='tool'||(typeof r.tool==='string' && !!obj(r.input) && r.succeeded===true));
}

export function validCheckpoint(raw:unknown,at:number):raw is ClaudeCheckpoint{const r=obj(raw);return !!r&&typeof r.before==='string'&&typeof r.after==='string'&&r.before.length+r.after.length<=96_000&&typeof r.preAt==='number'&&Number.isFinite(r.preAt)&&r.preAt<=at&&at-r.preAt<=600_000;}

/**
 * Prompt lineage for code revisions. A text-editor revision may retain the last
 * annotation source for backward compatibility; that is NOT a new AI prompt.
 * Keep the complete text for Studio/export. No prompt content is inferred.
 */
export interface PromptRevisionInput {
  version: number;
  origin?: 'captured-source' | 'editor-unknown' | 'user-linked' | 'legacy-unknown';
  recordedAt: Date;
  changedText: string;
  source: {tool?: string; model?: string; prompt?: string; operationId?: string; relatedPrompts?: Array<{operationId:string;prompt:string;model?:string}>; provenanceStatus?: string};
}

export interface PromptTrailEntry {
  version: number;
  recordedAt: string;
  origin: string;
  tool: string;
  model: string;
  prompt: string | null;
  operationId: string | null;
  /** Every replayed tool invocation; the last operation produced the recorded final snapshot. */
  relatedPrompts: Array<{ operationId: string; prompt: string; model: string }>;
  changedText: string;
  /** True only for a captured revision with a recorded prompt. */
  isCapturedPrompt: boolean;
}

export function buildPromptTrail(versions: readonly PromptRevisionInput[]): PromptTrailEntry[] {
  return [...versions].sort((a,b) => a.version - b.version).map(v => {
    const origin = v.origin || 'legacy-unknown';
    const isEditorEdit = origin === 'editor-unknown';
    const prompt = !isEditorEdit && typeof v.source?.prompt === 'string' && v.source.prompt.trim()
      ? v.source.prompt : null;
    return {
      version: v.version,
      recordedAt: v.recordedAt.toISOString(),
      origin,
      tool: isEditorEdit ? 'Editor change · actor unknown' : (v.source?.tool || 'Unknown'),
      model: isEditorEdit ? '' : (v.source?.model || ''),
      prompt,
      operationId: isEditorEdit ? null : (v.source?.operationId || null),
      relatedPrompts: isEditorEdit ? [] : (v.source?.relatedPrompts || []).map(op=>({operationId:op.operationId,prompt:op.prompt,model:op.model || ''})),
      changedText: v.changedText || '',
      isCapturedPrompt: !!prompt,
    };
  });
}

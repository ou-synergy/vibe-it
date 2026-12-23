/** Pure, side-effect-free comparison choices. This module deliberately contains no VS Code UI code. */
export interface ComparisonChoice { id: string; label: string }
export interface AnnotationRevisionSnapshot {
  version: number;
  fullText: string;
  recordedAt?: Date;
  origin?: string;
  source?: {tool?: string};
}
export interface AnnotationComparisonChoice extends ComparisonChoice { content: string }

/** Preserve the original capture even when a legacy revision was migrated or repaired. */
export function annotationComparisonChoices(
  originalText: string,
  revisions: readonly AnnotationRevisionSnapshot[],
  currentText: string,
): AnnotationComparisonChoice[] {
  const choices: AnnotationComparisonChoice[] = [
    { id: 'original', label: 'Original capture', content: originalText },
  ];
  const seen = new Set<number>();
  for (const revision of [...revisions].sort((a, b) => a.version - b.version)) {
    if (!Number.isSafeInteger(revision.version) || revision.version < 1 || seen.has(revision.version) || typeof revision.fullText !== 'string') {continue;}
    seen.add(revision.version);
    const actor = revision.origin === 'editor-unknown' ? 'Source unknown' : revision.source?.tool?.trim();
    const when = revision.recordedAt instanceof Date && !Number.isNaN(revision.recordedAt.getTime()) ? revision.recordedAt.toLocaleString() : '';
    const description = [actor, when].filter(Boolean).join(' · ');
    choices.push({id: `revision:${revision.version}`, label: `Revision ${revision.version}${description ? ' · ' + description : ''}`, content: revision.fullText});
  }
  choices.push({id: 'current', label: 'Current tracked code', content: currentText});
  return choices;
}

/** Returns undefined for tampered, stale, missing, or identical endpoint IDs. */
export function resolveComparison<T extends ComparisonChoice>(
  choices: readonly T[],
  from: unknown,
  to: unknown,
): {from: T; to: T} | undefined {
  if (typeof from !== 'string' || typeof to !== 'string' || from === to) {return undefined;}
  const left = choices.find(item => item.id === from);
  const right = choices.find(item => item.id === to);
  return left && right ? {from: left, to: right} : undefined;
}

/** History is newest first; the oldest retained checkpoint is not necessarily the original file. */
export function localHistoryComparisonChoices(
  entries: readonly {id: string; recordedAt: string; label?: string}[],
): ComparisonChoice[] {
  const seen = new Set<string>();
  const choices: ComparisonChoice[] = [];
  for (const entry of entries) {
    if (typeof entry.id !== 'string' || !entry.id || seen.has(entry.id)) {continue;}
    seen.add(entry.id);
    const name = (entry.label || '').trim();
    const when = new Date(entry.recordedAt);
    const readableTime = Number.isNaN(when.getTime()) ? entry.recordedAt : when.toLocaleString();
    choices.push({id: `checkpoint:${entry.id}`, label: `Checkpoint · ${name || readableTime}`});
  }
  choices.push({id: 'current', label: 'Current file'});
  return choices;
}

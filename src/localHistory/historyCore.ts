import { createHash } from 'node:crypto';

export type CheckpointReason = 'opened' | 'edit-idle' | 'saved' | 'external-change' | 'manual' | 'before-restore' | 'restored' | 'renamed';
export interface FileCheckpoint {
  id: string;
  fileUri: string;
  recordedAt: string;
  hash: string;
  byteSize: number;
  reason: CheckpointReason;
  label?: string;
  annotationIds: string[];
  groupId?: string;
  originalFileUri?: string;
}
export interface FileHistoryInfo { fileUri: string; relativePath: string; count: number; latest: string; }
export interface HistoryIndex { version: 1; checkpoints: FileCheckpoint[]; }
export const EMPTY_HISTORY: HistoryIndex = { version: 1, checkpoints: [] };
export const hashBuffer = (input: Uint8Array | string): string => createHash('sha256').update(input).digest('hex');

/** Save only meaningful content transitions; manual bookmarks can refer to an existing blob. */
export function appendCheckpoint(
  index: HistoryIndex, entry: FileCheckpoint, maxPerFile: number, maxTotal = 2000
): { index: HistoryIndex; added: boolean } {
  const previous = [...index.checkpoints].reverse().find(x => x.fileUri === entry.fileUri);
  if (previous?.hash === entry.hash && entry.reason !== 'manual' && entry.reason !== 'before-restore' && entry.reason !== 'renamed') {
    return { index, added: false };
  }
  const next = [...index.checkpoints, entry];
  const byFile = new Map<string, number>();
  const retained: FileCheckpoint[] = [];
  for (let i = next.length - 1; i >= 0; i--) {
    const item = next[i];
    const n = byFile.get(item.fileUri) || 0;
    if (n >= maxPerFile || retained.length >= maxTotal) { continue; }
    retained.push(item);
    byFile.set(item.fileUri, n + 1);
  }
  retained.reverse();
  return { index: { version: 1, checkpoints: retained }, added: true };
}

export function isEligibleRelativeFile(relativePath: string): boolean {
  const segments = relativePath.replace(/\\/g, '/').split('/');
  if (segments.some(segment => /^(\.git|\.hg|\.svn|node_modules|dist|out|build|coverage|\.next|\.venv|venv|target|vendor|\.idea)$/i.test(segment))) { return false; }
  const filename = segments[segments.length - 1] || '';
  if (!filename || /^(\.env($|\.)|id_rsa|id_ed25519|credentials($|\.)|secrets?($|\.)|\.npmrc|\.pypirc|\.netrc|\.git-credentials)/i.test(filename)) { return false; }
  if (/\.(pem|key|p12|pfx|jks|keystore|db|sqlite|sqlite3|log|lock|map|min\.js|zip|gz|png|jpg|jpeg|gif|pdf|exe|dll|class|pyc|wasm)$/i.test(filename)) { return false; }
  return /\.(ts|tsx|js|jsx|mjs|cjs|py|java|cpp|cc|c|h|hpp|cs|go|rs|rb|php|swift|kt|kts|dart|vue|svelte|html|css|scss|less|json|jsonc|yaml|yml|toml|md|txt|sh|bat|ps1|sql|xml|gradle|properties)$/i.test(filename) || /^(Dockerfile|Makefile|README|CMakeLists\.txt)$/i.test(filename);
}

export function safeHistoryIndex(input: unknown): HistoryIndex {
  if (!input || typeof input !== 'object' || (input as { version?: unknown }).version !== 1) { return { version: 1, checkpoints: [] }; }
  const rows = (input as { checkpoints?: unknown }).checkpoints;
  if (!Array.isArray(rows)) { return { version: 1, checkpoints: [] }; }
  const checkpoints: FileCheckpoint[] = [];
  for (const x of rows) {
    if (!x || typeof x !== 'object') { continue; }
    const row = x as Partial<FileCheckpoint>;
    if (typeof row.id !== 'string' || typeof row.fileUri !== 'string' || typeof row.recordedAt !== 'string' || typeof row.hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.hash) || typeof row.byteSize !== 'number' || !Array.isArray(row.annotationIds)) { continue; }
    checkpoints.push({ id: row.id, fileUri: row.fileUri, recordedAt: row.recordedAt, hash: row.hash, byteSize: row.byteSize, reason: row.reason || 'external-change', label: typeof row.label === 'string' ? row.label : undefined, annotationIds: row.annotationIds.filter((a): a is string => typeof a === 'string').slice(0, 100), groupId: typeof row.groupId === 'string' ? row.groupId : undefined, originalFileUri: typeof row.originalFileUri === 'string' ? row.originalFileUri : undefined });
  }
  return { version: 1, checkpoints };
}

/** Preserve file histories when a file or containing directory is renamed. */
export function relocateUri(value: string, oldUri: string, newUri: string): string | undefined {
  if (value === oldUri) {return newUri;}
  if (value.startsWith(`${oldUri}/`)) {return newUri + value.slice(oldUri.length);}
  return undefined;
}

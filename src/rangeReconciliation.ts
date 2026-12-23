import { diffArrays } from 'diff';

/**
 * Relocate annotations after a whole-file rewrite using surviving code, not the
 * replacement edit's broad span. Fail closed if the code cannot be identified.
 * Line indexes are zero based; character-level selection is intentionally not
 * inferred from a rewrite that may have changed arbitrary formatting.
 */
export interface LineSpan { startLine: number; endLine: number }
export interface Relocation { status: 'tracked' | 'needs-relink'; ranges: LineSpan[]; matchedLines: number; candidateLines: number }

function significantLines(content: string): Array<{line: number; key: string}> {
  const rows: Array<{line:number;key:string}> = [];
  let inBlockComment = false;
  content.split(/\r?\n/).forEach((line, index) => {
    // This is a conservative anchor matcher, not a language parser. We only
    // accept surviving code text; we never invent provenance for changed code.
    let code = '';
    for (let i = 0; i < line.length; i++) {
      if (inBlockComment) {
        if (line.startsWith('*/', i)) {inBlockComment = false; i++;}
        continue;
      }
      if (line.startsWith('/*', i)) {inBlockComment = true; i++; continue;}
      if (line.startsWith('//', i)) {break;}
      code += line[i];
    }
    const key = code.replace(/\s+/g, '').trim();
    // Exclude blank lines and structural punctuation that recurs everywhere.
    if (key.replace(/[^\p{L}\p{N}_]/gu, '').length >= 3) {rows.push({line:index,key});}
  });
  return rows;
}

export function relocateAfterRewrite(before: string, after: string, ranges: readonly LineSpan[]): Relocation {
  const oldRows = significantLines(before);
  const newRows = significantLines(after);
  if (!oldRows.length || !newRows.length || !ranges.length) {
    return {status:'needs-relink', ranges:[], matchedLines:0, candidateLines:0};
  }
  const mapping = new Map<number,number>();
  let oldIndex = 0; let newIndex = 0;
  for (const part of diffArrays(oldRows.map(x=>x.key), newRows.map(x=>x.key))) {
    if (part.added) {newIndex += part.value.length;}
    else if (part.removed) {oldIndex += part.value.length;}
    else {
      for (let j=0;j<part.value.length;j++) {
        mapping.set(oldRows[oldIndex+j].line, newRows[newIndex+j].line);
      }
      oldIndex += part.value.length;
      newIndex += part.value.length;
    }
  }
  const relocated: LineSpan[] = [];
  let matchedLines = 0; let candidateLines = 0;
  for (const range of ranges) {
    const owned = oldRows.filter(x => x.line >= range.startLine && x.line <= range.endLine);
    const matched = owned.map(x => mapping.get(x.line)).filter((x):x is number=>typeof x==='number');
    candidateLines += owned.length;
    matchedLines += matched.length;
    if (!matched.length || matched.length < Math.ceil(owned.length * 0.5)) {
      return {status:'needs-relink',ranges:[],matchedLines,candidateLines};
    }
    let startLine = Math.min(...matched), endLine = Math.max(...matched);
    // Preserve adjacent structural punctuation (e.g. a closing brace) when its
    // exact line survives next to an anchored code line. Exclude removed comments.
    const oldPhysical = before.split(/\r?\n/);
    const newPhysical = after.split(/\r?\n/);
    const oldMatched = owned.filter(x => mapping.has(x.line));
    const lastOld = oldMatched[oldMatched.length-1]?.line;
    const firstOld = oldMatched[0]?.line;
    if (lastOld !== undefined) {
      let cursor = endLine;
      for (let oldLine = lastOld+1; oldLine<=range.endLine && oldLine<oldPhysical.length;oldLine++) {
        const key = oldPhysical[oldLine].trim();
        if (!key || !/^[{}()[\];,]+$/.test(key)) {break;}
        if (newPhysical[cursor+1]?.trim() !== key) {break;}
        endLine = ++cursor;
      }
    }
    if (firstOld !== undefined) {
      let cursor = startLine;
      for (let oldLine = firstOld-1;oldLine>=range.startLine;oldLine--) {
        const key = oldPhysical[oldLine].trim();
        if (!key || !/^[{}()[\];,]+$/.test(key)) {break;}
        if (newPhysical[cursor-1]?.trim() !== key) {break;}
        startLine = --cursor;
      }
    }
    if (endLine - startLine > Math.max(12, (range.endLine-range.startLine+1)*2)) {
      return {status:'needs-relink',ranges:[],matchedLines,candidateLines};
    }
    relocated.push({startLine,endLine});
  }
  return {status:'tracked',ranges:relocated,matchedLines,candidateLines};
}

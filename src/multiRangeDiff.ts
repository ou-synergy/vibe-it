import { diffArrays } from 'diff';

export type RelativeChangedLineRange = { startLine: number; endLine: number };

function splitCodeLines(text: string): string[] {
	if (!text.length) { return []; }
	const lines = text.split(/\r?\n/);
	if (text.endsWith('\n')) { lines.pop(); }
	return lines;
}

/**
 * Returns only the line runs that exist in the final text and were added or
 * modified relative to the original text. Unchanged lines between separate
 * edits are never included. Pure deletions produce no annotation range.
 *
 * jsdiff's Myers diff avoids the previous quadratic LCS size fallback that
 * could collapse large-file edits into one broad bounding range.
 */
export function changedLineRuns(oldText: string, newText: string): RelativeChangedLineRange[] {
	const oldLines = splitCodeLines(oldText);
	const newLines = splitCodeLines(newText);
	if (!newLines.length) { return []; }

	const parts = diffArrays(oldLines, newLines);
	const runs: RelativeChangedLineRange[] = [];
	let newLine = 0;

	for (const part of parts) {
		const values = part.value as string[];
		if (part.removed) {
			continue;
		}
		if (part.added) {
			if (values.length) {
				const next = { startLine: newLine, endLine: newLine + values.length - 1 };
				const previous = runs[runs.length - 1];
				if (previous && next.startLine <= previous.endLine + 1) {
					previous.endLine = Math.max(previous.endLine, next.endLine);
				} else {
					runs.push(next);
				}
			}
			newLine += values.length;
			continue;
		}
		newLine += values.length;
	}

	return runs
		.map((run) => {
			let startLine = run.startLine;
			let endLine = run.endLine;
			while (startLine <= endLine && !newLines[startLine]?.trim()) { startLine += 1; }
			while (endLine >= startLine && !newLines[endLine]?.trim()) { endLine -= 1; }
			return { startLine, endLine };
		})
		.filter((run) => run.startLine <= run.endLine);
}

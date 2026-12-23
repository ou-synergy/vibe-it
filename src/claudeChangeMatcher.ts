/** Pure Claude Write/Edit/MultiEdit replay. It never guesses authorship. */
export function matchesClaudeRecordedChange(beforeText: string, afterText: string, toolName: string, input: Record<string, unknown>): boolean {
  const normalize = (value: string): string => value.replace(/\r\n?/g, '\n');
  const before = normalize(beforeText);
  const after = normalize(afterText);
  let expected = before;
  if (toolName === 'Write') {
    if (typeof input.content !== 'string') { return false; }
    expected = normalize(input.content);
  } else if (toolName === 'Edit' || toolName === 'MultiEdit') {
    const edits = toolName === 'MultiEdit' ? input.edits : [input];
    if (!Array.isArray(edits) || !edits.length) { return false; }
    for (const edit of edits) {
      if (!edit || typeof edit.old_string !== 'string' || typeof edit.new_string !== 'string' || !edit.old_string) { return false; }
      const oldString = normalize(edit.old_string);
      const replacement = normalize(edit.new_string);
      if (!expected.includes(oldString)) { return false; }
      // Without replace_all an ambiguous old_string must not silently match
      // one of multiple identical regions and claim the result was verified.
      expected = edit.replace_all === true ? expected.split(oldString).join(replacement) : expected.replace(oldString, replacement);
    }
  } else { return false; }
  return expected !== before && expected === after;
}

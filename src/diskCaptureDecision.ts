/** Pure decision for comparing observed disk contents. No authorship inference. */
export function planObservedDiskCapture(previous: string | undefined, current: string, createdEvent: boolean): {before: string; after: string} | undefined {
  // An unobserved pre-existing file cannot be safely treated as a newly
  // AI-generated file: its contents may have been written by anyone.
  if (previous === undefined && !createdEvent) {return undefined;}
  const before = previous ?? '';
  if (before === current) {return undefined;}
  return {before, after: current};
}

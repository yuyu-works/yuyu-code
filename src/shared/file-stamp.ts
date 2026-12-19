// Tells a file that was put back from an older backup from the one sync last read. Each write of
// a synced file carries a stamp later than the one before; an edit by hand leaves it as it is.

/** The key at the top of the file. Versions that do not know it ignore it. */
const STAMP_KEY = 'savedAt'

/** The last stamp this process read from or gave each file. */
const last = new Map<string, number>()

/** The stamp in a parsed file, or 0 for one without. */
export function stampOf(value: unknown): number {
  const stamp = (value as Record<string, unknown> | null)?.[STAMP_KEY]
  return typeof stamp === 'number' && Number.isSafeInteger(stamp) ? stamp : 0
}

/** Notes the stamp of a file that was read, so that the next write gets a later one. */
export function noteStamp(path: string, value: unknown): void {
  const stamp = stampOf(value)
  if (stamp > 0) last.set(path, stamp)
}

/** What to write to the file for `value`, also later than the last write if the clock is not. */
export function stamped<T extends object>(path: string, value: T): T & Record<string, unknown> {
  const stamp = Math.max(Date.now(), (last.get(path) ?? 0) + 1)
  last.set(path, stamp)
  return { ...value, [STAMP_KEY]: stamp }
}

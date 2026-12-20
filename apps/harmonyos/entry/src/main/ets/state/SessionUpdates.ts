export function withSessionChanges<T extends object>(session: T, changes: Partial<T>): T {
  return { ...session, ...changes };
}

export function withThread<T>(
  threads: Record<string, T>,
  sessionId: string,
  thread: T
): Record<string, T> {
  return { ...threads, [sessionId]: thread };
}

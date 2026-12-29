// A failed read must not hold up unrelated registrations or schedules. PluginStorage wraps
// filesystem errors, but a corrupt record has no retryable cause and must be left alone.
const TRANSIENT = new Set([
  'EBUSY',
  'ETXTBSY',
  'EINTR',
  'EAGAIN',
  'EMFILE',
  'ENFILE',
  'EIO',
  'EACCES',
  'EPERM',
  'ETIMEDOUT',
])

export class PluginRestores {
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>()
  private disposed = false

  constructor(private readonly log: (message: string) => void) {}

  async run(
    key: string,
    restore: () => Promise<void>,
    retry = restore,
    delay = 2_000,
  ): Promise<void> {
    if (this.disposed) return
    clearTimeout(this.pending.get(key))
    this.pending.delete(key)
    try {
      await restore()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`Could not restore ${key}: ${message}`)
      const cause = error instanceof Error ? (error.cause ?? error) : error
      if (!TRANSIENT.has((cause as NodeJS.ErrnoException)?.code ?? '') || this.disposed) return
      if (this.pending.has(key)) return
      const timer = setTimeout(
        () => void this.run(key, retry, retry, Math.min(delay * 2, 60_000)),
        delay,
      )
      timer.unref?.()
      this.pending.set(key, timer)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
  }
}

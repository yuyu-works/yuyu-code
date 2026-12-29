import type { Logger } from '../log'
import type { SessionStore } from './session-store'
import { removeInstanceStorage } from './storage'

/** Keep only directory keys, never trust records or credentials, after removal. */
export class ServerCleanup {
  readonly pending = new Set<string>()
  readonly failed = new Set<string>()

  constructor(
    private readonly userDataPath: string,
    private readonly store: SessionStore,
    private readonly save: () => Promise<void>,
    private readonly log: Logger,
  ) {}

  async resume(keys: readonly string[]): Promise<void> {
    // A successful first cleanup must not drop the remaining keys from the registry.
    for (const key of keys) this.pending.add(key)
    for (const key of [...this.pending]) await this.finish(key)
  }

  async finish(key: string): Promise<boolean> {
    if (!this.pending.has(key)) return true
    try {
      // Wait for sign-in writes. Code copies live separately and need their own confirmation.
      await this.store.exclusive(key, () => removeInstanceStorage(this.userDataPath, key))
      this.pending.delete(key)
      await this.save()
      this.failed.delete(key)
      return true
    } catch {
      // The directory may be gone but its marker still on disk. Repeating either step is safe.
      this.pending.add(key)
      this.failed.add(key)
      this.log.warn('Could not finish clearing company server data. Will retry before reuse.')
      return false
    }
  }
}

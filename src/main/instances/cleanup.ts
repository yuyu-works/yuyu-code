import type { SavedInstanceRecord } from '@shared/instances'
import type { Logger } from '../log'
import type { SessionStore } from './session-store'
import { removeInstanceStorage, type InstanceRegistryFile } from './storage'

/** Keep the installation ID and directory key, never trust records or credentials. */
export class ServerCleanup {
  readonly failed = new Set<string>()
  private pending = new Set<string>()
  private directories = new Map<string, string>()

  constructor(
    private readonly userDataPath: string,
    private readonly store: SessionStore,
    private readonly save: () => Promise<void>,
    private readonly log: Logger,
    private readonly invalidate?: (key: string) => Promise<void> | undefined,
  ) {}

  records() {
    return {
      ...(this.pending.size && { pendingRemovals: [...this.pending] }),
      ...(this.directories.size && { previousDirectories: Object.fromEntries(this.directories) }),
    }
  }

  async resume(registry: InstanceRegistryFile): Promise<void> {
    this.directories = new Map(Object.entries(registry.previousDirectories ?? {}))
    // A successful first cleanup must not drop the remaining keys from the registry.
    this.pending = new Set(registry.pendingRemovals)
    for (const key of [...this.pending]) await this.finish(key)
  }

  /** Record address changes without deleting anything until the installation is removed. */
  async replace(replaced: SavedInstanceRecord[], current: SavedInstanceRecord): Promise<void> {
    const before = new Map(this.directories)
    for (const { storageKey, id } of replaced) this.directories.set(storageKey, id)
    this.directories.delete(current.storageKey)
    try {
      await this.save()
    } catch (error) {
      this.directories = before
      throw error
    }
  }

  /** The list change and every directory it covers must survive a restart together. */
  async register(target: SavedInstanceRecord): Promise<void> {
    const before = new Set(this.pending)
    this.directories.set(target.storageKey, target.id)
    for (const [key, id] of this.directories) {
      if (id === target.id) this.pending.add(key)
    }
    try {
      await this.save()
    } catch (error) {
      this.directories.delete(target.storageKey)
      this.pending = before
      throw error
    }
  }

  /** An older registry may have a pending key without an installation ID. */
  async finishInstallation({ id, storageKey }: SavedInstanceRecord): Promise<boolean> {
    let done = true
    for (const key of [...this.pending]) {
      if (key !== storageKey && this.directories.get(key) !== id) continue
      if (!(await this.finish(key))) done = false
    }
    return done
  }

  private async finish(key: string): Promise<boolean> {
    const id = this.directories.get(key)
    try {
      await this.invalidate?.(key)
      // Wait for sign-in writes. Code copies live separately and need their own confirmation.
      await this.store.exclusive(key, () => removeInstanceStorage(this.userDataPath, key))
      this.pending.delete(key)
      this.directories.delete(key)
      await this.save()
      this.failed.delete(key)
      return true
    } catch {
      // The directory may be gone but its marker still on disk. Repeating either step is safe.
      this.pending.add(key)
      if (id) this.directories.set(key, id)
      this.failed.add(key)
      this.log.warn('Could not finish clearing company server data. Will retry before reuse.')
      return false
    }
  }
}

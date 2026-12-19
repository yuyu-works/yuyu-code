// 0.2.1 kept a provider and its key in separate sync records. Check the old records before
// the first request, even if the user is offline or has since turned sync off.

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

interface LegacyState {
  items: Record<string, unknown>
  conflicts: { itemId: string }[]
  vaultGeneration: number
  lastSyncAt: number | null
}

async function directories(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(path, entry.name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Neither the writer of a provider nor a conflict choice binds the stored key.
 * 0.2.1 rewrote the device ID even for a rename or an automatic model refresh.
 * Leave local-only providers alone. For synced ones, only the sync manager can
 * check the actual key against a recorded checksum and its authorized origins.
 */
export async function legacyKeysToHold(
  root: string,
  providers: ReadonlyMap<string, unknown>,
): Promise<Set<string>> {
  const hold = new Set<string>()
  try {
    for (const account of await directories(join(root, 'sync'))) {
      for (const dir of [account, ...(await directories(join(account, 'backends')))]) {
        const raw = await readFile(join(dir, 'state.json'), 'utf8').catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
          },
        )
        if (raw === null) continue
        const state = JSON.parse(raw) as LegacyState
        // Resetting a vault cleared its history but left the local keys intact.
        if (state.vaultGeneration > 0 && state.lastSyncAt === null) return new Set(providers.keys())
        const conflicts = new Set(state.conflicts.map(({ itemId }) => itemId))
        for (const id of providers.keys()) {
          const provider = 'model-provider:' + id
          const key = 'provider-key:' + id
          if (
            Object.hasOwn(state.items, 'optional\0' + provider) ||
            Object.hasOwn(state.items, 'secrets\0' + key) ||
            conflicts.has(provider) ||
            conflicts.has(key)
          )
            hold.add(id)
        }
      }
    }
  } catch {
    // An unreadable history cannot establish that a key belongs at its current address.
    return new Set(providers.keys())
  }
  return hold
}

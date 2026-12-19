// 0.2.1 kept a provider and its key in separate sync records. Check the old records before
// the first request, even if the user is offline or has since turned sync off.

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SyncConflictCopy } from '@shared/config-sync'
import type { ProviderEndpoints } from '@shared/providers'
import { isGivenFor, keyOriginsOf } from '@shared/yuyu/key-origins'

interface LegacyItem {
  record: {
    deviceId: string
    checksum: string
    deleted: boolean
    updatedAt: number
    value?: { endpoints?: unknown }
  }
  keyOrigins?: string[]
}

interface LegacyState {
  items: Record<string, LegacyItem>
  conflicts: SyncConflictCopy[]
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

function unverified(
  state: LegacyState,
  deviceId: string | undefined,
  id: string,
  endpoints: ProviderEndpoints,
): boolean {
  const providerId = 'model-provider:' + id
  const keyId = 'provider-key:' + id
  const provider = state.items['optional\0' + providerId]?.record
  const key = state.items['secrets\0' + keyId]
  if (!provider && !key) return false
  if (key?.keyOrigins) return !key.keyOrigins.length || !isGivenFor(key.keyOrigins, endpoints)
  if (!deviceId || !provider || provider.deleted || provider.deviceId !== deviceId) return true
  if (key && (key.record.deleted || key.record.deviceId !== deviceId)) return true
  const agrees = (value: unknown): boolean => {
    const origins = keyOriginsOf((value as { endpoints?: unknown } | null)?.endpoints)
    return origins.length > 0 && isGivenFor(origins, endpoints)
  }
  if (!agrees(provider.value)) return true
  // Resolving either card marked its record as local, even when taking the remote side.
  // A different address on the chosen key's side disproves that apparent local pairing.
  const address = state.conflicts.findLast((item) => item.resolved && item.itemId === providerId)
  const secret = state.conflicts.findLast((item) => item.resolved && item.itemId === keyId)
  if (
    address &&
    !agrees(address.localValue) &&
    (!key || key.record.updatedAt <= address.detectedAt)
  )
    return true
  if (!secret || !key) return false
  if (secret.localChecksum === key.record.checksum) return !address || !agrees(address.localValue)
  if (secret.remoteChecksum === key.record.checksum) return true
  return false
}

/** Only the installation ID and the two records' metadata are needed, never the key store. */
export async function legacyKeysToHold(
  root: string,
  providers: ReadonlyMap<string, { endpoints: ProviderEndpoints }>,
): Promise<Set<string>> {
  const hold = new Set<string>()
  try {
    const accounts = await directories(join(root, 'sync'))
    if (!accounts.length) return hold
    const device = await readFile(join(root, 'remote', 'device-id.json'), 'utf8').catch(() => '')
    const deviceId = device ? JSON.parse(device).deviceId : undefined
    for (const account of accounts) {
      for (const dir of [account, ...(await directories(join(account, 'backends')))]) {
        const raw = await readFile(join(dir, 'state.json'), 'utf8').catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
          },
        )
        if (raw === null) continue
        const state = JSON.parse(raw) as LegacyState
        for (const [id, { endpoints }] of providers) {
          if (unverified(state, deviceId, id, endpoints)) hold.add(id)
        }
      }
    }
  } catch {
    // An unreadable history cannot establish that a key belongs at its current address.
    return new Set(providers.keys())
  }
  return hold
}

// The paired devices while the remote host does not serve them: main reads and changes the
// remote host's device and activity files itself, so Settings lists, renames and removes devices
// with remote access off.

import { join } from 'node:path'
import { HOSTS_FILE } from '@shared/remote/hosts'
import type { ActivityActor, DeviceActivity } from '@shared/remote/activity'
import { normalizeDeviceName, type PairedDevice } from '@shared/remote/device'
import type { LogFn } from '../agent-host/storage'
import { ActivityLog } from '../remote-host/activity'
import { DeviceStore } from '../remote-host/devices'
import { HostStore } from '../remote-host/hosts'
import { readJsonFile } from './json-file'

/** With remote access off, no worker would otherwise open an unreadable list. */
export async function hasStoredHosts(dir: string, log: LogFn): Promise<boolean> {
  const read = await readJsonFile(join(dir, ...HOSTS_FILE))
  if (read.kind === 'missing') return false
  if (read.kind === 'failed') throw new Error(read.reason)
  const hosts = read.kind === 'ok' ? (read.value as { hosts?: unknown } | null)?.hosts : null
  if (Array.isArray(hosts)) return hosts.length > 0
  const store = await HostStore.load(dir, log)
  await store.release()
  if (!store.hasSnapshot) throw new Error('remote/hosts.json cannot be read')
  return store.list().length > 0
}

export interface StoredDevices {
  list(): PairedDevice[]
  /** False when there is no such device or nothing of the name is left once cleaned up. */
  rename(id: string, name: string, by?: ActivityActor): Promise<boolean>
  remove(id: string): Promise<boolean>
  /** Newest first. */
  activity(id: string): DeviceActivity[]
  /** Finish the last write and hand the device files to the remote host. */
  release(): Promise<void>
}

export async function loadStoredDevices(userDataPath: string, log: LogFn): Promise<StoredDevices> {
  const [paired, events] = await Promise.allSettled([
    DeviceStore.load(userDataPath, log),
    ActivityLog.load(userDataPath, log),
  ])
  if (paired.status === 'rejected') {
    if (events.status === 'fulfilled') await events.value.release()
    throw paired.reason
  }
  const devices = paired.value
  if (events.status === 'rejected') {
    await devices.release()
    throw events.reason
  }
  const activity = events.value
  return {
    list: () => devices.list(),
    async rename(id, name, by = 'owner') {
      const kept = normalizeDeviceName(name)
      const before = devices.get(id)
      if (!kept || !before) return false
      if (kept === before.name) return true
      if (!(await devices.rename(id, kept, by))) return false
      activity.record(id, { kind: 'renamed', from: before.name, to: kept, by })
      await activity.flush()
      return true
    },
    async remove(id) {
      if (!(await devices.remove(id))) return false
      activity.record(id, { kind: 'removed', by: 'owner' })
      await activity.flush()
      return true
    },
    activity: (id) => activity.list(id),
    release: async () => {
      await Promise.all([devices.release(), activity.release()])
    },
  }
}

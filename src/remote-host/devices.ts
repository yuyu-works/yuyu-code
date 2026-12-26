// `remote/devices.json`: the devices paired with this computer, which the remote host owns, and
// the keys of the devices removed, so one that comes back hears why it can no longer connect. Main
// adds and removes them; the remote host reads them for each handshake and notes each connection.
// Each device keeps its notifications there too, its push target and its choices, which go with it
// when it is removed and never leave the remote host.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isAccountId } from '@shared/remote/protocol'
import {
  DEVICE_ID,
  deviceId,
  isDeviceField,
  isDeviceModel,
  isDeviceName,
  type NewDevice,
  type PairedDevice,
} from '@shared/remote/device'
import { parseDevicePush, type DevicePush } from '@shared/remote/push'
import { DamagedRecords } from '../agent-host/damaged-records'
import { JsonFile, type LogFn, type Migration } from '../agent-host/storage'

const DEVICES_VERSION = 1
const DEVICES_MIGRATIONS: Readonly<Record<number, Migration>> = {}
const MAX_DEVICES = 1000
const MAX_REMOVED = 1000

/** A device removed by the owner or for not being seen, whose key the host still recognizes. */
export interface RemovedDevice {
  id: string
  /** Its X25519 public key, in base64. */
  publicKey: string
  removedAt: number
  /** Expiring an inbound grant must not revoke the other direction. */
  expired?: true
}

/** A device as the file keeps it: with its notifications once it set any. */
type StoredDevice = PairedDevice & { push?: DevicePush }

interface DevicesFile {
  version: 1
  devices: StoredDevice[]
  /** Oldest first; absent in files written before removed devices were kept. */
  removed?: RemovedDevice[]
}

const KEY_BYTES = 32

/** The 32 bytes of an X25519 public key in base64, or null when the text is not one. */
export function publicKeyBytes(text: unknown): Uint8Array | null {
  if (typeof text !== 'string') return null
  const bytes = Buffer.from(text, 'base64')
  // Only the canonical text of 32 bytes, so one key always has one entry.
  if (bytes.length !== KEY_BYTES || bytes.toString('base64') !== text) return null
  return new Uint8Array(bytes)
}

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const validLink = (kind: string, hostId: unknown): hostId is string =>
  kind === 'desktop' && typeof hostId === 'string' && DEVICE_ID.test(hostId)

function parseDevice(value: unknown): StoredDevice | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, publicKey, name, kind, platform, model, addedAt, lastConnectedAt, push, account } =
    value as Record<string, unknown>
  if (typeof id !== 'string' || publicKeyBytes(publicKey) === null) return null
  if (!isDeviceName(name) || !isDeviceField(kind) || !isDeviceField(platform)) return null
  // Devices paired before models were kept have none.
  const kept = model ?? ''
  if (!isDeviceModel(kept)) return null
  if (!isTime(addedAt) || !(lastConnectedAt === null || isTime(lastConnectedAt))) return null
  // Devices kept before accounts were noted have none until their next hello.
  const accountId = account ?? null
  if (accountId !== null && !isAccountId(accountId)) return null
  const { twoWayHostId, pairingName } = value as Record<string, unknown>
  if (twoWayHostId !== undefined && !validLink(kind, twoWayHostId)) return null
  // Notifications that do not read are dropped, not the device: it sets them again.
  const notifications = push === undefined ? null : parseDevicePush(push)
  return {
    id,
    publicKey: publicKey as string,
    name,
    kind,
    platform,
    model: kept,
    addedAt,
    lastConnectedAt,
    account: accountId,
    ...(twoWayHostId ? { twoWayHostId } : {}),
    ...(isDeviceName(pairingName) ? { pairingName } : {}),
    ...(notifications ? { push: notifications } : {}),
  }
}

function parseRemoved(value: unknown): RemovedDevice | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, publicKey, removedAt, expired } = value as Record<string, unknown>
  if (typeof id !== 'string' || publicKeyBytes(publicKey) === null || !isTime(removedAt)) {
    return null
  }
  return { id, publicKey: publicKey as string, removedAt, ...(expired === true ? { expired } : {}) }
}

async function parseDevicesFile(
  data: Record<string, unknown>,
  damaged: (record: unknown) => void,
): Promise<DevicesFile | string> {
  if (!Array.isArray(data.devices) || data.devices.length > MAX_DEVICES) {
    return 'devices is not a list'
  }
  const listed = data.removed === undefined ? [] : data.removed
  if (!Array.isArray(listed) || listed.length > MAX_REMOVED) return 'removed is not a list'
  const denied = new Set<string>()
  const removed: RemovedDevice[] = []
  for (const item of listed) {
    const entry = parseRemoved(item)
    const raw = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : null
    const key = publicKeyBytes(raw?.publicKey)
    if (!key) {
      damaged(item)
      if (typeof raw?.id === 'string') denied.add(raw.id)
      continue
    }
    const id = await deviceId(key)
    denied.add(id)
    if (entry?.id === id) removed.push(entry)
    else {
      damaged(item)
      // Keep only a denial for the key. Never use a malformed id to look up a live grant.
      removed.push({ id, publicKey: Buffer.from(key).toString('base64'), removedAt: 0 })
    }
  }
  const devices: StoredDevice[] = []
  for (const item of data.devices) {
    const device = parseDevice(item)
    const key = device && publicKeyBytes(device.publicKey)
    if (!device || !key || denied.has(device.id) || (await deviceId(key)) !== device.id) {
      damaged(item)
      continue
    }
    devices.push(device)
  }
  return { version: 1, devices, removed }
}

// A readable key stays denied even if the removal's other fields were lost.
async function removalsUnknown(ledger: DamagedRecords): Promise<boolean> {
  const copies = ledger.deviceCopies()
  if (copies === null) return true
  for (const file of copies) {
    try {
      const { devices, removed = [] } = JSON.parse(await readFile(file, 'utf8')) as Record<
        string,
        unknown
      >
      if (!Array.isArray(devices) || devices.length > MAX_DEVICES) return true
      if (
        !Array.isArray(removed) ||
        removed.length > MAX_REMOVED ||
        removed.some((entry) => !publicKeyBytes(entry?.publicKey))
      ) {
        return true
      }
    } catch {
      return true
    }
  }
  return false
}

export class DeviceStore {
  private readonly byId = new Map<string, PairedDevice>()
  // Never include an uncommitted grant in an unrelated snapshot. The store has
  // one writer, so later mutations only need to wait for the current approval.
  private pendingAdd: { device: PairedDevice; write: Promise<boolean> } | null = null
  // A return connection can finish the handshake, but is neither listed nor
  // persisted nor reusable for another handshake until its own commit arrives.
  private provisional: string | null = null
  private deferredSave = false
  // Updating a name or last-seen time keeps the generation. A new approval never does.
  private readonly grants = new WeakMap<PairedDevice, symbol>()
  // Only groups that started without stable trust need tracking. A later approval
  // invalidates exclusive ownership even when all approvals end up abandoned.
  private readonly pairings = new Map<string, { owner?: symbol; active: Set<symbol> }>()
  private readonly removalWrites = new Map<RemovedDevice, Promise<boolean> | false>()
  private readonly byKey = new Map<string, PairedDevice>()
  /** Each device's notifications, kept apart so they never leave with the device list. */
  private readonly pushById = new Map<string, DevicePush>()
  /** In the order they were removed, so the first is the oldest. */
  private readonly removedByKey = new Map<string, RemovedDevice>()

  private constructor(
    private readonly file: JsonFile<DevicesFile>,
    private readonly ledger: DamagedRecords,
    devices: StoredDevice[],
    removed: RemovedDevice[],
    readonly requiresConfirmation: boolean,
    private readonly now: () => number,
  ) {
    for (const { push, ...device } of devices) {
      this.put(device)
      if (push) this.pushById.set(device.id, push)
    }
    for (const entry of removed) this.removedByKey.set(entry.publicKey, entry)
    // Writes are serialized. Once a removal failed, the next successful snapshot
    // including that exact tombstone makes the subsequent reconnect answer durable.
    file.onWrite(({ ok }) => {
      if (!ok) return
      for (const [entry, write] of this.removalWrites) {
        if (write === false && this.pendingAdd?.device.id !== entry.id)
          this.removalWrites.delete(entry)
      }
    })
  }

  static async load(userDataPath: string, log: LogFn, now = Date.now): Promise<DeviceStore> {
    const ledger = new DamagedRecords(userDataPath, log, 'devices')
    const file = new JsonFile<DevicesFile>({
      file: path.join(userDataPath, 'remote', 'devices.json'),
      version: DEVICES_VERSION,
      migrations: DEVICES_MIGRATIONS,
      parse: parseDevicesFile,
      onDamaged: (damage) => ledger.note('devices', damage),
      empty: () => ({ version: 1, devices: [], removed: [] }),
      log,
    })
    try {
      await ledger.load()
      const { devices, removed = [] } = await file.load()
      return new DeviceStore(
        file,
        ledger,
        devices,
        removed,
        file.readOnly || (await removalsUnknown(ledger)),
        now,
      )
    } catch (error) {
      try {
        await ledger.release(file)
      } catch (cleanup) {
        log('error', `Could not release paired devices: ${String(cleanup)}`)
      } finally {
        ledger.discard(file)
      }
      throw error
    }
  }

  list(): PairedDevice[] {
    return [...this.byId.values()].filter((device) => device.id !== this.provisional)
  }

  get(id: string): PairedDevice | null {
    return this.byId.get(id) ?? null
  }

  isCurrent(device: PairedDevice): boolean {
    const current = this.get(device.id)
    return current !== null && this.grants.get(current) === this.grants.get(device)
  }

  /** A pending approval or even a new last-seen time invalidates a sweep candidate. */
  canSweep(device: PairedDevice): boolean {
    return this.get(device.id) === device && this.pendingAdd?.device.id !== device.id
  }

  async removalWritten(publicKey: string): Promise<boolean> {
    const entry = this.removedByKey.get(publicKey)
    if (!entry) return false
    const result = this.removalWrites.get(entry)
    return (
      (result === undefined || (await result)) &&
      this.removedByKey.get(publicKey) === entry &&
      this.pendingAdd?.device.id !== entry.id
    )
  }

  /** The paired device with this public key, or null for a key the host does not know. */
  withKey(publicKey: Uint8Array): PairedDevice | null {
    const device = this.byKey.get(Buffer.from(publicKey).toString('base64'))
    return device && device.id !== this.provisional ? device : null
  }

  /** The removed device with this public key, or null for a key not on the removed list. */
  removedWithKey(publicKey: Uint8Array): RemovedDevice | null {
    return this.removedByKey.get(Buffer.from(publicKey).toString('base64')) ?? null
  }

  /**
   * Pairs a device, replacing the entry of the same key and taking the key off the removed list;
   * null when the device is not valid. `store` is asked right before the device is kept, in the
   * same step, and with a false nothing changes.
   */
  add(device: NewDevice, owner?: symbol, store?: () => boolean): Promise<PairedDevice | null> {
    return this.prepare(device, owner, false, store)
  }

  stageReturn(device: NewDevice): Promise<PairedDevice | null> {
    return this.prepare(device, undefined, true)
  }

  private async prepare(
    device: NewDevice,
    owner: symbol | undefined,
    provisional: boolean,
    store?: () => boolean,
  ): Promise<PairedDevice | null> {
    const key = publicKeyBytes(device.publicKey)
    if (!key || !isDeviceName(device.name)) return null
    if (!isDeviceField(device.kind) || !isDeviceField(device.platform)) return null
    if (!isDeviceModel(device.model)) return null
    const account = device.account ?? null
    if (account !== null && !isAccountId(account)) return null
    if (this.file.readOnly) return null
    const before = this.byKey.get(device.publicKey)
    const removedBefore = this.removedByKey.get(device.publicKey)
    const id = await deviceId(key)
    while (this.pendingAdd) await this.pendingAdd.write
    if (this.file.readOnly) return null
    if (before && !this.isCurrent(before)) return null
    if (this.removedByKey.get(device.publicKey) !== removedBefore) return null
    if (!this.byId.has(id) && this.byId.size >= MAX_DEVICES) return null
    const current = this.byId.get(id)
    if (this.provisional === id || (provisional && (this.provisional || !device.twoWayHostId)))
      return null
    if (device.twoWayHostId !== undefined && (current || this.linked(device.twoWayHostId))) {
      return null
    }
    const twoWayHostId =
      device.twoWayHostId === undefined ? current?.twoWayHostId : device.twoWayHostId
    if (twoWayHostId !== undefined && !validLink(device.kind, twoWayHostId)) return null
    // Last, once nothing else can refuse the device: a true ends the request as added.
    if (store && !store()) return null
    const added: PairedDevice = {
      id,
      publicKey: device.publicKey,
      name: device.name,
      kind: device.kind,
      platform: device.platform,
      model: device.model,
      addedAt: this.now(),
      lastConnectedAt: null,
      account,
      ...(twoWayHostId ? { twoWayHostId } : {}),
    }
    if (provisional) {
      this.provisional = id
      this.put(added, true)
      return added
    }
    return this.persist(added, owner)
  }

  isProvisional(id: string): boolean {
    return this.provisional === id
  }

  async commitReturn(device: PairedDevice): Promise<boolean> {
    while (this.pendingAdd) await this.pendingAdd.write
    if (this.provisional !== device.id || !this.isCurrent(device)) return false
    const current = this.get(device.id)!
    return (await this.persist(current, undefined, current)) !== null
  }

  private linked(hostId: string): boolean {
    return [...this.byId.values()].some((device) => device.twoWayHostId === hostId)
  }

  async linkHost(device: PairedDevice, hostId: string): Promise<boolean> {
    while (this.pendingAdd) await this.pendingAdd.write
    if (
      this.file.readOnly ||
      this.isProvisional(device.id) ||
      !this.isCurrent(device) ||
      this.linked(hostId)
    )
      return false
    const current = this.get(device.id)!
    if (current.twoWayHostId || !validLink(current.kind, hostId)) return false
    const next = { ...current, twoWayHostId: hostId }
    return (await this.persist(next, undefined, current)) !== null
  }

  async unlinkHost(device: PairedDevice, hostId: string): Promise<boolean> {
    while (this.pendingAdd) await this.pendingAdd.write
    if (this.file.readOnly || this.isProvisional(device.id) || !this.isCurrent(device)) return false
    const current = this.get(device.id)!
    if (!current.twoWayHostId || current.twoWayHostId !== hostId) return false
    const next = { ...current }
    delete next.twoWayHostId
    return (await this.persist(next, undefined, current)) !== null
  }

  private async persist(
    added: PairedDevice,
    owner?: symbol,
    existingGrant?: PairedDevice,
  ): Promise<PairedDevice | null> {
    const { id } = added
    // Approval is not visible to handshakes or the owner until the write commits.
    // A removal can still invalidate the candidate synchronously.
    const push = existingGrant && this.pushById.get(id)
    this.save(push ? { ...added, push } : added)
    const write = this.file.flushWritten()
    this.pendingAdd = { device: added, write }
    const written = await write
    if (this.pendingAdd?.device !== added) return null
    this.pendingAdd = null
    if (!written) {
      // Supersede the failed snapshot before JsonFile's automatic retry.
      this.save()
      await this.file.flushWritten()
      return null
    }
    if (existingGrant) {
      // Keep renames and hello updates made while the link was being written.
      if (!this.isCurrent(existingGrant)) return null
      const updated = { ...this.get(id)! }
      if (added.twoWayHostId) updated.twoWayHostId = added.twoWayHostId
      else delete updated.twoWayHostId
      this.put(updated)
      if (this.provisional === id) {
        this.provisional = null
        const removed = this.removedByKey.get(updated.publicKey)
        if (removed) this.removalWrites.delete(removed)
        this.removedByKey.delete(updated.publicKey)
      }
      if (this.deferredSave) this.save()
      return updated
    }
    const group = this.pairings.get(id)
    if (!owner) this.pairings.delete(id)
    else if (!this.byId.has(id)) this.pairings.set(id, { owner, active: new Set([owner]) })
    else if (group) {
      group.owner = undefined
      group.active.add(owner)
    }
    this.put(added, true)
    this.pushById.delete(id)
    const removed = this.removedByKey.get(added.publicKey)
    if (removed) this.removalWrites.delete(removed)
    this.removedByKey.delete(added.publicKey)
    if (this.deferredSave) this.save()
    return added
  }

  ownsPairing(id: string, owner: symbol): boolean {
    return this.pendingAdd?.device.id !== id && this.pairings.get(id)?.owner === owner
  }

  abandonPairing(id: string, owner: symbol): 'preserved' | 'unknown' {
    const group = this.pairings.get(id)
    group?.active.delete(owner)
    if (group?.owner === owner) group.owner = undefined
    return !this.byId.has(id) || this.pendingAdd?.device.id === id || group?.active.size === 0
      ? 'unknown'
      : 'preserved'
  }

  /** A session that ended without requesting rollback leaves stable trust. */
  finishPairing(id: string, owner: symbol): void {
    if (this.pairings.get(id)?.active.has(owner)) this.pairings.delete(id)
  }

  /** Forgets a device and puts its key on the removed list, dropping the oldest past the cap. */
  async remove(id: string, expired = false): Promise<boolean> {
    const device = this.pendingAdd?.device.id === id ? this.pendingAdd.device : this.byId.get(id)
    if (!device) return false
    if (this.pendingAdd?.device === device) this.pendingAdd = null
    this.pairings.delete(id)
    this.byId.delete(id)
    this.byKey.delete(device.publicKey)
    this.pushById.delete(id)
    if (this.provisional === id) {
      this.provisional = null
      this.save()
      return this.flushWritten()
    }
    const { publicKey } = device
    const entry: RemovedDevice = {
      id,
      publicKey,
      removedAt: this.now(),
      ...(expired ? { expired: true } : {}),
    }
    const previous = this.removedByKey.get(publicKey)
    if (previous) this.removalWrites.delete(previous)
    this.removedByKey.set(publicKey, entry)
    for (const [key, old] of this.removedByKey) {
      if (this.removedByKey.size <= MAX_REMOVED) break
      this.removedByKey.delete(key)
      this.removalWrites.delete(old)
    }
    this.save()
    const write = this.file.readOnly ? Promise.resolve(false) : this.flushWritten()
    this.removalWrites.set(entry, write)
    const written = await write
    if (this.removedByKey.get(publicKey) !== entry) return false
    if (written) this.removalWrites.delete(entry)
    else this.removalWrites.set(entry, false)
    return written && this.pendingAdd?.device.id !== id
  }

  /** Empties the removed list, as a reset does: a new identity is a new host to every device. */
  async clearRemoved(): Promise<void> {
    this.removedByKey.clear()
    this.removalWrites.clear()
    this.save()
    await this.flush()
  }

  /** The device under its new name, or null when there is no such device or the name is not one. */
  async rename(
    id: string,
    name: string,
    by: 'owner' | 'device' = 'owner',
  ): Promise<PairedDevice | null> {
    const device = this.byId.get(id)
    if (!device || !isDeviceName(name)) return null
    const renamed = {
      ...device,
      name,
      ...(device.kind === 'desktop'
        ? { pairingName: by === 'owner' ? name : (device.pairingName ?? device.name) }
        : {}),
    }
    this.put(renamed)
    this.save()
    await this.flush()
    return renamed
  }

  /**
   * Notes a session opening or ending now, and with `account` the account its hello named; the
   * write waits a moment, as connections come in bursts.
   */
  connected(id: string, account?: string | null): void {
    const device = this.byId.get(id)
    if (!device) return
    const kept = account === undefined ? device.account : account
    this.put({ ...device, lastConnectedAt: this.now(), account: kept })
    this.save()
  }

  /** Notes the account a device's hello named, as when the host turned it away for it. */
  noteAccount(id: string, account: string | null): void {
    const device = this.byId.get(id)
    if (!device || device.account === account) return
    this.put({ ...device, account })
    this.save()
  }

  /** Notes the platform a device's hello named, as when its OS or app updated; true when changed. */
  notePlatform(id: string, platform: string): boolean {
    const device = this.byId.get(id)
    if (!device || !isDeviceField(platform) || device.platform === platform) return false
    this.put({ ...device, platform })
    this.save()
    return true
  }

  /** A device's notifications, or null for a device that set none or is not there. */
  push(id: string): DevicePush | null {
    return this.pushById.get(id) ?? null
  }

  /** Sets a device's notifications, or forgets them with null; false when there is no such device. */
  async setPush(id: string, push: DevicePush | null): Promise<boolean> {
    if (!this.byId.has(id)) return false
    if (push) this.pushById.set(id, push)
    else this.pushById.delete(id)
    this.save()
    await this.flush()
    return true
  }

  discard(): void {
    this.ledger.discard(this.file)
  }

  async release(): Promise<boolean> {
    while (this.pendingAdd) await this.pendingAdd.write
    return this.ledger.release(this.file)
  }

  async flush(): Promise<void> {
    await this.flushWritten()
  }

  async flushWritten(): Promise<boolean> {
    while (this.pendingAdd) await this.pendingAdd.write
    return !this.file.readOnly && this.file.flushWritten()
  }

  private put(device: PairedDevice, approved = false): void {
    const previous = this.byId.get(device.id)
    this.grants.set(
      device,
      (!approved && previous ? this.grants.get(previous) : undefined) ?? Symbol(),
    )
    this.byId.set(device.id, device)
    this.byKey.set(device.publicKey, device)
  }

  private save(adding?: StoredDevice): void {
    if (this.pendingAdd) {
      this.deferredSave = true
      return
    }
    this.deferredSave = false
    const devices = this.list()
      .filter((device) => adding?.id !== device.id)
      .map((device): StoredDevice => {
        const push = this.pushById.get(device.id)
        return push ? { ...device, push } : device
      })
    if (adding) devices.push(adding)
    const removed = [...this.removedByKey.values()].filter((entry) => adding?.id !== entry.id)
    this.file.save({ version: 1, devices, removed })
  }
}

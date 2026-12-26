// `remote/hosts.json`: the other hosts this computer was added to as a device, which the remote
// host owns. Pairing adds one, each welcome and addresses message updates it, and the owner may
// edit its addresses here or forget it.

import path from 'node:path'
import { addressKey } from '@shared/remote/address'
import { DEVICE_ID, deviceId, normalizeDeviceName } from '@shared/remote/device'
import {
  HOSTS_FILE,
  MAX_HOST_ADDRESSES,
  parseKnownHost,
  type KnownHost,
} from '@shared/remote/hosts'
import type { DirectAddress } from '@shared/remote/protocol'
import { DamagedRecords } from '../agent-host/damaged-records'
import { JsonFile, type LogFn, type Migration } from '../agent-host/storage'
import { publicKeyBytes } from './devices'

export const HOSTS_VERSION = 1
const HOSTS_MIGRATIONS: Readonly<Record<number, Migration>> = {}
const MAX_HOSTS = 100

interface HostsFile {
  version: 1
  hosts: KnownHost[]
  // A return handshake must not make a dialable host until its peer acknowledges it.
  pendingReturn?: KnownHost
  // Local forgets whose associated device removals have not yet been confirmed.
  revoking?: string[]
}

async function parseHostsFile(
  data: Record<string, unknown>,
  damaged: (record: unknown) => void,
): Promise<HostsFile | string> {
  if (!Array.isArray(data.hosts) || data.hosts.length > MAX_HOSTS) return 'hosts is not a list'
  const hosts: KnownHost[] = []
  for (const item of data.hosts) {
    const host = parseKnownHost(item)
    const key = publicKeyBytes(item?.publicKey)
    const mismatch = key && (await deviceId(key)) !== item.id
    if (!host || !key || mismatch) {
      // A conflicting id cannot tell sync which computer went missing.
      damaged(mismatch ? null : item)
      continue
    }
    hosts.push(host)
  }
  const revoking = data.revoking ?? []
  if (
    !Array.isArray(revoking) ||
    !revoking.every((id) => typeof id === 'string' && DEVICE_ID.test(id))
  )
    return 'invalid host revocations'
  const pendingReturn = parseKnownHost(data.pendingReturn)
  return { version: 1, hosts, revoking, ...(pendingReturn ? { pendingReturn } : {}) }
}

/** One entry per address, in order, at most as many as are kept. */
export function uniqueAddresses(addresses: DirectAddress[]): DirectAddress[] {
  const seen = new Set<string>()
  const kept: DirectAddress[] = []
  for (const { host, port } of addresses) {
    const key = addressKey({ host, port })
    if (seen.has(key)) continue
    seen.add(key)
    kept.push({ host, port })
    if (kept.length === MAX_HOST_ADDRESSES) break
  }
  return kept
}

export class HostStore {
  private readonly byId = new Map<string, KnownHost>()
  private pendingReturn: KnownHost | null = null
  private readonly revoking = new Set<string>()
  private written = false
  private readonly staging = new Map<string, { host: KnownHost; failed: boolean }>()

  private constructor(
    private readonly file: JsonFile<HostsFile>,
    hosts: KnownHost[],
    private readonly damaged: DamagedRecords,
    private readonly now: () => number,
  ) {
    for (const host of hosts) this.byId.set(host.id, host)
    // The writer retries failed snapshots in order. Every later snapshot
    // includes this change until an edit, removal or newer Add supersedes it.
    file.onWrite(({ ok }) => {
      if (!ok) return
      this.written = true
      for (const [id, pending] of this.staging) {
        if (!pending.failed) continue
        this.byId.set(id, pending.host)
        this.staging.delete(id)
      }
    })
  }

  static async load(userDataPath: string, log: LogFn, now = Date.now): Promise<HostStore> {
    const ledger = new DamagedRecords(userDataPath, log, 'hosts')
    await ledger.load()
    const file = new JsonFile<HostsFile>({
      file: path.join(userDataPath, ...HOSTS_FILE),
      version: HOSTS_VERSION,
      migrations: HOSTS_MIGRATIONS,
      parse: parseHostsFile,
      onDamaged: (damage) => ledger.note('hosts', damage),
      empty: () => ({ version: 1, hosts: [] }),
      log,
      stamp: true,
    })
    const { hosts, revoking, pendingReturn } = await file.load()
    const store = new HostStore(file, hosts, ledger, now)
    for (const id of revoking ?? []) store.revoking.add(id)
    // Never dial an interrupted return candidate. Its device link will be undone before serving.
    if (pendingReturn) store.save()
    // A partial list still supplied a valid revocation list.
    if (revoking && file.status === 'corrupt') store.written = await file.flushWritten()
    return store
  }

  mayBeDamaged(id: string): boolean {
    // Even the id on a damaged row may be wrong.
    return !this.byId.has(id) && this.damaged.has('hosts')
  }

  list(): KnownHost[] {
    return [...this.byId.values()]
  }

  get(id: string): KnownHost | null {
    return this.byId.get(id) ?? null
  }

  /**
   * Keeps a host that just welcomed this computer from a pairing, replacing the entry of the same
   * key; null if the entry was invalid or could not be kept on disk.
   */
  async add(
    host: Omit<KnownHost, 'id' | 'addedAt' | 'lastOnlineAt' | 'removed'>,
    stageReturn = false,
  ): Promise<KnownHost | null> {
    const key = publicKeyBytes(host.publicKey)
    if (!key) return null
    const id = await deviceId(key)
    const existing = this.byId.get(id)
    if (this.pendingReturn?.id === id) return null
    if (stageReturn && (existing || this.staging.has(id) || this.pendingReturn)) return null
    const size = this.snapshot().length + (this.pendingReturn ? 1 : 0)
    if (!existing && !this.staging.has(id) && size >= MAX_HOSTS) return null
    const now = this.now()
    const displayName = host.displayName !== undefined ? host.displayName : existing?.displayName
    const added: KnownHost = {
      ...host,
      pairingName:
        existing?.pairingName ??
        normalizeDeviceName(displayName ?? existing?.name ?? host.name) ??
        undefined,
      ...(displayName !== undefined ? { displayName } : {}),
      id,
      addresses: uniqueAddresses(host.addresses),
      addedAt: now,
      lastOnlineAt: now,
      removed: false,
    }
    const checked = parseKnownHost(added)
    if (!checked) return null
    if (!stageReturn) return this.persistPairing(checked)
    if (this.file.readOnly) return null
    this.pendingReturn = checked
    this.save()
    const written = await this.file.flushWritten()
    if (this.pendingReturn !== checked) return null
    if (written) return checked
    this.discardReturn(checked)
    return null
  }

  discardReturn(host: KnownHost): void {
    if (this.pendingReturn !== host) return
    this.pendingReturn = null
    this.save()
  }

  /** Publish only the exact candidate which received saved on its return connection. */
  async commitReturn(host: KnownHost): Promise<boolean> {
    if (this.pendingReturn !== host) return false
    this.pendingReturn = null
    return (await this.persistPairing(host, true)) === host
  }

  private async persistPairing(host: KnownHost, newOnly = false): Promise<KnownHost | null> {
    if (this.file.readOnly) return null
    const pending = { host, failed: false }
    this.staging.set(host.id, pending)
    this.save()
    const written = await this.file.flushWritten()
    if (this.staging.get(host.id) !== pending) return null
    if (!written) {
      // A failed two-way exchange must never appear after a background retry.
      if (newOnly) {
        this.staging.delete(host.id)
        this.save()
      } else pending.failed = true
      return null
    }
    this.staging.delete(host.id)
    this.byId.set(host.id, host)
    return host
  }

  /** A repeat Add must not publish its new metadata before it is durable. */
  async updatePairing(
    id: string,
    change: Partial<Omit<KnownHost, 'id' | 'publicKey'>>,
  ): Promise<KnownHost | null> {
    const next = this.changed(id, change)
    return next && this.persistPairing(next)
  }

  private changed(
    id: string,
    change: Partial<Omit<KnownHost, 'id' | 'publicKey'>>,
  ): KnownHost | null {
    const host = this.byId.get(id)
    if (!host) return null
    return parseKnownHost({
      ...host,
      // Older files have no snapshot. Preserve the last local name before any update.
      pairingName:
        host.pairingName ?? normalizeDeviceName(host.displayName ?? host.name) ?? undefined,
      ...change,
      ...(change.addresses ? { addresses: uniqueAddresses(change.addresses) } : {}),
    })
  }

  /** Changes what a host's welcome or messages said; null when it is not known. */
  update(id: string, change: Partial<Omit<KnownHost, 'id' | 'publicKey'>>): KnownHost | null {
    const next = this.changed(id, change)
    if (!next) return null
    this.staging.delete(id)
    this.byId.set(id, next)
    this.save()
    return next
  }

  /** Notes a connection opening or ending now. */
  online(id: string): void {
    this.update(id, { lastOnlineAt: this.now() })
  }

  async remove(id: string, revoke = false): Promise<boolean> {
    const staged = this.staging.delete(id)
    const pending = this.pendingReturn?.id === id
    if (pending) this.pendingReturn = null
    const known = this.byId.delete(id)
    if (!known && !staged && !pending) return false
    // The same atomic snapshot removes the dialable host and records the intent.
    if (known && revoke) this.revoking.add(id)
    this.save()
    return this.file.flushWritten()
  }

  get hasSnapshot(): boolean {
    return this.written || this.file.status === 'ok' || this.file.status === 'migrated'
  }

  /** A first link needs a real snapshot before devices.json can reference it.
   * Otherwise a crash before staging the host looks like a lost revocation file. */
  async prepareLink(id: string): Promise<boolean> {
    if (this.file.readOnly) return false
    if (this.revoking.delete(id) || !this.hasSnapshot) this.save()
    // Also wait for a previous failed cleanup to reach disk before reusing the id.
    return this.file.flushWritten()
  }

  pendingRevocations(): string[] {
    return [...this.revoking]
  }

  async finishRevocations(ids: Iterable<string>): Promise<void> {
    let changed = false
    for (const id of ids) if (this.revoking.delete(id)) changed = true
    if (!changed) return
    this.save()
    await this.file.flush()
  }

  discard(): void {
    this.damaged.discard(this.file)
  }

  release(): Promise<boolean> {
    return this.damaged.release(this.file)
  }

  flush(): Promise<void> {
    return this.file.flush()
  }

  /** `flush`, resolving to whether the file holds all that memory does. */
  flushWritten(): Promise<boolean> {
    return this.file.flushWritten()
  }

  private snapshot(): KnownHost[] {
    if (!this.staging.size) return this.list()
    const hosts = new Map(this.byId)
    for (const [id, { host }] of this.staging) hosts.set(id, host)
    return [...hosts.values()]
  }

  private save(): void {
    this.file.save({
      version: 1,
      hosts: this.snapshot(),
      ...(this.pendingReturn ? { pendingReturn: this.pendingReturn } : {}),
      ...(this.revoking.size ? { revoking: [...this.revoking] } : {}),
    })
  }
}

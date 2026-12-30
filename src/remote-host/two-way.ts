// Two local decisions on a single, already authenticated desktop connection.
// The device (A) owns the new permission. The host (B) can ask for it but
// receives only a host address, never a way to approve a request on A.
import { randomUUID } from 'node:crypto'
import { deviceId, normalizeDeviceName, type PairedDevice } from '@shared/remote/device'
import {
  DISCOVERY_COOLDOWN_MS,
  parseReverseGrant,
  parseReverseHost,
  reverseHostRelay,
  type ReverseGrant,
  type ReverseHost,
} from '@shared/remote/discovery'
import { MAX_HOST_ADDRESSES, type KnownHost } from '@shared/remote/hosts'
import { parseDirectAddress } from '@shared/remote/address'
import {
  isTwoWayResult,
  type TwoWayPrompt,
  type TwoWayResult,
  type TwoWayTarget,
} from '@shared/remote/two-way'
import type { HostClient } from './client'
import { publicKeyBytes } from './devices'
import type { HostStore } from './hosts'
import type { RemoteServer } from './server'

export type ReturnApproval = (
  account: string | null,
  session: object,
) => Promise<PairedDevice | null>

export interface TwoWayPeer {
  target: TwoWayTarget
  session: object
  name: string
  addedAt: number
  current(): boolean
  send(value: unknown): void
  committed?(): void
}

interface Options {
  client(): HostClient | null
  server(): RemoteServer | null
  own(): ReverseHost | null
  prompt(value: TwoWayPrompt | null): void
  revokedWhileDisabled?(hostId: string): void
  timeoutMs?: number
}

interface Exchange {
  peer: TwoWayPeer
  id: string
  promptId: string | null
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
  /** Only locally initiated requests have a caller awaiting the result. */
  resolve?(result: TwoWayResult): void
  phase: 'prompt' | 'accept' | 'commit' | 'return' | 'done' | 'saving' | 'committing'
  returnSession?: object
  provisional?: PairedDevice
  grant?: ReverseGrant
  abort: AbortController
  rollback?: () => Promise<void>
}

export type OfferedHost = Pick<
  KnownHost,
  'name' | 'platform' | 'version' | 'publicKey' | 'addresses' | 'relay'
>

// Direct-only hosts have no relay. For a relay route use the same strict pin
// and endpoint checks as reverse pairing. Never take an SSH route from a peer.
function offeredHost(raw: Record<string, unknown>): OfferedHost | null {
  if (!Array.isArray(raw.addresses) || raw.addresses.length > MAX_HOST_ADDRESSES) return null
  const addresses = raw.addresses.map(parseDirectAddress)
  if (addresses.some((address) => !address)) return null
  const direct = addresses.filter((address) => address !== null)
  if (raw.host) {
    const host = parseReverseHost(raw.host)
    if (!host) return null
    const { name, platform, version, publicKey } = host
    return { name, platform, version, publicKey, addresses: direct, relay: reverseHostRelay(host) }
  }
  if (!direct.length || !raw.direct || typeof raw.direct !== 'object') return null
  const { publicKey, name, platform, version } = raw.direct as Partial<OfferedHost>
  if (
    !publicKey ||
    !publicKeyBytes(publicKey) ||
    !normalizeDeviceName(name) ||
    !name ||
    (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') ||
    typeof version !== 'string' ||
    version.length > 64 ||
    !version
  )
    return null
  return { name, platform, version, publicKey, addresses: direct }
}

export class TwoWayPairing {
  private pending: Exchange | null = null
  private readonly cooldowns = new Map<string, number>()

  constructor(private readonly options: Options) {}

  async request(target: TwoWayTarget): Promise<TwoWayResult> {
    if (this.pending) {
      const { resolve, phase } = this.pending
      return resolve && (phase === 'accept' || phase === 'commit') ? 'pending' : 'busy'
    }
    const peer =
      target.kind === 'host'
        ? this.options.client()?.twoWayPeer(target.id)
        : this.options.server()?.twoWayPeer(target.id)
    if (!peer) return 'offline'
    if (typeof peer === 'string') return peer
    if (!this.options.server()) return 'disabled'
    return new Promise((resolve) => {
      const x = this.begin(peer, randomUUID(), resolve)
      if (target.kind === 'host') {
        x.phase = 'accept'
        this.send(x, 'offer')
      } else this.accept(x, 'ask')
    })
  }

  answer(requestId: string, allow: boolean): void {
    const x = this.pending
    if (!x || x.phase !== 'prompt' || x.promptId !== requestId || !this.active(x)) return
    if (!allow) return this.finish(x, 'rejected')
    x.promptId = null
    this.options.prompt(null)
    if (x.grant) this.grant(x, x.grant)
    else this.accept(x, 'accept')
  }

  receive(peer: TwoWayPeer, raw: Record<string, unknown>): void {
    const { id, step } = raw
    if (!peer.current() || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return
    const fromHost = peer.target.kind === 'host'
    const x = this.pending
    if (step === (fromHost ? 'ask' : 'offer')) {
      if (x) {
        if (x.id !== id || x.peer.session !== peer.session)
          peer.send({ type: 'two-way', id, step: 'end', result: 'busy' })
        return
      }
      const now = Date.now()
      for (const [key, until] of this.cooldowns) {
        if (until <= now) this.cooldowns.delete(key)
      }
      if (this.cooldowns.has(peer.target.id)) {
        // Older v1 peers ignore unknown results and would wait until timeout.
        peer.send({ type: 'two-way', id, step: 'end', result: 'busy', cooldown: true })
        return
      }
      const grant = fromHost ? parseReverseGrant(raw.grant) : null
      const name = normalizeDeviceName(peer.name)
      if (!name || (fromHost && !grant)) return
      const incoming = this.begin(peer, id)
      if (grant) incoming.grant = grant
      // The local approval id is never chosen by, or sent to, the peer.
      incoming.promptId = randomUUID()
      this.options.prompt({
        requestId: incoming.promptId,
        kind: peer.target.kind,
        name,
        addedAt: peer.addedAt,
        expiresAt: incoming.expiresAt,
      })
      return
    }
    if (
      !x ||
      x.id !== id ||
      (x.returnSession ?? x.peer.session) !== peer.session ||
      !this.active(x)
    )
      return
    if (x.returnSession) {
      if (!fromHost && step === 'done' && x.phase === 'done' && x.provisional) {
        void this.commit(x, peer, x.provisional).catch(() => this.finish(x, 'failed'))
      }
      return
    }
    if (
      step === 'end' &&
      isTwoWayResult(raw.result) &&
      raw.result !== 'added' &&
      raw.result !== 'pending'
    ) {
      const result = raw.result === 'busy' && raw.cooldown === true ? 'cooldown' : raw.result
      return this.finish(x, result, false)
    }
    if (fromHost && step === 'accept' && x.phase === 'accept') {
      const grant = parseReverseGrant(raw.grant)
      if (!grant) return this.finish(x, 'failed')
      this.grant(x, grant)
    } else if (!fromHost && step === 'commit' && x.phase === 'commit') {
      const host = offeredHost(raw)
      if (!host) return this.finish(x, 'failed')
      x.phase = 'saving'
      void this.keep(x, host).catch(() => this.finish(x, 'failed'))
    }
  }

  disconnected(session: object): void {
    const x = this.pending
    if (x && x.phase !== 'committing' && (x.returnSession ?? x.peer.session) === session)
      this.finish(x, 'offline', false)
  }

  cancel(): void {
    if (this.pending) this.finish(this.pending, 'offline')
  }

  private begin(peer: TwoWayPeer, id: string, resolve?: Exchange['resolve']): Exchange {
    const ms = this.options.timeoutMs ?? 60_000
    const x: Exchange = {
      peer,
      id,
      resolve,
      phase: 'prompt',
      abort: new AbortController(),
      promptId: null,
      expiresAt: Date.now() + ms,
      timer: setTimeout(() => this.finish(x, 'timeout'), ms),
    }
    this.pending = x
    return x
  }

  // The 60-second timer limits consent. After both owners agree, the verified
  // return connection owns the commit, even if the original session is replaced.
  private transfer(x: Exchange, session: object): void {
    x.returnSession = session
    clearTimeout(x.timer)
    const ms = 15_000
    x.expiresAt = Date.now() + ms
    x.timer = setTimeout(() => this.finish(x, 'timeout'), ms)
  }

  private active(x: Exchange): boolean {
    if (this.pending !== x) return false
    if (!x.returnSession && !x.peer.current()) this.finish(x, 'offline', false)
    else if (Date.now() >= x.expiresAt) this.finish(x, 'timeout')
    return this.pending === x
  }

  private send(x: Exchange, step: string, fields: Record<string, unknown> = {}): void {
    x.peer.send({ type: 'two-way', id: x.id, step, ...fields })
  }

  private finish(x: Exchange, result: TwoWayResult, notify = true): void {
    if (this.pending !== x) return
    clearTimeout(x.timer)
    this.pending = null
    if (x.promptId) {
      // Key by the authenticated peer, even across replacement sessions and cancelled prompts.
      this.cooldowns.set(x.peer.target.id, Date.now() + DISCOVERY_COOLDOWN_MS)
      this.options.prompt(null)
    }
    if (result !== 'added') {
      x.abort.abort()
      const settled = (reason: TwoWayResult) => {
        if (notify && x.peer.current()) this.send(x, 'end', { result: reason })
        x.resolve?.(reason)
      }
      if (x.rollback) {
        void x.rollback().then(
          () => settled(result),
          () => settled('failed'),
        )
      } else settled(result)
    } else x.resolve?.(result)
  }

  private accept(x: Exchange, step: 'ask' | 'accept'): void {
    const client = this.options.client()
    if (!client) return this.finish(x, 'unsupported')
    const { key, name, client: info } = client.options
    x.phase = 'commit'
    this.send(x, step, {
      grant: {
        deviceKey: Buffer.from(key.publicKey).toString('base64'),
        name: normalizeDeviceName(name()) ?? x.peer.name,
        platform: info.platform,
      },
    })
  }

  private grant(x: Exchange, grant: ReverseGrant): void {
    const server = this.options.server()
    if (!server) return this.finish(x, 'disabled')
    const host = this.options.own()
    const addresses = server.addresses
    if (!host && !addresses.length) return this.finish(x, 'disabled')
    const { name, version, platform } = server.options.host
    const direct = {
      name,
      version,
      platform,
      publicKey: Buffer.from(server.options.staticKey.publicKey).toString('base64'),
    }
    const offer = { addresses, ...(host ? { host } : { direct }) }
    if (!offeredHost(offer)) return this.finish(x, 'failed')
    const key = publicKeyBytes(grant.deviceKey)
    if (!key || server.options.devices.withKey(key)) return this.finish(x, 'failed')
    x.grant = grant
    x.phase = 'return'
    this.send(x, 'commit', offer)
  }

  // Both owners agreed, but a failed return route must not publish a device.
  // Only the matching authenticated desktop hello may consume this approval.
  returnApproval(publicKey: Uint8Array): ReturnApproval | null {
    const x = this.pending
    const grant = x?.grant
    if (
      !x ||
      x.phase !== 'return' ||
      !grant ||
      grant.deviceKey !== Buffer.from(publicKey).toString('base64')
    )
      return null
    return async (account, session) => {
      const server = this.options.server()
      if (!server || x.phase !== 'return' || !this.active(x)) return null
      x.phase = 'saving'
      this.transfer(x, session)
      const added = await server.options.devices
        .stageReturn({
          publicKey: grant.deviceKey,
          name: x.peer.name,
          kind: 'desktop',
          model: '',
          platform: grant.platform,
          account,
          twoWayHostId: x.peer.target.id,
        })
        .catch(() => null)
      if (!added) {
        this.finish(x, 'failed')
        return null
      }
      const rollback = async () => {
        if (server.options.devices.isCurrent(added))
          await server.removeDevice(added.id, 'owner', false)
      }
      if (!this.active(x)) {
        await rollback()
        return null
      }
      x.rollback = rollback
      x.provisional = added
      x.phase = 'done'
      return added
    }
  }

  private async prepareLink(x: Exchange, server: RemoteServer, id: string): Promise<boolean> {
    const hosts = this.options.client()?.options.hosts
    if (!hosts) return false
    const { devices } = server.options
    if (hosts.pendingRevocations().includes(id)) {
      // A failed forget already removed the old device from memory. Its removal
      // must reach disk before forgetting the intent, even across a crash.
      if (
        !(await devices.flushWritten()) ||
        this.pending !== x ||
        devices.list().some((d) => d.twoWayHostId === id)
      )
        return false
    }
    return hosts.prepareLink(id)
  }

  private async commit(x: Exchange, peer: TwoWayPeer, device: PairedDevice): Promise<void> {
    const server = this.options.server()
    if (!server || !server.options.devices.isCurrent(device)) return this.finish(x, 'failed')
    x.phase = 'committing'
    clearTimeout(x.timer)
    if (!(await this.prepareLink(x, server, x.peer.target.id)) || this.pending !== x)
      return this.finish(x, 'failed')
    if (!(await server.options.devices.commitReturn(device))) return this.finish(x, 'failed')
    if (this.pending !== x) return
    x.rollback = undefined
    server.options.activity.record(device.id, { kind: 'paired', via: 'reverse' })
    server.options.activity.opened(device.id)
    server.options.changed()
    server.options.joined?.(device, 'reverse')
    peer.send({ type: 'two-way', step: 'saved', id: x.id })
    peer.committed?.()
    this.finish(x, 'added')
  }

  private async keep(x: Exchange, host: OfferedHost): Promise<void> {
    const server = this.options.server()
    const client = this.options.client()
    const device = server?.options.devices.get(x.peer.target.id)
    const key = publicKeyBytes(host.publicKey)
    if (!server || !client || !device || !key) return this.finish(x, 'failed')
    const id = await deviceId(key)
    if (!this.active(x)) return
    if (
      id === (await deviceId(server.options.staticKey.publicKey)) ||
      client.statusOf(id) ||
      device.twoWayHostId
    )
      return this.finish(x, 'failed')
    const local = { ...host, name: x.peer.name }
    const kept = await client.keepTwoWayHost(local, x.id, x.abort.signal, async (session) => {
      if (!this.active(x)) return null
      this.transfer(x, session)
      if (!(await this.prepareLink(x, server, id)) || !this.active(x)) return null
      if (!(await server.options.devices.linkHost(device, id))) return null
      // A write failure must undo the association before closing the channel.
      // A simultaneous cancellation awaits the same write.
      let reverting: Promise<void> | undefined
      const rollback = () =>
        (reverting ??= server.options.devices
          .unlinkHost(device, id)
          .then(() => server.options.changed()))
      if (!this.active(x)) {
        await rollback()
        return null
      }
      x.rollback = rollback
      return rollback
    })
    if (kept !== 'added') return this.finish(x, kept)
    if (!this.active(x) || !server.options.devices.isCurrent(device)) {
      await client.remove(id, false)
      return this.finish(x, 'offline')
    }
    server.refreshDevicePorts(device.id)
    server.options.changed()
    this.finish(x, 'added')
  }

  /** Resolve an interrupted forget before accepting any inbound connection. */
  async reconcile(
    server = this.options.server(),
    hosts = this.options.client()?.options.hosts,
  ): Promise<void> {
    if (!server || !hosts) return
    const revoked = new Set(hosts.pendingRevocations())
    const finished = new Set(revoked)
    for (const device of server.options.devices.list()) {
      const id = device.twoWayHostId
      if (!id) continue
      const host = hosts.get(id)
      if (revoked.has(id) || host?.removed) {
        // A later pairing can already have replaced the old host. Only revoke the old device.
        const removed = await server.removeDevice(device.id, 'owner', false).catch(() => false)
        if (!removed) {
          // A failed write normally leaves the key gone in memory. If removal
          // stopped even earlier, suspend the grant until the next startup.
          if (server.options.devices.isCurrent(device)) server.suspendedLinks.add(device.id)
          finished.delete(id)
          server.options.log('warn', 'Pending device revocation will be retried')
          continue
        }
        if (host?.removed && hosts.get(id) === host) await this.dropRemovedHost(hosts, id)
      } else if (hosts.mayBeDamaged(id)) {
        // An unread host may have been revoked. Keep the link, but never serve it.
        server.suspendedLinks.add(device.id)
      } else if (!host) {
        // Never committed, or automatically expired. Preserve the original grant.
        await server.options.devices.unlinkHost(device, id)
      }
    }
    await hosts.finishRevocations(finished)
  }

  private async dropRemovedHost(hosts: HostStore, id: string): Promise<void> {
    const client = this.options.client()
    if (client) await client.remove(id, false)
    else await hosts.remove(id)
  }

  cancelDevice(device: PairedDevice): void {
    const x = this.pending
    if (x?.peer.target.kind === 'device' && x.peer.target.id === device.id)
      this.finish(x, 'offline')
  }

  cancelHost(id: string): void {
    const x = this.pending
    if (x?.peer.target.kind === 'host' && x.peer.target.id === id) this.finish(x, 'offline')
  }

  hostExpired(id: string): void {
    this.cancelHost(id)
    const server = this.options.server()
    // If disabled, reconcile the missing host the next time serving starts.
    if (!server) return
    const device = server.options.devices.list().find((d) => d.twoWayHostId === id)
    if (!device) return
    void server.options.devices.unlinkHost(device, id).then((removed) => {
      if (removed) server.refreshDevicePorts(device.id)
      server.options.changed()
    })
  }

  /** Only acknowledge a forget after the linked device is durably gone. */
  async hostRemoved(id: string, by: 'local' | 'peer'): Promise<boolean> {
    this.cancelHost(id)
    const server = this.options.server()
    if (!server) {
      this.options.revokedWhileDisabled?.(id)
      return false
    }
    const device = server.options.devices.list().find((d) => d.twoWayHostId === id)
    if (!device) return true
    return server.removeDevice(device.id, 'owner', by === 'peer')
  }

  async forgetLinkedHost(id: string): Promise<void> {
    await this.options.client()?.remove(id, false)
  }
}

// Two local decisions on a single, already authenticated desktop connection.
// The device (A) owns the new permission. The host (B) can ask for it but
// receives only a host address, never a way to approve a request on A.
import { randomUUID } from 'node:crypto'
import { deviceId, normalizeDeviceName, type PairedDevice } from '@shared/remote/device'
import {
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
import type { RemoteServer } from './server'

export type ReturnApproval = (account: string | null) => Promise<PairedDevice | null>

export interface TwoWayPeer {
  target: TwoWayTarget
  session: object
  name: string
  current(): boolean
  send(value: unknown): void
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
  resolve(result: TwoWayResult): void
  phase: 'prompt' | 'accept' | 'commit' | 'return' | 'done' | 'saving'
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

  constructor(private readonly options: Options) {}

  async request(target: TwoWayTarget): Promise<TwoWayResult> {
    if (this.pending) return 'busy'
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
      const grant = fromHost ? parseReverseGrant(raw.grant) : null
      const name = normalizeDeviceName(peer.name)
      if (!name || (fromHost && !grant)) return
      const incoming = this.begin(peer, id, () => {})
      if (grant) incoming.grant = grant
      // The local approval id is never chosen by, or sent to, the peer.
      incoming.promptId = randomUUID()
      this.options.prompt({
        requestId: incoming.promptId,
        kind: peer.target.kind,
        name,
        expiresAt: incoming.expiresAt,
      })
      return
    }
    if (!x || x.id !== id || x.peer.session !== peer.session || !this.active(x)) return
    if (step === 'end' && isTwoWayResult(raw.result) && raw.result !== 'added') {
      return this.finish(x, raw.result, false)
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
    } else if (fromHost && step === 'done' && x.phase === 'done') this.finish(x, 'added')
  }

  disconnected(session: object): void {
    const x = this.pending
    if (x?.peer.session === session) this.finish(x, 'offline', false)
  }

  cancel(): void {
    if (this.pending) this.finish(this.pending, 'offline')
  }

  private begin(peer: TwoWayPeer, id: string, resolve: Exchange['resolve']): Exchange {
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

  private active(x: Exchange): boolean {
    if (this.pending !== x) return false
    if (!x.peer.current()) this.finish(x, 'offline', false)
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
    if (x.promptId) this.options.prompt(null)
    if (result !== 'added') {
      x.abort.abort()
      const settled = (reason: TwoWayResult) => {
        if (notify && x.peer.current()) this.send(x, 'end', { result: reason })
        x.resolve(reason)
      }
      if (x.rollback) {
        void x.rollback().then(
          () => settled(result),
          () => settled('failed'),
        )
      } else settled(result)
    } else x.resolve(result)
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
    return async (account) => {
      const server = this.options.server()
      if (!server || x.phase !== 'return' || !this.active(x)) return null
      x.phase = 'saving'
      const added = await server
        .addDevice(
          {
            publicKey: grant.deviceKey,
            name: grant.name,
            kind: 'desktop',
            model: '',
            platform: grant.platform,
            account,
            twoWayHostId: x.peer.target.id,
          },
          'reverse',
        )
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
      x.phase = 'done'
      return added
    }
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
    const kept = await client.keepTwoWayHost(host, x.abort.signal, async () => {
      if (!this.active(x) || !(await server.options.devices.linkHost(device, id))) return false
      const rollback = async () => {
        await server.options.devices.unlinkHost(device, id)
        server.options.changed()
      }
      if (!this.active(x)) {
        await rollback()
        return false
      }
      x.rollback = rollback
      return true
    })
    if (kept !== 'added') return this.finish(x, kept)
    if (!this.active(x) || !server.options.devices.isCurrent(device)) {
      await client.remove(id, false)
      return this.finish(x, 'offline')
    }
    server.options.changed()
    this.send(x, 'done')
    this.finish(x, 'added')
  }

  // The association is local and durable. A removed session reports its
  // authenticated host id, never a device id supplied by its peer.
  deviceRemoved(device: PairedDevice): void {
    if (device.twoWayHostId) void this.options.client()?.remove(device.twoWayHostId, false)
  }

  hostRemoved(id: string, by: 'local' | 'peer'): void {
    const server = this.options.server()
    if (!server) return this.options.revokedWhileDisabled?.(id)
    const device = server.options.devices.list().find((d) => d.twoWayHostId === id)
    // When the peer revoked us, also drop our host entry. A local forget already does that.
    if (device) void server.removeDevice(device.id, 'owner', by === 'peer')
  }
}

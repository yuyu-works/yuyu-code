// Older phones undo a failed first sign-in by ID or by writing back a cached list.
// Only the device session sees both that edit and the agent host's takeover receipt.
// The receipt can arrive before the replacement's claim reaches the settings owner.

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { HostEvent } from '@shared/agent-host'
import type { AdminAnswer } from '@shared/host-control'
import type {
  ConnectStart,
  MarketConnectParams,
  MarketConnections,
  MarketServer,
} from '@shared/marketplace'
import { canonicalJson } from '@shared/mcp-tool-schema'
import type { FromPort } from '@shared/port-rpc'
import type { HostSettingsPart } from '@shared/remote/host-admin'
import type { SettingsPatch } from '@shared/settings'

interface Failure {
  phase: 'failed'
  message: string
  superseded?: true
}

interface Install {
  reread: boolean
  cleanupLists?: string[]
  claim?: ListClaim
  login?:
    | { phase: 'starting'; request: number; early: Map<string, Failure | undefined> }
    | { phase: 'waiting'; loginId: string }
    | Failure
}

// The remote host serves one settings owner. A different phone can start a sign-in
// after a cancellation, when there is no longer a login to supersede. Track only
// live list attempts across device sessions, never their settings or the sessions.
interface ListClaim {
  serverId: string
  replaced: boolean
}

const listClaims = new Set<WeakRef<ListClaim>>()

function claim(serverId: string, track: boolean): ListClaim | undefined {
  for (const ref of listClaims) {
    const previous = ref.deref()
    if (previous && previous.serverId !== serverId) continue
    if (previous) previous.replaced = true
    listClaims.delete(ref)
  }
  if (!track) return
  const next = { serverId, replaced: false }
  listClaims.add(new WeakRef(next))
  return next
}

// Compare whole lists without retaining old server settings. Swift may reorder object keys.
function listKey(servers: MarketServer[]): string {
  return createHash('sha256').update(canonicalJson(servers)).digest('hex')
}

// Never intercept a tagged rollback or an edit carrying other settings.
function mcpOnly(params: unknown): SettingsPatch['marketplace'] {
  const patch = (params as { patch?: SettingsPatch } | null)?.patch
  const market = patch?.marketplace
  if (!patch || !market) return
  if (Object.keys(patch).length !== 1 || Object.keys(market).length !== 1) return
  if (Array.isArray(market.mcp)) return market
  if (market.mcpEdit && Object.keys(market.mcpEdit).length === 1) return market
}

export class LegacyMcpInstalls {
  private known?: MarketServer[]
  private readonly fresh = new Map<string, Install>()

  constructor(private readonly connections: () => Promise<MarketConnections>) {}

  observe(settings: HostSettingsPart): void {
    const servers = settings?.marketplace?.mcp
    if (!Array.isArray(servers)) return
    if (isDeepStrictEqual(servers, this.known)) return
    this.known = servers
    for (const [id, install] of this.fresh) {
      if (!servers.some((server) => server.id === id)) {
        this.fresh.delete(id)
        continue
      }
      const lists = install.cleanupLists
      if (!lists) continue
      // Keep the install reply and recent settings events that can cross the takeover.
      const key = listKey(servers.filter((server) => server.id !== id))
      if (lists.at(-1) === key) continue
      if (lists.length === 32) lists.splice(1, 1)
      lists.push(key)
    }
  }

  private async cleanup(
    market: NonNullable<SettingsPatch['marketplace']>,
  ): Promise<AdminAnswer | undefined> {
    const remove = market.mcpEdit?.remove
    const removed = Array.isArray(remove) && remove.length === 1 ? remove[0] : undefined
    let key: string | undefined
    for (const [id, install] of this.fresh) {
      const { login } = install
      if (login?.phase !== 'failed') continue
      if (install.cleanupLists) {
        // Both iOS subscriptions can undo the same install. Reject every matching
        // snapshot in full to preserve sibling edits. Explicit uninstall uses mcpEdit.
        if (!market.mcp) continue
        key ??= listKey(market.mcp)
        if (!install.cleanupLists.includes(key)) continue
      } else if (!install.reread || removed !== id) continue

      // A window connects directly to the agent host. After a cancellation there is
      // no live login to supersede, so check there before forwarding this cleanup.
      const replaced = () => login.superseded || install.claim?.replaced
      if (!replaced()) {
        const current = (await this.connections())[id]
        if (current?.connecting || current?.state === 'connected') login.superseded = true
        // A retry, reinstall or device claim can cross the read. A missing entry
        // does not establish that the server is idle.
        const idle = current?.state === 'disconnected' || current?.state === 'error'
        if (idle && !replaced() && this.fresh.get(id) === install) continue
      }
      if (!install.cleanupLists && this.fresh.get(id) === install) {
        // A manual removal by ID is indistinguishable from this cleanup on the first try.
        this.fresh.delete(id)
      }
      return { error: { code: 'conflict', message: login.message } }
    }
  }

  async settings(
    method: 'settings.get' | 'settings.update',
    params: unknown,
    run: () => Promise<AdminAnswer>,
  ): Promise<AdminAnswer> {
    const market = method === 'settings.update' ? mcpOnly(params) : undefined
    if (market?.mcp || market?.mcpEdit?.remove) {
      const conflict = await this.cleanup(market)
      if (conflict) return conflict
    }
    const puts = market?.mcpEdit?.put
    const list = market?.mcp
    const appended = list && this.known && isDeepStrictEqual(list.slice(0, -1), this.known)
    const put = appended ? list.at(-1) : puts?.length === 1 ? puts[0] : undefined
    const added =
      put?.spec?.type === 'http' &&
      put.spec.oauth &&
      this.known?.every((item) => item.id !== put.id)
        ? put.id
        : undefined
    // The phone can dismiss the sheet before it has a login ID. Keep the read with
    // that attempt across replies and events, never a retry or reinstall of the same ID.
    const reading = method === 'settings.get' ? [...this.fresh.values()] : []
    const answer = await run()
    if ('error' in answer) return answer
    this.observe(answer.result as HostSettingsPart)
    if (added && this.known?.some((item) => item.id === added)) {
      const cleanupLists = list && [listKey(this.known.filter((server) => server.id !== added))]
      this.fresh.set(added, { reread: false, cleanupLists })
    }
    for (const install of reading) {
      if (install.login) install.reread = true
    }
    return answer
  }

  connect(request: unknown, params: unknown): void {
    const call = params as MarketConnectParams | null
    if (typeof request !== 'number' || typeof call?.serverId !== 'string') return
    const install = this.fresh.get(call.serverId)
    const listClaim = claim(call.serverId, !!install?.cleanupLists && call.installId === undefined)
    if (!install) return
    if (call.installId !== undefined) this.fresh.delete(call.serverId)
    else {
      this.fresh.set(call.serverId, {
        reread: false,
        cleanupLists: install.cleanupLists,
        claim: listClaim,
        login: { phase: 'starting', request, early: new Map() },
      })
    }
  }

  private finish(id: string, install: Install, failure?: Failure): void {
    if (failure) install.login = failure
    else this.fresh.delete(id)
  }

  received(data: object): void {
    if (!this.fresh.size) return
    const message = data as FromPort<HostEvent>
    if (message.type === 'event') {
      const event = message.event
      if (event?.type !== 'market.connectionChanged' || !event.loginId) return
      const { serverId, loginId, connection } = event
      const install = this.fresh.get(serverId)
      if (!install) return
      const { login } = install
      const failure: Failure | undefined =
        connection.state === 'error'
          ? { phase: 'failed', message: connection.message, superseded: connection.superseded }
          : undefined
      if (login?.phase === 'starting') {
        // A numbered event can overtake the reply. Only accept our own ID once known.
        if (login.early.size === 8) login.early.delete(login.early.keys().next().value!)
        login.early.set(loginId, failure)
      } else if (login?.phase === 'waiting' && login.loginId === loginId) {
        this.finish(serverId, install, failure)
      }
      return
    }
    if (message.type !== 'response' && message.type !== 'error') return
    for (const [id, install] of this.fresh) {
      const { login } = install
      if (login?.phase !== 'starting' || login.request !== message.id) continue
      if (message.type === 'error') {
        const { error } = message
        if (error.code === 'conflict') {
          install.login = { phase: 'failed', message: error.message, superseded: true }
        } else this.fresh.delete(id)
        return
      }
      const loginId = (message.result as ConnectStart | null)?.loginId
      if (!loginId) this.fresh.delete(id)
      else if (login.early.has(loginId)) this.finish(id, install, login.early.get(loginId))
      else install.login = { phase: 'waiting', loginId }
      return
    }
  }
}

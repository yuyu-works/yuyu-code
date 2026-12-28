// Older phones undo a failed first sign-in by ID or by writing back a cached list.
// Only the device session sees both that edit and the agent host's takeover receipt.
// The receipt can arrive before the replacement's claim reaches the settings owner.

import { createHash, randomUUID } from 'node:crypto'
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
  installId: string
  saving?: Promise<AdminAnswer>
  reread: boolean
  cleanupLists?: string[]
  claim?: ListClaim
  login?:
    | { phase: 'starting'; request: number; early: Map<string, Failure | undefined> }
    | { phase: 'waiting'; loginId: string }
    | Failure
}

type SettingsCall = (
  method: 'settings.get' | 'settings.update',
  params: unknown,
) => Promise<AdminAnswer>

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
  private lateCleanup?: string[]

  constructor(
    private readonly connections: () => Promise<MarketConnections>,
    private readonly rollback: (serverId: string, installId: string) => Promise<void>,
  ) {}

  observe(settings: HostSettingsPart): void {
    const servers = settings?.marketplace?.mcp
    if (!Array.isArray(servers)) return
    if (isDeepStrictEqual(servers, this.known)) return
    this.known = servers
    for (const [id, install] of this.fresh) {
      if (!install.saving && !servers.some((server) => server.id === id)) {
        this.fresh.delete(id)
        continue
      }
      const lists = install.cleanupLists
      if (!lists) continue
      // Events before publication can already have replaced the phone's cache.
      const key = listKey(servers.filter((server) => server.id !== id))
      if (lists.at(-1) === key) continue
      if (lists.length === 32) lists.splice(1, 1)
      lists.push(key)
    }
  }

  private async cleanup(
    market: NonNullable<SettingsPatch['marketplace']>,
    run: SettingsCall,
  ): Promise<AdminAnswer | undefined> {
    const remove = market.mcpEdit?.remove
    const removed = Array.isArray(remove) && remove.length === 1 ? remove[0] : undefined
    let key: string | undefined
    for (const [id, install] of this.fresh) {
      const { login } = install
      if (install.cleanupLists) {
        // Both iOS subscriptions can undo the same install. Reject every matching
        // snapshot in full to preserve sibling edits. Explicit uninstall uses mcpEdit.
        if (!market.mcp) continue
        key ??= listKey(market.mcp)
        if (!install.cleanupLists.includes(key)) continue
      } else if (login?.phase !== 'failed' || !install.reread || removed !== id) continue

      // Dismissing the sheet can send a cached list before the install has a reply
      // or a login. Never forward that list, even if the install failed.
      if (install.saving) {
        // The late save reply can cause a second drop after the first removal
        // has already retired this install. Remember only its list fingerprints.
        this.lateCleanup = install.cleanupLists
        await install.saving
      }
      const failure = login?.phase === 'failed' ? login : undefined
      const replaced = () =>
        failure?.superseded || install.claim?.replaced || this.fresh.get(id) !== install

      // A window connects directly to the agent host. After a cancellation there is
      // no live login to supersede. A busy or unknown snapshot can veto cleanup,
      // but an idle snapshot can never authorize an unconditional write.
      let idle = true
      if (failure && !replaced()) {
        const current = (await this.connections())[id]
        if (current?.connecting || current?.state === 'connected') failure.superseded = true
        idle = current?.state === 'disconnected' || current?.state === 'error'
      }
      if (idle && !replaced()) {
        // Order this one-server rollback behind sign-in claims. The settings owner
        // checks the original install ID and entry at the point of removal.
        await this.rollback(id, install.installId)
        const answer = await run('settings.get', undefined)
        if ('error' in answer) return answer
        const settings = answer.result as HostSettingsPart
        this.observe(settings)
        if (!settings.marketplace.mcp.some((server) => server.id === id)) return answer
      }
      if (!install.cleanupLists && this.fresh.get(id) === install) {
        // A manual removal by ID is indistinguishable from this cleanup on the first try.
        this.fresh.delete(id)
      }
      const message = failure?.message ?? 'The MCP server is no longer part of this install.'
      return { error: { code: 'conflict', message } }
    }
    if (market.mcp && this.lateCleanup?.includes(key ?? listKey(market.mcp))) {
      delete this.lateCleanup
      return run('settings.get', undefined)
    }
  }

  async settings(
    method: 'settings.get' | 'settings.update',
    params: unknown,
    run: SettingsCall,
  ): Promise<AdminAnswer> {
    const market = method === 'settings.update' ? mcpOnly(params) : undefined
    if (market?.mcp || market?.mcpEdit?.remove) {
      const handled = await this.cleanup(market, run)
      if (handled) return handled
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
    if (added && put) {
      // Give legacy installs the same ownership check as tagged clients. Record
      // the pre-save cache before settings events or cancellation can overtake us.
      const install: Install = {
        installId: randomUUID(),
        reread: false,
        cleanupLists: list && [listKey(list.slice(0, -1))],
      }
      this.fresh.set(added, install)
      const mcpEdit = { put: [put], installId: install.installId }
      let saved = false
      try {
        install.saving = Promise.resolve().then(() =>
          run(method, { patch: { marketplace: { mcpEdit } } }),
        )
        const answer = await install.saving
        if ('error' in answer) return answer
        const result = answer.result as HostSettingsPart
        saved = result.marketplace.mcp.some((item) => item.id === added)
        this.observe(result)
        return answer
      } finally {
        delete install.saving
        if (!saved && this.fresh.get(added) === install) this.fresh.delete(added)
      }
    }
    // Keep the read with this attempt across replies and events, never a retry or reinstall.
    const reading = method === 'settings.get' ? [...this.fresh.values()] : []
    const answer = await run(method, params)
    if ('error' in answer) return answer
    this.observe(answer.result as HostSettingsPart)
    for (const install of reading) {
      if (install.login) install.reread = true
    }
    return answer
  }

  connect(request: unknown, params: unknown): MarketConnectParams | undefined {
    const call = params as MarketConnectParams | null
    if (typeof request !== 'number' || typeof call?.serverId !== 'string') return
    const install = this.fresh.get(call.serverId)
    const first =
      !install?.login && !install?.claim && !install?.saving && call.installId === undefined
    const listClaim = claim(call.serverId, !!install?.cleanupLists && first)
    if (!install) return
    // A retry cannot inherit the first attempt's right to remove the server.
    if (install.cleanupLists && !first) {
      install.claim = { serverId: call.serverId, replaced: true }
      delete install.login
      return
    }
    if (call.installId !== undefined) this.fresh.delete(call.serverId)
    else {
      this.fresh.set(call.serverId, {
        installId: install.installId,
        reread: false,
        cleanupLists: install.cleanupLists,
        claim: listClaim,
        login: { phase: 'starting', request, early: new Map() },
      })
      if (first) return { ...call, installId: install.installId }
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

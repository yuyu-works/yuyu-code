// Older phones undo a failed first sign-in by ID or by writing back a cached list.
// Only the device session sees both that edit and the agent host's takeover receipt.
// The receipt can arrive before the replacement's claim reaches the settings owner.

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { HostEvent } from '@shared/agent-host'
import type { AdminAnswer } from '@shared/host-control'
import type { ConnectStart, MarketConnectParams, MarketServer } from '@shared/marketplace'
import { canonicalJson } from '@shared/mcp-tool-schema'
import type { FromPort } from '@shared/port-rpc'
import type { HostSettingsPart } from '@shared/remote/host-admin'
import type { SettingsPatch } from '@shared/settings'

interface Install {
  reread: boolean
  cleanupLists?: string[]
  login?:
    | { phase: 'starting'; request: number; early: Map<string, string | undefined> }
    | { phase: 'waiting'; loginId: string }
    | { phase: 'superseded'; message: string }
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

  private cleanup(market: NonNullable<SettingsPatch['marketplace']>): AdminAnswer | undefined {
    const remove = market.mcpEdit?.remove
    const removed = Array.isArray(remove) && remove.length === 1 ? remove[0] : undefined
    let key: string | undefined
    for (const [id, install] of this.fresh) {
      if (install.login?.phase !== 'superseded') continue
      if (install.cleanupLists) {
        // Both iOS subscriptions can undo the same install. Reject every matching
        // snapshot in full to preserve sibling edits. Explicit uninstall uses mcpEdit.
        if (!market.mcp) continue
        key ??= listKey(market.mcp)
        if (!install.cleanupLists.includes(key)) continue
      } else {
        if (!install.reread || removed !== id) continue
        // A manual removal by ID is indistinguishable from this cleanup on the first try.
        this.fresh.delete(id)
      }
      return { error: { code: 'conflict', message: install.login.message } }
    }
  }

  async settings(
    method: 'settings.get' | 'settings.update',
    params: unknown,
    run: () => Promise<AdminAnswer>,
  ): Promise<AdminAnswer> {
    const market = method === 'settings.update' ? mcpOnly(params) : undefined
    const conflict = market && this.cleanup(market)
    if (conflict) return conflict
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
    if (typeof request !== 'number' || !call) return
    const install = this.fresh.get(call.serverId)
    if (!install) return
    if (call.installId !== undefined) this.fresh.delete(call.serverId)
    else {
      this.fresh.set(call.serverId, {
        reread: false,
        cleanupLists: install.cleanupLists,
        login: { phase: 'starting', request, early: new Map() },
      })
    }
  }

  private finish(id: string, install: Install, conflict?: string): void {
    if (conflict) install.login = { phase: 'superseded', message: conflict }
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
      const conflict =
        connection.state === 'error' && connection.superseded ? connection.message : undefined
      if (login?.phase === 'starting') {
        // A numbered event can overtake the reply. Only accept our own ID once known.
        if (login.early.size === 8) login.early.delete(login.early.keys().next().value!)
        login.early.set(loginId, conflict)
      } else if (login?.phase === 'waiting' && login.loginId === loginId) {
        this.finish(serverId, install, conflict)
      }
      return
    }
    if (message.type !== 'response' && message.type !== 'error') return
    for (const [id, install] of this.fresh) {
      const { login } = install
      if (login?.phase !== 'starting' || login.request !== message.id) continue
      if (message.type === 'error') {
        const { error } = message
        this.finish(id, install, error.code === 'conflict' ? error.message : undefined)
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

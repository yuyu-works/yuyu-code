// Older phones undo a failed first sign-in with settings.get and an untagged remove.
// Only the device session sees both that edit and the agent host's takeover receipt.
// The receipt can arrive before the replacement's claim reaches the settings owner.

import type { HostEvent } from '@shared/agent-host'
import type { AdminAnswer } from '@shared/host-control'
import type { ConnectStart, MarketConnectParams, MarketServer } from '@shared/marketplace'
import type { FromPort } from '@shared/port-rpc'
import type { HostSettingsPart } from '@shared/remote/host-admin'
import type { ListEdit, SettingsPatch } from '@shared/settings'

interface Install {
  reread: boolean
  login?:
    | { phase: 'starting'; request: number; early: Map<string, string | undefined> }
    | { phase: 'waiting'; loginId: string }
    | { phase: 'superseded'; message: string }
}

// Never intercept a tagged rollback, a batch or an edit carrying other settings.
function singleEdit(params: unknown): ListEdit<MarketServer> | undefined {
  const patch = (params as { patch?: SettingsPatch } | null)?.patch
  const market = patch?.marketplace
  const edit = market?.mcpEdit
  if (
    patch &&
    market &&
    edit &&
    Object.keys(patch).length === 1 &&
    Object.keys(market).length === 1 &&
    Object.keys(edit).length === 1
  ) {
    return edit
  }
}

export class LegacyMcpInstalls {
  private known?: Set<string>
  private readonly fresh = new Map<string, Install>()

  observe(settings: HostSettingsPart): void {
    const servers = settings?.marketplace?.mcp
    if (!Array.isArray(servers)) return
    this.known = new Set(servers.map((server) => server.id))
    for (const id of this.fresh.keys()) {
      if (!this.known.has(id)) this.fresh.delete(id)
    }
  }

  async settings(
    method: 'settings.get' | 'settings.update',
    params: unknown,
    run: () => Promise<AdminAnswer>,
  ): Promise<AdminAnswer> {
    const edit = method === 'settings.update' ? singleEdit(params) : undefined
    if (Array.isArray(edit?.remove) && edit.remove.length === 1) {
      const id = edit.remove[0]!
      const install = this.fresh.get(id)
      if (install?.login?.phase === 'superseded' && install.reread) {
        // A direct uninstall skips the read. If the two are indistinguishable, refuse
        // once with the original conflict, so an explicit removal can still proceed.
        this.fresh.delete(id)
        return { error: { code: 'conflict', message: install.login.message } }
      }
    }
    const put = edit?.put?.length === 1 ? edit.put[0] : undefined
    const added =
      put?.spec?.type === 'http' && put.spec.oauth && this.known && !this.known.has(put.id)
        ? put.id
        : undefined
    // The phone can dismiss the sheet before it has a login ID. Keep the read with
    // that attempt across replies and events, never a retry or reinstall of the same ID.
    const reading = method === 'settings.get' ? [...this.fresh.values()] : []
    const answer = await run()
    if ('error' in answer) return answer
    this.observe(answer.result as HostSettingsPart)
    if (added && this.known?.has(added)) this.fresh.set(added, { reread: false })
    for (const install of reading) {
      if (install.login) install.reread = true
    }
    return answer
  }

  connect(request: unknown, params: unknown): void {
    const call = params as MarketConnectParams | null
    if (typeof request !== 'number' || !call || !this.fresh.has(call.serverId)) return
    if (call.installId !== undefined) this.fresh.delete(call.serverId)
    else {
      this.fresh.set(call.serverId, {
        reread: false,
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

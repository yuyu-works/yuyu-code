// Older phones undo a failed first sign-in with settings.get and an untagged remove.
// Only the device session sees both that edit and the agent host's takeover receipt.
// The receipt can arrive before the replacement's claim reaches the settings owner.

import type { HostEvent } from '@shared/agent-host'
import type { AdminAnswer } from '@shared/host-control'
import type { ConnectStart, MarketConnectParams, MarketServer } from '@shared/marketplace'
import type { FromPort } from '@shared/port-rpc'
import type { HostSettingsPart } from '@shared/remote/host-admin'
import type { ListEdit, SettingsPatch } from '@shared/settings'

type Install =
  | { phase: 'added' }
  | { phase: 'starting'; request: number; early: Map<string, string | undefined> }
  | { phase: 'waiting'; loginId: string }
  | { phase: 'superseded'; message: string; reread: boolean }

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
      if (install?.phase === 'superseded' && install.reread) {
        // A direct uninstall skips the read. If the two are indistinguishable, refuse
        // once with the original conflict, so an explicit removal can still proceed.
        this.fresh.delete(id)
        return { error: { code: 'conflict', message: install.message } }
      }
    }
    const put = edit?.put?.length === 1 ? edit.put[0] : undefined
    const added =
      put?.spec?.type === 'http' && put.spec.oauth && this.known && !this.known.has(put.id)
        ? put.id
        : undefined
    // A read already in flight when the sign-in failed cannot be its cleanup.
    const reading = method === 'settings.get' ? [...this.fresh.values()] : []
    const answer = await run()
    if ('error' in answer) return answer
    this.observe(answer.result as HostSettingsPart)
    if (added && this.known?.has(added)) this.fresh.set(added, { phase: 'added' })
    for (const install of reading) {
      if (install.phase === 'superseded') install.reread = true
    }
    return answer
  }

  connect(request: unknown, params: unknown): void {
    const call = params as MarketConnectParams | null
    if (typeof request !== 'number' || !call || !this.fresh.has(call.serverId)) return
    if (call.installId !== undefined) this.fresh.delete(call.serverId)
    else this.fresh.set(call.serverId, { phase: 'starting', request, early: new Map() })
  }

  private finish(id: string, conflict?: string): void {
    if (conflict) this.fresh.set(id, { phase: 'superseded', message: conflict, reread: false })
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
      const conflict =
        connection.state === 'error' && connection.superseded ? connection.message : undefined
      if (install?.phase === 'starting') {
        // A numbered event can overtake the reply. Only accept our own ID once known.
        if (install.early.size === 8) install.early.delete(install.early.keys().next().value!)
        install.early.set(loginId, conflict)
      } else if (install?.phase === 'waiting' && install.loginId === loginId) {
        this.finish(serverId, conflict)
      }
      return
    }
    if (message.type !== 'response' && message.type !== 'error') return
    for (const [id, install] of this.fresh) {
      if (install.phase !== 'starting' || install.request !== message.id) continue
      if (message.type === 'error') {
        this.finish(id, message.error.code === 'conflict' ? message.error.message : undefined)
        return
      }
      const loginId = (message.result as ConnectStart | null)?.loginId
      if (!loginId) this.fresh.delete(id)
      else if (install.early.has(loginId)) this.finish(id, install.early.get(loginId))
      else this.fresh.set(id, { phase: 'waiting', loginId })
      return
    }
  }
}

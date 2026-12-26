// The key and the address the sessions on a model provider reach it with. An agent takes them as
// its session starts, so an open session goes on with the old ones until its agent connects again:
// right after a change while it is idle, and otherwise once what it does has ended. An agent that
// says nothing of the commands it ends with a session is asked, as the next message goes out.

import { harnessOf } from '@shared/agents'
import type { ProviderAccess } from '../providers/access'
import type { SessionProviderLaunchSpec } from '../providers/adapters'
import type { SessionRecord } from '../storage'
import { PROVIDER_ACCESS_CHANGED_REASON } from './constants'
import type { SessionManagerDeps } from './deps'
import type { Live } from './live'

/** What it needs of the session manager. */
export interface ProviderReconnectsHost {
  readonly deps: Pick<SessionManagerDeps, 'agentProviders' | 'agents' | 'diagnostics'>
  readonly live: ReadonlyMap<string, Live>
  canReopen(live: Live): boolean
  holdsAgent(live: Live): boolean
  /** Its subagents, at work or not. */
  subagents(live: Live): readonly SessionRecord[]
  workingSubagents(live: Live): readonly unknown[]
  detachStale(live: Live): Promise<void>
  dropPrepared(live: Live): Promise<void>
}

export class ProviderReconnects {
  /** What each session was connected with. Gone with the connection, or once it is to end. */
  private readonly used = new WeakMap<Live, ProviderAccess>()

  constructor(private readonly host: ProviderReconnectsHost) {}

  /** The session's agent took `launch`, while whose start the provider may have changed. */
  connected(live: Live, launch: SessionProviderLaunchSpec | undefined): void {
    // OpenCode refreshes its shared server when the process configuration changes.
    if (!launch?.access || harnessOf(live.record.agentId) === 'opencode') {
      this.used.delete(live)
      return
    }
    this.used.set(live, launch.access)
    // The session does not have the connection yet, so there is nothing to let go of here.
    if (this.isOutdated(live) && !this.hasToAsk(live)) this.reconnectOnceIdle(live)
  }

  disconnected(live: Live): void {
    this.used.delete(live)
  }

  /** The providers changed, which a list of models, a price or a balance alone does as well. */
  changed(): void {
    for (const live of [...this.host.live.values()]) {
      if (live.closing || !this.isOutdated(live)) continue
      if (live.prepared && !live.prepared.adopting) {
        void this.host.dropPrepared(live).catch(() => {})
      } else if (this.host.canReopen(live) && !this.hasToAsk(live)) {
        if (live.connection && !this.host.holdsAgent(live)) void this.reconnect(live)
        else this.reconnectOnceIdle(live)
      }
    }
  }

  /** Check for background commands as the next message goes out. */
  async beforeTurn(live: Live): Promise<void> {
    const { connection, turn, startSignal } = live
    if (!connection || !this.isOutdated(live) || !this.host.canReopen(live)) return
    if (this.host.workingSubagents(live).length > 0) return

    const stop = new AbortController()
    const cancel = () => stop.abort()
    const signal = startSignal ? AbortSignal.any([startSignal, stop.signal]) : stop.signal
    turn?.ends.push(cancel)
    try {
      const records = [live.record, ...this.host.subagents(live)]
      const answers = await Promise.all(
        records.map(({ acpSessionId }) =>
          connection.runsUntoldCommands?.(acpSessionId, signal).catch(() => false),
        ),
      )
      if (signal.aborted || live.connection !== connection || !this.isOutdated(live)) return
      if (answers.includes(true)) this.note(live, 'once nothing runs in it')
      else await this.reconnect(live)
    } finally {
      const index = turn?.ends.indexOf(cancel) ?? -1
      if (index >= 0) turn?.ends.splice(index, 1)
    }
  }

  /** Lets go of the agent's side alone: the next message or a retry connects it again. */
  private reconnect(live: Live): Promise<void> {
    this.note(live, 'now')
    return this.host.detachStale(live).catch(() => {})
  }

  private reconnectOnceIdle(live: Live): void {
    this.note(live, 'once idle')
    this.used.delete(live)
    // Over any other reason, some of which are taken back when what they wait for is.
    live.releaseAfterIdle = PROVIDER_ACCESS_CHANGED_REASON
  }

  private note(live: Live, when: string): void {
    this.host.deps.diagnostics.log(
      'info',
      `Session ${live.id} (${live.record.agentId}): ${PROVIDER_ACCESS_CHANGED_REASON}, connects again ${when}`,
    )
  }

  /** Whether only a question tells what goes on in the session after its turns. */
  private hasToAsk(live: Live): boolean {
    const runtime = this.host.deps.agents.runtime(live.record.agentId)
    return runtime?.connection.runsUntoldCommands !== undefined
  }

  /** Whether the provider is reached with something else now. One that is not listed says nothing. */
  isOutdated(live: Live): boolean {
    const used = this.used.get(live)
    const { provider } = live.record
    if (!used || !provider) return false
    const { library } = this.host.deps.agentProviders ?? {}
    const now = library?.accessOf?.(provider.providerId, used.protocol) ?? null
    return now !== null && now !== used.print
  }
}

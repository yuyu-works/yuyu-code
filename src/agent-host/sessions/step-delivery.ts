import { harnessOf } from '@shared/agents'
import type { RemoteStepModeChange } from '@shared/host-dispatch'
import {
  effectiveModeOf,
  isRankedHarness,
  permissionModeRank,
  workflowPermissionRank,
} from '@shared/permission-modes'
import type { FromSession } from '@shared/thread'
import type { AgentConnection, PromptOptions } from '../connection'
import type { SessionManager } from '../sessions'
import { nextModeOf } from './bot-levels'
import type { Live } from './live'
import { matchesStep, narrowRemoteStep } from './lower-step-mode'

type Receipt = { delivered: 'sent' } | { delivered: 'step_busy' } | { delivered: 'step_rejected' }

class StepBusy extends Error {}

/** The sender keeps the text until the agent can take it in a new, limited turn. */
export async function sendRemoteStep(
  sessions: SessionManager,
  sessionId: string,
  text: string,
  from: FromSession | undefined,
  change: RemoteStepModeChange,
): Promise<Receipt> {
  if (sessionId !== change.sessionId) return { delivered: 'step_rejected' }
  try {
    const after = await narrowRemoteStep(sessions, change)
    if (!after) return { delivered: 'step_rejected' }
    const step = new StepDelivery(change, after.incomparable)
    await sessions.sendFromTool(sessionId, text, from, false, 'session', undefined, step)
    return step.receipt.promise
  } catch (error) {
    if (error instanceof StepBusy) return { delivered: 'step_busy' }
    return { delivered: 'step_rejected' }
  }
}

/** A thread-level mode change says nothing about a turn that already started or its helpers. */
export class StepDelivery {
  readonly receipt = Promise.withResolvers<Receipt>()
  started = false
  private blocked = false

  constructor(
    private readonly change: RemoteStepModeChange,
    private readonly incomparable?: string,
  ) {}

  readonly ended = (): void => {
    this.receipt.resolve({ delivered: this.blocked ? 'step_busy' : 'step_rejected' })
  }

  admit(live: Live, busy: boolean): void {
    if (busy || live.turn) throw new StepBusy()
    if (!this.mode(live)) throw new Error('Step mode changed')
  }

  private mode(live: Live): string | null {
    const { agentId, level } = this.change
    const harness = harnessOf(agentId)
    if (!isRankedHarness(harness) || !matchesStep(live.record, this.change)) return null
    const config = live.thread.session.config
    const current = effectiveModeOf(agentId, config)
    if (!current?.value) return null
    const rank = permissionModeRank(harness, current.value)
    const limit = workflowPermissionRank(level)
    // Keep a named, incomparable choice on the same agent. Missing readings never qualify.
    if (rank === null ? this.incomparable !== current.value : rank > limit) return null
    const pending = config.find((option) => option.id === current.optionId)?.pending?.value
    for (const mode of [pending, nextModeOf(live), live.record.botTurnRestore?.value]) {
      if (!mode || mode === this.incomparable) continue
      const next = permissionModeRank(harness, mode)
      if (next === null || next > limit) return null
    }
    return current.value
  }

  /** Recheck after attach, queue writes and any driver-specific wait before the actual send. */
  prepare(
    live: Live,
    connection: AgentConnection,
    busy: () => boolean,
  ): PromptOptions['step'] | false {
    const mode = this.mode(live)
    this.blocked = busy()
    if (!mode || this.blocked) return false
    const start = (running = false, actual?: string | null): boolean => {
      this.blocked = running || busy()
      if (live.turn?.step !== this || live.turn.cancelRequested || this.blocked) return false
      const current = this.mode(live)
      if (!current || (actual !== undefined && current !== actual)) return false
      this.started = true
      this.receipt.resolve({ delivered: 'sent' })
      return true
    }
    if (mode === this.incomparable) return start() ? undefined : false
    return connection.checksStepMode ? { mode, start } : false
  }
}

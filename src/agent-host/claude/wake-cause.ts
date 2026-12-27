import type { MapperEffect } from '../session-updates'
import type {
  BackgroundTasksChangedMessage,
  CommandLifecycleMessage,
  SdkMessage,
  StreamEvent,
  SystemMessage,
  UserMessage,
} from './sdk'

type Cause = { since?: number }

/** One query's evidence. A task can finish long after the request that started it. */
export class WakeCause {
  private readonly sentIds = new Set<string>()
  private readonly heard = new Set<string>()
  // An incomplete or inconsistent listing stays unknown until the task ends.
  private readonly tasks = new Map<string, number | null>()
  private reportsStarts = false
  private earliest?: number
  private mixed = false
  private request?: Cause
  private turnCause: Cause = {}
  private provisional = false

  constructor(private readonly tell: (effect: MapperEffect) => void) {}

  sent(uuid: string): void {
    this.sentIds.add(uuid)
  }

  /** A stop may race with a final listing or completion. */
  stop(id: string): void {
    this.tasks.set(id, null)
  }

  observe(message: SdkMessage): void {
    if ('parent_tool_use_id' in message && message.parent_tool_use_id) return
    if ('agent_id' in message && message.agent_id) return
    switch (message.type) {
      case 'system':
        this.task(message as SystemMessage)
        break
      case 'command_lifecycle': {
        const command = message as CommandLifecycleMessage
        if (command.state !== 'started') return
        if (this.sentIds.has(command.command_uuid)) this.reportsStarts = true
        else this.anotherCause(!command.wakeup_source, command.command_uuid)
        break
      }
      case 'user': {
        const { uuid, isReplay, origin } = message as UserMessage
        if (!isReplay || !origin || origin.kind === 'task-notification') return
        if (uuid && this.sentIds.has(uuid)) return
        const child = origin.kind === 'peer' && origin.senderTaskId
        this.anotherCause(!child, uuid)
        break
      }
      case 'stream_event':
        if ((message as StreamEvent).event.type === 'message_start') {
          // Older versions can replay the user's message after this. Wait for the assistant
          // before reporting a continuation, but keep only what led to this request.
          this.request = this.takeCause()
          this.mixed = false
          this.provisional = false
        }
        break
      case 'result':
        this.endRequest()
        break
    }
  }

  /** A turn can also settle at idle without a result. */
  endRequest(): void {
    this.request = undefined
    this.provisional = false
  }

  private task(message: SystemMessage): void {
    if (message.subtype === 'background_tasks_changed') {
      const { tasks } = message as BackgroundTasksChangedMessage
      if (!Array.isArray(tasks)) return
      for (const task of tasks) {
        if (typeof task?.task_id !== 'string' || !task.task_id) continue
        const { task_id: id, start_time: start } = task
        const before = this.tasks.get(id)
        const known =
          typeof start === 'number' &&
          Number.isFinite(start) &&
          start > 0 &&
          start <= Date.now() &&
          (before === undefined || before === start)
        this.tasks.set(id, known ? start : null)
      }
    } else if (message.subtype === 'task_notification' && message.task_id) {
      const start = this.tasks.get(message.task_id)
      this.tasks.delete(message.task_id)
      if (
        start === undefined ||
        message.status === 'stopped' ||
        message.reason === 'unfinished_at_resume' ||
        message.reason === 'worker_restart'
      )
        return
      if (start === null || start > Date.now()) {
        this.anotherCause(false)
        return
      }
      // Init may have opened the turn before all notifications for its first request arrived.
      if (this.provisional && this.turnCause.since !== undefined) {
        if (start < this.turnCause.since) {
          this.turnCause = { since: start }
          this.tell({ kind: 'agentTurnCause', since: start })
        }
        return
      }
      this.earliest = Math.min(this.earliest ?? start, start)
    }
  }

  private anotherCause(report: boolean, uuid?: string): void {
    this.mixed = true
    this.turnCause = {}
    if (report && (!uuid || !this.heard.has(uuid))) {
      if (uuid) this.heard.add(uuid)
      this.tell({ kind: 'heardElsewhere' })
    }
    if (this.provisional) {
      this.provisional = false
      this.tell({ kind: 'agentTurnCause' })
    }
  }

  private takeCause(): Cause {
    // A turn can end without a message_start. Never spend its notification twice.
    const since = this.earliest
    this.earliest = undefined
    return this.reportsStarts && !this.mixed && since !== undefined ? { since } : {}
  }

  /** An init or a replay can open the turn before its first request. */
  start(): void {
    this.turnCause = this.request ?? this.takeCause()
    this.provisional = !this.request && this.turnCause.since !== undefined
    this.tell({ kind: 'agentTurn', phase: 'started', ...this.turnCause })
  }

  /** A prompt crossed the turn that the agent started. */
  join(): void {
    this.tell({ kind: 'agentTurn', phase: 'joined', ...this.turnCause })
  }

  /** The agent went on after its answer within the same turn. */
  resume(byAgent: boolean): void {
    const cause = this.request ?? this.takeCause()
    if (!byAgent) {
      this.tell({ kind: 'agentTurn', phase: 'joined', ...cause })
      return
    }
    // Report this request alone, but a prompt that joins later joins the whole turn.
    const previous = this.turnCause.since
    this.turnCause =
      previous === undefined || cause.since === undefined
        ? {}
        : { since: Math.min(previous, cause.since) }
    this.tell({ kind: 'agentTurnCause', ...cause })
  }
}

// Tracks background commands started by plain ACP v1 agents (neither Antigravity nor OMP) and
// clears the session's background hold once none of those command processes remain alive.

import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { AnyMessage } from '@agentclientprotocol/sdk/unstable'
import type { SessionTarget } from '../connection'
import { findToolEntryId } from '../session-updates'
import {
  findCommandRoots,
  findUniqueDirectChild,
  isProcess,
  type ProcessControl,
  type ProcessId,
  type ProcessRow,
} from '../process-tree'

/**
 * Marker attached before ACP v1 SDK schema parsing so a wire `status: 'cancelled'` on
 * `tool_call` / `tool_call_update` survives the v1 SDK's enum stripping.
 */
export const CANCELLED_TOOL_STATUS_META = 'sh.kettu/cancelledToolCall'

/** Preserves `status: 'cancelled'` on incoming ACP v1 tool call updates before SDK parsing. */
export function preserveCancelledToolStatus(message: AnyMessage): AnyMessage {
  if (!('method' in message) || message.method !== 'session/update') return message
  const params = message.params as { sessionId?: unknown; update?: Record<string, unknown> } | null
  const update = params?.update
  if (
    !update ||
    typeof update !== 'object' ||
    (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') ||
    update.status !== 'cancelled'
  ) {
    return message
  }
  const rest = { ...update }
  delete rest.status
  const meta =
    typeof update._meta === 'object' && update._meta !== null
      ? { ...(update._meta as Record<string, unknown>) }
      : {}
  meta[CANCELLED_TOOL_STATUS_META] = true
  return {
    ...message,
    params: {
      ...params,
      update: { ...rest, _meta: meta },
    },
  } as AnyMessage
}

/** Backoff intervals (ms) after a turn ends before polling the process table again. */
export const DEFAULT_PLAIN_COMMAND_POLL_DELAYS_MS: readonly number[] = [
  1_500, 5_000, 15_000, 30_000, 60_000,
]

export interface PlainBackgroundCommandsHost {
  target(sessionId: string): SessionTarget | undefined
  isPrompting(sessionId: string): boolean
  isClosed(): boolean
  processRoot(sessionId: string): ProcessId | undefined
  processControl(): ProcessControl
}

interface TrackedCommand {
  entryId: string
  /** Null when a Monitor call carries no command string and cannot be matched in the process table. */
  command: string | null
  startedAt: number
  boundProcess: ProcessId | null
}

interface SessionRecord {
  commands: Map<string, TrackedCommand>
  generation: number
  watching: boolean
  step: number
  nextCheckAt: number
  target: SessionTarget | null
}

function backgroundCommandSpec(
  update: acp.ToolCallUpdate,
): { matched: true; command: string | null } | { matched: false } {
  const input =
    typeof update.rawInput === 'object' && update.rawInput !== null
      ? (update.rawInput as Record<string, unknown>)
      : null
  if (input?.run_in_background === true && typeof input.command === 'string') {
    const trimmed = input.command.trim()
    return { matched: true, command: trimmed ? input.command : null }
  }
  const meta = update._meta as { claudeCode?: { toolName?: unknown } } | null | undefined
  if (meta?.claudeCode?.toolName === 'Monitor') {
    const raw = typeof input?.command === 'string' ? input.command : null
    const trimmed = raw?.trim() ?? ''
    return { matched: true, command: trimmed ? raw : null }
  }
  return { matched: false }
}

function sameProcessId(a: ProcessId, b: ProcessId): boolean {
  if (a.pid !== b.pid) return false
  if (a.startedAt === null || b.startedAt === null) return true
  return Math.abs(a.startedAt - b.startedAt) <= 2_000
}

function isFailedOrCancelled(update: acp.ToolCallUpdate): boolean {
  const status = update.status as string | null | undefined
  if (status === 'failed' || status === 'cancelled') return true
  const meta = update._meta as Record<string, unknown> | null | undefined
  return meta?.[CANCELLED_TOOL_STATUS_META] === true
}

function clearBackgroundEffect(target: SessionTarget): void {
  target.apply({
    patches: [],
    effects: [{ kind: 'backgroundRunning', running: false, listed: false }],
  })
}

export class PlainBackgroundCommands {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly delays: readonly number[]
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerDueAt = 0
  private polling = false
  private stopped = false

  constructor(
    private readonly host: PlainBackgroundCommandsHost,
    options?: { pollDelaysMs?: readonly number[] },
  ) {
    const configured = options?.pollDelaysMs?.filter((ms) => Number.isFinite(ms) && ms >= 0)
    this.delays =
      configured && configured.length > 0 ? configured : DEFAULT_PLAIN_COMMAND_POLL_DELAYS_MS
  }

  onUpdate(
    sessionId: string,
    update: acp.SessionUpdate,
    target: SessionTarget,
    replaying: boolean,
  ): void {
    if (this.stopped || replaying) return
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return
    this.onToolCall(sessionId, update, target)
  }

  onToolCall(
    sessionId: string,
    update: acp.ToolCallUpdate,
    target: SessionTarget,
    explicitEntryId?: string,
  ): void {
    if (this.stopped) return
    const entryId = this.resolveEntryId(target, update.toolCallId, explicitEntryId)
    if (isFailedOrCancelled(update)) {
      const session = this.sessions.get(sessionId)
      if (!session || !session.commands.delete(entryId)) return
      session.generation++
      if (session.commands.size === 0) {
        this.sessions.delete(sessionId)
        this.schedule()
        if (!this.host.isClosed() && this.host.target(sessionId) === target) {
          clearBackgroundEffect(target)
        }
      }
      return
    }

    const spec = backgroundCommandSpec(update)
    if (!spec.matched) return

    let session = this.sessions.get(sessionId)
    if (!session) {
      session = {
        commands: new Map(),
        generation: 0,
        watching: false,
        step: 0,
        nextCheckAt: 0,
        target,
      }
      this.sessions.set(sessionId, session)
    } else {
      session.target = target
    }

    const existing = session.commands.get(entryId)
    if (existing) {
      if (existing.command === null && spec.command !== null) {
        existing.command = spec.command
        session.generation++
        this.armIdleWatch(sessionId, session)
      }
      return
    }

    session.commands.set(entryId, {
      entryId,
      command: spec.command,
      startedAt: Date.now(),
      boundProcess: null,
    })
    session.generation++
    this.armIdleWatch(sessionId, session)
  }

  private resolveEntryId(
    target: SessionTarget,
    toolCallId: string,
    explicitEntryId?: string,
  ): string {
    if (explicitEntryId) return explicitEntryId
    const ctx = target.context()
    return findToolEntryId(ctx, toolCallId) ?? ctx.scope?.tools?.get(toolCallId) ?? toolCallId
  }

  private armIdleWatch(sessionId: string, session: SessionRecord): void {
    if (this.host.isPrompting(sessionId) || this.host.isClosed()) return
    session.watching = true
    session.step = 0
    session.nextCheckAt = Date.now() + this.delayForStep(0)
    this.schedule()
  }

  onPromptStart(sessionId: string): void {
    if (this.stopped) return
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.generation++
    if (session.watching) {
      session.watching = false
      this.schedule()
    }
  }

  onPromptEnd(sessionId: string): void {
    if (this.stopped || this.host.isClosed()) return
    const session = this.sessions.get(sessionId)
    if (!session) return

    // Drop commands we cannot match in the process table (e.g. Monitor without a command string).
    for (const [id, cmd] of session.commands) {
      if (cmd.command === null) session.commands.delete(id)
    }
    if (session.commands.size === 0) {
      this.releaseSession(sessionId, session)
      return
    }

    const root = this.host.processRoot(sessionId)
    const control = this.host.processControl()
    if (!root || !control.listWithCommand) {
      this.releaseSession(sessionId, session)
      return
    }

    session.target = this.host.target(sessionId) ?? session.target
    session.watching = true
    session.step = 0
    session.nextCheckAt = Date.now() + this.delayForStep(0)
    this.schedule()
  }

  forget(sessionId: string): void {
    if (this.sessions.delete(sessionId)) this.schedule()
  }

  stop(): void {
    this.stopped = true
    this.sessions.clear()
    this.clearTimer()
  }

  private delayForStep(step: number): number {
    return this.delays[Math.min(step, this.delays.length - 1)]!
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerDueAt = 0
    }
  }

  private releaseSession(sessionId: string, session: SessionRecord): void {
    if (this.sessions.get(sessionId) !== session) return
    this.sessions.delete(sessionId)
    this.schedule()
    if (this.stopped || this.host.isClosed() || this.host.isPrompting(sessionId)) return
    const target = this.host.target(sessionId)
    if (target && (session.target === null || target === session.target)) {
      clearBackgroundEffect(target)
    }
  }

  private schedule(): void {
    if (this.stopped || this.polling) return
    let earliest = Infinity
    for (const [sessionId, session] of this.sessions) {
      if (!session.watching || session.commands.size === 0 || this.host.isPrompting(sessionId)) {
        continue
      }
      if (session.nextCheckAt < earliest) earliest = session.nextCheckAt
    }
    if (!Number.isFinite(earliest)) {
      this.clearTimer()
      return
    }
    if (this.timer !== null && this.timerDueAt <= earliest) return
    this.clearTimer()
    const delay = Math.max(0, earliest - Date.now())
    this.timerDueAt = earliest
    const timer = setTimeout(() => {
      if (this.timer !== timer) return
      this.timer = null
      this.timerDueAt = 0
      void this.poll()
    }, delay)
    timer.unref?.()
    this.timer = timer
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.polling || this.host.isClosed()) return
    const now = Date.now()
    const snapshots: Array<{
      sessionId: string
      session: SessionRecord
      root: ProcessId
      target: SessionTarget
      generation: number
      checkedIds: Set<string>
    }> = []

    for (const [sessionId, session] of [...this.sessions]) {
      if (!session.watching || session.commands.size === 0 || this.host.isPrompting(sessionId)) {
        continue
      }
      if (session.nextCheckAt > now) continue
      const target = this.host.target(sessionId)
      if (!target || (session.target !== null && target !== session.target)) {
        this.sessions.delete(sessionId)
        continue
      }
      const root = this.host.processRoot(sessionId)
      if (!root) {
        this.releaseSession(sessionId, session)
        continue
      }
      snapshots.push({
        sessionId,
        session,
        root,
        target,
        generation: session.generation,
        checkedIds: new Set(session.commands.keys()),
      })
    }

    if (snapshots.length === 0) {
      this.schedule()
      return
    }

    const control = this.host.processControl()
    if (!control.listWithCommand) {
      for (const item of snapshots) this.releaseSession(item.sessionId, item.session)
      return
    }

    this.polling = true
    try {
      const rows = await control.listWithCommand().catch(() => null)
      if (this.stopped || this.host.isClosed()) return

      const valid: typeof snapshots = []
      for (const item of snapshots) {
        if (this.sessions.get(item.sessionId) !== item.session) continue
        if (this.host.target(item.sessionId) !== item.target) {
          this.sessions.delete(item.sessionId)
          continue
        }
        if (this.host.isPrompting(item.sessionId)) {
          item.session.watching = false
          continue
        }
        if (item.session.generation !== item.generation) {
          // A new turn or command began while the process list was in flight; discard this stale
          // snapshot and let the refreshed schedule check the current commands.
          continue
        }
        valid.push(item)
      }

      if (rows === null) {
        // Process listing failed: drop the checked commands rather than holding forever.
        for (const item of valid) {
          for (const id of item.checkedIds) item.session.commands.delete(id)
        }
      } else {
        const groups: Array<{ root: ProcessId; items: typeof snapshots }> = []
        for (const item of valid) {
          const group = groups.find((g) => sameProcessId(g.root, item.root))
          if (group) group.items.push(item)
          else groups.push({ root: item.root, items: [item] })
        }
        for (const group of groups) {
          this.reconcileRootGroup(group.items, rows, group.root, control.platform)
        }
      }

      for (const item of valid) {
        if (item.session.commands.size === 0) {
          this.releaseSession(item.sessionId, item.session)
          continue
        }
        item.session.step = Math.min(item.session.step + 1, this.delays.length - 1)
        item.session.nextCheckAt = Date.now() + this.delayForStep(item.session.step)
      }
    } finally {
      this.polling = false
      this.schedule()
    }
  }

  private reconcileRootGroup(
    items: ReadonlyArray<{ sessionId: string; session: SessionRecord; checkedIds: Set<string> }>,
    rows: ProcessRow[],
    root: ProcessId,
    platform: ProcessControl['platform'],
  ): void {
    const rootGone = rows.length > 0 && !rows.some((row) => isProcess(row, root))
    if (rootGone) {
      for (const item of items) {
        for (const id of item.checkedIds) item.session.commands.delete(id)
      }
      return
    }

    const dueChecked = new Map<SessionRecord, Set<string>>(
      items.map((item) => [item.session, item.checkedIds]),
    )
    const ownBoundOf = (session: SessionRecord): ProcessId[] => {
      const list: ProcessId[] = []
      for (const cmd of session.commands.values()) {
        if (cmd.boundProcess) list.push(cmd.boundProcess)
      }
      return list
    }

    // Exclusion list used ONLY by the `findUniqueDirectChild` fallback: every bound or
    // text-matched process across all sessions sharing `root`. Text matching itself only
    // excludes the session's own bindings so sibling sessions running identical commands never
    // drop each other prematurely.
    const claimed: ProcessId[] = []
    const claim = (proc: ProcessId) => {
      if (!claimed.some((b) => sameProcessId(b, proc))) claimed.push(proc)
    }

    const sameRootSessions: SessionRecord[] = []
    for (const [sid, session] of this.sessions) {
      const r = this.host.processRoot(sid)
      if (!r || !sameProcessId(r, root)) continue
      sameRootSessions.push(session)
      for (const cmd of session.commands.values()) {
        if (cmd.boundProcess) claim(cmd.boundProcess)
      }
    }

    // Pre-match unbound commands belonging to non-due/prompting sessions sharing this root.
    let otherUnmatched = false
    for (const session of sameRootSessions) {
      const checked = dueChecked.get(session)
      const ownBound = ownBoundOf(session)
      for (const cmd of session.commands.values()) {
        if (checked?.has(cmd.entryId) || cmd.boundProcess) continue
        if (cmd.command === null) {
          otherUnmatched = true
          continue
        }
        const roots = findCommandRoots(rows, root, platform, cmd.command, cmd.startedAt).filter(
          (row) => !ownBound.some((bound) => isProcess(row, bound)),
        )
        if (roots.length === 0) otherUnmatched = true
        else for (const row of roots) claim({ pid: row.pid, startedAt: row.startedAt })
      }
    }

    const unresolved: Array<{ session: SessionRecord; cmd: TrackedCommand }> = []
    for (const item of items) {
      for (const id of item.checkedIds) {
        const cmd = item.session.commands.get(id)
        if (!cmd) continue
        if (cmd.command === null) {
          item.session.commands.delete(cmd.entryId)
          continue
        }
        if (cmd.boundProcess) {
          const stillAlive = rows.some(
            (row) =>
              row.pid > 1 &&
              row.pid !== root.pid &&
              row.pid !== process.pid &&
              isProcess(row, cmd.boundProcess!),
          )
          if (!stillAlive) item.session.commands.delete(cmd.entryId)
          continue
        }
        const ownBound = ownBoundOf(item.session)
        const roots = findCommandRoots(rows, root, platform, cmd.command, cmd.startedAt).filter(
          (row) => !ownBound.some((bound) => isProcess(row, bound)),
        )
        if (roots.length === 1) {
          const proc = { pid: roots[0]!.pid, startedAt: roots[0]!.startedAt }
          cmd.boundProcess = proc
          claim(proc)
        } else if (roots.length > 1) {
          for (const row of roots) claim({ pid: row.pid, startedAt: row.startedAt })
        } else {
          unresolved.push({ session: item.session, cmd })
        }
      }
    }

    if (unresolved.length === 1 && !otherUnmatched) {
      const only = unresolved[0]!
      const uniqueChild = findUniqueDirectChild(rows, root, platform, only.cmd.startedAt, claimed)
      if (uniqueChild) {
        only.cmd.boundProcess = { pid: uniqueChild.pid, startedAt: uniqueChild.startedAt }
        unresolved.length = 0
      }
    }

    for (const { session, cmd } of unresolved) {
      session.commands.delete(cmd.entryId)
    }
  }
}

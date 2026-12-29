import { harnessOf, type FromSession } from '@shared/thread'
import type { SessionRecord } from '../storage'
import {
  fullAccessHolds,
  isOwnOrigin,
  leastTrusted,
  originBrought,
  receivedWithPrompt,
  sentWorkOrigin,
  workOriginOfPrompt,
  type TurnOrigin,
  type TurnPrompt,
} from '../turn-origin'
import type { SessionManagerDeps } from './deps'
import type { Live, Turn } from './live'

/** What a turn begins with that the session's agent starts by itself. */
export const BY_AGENT: TurnPrompt = { kettu: true, own: false, source: 'agent' }

function agentPrompt(since?: number): TurnPrompt {
  return since === undefined ? BY_AGENT : { ...BY_AGENT, source: 'own_task', madeAt: since }
}

/** Sets an origin kept with a session; true when it now counts as less trusted than it did. */
function setOrigin(
  record: SessionRecord,
  key: 'workOrigin' | 'received',
  origin: TurnOrigin | undefined,
): boolean {
  const before = record[key]
  if (origin) record[key] = origin
  else delete record[key]
  return before !== origin && leastTrusted(before, origin) === origin
}

/**
 * Leave session timestamps on the wall clock. After it goes back, the next span must
 * still start no earlier than any time the host already saw, even once it catches up.
 */
export function workClock(read: () => number) {
  let latest = -Infinity
  const now = () => {
    const time = read()
    latest = Math.max(latest, time)
    return time
  }
  const ownStart = () => {
    now()
    return latest
  }
  return { now, ownStart }
}

export interface SessionWorkOriginsHost {
  readonly now: () => number
  readonly ownStart: () => number
  readonly deps: SessionManagerDeps
  readonly records: ReadonlyMap<string, SessionRecord>
  readonly live: ReadonlyMap<string, Live>
  bringsOutsideText(from: FromSession): boolean
  saveIndex(id: string): void
  hasRealBackgroundWork(live: Live): boolean
  workingSubagents(live: Live): { child: Live; waiting: boolean }[]
}

export interface RoutineCreateTurn {
  turnId: string
  botId: string
  hasReports: boolean
}

export class SessionWorkOrigins {
  // Only the owner's opening prompt can start this list. Losing it is final for this turn.
  private readonly routineReports = new WeakMap<Turn, Map<string, string>>()

  constructor(private readonly host: SessionWorkOriginsHost) {}

  /** Keep the original authority to create a one-time Routine separate from general ownership. */
  beginRoutineCreation(live: Live, turn: Turn): void {
    if (
      turn.source === 'user' &&
      !turn.byAgent &&
      !turn.interSession &&
      live.userTurn &&
      live.record.turnOrigin === 'owner' &&
      live.record.workOrigin === 'owner' &&
      live.askedBy === 'owner' &&
      !this.otherCallersRun(live)
    ) {
      this.routineReports.set(turn, new Map())
    }
  }

  // The local session can receive outside text before the Bot has updated its request.
  private routineReportRequest(botId: string | undefined, sessionId: string): string | undefined {
    const work = this.host.live.get(sessionId)?.record ?? this.host.records.get(sessionId)
    const bot = work?.bot
    if (
      !botId ||
      work?.origin !== 'bot_work' ||
      !fullAccessHolds(work.received) ||
      bot?.role !== 'work' ||
      bot.sourceKind !== 'main' ||
      bot.homeHostId != null ||
      bot.botId !== botId ||
      !bot.requestId ||
      !this.host.deps.botWorkHasFullAccess?.(botId, sessionId, bot.requestId)
    )
      return
    return bot.requestId
  }

  private joinRoutineReports(live: Live, prompts: readonly TurnPrompt[]): void {
    const { turn, record } = live
    if (!turn) return
    const reports = this.routineReports.get(turn)
    if (!reports) return
    for (const { source, from, kettu, channel } of prompts) {
      // Only the host's completion envelope and the local work record can vouch for a report.
      // A summary, including any text the worker quoted, never supplies permission.
      const verified =
        (source === 'own_report' && from?.turnOrigin === 'owner') ||
        (source === 'report' && (from?.turnOrigin === 'report' || from?.turnOrigin === 'continued'))
      if (
        !verified ||
        !kettu ||
        channel ||
        !from ||
        from.hostId != null ||
        from.outside ||
        from.ceiling !== null ||
        from.ended?.stopReason !== 'end_turn'
      ) {
        this.routineReports.delete(turn)
        return
      }
      const request = this.routineReportRequest(record.bot?.botId, from.sessionId)
      if (!request) {
        this.routineReports.delete(turn)
        return
      }
      reports.set(request, from.sessionId)
    }
  }

  /** Recheck every local grant, including when a tool has been awaiting its inputs. */
  routineCreateTurn(live: Live): RoutineCreateTurn | undefined {
    const { turn, record } = live
    const bot = record.bot
    if (
      !turn ||
      turn.ended ||
      turn.cancelRequested ||
      !turn.promptDispatched ||
      turn.settledByWait ||
      !live.userTurn ||
      live.channelTurn ||
      record.turnOrigin !== 'owner' ||
      !bot ||
      !fullAccessHolds(this.workOrigin(live.id)) ||
      this.otherCallersRun(live)
    )
      return
    const reports = this.routineReports.get(turn)
    // The first report can arrive while the tool is preparing its draft. Until then only
    // the owner's original direct permission can authorize a write.
    if (!reports || (!reports.size && (live.askedBy !== 'owner' || record.workOrigin !== 'owner')))
      return
    for (const [request, id] of reports) {
      if (this.routineReportRequest(bot.botId, id) !== request) {
        this.routineReports.delete(turn)
        return
      }
    }
    return { turnId: turn.turnId, botId: bot.botId, hasReports: reports.size > 0 }
  }

  /**
   * Keeps what `prompts` do to the origin of work the session sends out and, for a Bot's work, to
   * what that has received; `joins` when they reach a turn already running. What gets less trusted
   * is written at once: wait for `live.originSaved` before the agent gets them.
   */
  noteWorkOrigin(
    live: Live,
    prompts: readonly TurnPrompt[],
    options?: { joins?: boolean },
  ): boolean {
    this.noteAskedBy(live, prompts, options)
    // A subagent works for its session's turn.
    const record = this.rootRecordOf(live.record)
    const origins = prompts.map((prompt) =>
      originBrought(live.record, prompt, (from) => this.host.bringsOutsideText(from)),
    )
    const kept = record.workOrigin
    const added = leastTrusted(
      ...prompts.map((prompt, index) =>
        workOriginOfPrompt(prompt, origins[index]!, kept, record.ownSince, this.host.now()),
      ),
    )
    // What an earlier turn left running may send out work in the middle of this one.
    const joins = options?.joins || record !== live.record || this.earlierWorkRuns(live)
    if (!options?.joins && record === live.record) live.workOriginBefore = kept
    if (!options?.joins) live.ownSinceBefore = record.ownSince
    const holds = fullAccessHolds(added)
    // A resume only goes on with a turn, which the user may have taken out of the thread since.
    const begins = !joins && prompts.every(({ source }) => source !== 'resume')
    const stillOwn = holds && (record.ownSince !== undefined || (begins && isOwnOrigin(added)))
    const root = this.host.live.get(record.id) ?? live
    const asked = root === live && !options?.joins ? null : root.workOriginAsked
    root.workOriginAsked = asked && {
      origin: leastTrusted(asked.origin, added),
      stillOwn: asked.stillOwn && holds,
    }
    let lowered = setOrigin(record, 'workOrigin', joins ? leastTrusted(kept, added) : added)
    // A message can arrive before there is even a turn to save with it.
    if (prompts.some(({ source }) => source === 'elsewhere')) lowered = true
    if (stillOwn) record.ownSince ??= this.host.ownStart()
    else delete record.ownSince
    let told: Promise<void> | undefined
    if (record.bot?.role === 'work') {
      const received = leastTrusted(
        ...prompts.map((prompt, index) =>
          receivedWithPrompt(prompt, origins[index]!, record.received),
        ),
      )
      if (setOrigin(record, 'received', received)) lowered = true
      told = this.host.deps.botWorkReceived?.(record.id, record.bot, received)
    }
    const review = this.host.deps.reviewBotRole?.(record.id, record.workOrigin)
    if (review) told = Promise.all([told, review]).then(() => {})
    if (lowered || told) this.saveOrigin(live, record, lowered, told)
    return holds
  }

  /**
   * Keeps whose the turn is by `prompts` alone, for `actsForUser`; `joins` when they reach a turn
   * already running.
   */
  noteAskedBy(live: Live, prompts: readonly TurnPrompt[], options?: { joins?: boolean }): void {
    const record = this.rootRecordOf(live.record)
    const root = this.host.live.get(record.id) ?? live
    const kept = root.askedBy ?? record.workOrigin
    const added = leastTrusted(
      ...prompts.map((prompt) => {
        const origin = originBrought(live.record, prompt, (from) =>
          this.host.bringsOutsideText(from),
        )
        return workOriginOfPrompt(prompt, origin, kept, record.ownSince, this.host.now())
      }),
    )
    const joins = options?.joins || record !== live.record
    if (joins) this.joinRoutineReports(root, prompts)
    root.askedBy = joins ? leastTrusted(kept, added) : added
  }

  /**
   * The same for a message that reached an agent whose prompt was only held open by background
   * work. Antigravity takes it as a prompt of its own, so the turn starts over with it; in any
   * other agent it joins what the agent went on with.
   */
  noteAskedInWait(live: Live, prompt: TurnPrompt): void {
    if (harnessOf(live.record.agentId) !== 'antigravity') return
    this.noteAskedBy(live, [prompt])
    // What the agent did by itself is over, unless it had something else call tools meanwhile.
    if (!live.workOriginAsked || this.otherCallersRun(live)) return
    setOrigin(live.record, 'workOrigin', live.workOriginAsked.origin)
    // Only the user's own word makes up for that. A report or a notice goes on from it.
    if (live.workOriginAsked.stillOwn && isOwnOrigin(live.askedBy))
      live.record.ownSince = this.host.ownStart()
  }

  /** A message that did not come through the app joins even an idle session. */
  heardElsewhere(live: Live): void {
    const record = this.rootRecordOf(live.record)
    // With neither origin, an idle session would still count as the user's first turn.
    if (record.workOrigin === undefined && record.turnOrigin === undefined)
      record.workOrigin = 'unattended'
    this.noteWorkOrigin(live, [{ own: false, source: 'elsewhere' }], { joins: true })
  }

  /** A prompt crossing the start of an agent turn and the agent's answer share one turn. */
  agentTurn(live: Live, phase: 'started' | 'joined', since?: number): void {
    live.agentTurn = phase === 'started'
    live.pendingAgentSince = live.agentTurn ? since : undefined
    const { turn } = live
    if (turn && !turn.byAgent && !turn.ended) {
      if (phase === 'joined') turn.joinedWake = true
      this.joinAgentTurn(live, since, phase === 'joined' || !turn.promptDispatched)
    }
  }

  /** A new cause joins the same turn, even when it is still waiting to open. */
  agentTurnCause(live: Live, since?: number): void {
    const { turn } = live
    if (!live.agentTurn && !turn?.joinedWake) return
    if (live.agentTurn && !turn?.byAgent) {
      const first = live.pendingAgentSince
      live.pendingAgentSince =
        first === undefined || since === undefined ? undefined : Math.min(first, since)
    }
    if (turn && !turn.ended) {
      this.joinAgentTurn(live, since, turn.joinedWake === true || !turn.promptDispatched)
    }
  }

  takeAgentPrompt(live: Live): TurnPrompt {
    const prompt = agentPrompt(live.pendingAgentSince)
    delete live.pendingAgentSince
    return prompt
  }

  private joinAgentTurn(live: Live, since: number | undefined, mayFollowEarlier: boolean): void {
    const holds = this.noteWorkOrigin(live, [agentPrompt(since)], { joins: true })
    if (!holds && mayFollowEarlier) this.joinTurnBefore(live)
  }

  /**
   * Counts what the agent does from now on as its own, as in a turn it starts: the answer to what
   * the turn was asked is out, and no message set off the rest.
   */
  goesOnByItself(live: Live): void {
    if (!live.turn) return
    const record = this.rootRecordOf(live.record)
    const root = this.host.live.get(record.id) ?? live
    const asked = root.workOriginAsked ?? {
      origin: record.workOrigin,
      stillOwn: record.ownSince !== undefined,
    }
    this.joinAgentTurn(live, undefined, true)
    root.workOriginAsked = asked
  }

  /** Counts the first message of a Bot's new work as received before the session is first saved. */
  receiveFirst({ record, first }: Live): void {
    if (!first || !record.received) return
    const prompt = { ...first, own: first.user === true }
    const origin = originBrought(record, prompt, (from) => this.host.bringsOutsideText(from))
    setOrigin(record, 'received', receivedWithPrompt(prompt, origin, record.received))
  }

  /** Writes what `noteWorkOrigin` kept; `live.originSaved` waits for it and never fails. */
  saveOrigin(
    live: Live,
    record: SessionRecord,
    lowered: boolean,
    told: Promise<void> | undefined,
  ): void {
    let written: Promise<boolean> | undefined
    if (lowered && this.host.records.has(record.id)) {
      this.host.saveIndex(record.id)
      written = this.host.deps.file.flushWritten()
    }
    // Unwritten or not, it already counts as less trusted here, and the file is written again.
    const saved = Promise.all([live.originSaved, written, told]).then(
      () => {},
      (error: unknown) => {
        this.host.deps.diagnostics.log(
          'warn',
          `Could not save who set off session ${record.id}: ${String(error)}`,
        )
      },
    )
    live.originSaved = saved
    void saved.then(() => {
      if (live.originSaved === saved) live.originSaved = null
    })
  }

  /**
   * A plugin has a part in what the user wrote. The turn stays the user's as before, but nothing
   * goes on from it as their own until they write again. Wait for `live.originSaved` before the
   * agent gets it.
   */
  notePluginPart(live: Live): void {
    const record = this.rootRecordOf(live.record)
    const root = this.host.live.get(record.id) ?? live
    if (root.turn) this.routineReports.delete(root.turn)
    if (root.workOriginAsked) root.workOriginAsked.stillOwn = false
    if (record.ownSince === undefined) return
    delete record.ownSince
    this.saveOrigin(live, record, true, undefined)
  }

  /** The agent never got what opened the turn, so the session counts for no more than before it. */
  takeBackOrigin(live: Live): void {
    const { record } = live
    if (this.rootRecordOf(record) !== record) return
    live.askedBy = undefined
    setOrigin(record, 'workOrigin', leastTrusted(live.workOriginBefore, record.workOrigin))
    if (live.ownSinceBefore === undefined) delete record.ownSince
    this.saveOrigin(live, record, true, undefined)
  }

  /** Keeps and saves the origins of prompts about to be steered into the running turn. */
  async noteBeforeSteer(live: Live, prompts: readonly TurnPrompt[]): Promise<void> {
    this.noteWorkOrigin(live, prompts, { joins: true })
    await live.originSaved
  }

  /** Whether something of an earlier turn still runs, so that a new turn does not start alone. */
  private earlierWorkRuns(live: Live): boolean {
    return (
      live.thread.session.waitingBackground === true ||
      this.host.hasRealBackgroundWork(live) ||
      this.otherCallersRun(live)
    )
  }

  /**
   * Whether anything but the running turn may call the session's tools now, as a subagent does. A
   * command, a monitor and a timer do not: they wake the agent, for a turn of its own.
   */
  private otherCallersRun(live: Live): boolean {
    return this.knownCallersRun(live) || this.mayRunUntoldSubagents(live)
  }

  /** Work whose end we can wait for. Some ACP drivers may have unseen helpers forever. */
  knownCallersRun(live: Live): boolean {
    const { background = [], swarm } = live.thread.session
    const tasks = background.filter(({ status }) => status === 'running')
    return (
      live.agentTurn ||
      live.unansweredCancel !== null ||
      this.host.workingSubagents(live).length > 0 ||
      (swarm?.members.some(({ role, state }) => role !== 'coordinator' && state === 'working') ??
        false) ||
      tasks.some(({ kind }) => kind !== 'shell' && kind !== 'monitor') ||
      (live.background && (tasks.length === 0 || live.backgroundUnnamed))
    )
  }

  /** The same of a subagent its agent does not tell of; the agent may run on without the session. */
  private mayRunUntoldSubagents({ connection, record }: Live): boolean {
    const running = connection ?? this.host.deps.agents.runtime(record.agentId)?.connection
    return running?.mayRunUntoldSubagents?.(record.acpSessionId) === true
  }

  /** The record of the session a subagent works in; any other session's own. */
  rootRecordOf(record: SessionRecord): SessionRecord {
    let root = record
    while (root.origin === 'subagent' && root.parentId) {
      const parent =
        this.host.live.get(root.parentId)?.record ?? this.host.records.get(root.parentId)
      if (!parent) break
      root = parent
    }
    return root
  }

  /**
   * The origin that work the session sends out now gets; undefined when unknown. A subagent's is
   * its session's.
   */
  workOrigin(sessionId: string): TurnOrigin | undefined {
    const record = this.host.live.get(sessionId)?.record ?? this.host.records.get(sessionId)
    return record && sentWorkOrigin(this.rootRecordOf(record))
  }

  /** The same by the session's last turn alone, whatever else reached it before. */
  turnWorkOrigin(sessionId: string): TurnOrigin | undefined {
    const record = this.host.live.get(sessionId)?.record ?? this.host.records.get(sessionId)
    return record && this.rootRecordOf(record).workOrigin
  }

  /** What a Bot's work has received so far; undefined when unknown. */
  workReceived(sessionId: string): TurnOrigin | undefined {
    return (this.host.live.get(sessionId)?.record ?? this.host.records.get(sessionId))?.received
  }

  /** The running turn goes on with the one before it too, and counts as no more trusted. */
  private joinTurnBefore(live: Live): void {
    const { record } = live
    const joined = leastTrusted(record.workOrigin, live.workOriginBefore)
    if (setOrigin(record, 'workOrigin', joined)) this.saveOrigin(live, record, true, undefined)
  }

  /**
   * Whether what the session does now is only what the user wrote there. Either all that may still
   * run in it is, or their message alone started the running turn and nothing else can call tools
   * beside that. A session that has run nothing yet counts as theirs.
   */
  actsForUser(sessionId: string): boolean {
    const called = this.host.live.get(sessionId)?.record ?? this.host.records.get(sessionId)
    if (!called) return false
    const record = this.rootRecordOf(called)
    if (record.workOrigin === 'owner') return true
    const live = this.host.live.get(record.id)
    const running = live?.turn && !live.turn.ended
    if (!running) return record.workOrigin === undefined && record.turnOrigin === undefined
    return live.askedBy === 'owner' && !this.otherCallersRun(live)
  }
}

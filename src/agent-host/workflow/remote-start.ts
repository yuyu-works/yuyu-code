import { isRecordDamaged } from '@shared/agent-host'
import { narrowTaskPermissionPolicy } from '@shared/permission-modes'
import type { FromSession } from '@shared/thread'
import {
  ACTIVE_DISPATCH_STATUSES,
  type HostBridgeAnswer,
  type HostBridgeCall,
  type RemoteAgentCatalog,
  type RemoteSessionInspect,
  type RemoteSessionSummary,
} from '@shared/host-dispatch'
import { stepOf } from './graph'
import type { RoundRecord, TaskRecord } from './model'
import { remoteAgainPrompt, remoteStepPrompt, type StepPromptOptions } from './prompts'
import { buildRemoteCreateParams } from './remote'
import { beginLaunch, launchUnanswered, type RemoteLaunch } from './remote-launch'
import type { RemoteMessages } from './remote-messages'
import { noteRemoteTurn, type RemoteStopManager } from './remote-stops'
import type { StepPermissions } from './step-permissions'

interface Start {
  task: TaskRecord
  round: RoundRecord
  hostId: string
  where: Parameters<typeof remoteStepPrompt>[2]
  selfHostId: string
  options?: StepPromptOptions
  permissions: StepPermissions
  messages: RemoteMessages
  stops: RemoteStopManager
  title(): string | null
  from(): FromSession
  active(): boolean
  sameTarget(): boolean
  locked<T>(run: () => T): Promise<T>
  save(): Promise<void> | undefined
  call(call: HostBridgeCall): Promise<HostBridgeAnswer>
}

interface Started {
  sessionId: string
  baseLastTurnAt: number | null
  sawActive: boolean
  reusedMissingTools?: string[]
  createdSummary?: RemoteSessionSummary
  resumed?: RemoteSessionSummary
  again?: RemoteLaunch
}

async function redispatch(input: Start): Promise<'redispatch' | 'wait' | null> {
  const { task, round, stops } = input
  if (!input.active()) return null
  if (round.sessionId && (await stops.stopForReplacement(task, round)) !== true) return 'wait'
  return 'redispatch'
}

/** A lost reply is not a refusal. Resolve the original request before considering replacement. */
export async function startRemoteStep(
  input: Start,
): Promise<Started | 'wait' | 'redispatch' | null> {
  const { task, round, hostId, where, options, permissions, messages, stops, active, call } = input
  const again = round.launch
  const sessionId = again ? again.sessionId : round.sessionId
  let replace = again?.unsent === 'replace'
  if (again && !again.unsent) {
    const receipt = await messages.receipt(hostId, sessionId, again.requestId)
    if (!active()) return null
    if (receipt.status === 'unknown') return 'wait'
    if (receipt.status === 'accepted') {
      if (again.retrigger) {
        round.sessionId = receipt.sessionId
        return redispatch(input)
      }
      const checked = await call({ kind: 'inspect_session', hostId, sessionId: receipt.sessionId })
      if (!checked.ok || !checked.data) return 'wait'
      const { summary } = checked.data as RemoteSessionInspect
      if (summary.id !== receipt.sessionId) return 'wait'
      return {
        sessionId: summary.id,
        baseLastTurnAt: again.baseLastTurnAt,
        sawActive: ACTIVE_DISPATCH_STATUSES.has(summary.status),
        ...(sessionId ? { resumed: summary } : { createdSummary: summary }),
        again,
      }
    }
    replace = !!receipt.rejected
    again.unsent = replace ? 'replace' : 'retry'
  }

  // Only a definitive refusal lets us act on a changed assignment. A busy
  // session with the same assignment still gets its normal follow-up prompt.
  if (again && (again.retrigger || !input.sameTarget())) return redispatch(input)
  const step = stepOf(task.workflow, round.stepId)!
  if (sessionId && !replace) {
    const inspect = await call({ kind: 'inspect_session', hostId, sessionId })
    if (!active()) return null
    if (inspect.ok && inspect.data) {
      const data = inspect.data as RemoteSessionInspect
      const baseLastTurnAt = data.summary.lastTurn?.endedAt ?? null
      const record = !round.pathsRecorded && !!step.allowedPaths?.length
      if (record) {
        const recorded = await call({ kind: 'record_step_paths', hostId, sessionId })
        if (!recorded.ok && recorded.code === 'offline') return 'wait'
        if (!recorded.ok && recorded.code !== 'not_found') throw new Error(recorded.message)
      }
      const send = await input.locked(() => {
        if (!active()) return null
        permissions.reconcileLegacyLevel(round, data)
        if (record) round.pathsRecorded = true
        const { requestId } = beginLaunch(round, sessionId, baseLastTurnAt)
        if (sessionId) stops.clear(task, hostId, sessionId)
        noteRemoteTurn(round, data.summary, { resetTurn: true })
        const own = !task.rounds.some(
          (r) => r !== round && r.hostId === hostId && r.sessionId === sessionId,
        )
        const text = (own ? remoteStepPrompt : remoteAgainPrompt)(task, round, where, options)
        return { requestId, text, saved: input.save() }
      })
      if (!send) return null
      await send.saved
      if (!active()) return null
      const result = await messages.send(
        task,
        round,
        {
          kind: 'send_session',
          hostId,
          sessionId,
          text: send.text,
          from: input.from(),
          requestId: send.requestId,
        },
        data,
        true,
      )
      if (result === 'wait') return 'wait'
      if (result === 'busy' || (typeof result !== 'string' && result.ok)) {
        if (result === 'busy') {
          const held = (round.remoteMessages ??= [])
          held.unshift({ text: send.text, start: true })
        }
        return {
          sessionId,
          baseLastTurnAt,
          sawActive: false,
          reusedMissingTools: data.summary.missingBotTools,
        }
      }
      if (result === 'replace') {
        round.launch!.unsent = 'replace'
        replace = true
      } else {
        if (launchUnanswered(result)) return 'wait'
        if (result.code === 'offline') {
          round.launch!.unsent = 'retry'
          return 'wait'
        }
        delete round.launch
        if (result.code !== 'not_found') throw new Error(result.message)
      }
    } else if (!inspect.ok && inspect.code === 'not_found' && !isRecordDamaged(inspect.data)) {
      delete round.launch
    } else {
      return 'wait'
    }
  }

  if (replace) {
    await input.save()
    if (!active()) return null
    const stopped = await stops.stopForReplacement(task, round)
    if (stopped !== true) {
      if (!active() || !sessionId) return null
      // Keep ownership of this session until its stop can be verified. The new
      // prompt is rebuilt from the saved round, including the send-back note.
      const held = (round.remoteMessages ??= [])
      const waiting = stopped === 'confirmation' ? stopped : true
      held.unshift({ text: '', start: true, rejected: true, waiting })
      return { sessionId, baseLastTurnAt: null, sawActive: false }
    }
  }
  if (!active()) return null
  const catalogAns = await call({ kind: 'list_agents', hostId, agentId: round.by!.agentId })
  const catalog = catalogAns.ok ? (catalogAns.data as RemoteAgentCatalog | null) : null
  const start = await input.locked(() => {
    if (!active()) return null
    round.sessionId = null
    delete round.legacyLevel
    delete round.pathsRecorded
    // Freeze the notes with the new prompt. Later notes wait for the session id,
    // including those written while the creation request is being saved.
    delete round.remoteMessages
    return { requestId: beginLaunch(round, null, null).requestId, notes: task.notes }
  })
  if (!start) return null

  const make = () =>
    buildRemoteCreateParams({
      step,
      pick: round.by!,
      projectPath: round.projectPath ?? null,
      replacementMode: round.replacementLimit
        ? (round.replacementMode ?? null)
        : round.replacementMode,
      permission: narrowTaskPermissionPolicy(
        permissions.remote(task, round.stepId),
        round.replacementLimit ? { level: round.replacementLimit } : null,
      ),
      catalog,
      promptText: remoteStepPrompt({ ...task, notes: start.notes }, round, where, options),
      title: input.title() ?? `${task.title} · ${step.name}`,
      selfHostId: input.selfHostId,
      coordinatorName: where.coordinatorName,
      originSessionId: task.from?.sessionId ?? task.id,
      ...(task.outside ? { from: input.from() } : {}),
    })
  let params = make()
  do {
    round.remoteGrant = params.permissionMode ?? undefined
    await input.save()
    if (!active()) return null
    params = make()
  } while ((params.permissionMode ?? undefined) !== round.remoteGrant)
  const answer = await call({ kind: 'create_session', hostId, params, requestId: start.requestId })
  if (!answer.ok) {
    if (launchUnanswered(answer)) return 'wait'
    delete round.launch
    if (answer.code === 'offline') return 'wait'
    throw new Error(answer.message)
  }
  const createdSummary = answer.data as RemoteSessionSummary
  const sawActive = ACTIVE_DISPATCH_STATUSES.has(createdSummary.status)
  return {
    sessionId: createdSummary.id,
    createdSummary,
    sawActive,
    baseLastTurnAt: sawActive ? (createdSummary.lastTurn?.endedAt ?? null) : null,
  }
}

import type { Bot, BotHostTarget, BotRequestSource } from '@shared/bots'
import { HostError, notFound } from '../errors'
import type { TurnOrigin } from '../turn-origin'
import type { BotTargets, BotTargetsHost } from './bot-targets'
import type { DispatchParams } from './manager-deps'

/** An explicit wake needs a live project list, separate from coalesced background probes. */
export async function retrySshWake(
  hostId: string,
  callRemote: BotTargetsHost['callRemote'],
): Promise<BotHostTarget | undefined> {
  const answer = await callRemote({ kind: 'list_targets', retryHostId: hostId })
  if (!answer.ok || !Array.isArray(answer.data)) return
  return (answer.data as BotHostTarget[]).find((host) => host.hostId === hostId && host.online)
}

/** Check the original grant before dialing, then the current grants and live projects after it. */
export async function authorizeDispatchTarget(options: {
  bot: Bot
  params: DispatchParams
  source: BotRequestSource | undefined
  turnOrigin: TurnOrigin | undefined
  targets: BotTargets
  currentBot(): Bot | undefined
  assertCanStart(): void
  getTemporaryGrants: BotTargetsHost['getTemporaryGrants']
  callRemote: BotTargetsHost['callRemote']
}) {
  const { bot, params, source, turnOrigin, targets } = options
  const hostId = params.targetHostId ?? null
  const paths = await targets.targetPaths(hostId, params.projectPath)
  const allTargets = await targets.grantTargets(hostId)
  const freshBot = options.currentBot() ?? bot
  const callerSessionId = source?.sessionId ?? freshBot.mainSessionId

  async function check(current: Bot, hosts: BotHostTarget[]) {
    const temporary = [...options.getTemporaryGrants(current.id, callerSessionId)]
    if (params.once) {
      temporary.push({
        hostId,
        projectMode: 'selected_projects',
        projectPaths: paths,
        // The card may have been for a plain folder, subject to the same folder checks.
        folderPaths: paths,
        level: params.once,
      })
    }
    const authorized = await targets.authorizeTarget(
      current,
      hostId,
      params.projectPath,
      hosts,
      temporary,
    )
    if (!authorized.ok) throw new HostError('forbidden', authorized.reason)
    return { freshBot: current, callerSessionId, temporary, authorized }
  }

  const first = await check(freshBot, allTargets)
  const { host } = first.authorized
  const explicit =
    turnOrigin === 'owner' ||
    turnOrigin === 'owner_channel' ||
    (turnOrigin === undefined && (!source || source.kind === 'mention'))
  if (!hostId || !host.retryWake || host.stale || !explicit) return first

  const live = await retrySshWake(hostId, options.callRemote)
  const current = options.currentBot()
  if (!current) throw notFound(`Bot ${bot.id} not found`)
  if (current.paused) throw new HostError('conflict', `Bot "${current.name}" is paused.`)
  options.assertCanStart()
  return check(current, live ? [live] : allTargets)
}

import {
  botChatOfSession,
  isBotOutsideChat,
  type Bot,
  type BotChat,
  type BotGrantLevel,
  type BotRequest,
  type BotRemoteEvent,
  type BotRequestSource,
  type BotSessionRef,
} from '@shared/bots'
import { isOwnerBotSource, lowestGrantLevel } from '@shared/bot-grants'
import type { FromSession, ThreadEntry } from '@shared/thread'
import {
  isOwnOrigin,
  isTurnOrigin,
  leastTrusted,
  type OutsideMark,
  type TurnOrigin,
  type TurnSource,
} from '../turn-origin'
import type { BotManagerDeps } from './manager-deps'

/** The least trusted a turn in the chat is: a group's holds someone else's text. */
export function originOfChat(chat: BotChat): TurnOrigin {
  if (chat.kind !== 'channel') return 'owner'
  return isBotOutsideChat(chat) ? 'outside' : 'owner_channel'
}

/** The least trusted work of `source` is, as far as the source and the chat it names still tell. */
export function originOfSource(bot: Bot | undefined, source: BotRequestSource): TurnOrigin {
  if (!isOwnerBotSource(source.kind) && source.kind !== 'handoff') return 'outside'
  const chat = bot ? botChatOfSession(bot, source.sessionId) : null
  return chat ? originOfChat(chat) : 'owner'
}

/**
 * A remote session's waiting entries, those it says run in Full access and what it has received by
 * then, undefined when it does not say; null when malformed.
 */
export function remoteWorkRequests(data: unknown): {
  entries: ThreadEntry[]
  fullAccess: ReadonlySet<unknown>
  received: TurnOrigin | undefined
} | null {
  if (Array.isArray(data)) {
    return { entries: data as ThreadEntry[], fullAccess: new Set(), received: undefined }
  }
  if (typeof data !== 'object' || data === null) return null
  const { entries, fullAccess, received } = data as {
    entries?: unknown
    fullAccess?: unknown
    received?: unknown
  }
  if (!Array.isArray(entries)) return null
  return {
    entries: entries as ThreadEntry[],
    fullAccess: new Set(Array.isArray(fullAccess) ? fullAccess : []),
    received: isTurnOrigin(received) ? received : undefined,
  }
}

export interface BotWorkOriginsHost {
  readonly deps: BotManagerDeps
  readonly bots: ReadonlyMap<string, Bot>
  readonly requests: ReadonlyMap<string, BotRequest>
  readonly provenOutcomes: ReadonlySet<string>
  loaded(): boolean
  load(): Promise<void>
  findRequestBySession(sessionId: string): BotRequest | undefined
  findBotChatBySession(sessionId: string): { chat: BotChat } | null
  recallWorkOf(sessionId: string): Promise<void>
  persistRequests(): Promise<void>
  outsideCeiling(request: BotRequest): BotGrantLevel | null
  ceilingOf(sessionId: string): BotGrantLevel | undefined
}

export class BotWorkOrigins {
  private readonly answered = new WeakMap<BotRequest, Set<string>>()

  constructor(private readonly host: BotWorkOriginsHost) {}

  /** A summary can repeat while an answer is in flight. Claim the check before any await. */
  async answerGrantCheck(
    event: Extract<BotRemoteEvent, { kind: 'session_update' }>,
    request: BotRequest,
    allowed: () => boolean,
    answer: (holds: boolean) => void,
  ): Promise<void> {
    const id = event.grantCheck
    if (
      !id ||
      event.botId !== request.botId ||
      event.botRequestId !== request.id ||
      event.hostId !== request.targetHostId ||
      (request.sessionId !== null && event.sessionId !== request.sessionId)
    ) {
      return
    }
    const answered = this.answered.get(request) ?? new Set<string>()
    if (answered.has(id)) return
    answered.add(id)
    this.answered.set(request, answered)
    if (this.joinRemoteOrigin(request, event.received)) await this.host.persistRequests()
    answer(allowed())
  }

  /** `from` for what goes to `request` on another computer, with what the work is known to be. */
  withRequestOrigin(from: FromSession, request: BotRequest): FromSession {
    const turnOrigin = this.originOfRequest(request)
    return turnOrigin ? { ...from, turnOrigin } : from
  }

  /**
   * Marks what is sent about work that someone else's text opened, reached, or set off the last
   * turn of, on any computer. Work known to be the user's own is marked as that, since the chat it
   * came from may be in someone else's turn by now.
   */
  outsideMark(
    ...requests: (BotRequest | undefined)[]
  ): OutsideMark & Pick<FromSession, 'turnOrigin'> {
    const known = requests.filter((request) => request !== undefined)
    const ceiling = lowestGrantLevel(
      ...known.flatMap((request) => [
        this.host.outsideCeiling(request),
        request.reportCeiling,
        request.targetHostId === null && request.sessionId
          ? this.host.ceilingOf(request.sessionId)
          : undefined,
      ]),
    )
    const reached = known.some((request) => request.turnOrigin === 'outside')
    const turnOrigin =
      known.length > 0 && known.length === requests.length
        ? this.originOfWorks(known)
        : reached
          ? 'outside'
          : undefined
    return {
      ...(ceiling
        ? { ceiling }
        : known.length > 0 && known.length === requests.length
          ? { ceiling: null }
          : {}),
      ...(ceiling || reached ? { outside: true as const } : {}),
      ...(turnOrigin ? { turnOrigin } : {}),
    }
  }

  /**
   * The same for an outcome report: a remote work whose outcome was not proved carries no origin
   * unless it is already known to be `outside`.
   */
  outcomeOutsideMark(
    ...requests: (BotRequest | undefined)[]
  ): OutsideMark & Pick<FromSession, 'turnOrigin'> {
    const mark = this.outsideMark(...requests)
    const unproved = requests.some(
      (request) =>
        request !== undefined &&
        request.targetHostId !== null &&
        !this.host.provenOutcomes.has(request.id),
    )
    if (unproved && mark.turnOrigin !== 'outside') delete mark.turnOrigin
    return mark
  }

  /**
   * The source of a report on `works`, asked for as it is written: `own_report` only when the
   * ledger shows each of them to have been the user's own throughout, and work on another computer
   * said so once its outcome was read.
   */
  reportSource(works: readonly BotRequest[]): TurnSource {
    const own =
      works.length > 0 &&
      works.every(
        (work) =>
          isOwnOrigin(this.originOfRequest(work)) &&
          (work.targetHostId === null || this.host.provenOutcomes.has(work.id)),
      )
    return own ? 'own_report' : 'report'
  }

  /**
   * The least trusted of what sent work of the Bot and of all it received since, as kept with it;
   * undefined when that does not say. The chat it came from, while there is one, only makes it less
   * trusted.
   */
  originOfRequest(request: BotRequest): TurnOrigin | undefined {
    return leastTrusted(
      request.turnOrigin,
      originOfSource(this.host.bots.get(request.botId), request.source),
    )
  }

  /** The least trusted origin of `works`; unknown for none and with a gap for one. */
  originOfWorks(works: readonly (BotRequest | undefined)[]): TurnOrigin | undefined {
    return leastTrusted(...works.map((work) => work && this.originOfRequest(work)))
  }

  /** The least trusted any turn of the session is, from the work it runs or the chat it is. */
  originOfSession(sessionId: string): TurnOrigin | undefined {
    const request = this.host.findRequestBySession(sessionId)
    if (request) return this.originOfRequest(request)
    const chat = this.host.findBotChatBySession(sessionId)?.chat
    if (chat) return originOfChat(chat)
    // A Bot's session that is neither its work nor its chat says nothing of where it came from.
    return this.host.deps.sessions.botRefOf?.(sessionId) ? undefined : 'owner'
  }

  /**
   * Who set off the turn `sessionId` is in, which work it sends out keeps; undefined when that is
   * unknown. Ask as soon as the turn asks for the work: the session may be in another turn by the
   * time the work is recorded or starts.
   */
  originOf(sessionId: string): TurnOrigin | undefined {
    if (!this.host.loaded()) return undefined
    return leastTrusted(
      this.host.deps.sessions.workOrigin?.(sessionId),
      this.originOfSession(sessionId),
    )
  }

  /**
   * Keeps with a request here what its work session has received by now. The session waits for this
   * before its agent gets the message, so that all it does then is judged by it.
   */
  async noteWorkReceived(
    sessionId: string,
    ref: BotSessionRef,
    received: TurnOrigin | undefined,
  ): Promise<void> {
    if (!this.host.loaded()) await this.host.load()
    // Read first: the ceiling is that of the turn this comes with, which may be over by then.
    const ceiling = received === 'outside' ? this.host.ceilingOf(sessionId) : undefined
    await this.host.recallWorkOf(sessionId)
    let changed = false
    for (const request of this.host.requests.values()) {
      if (request.botId !== ref.botId || request.targetHostId !== null) continue
      if (request.id !== ref.requestId && request.sessionId !== sessionId) continue
      if (this.joinOrigin(request, received)) changed = true
      if (ceiling) {
        const nextCeiling = lowestGrantLevel(request.reportCeiling, ceiling)
        if (nextCeiling !== request.reportCeiling) {
          request.reportCeiling = nextCeiling
          changed = true
        }
      }
    }
    if (changed) await this.host.persistRequests()
  }

  /**
   * Adds to the origin kept with work that of something else that now reaches it. It only ever
   * gets less trusted; true when it changed, for the caller to save before that goes in.
   */
  joinOrigin(request: BotRequest, origin: TurnOrigin | undefined): boolean {
    const joined = leastTrusted(request.turnOrigin, origin)
    if (joined === request.turnOrigin) return false
    if (joined) request.turnOrigin = joined
    else delete request.turnOrigin
    return true
  }

  /**
   * The same for what work on another computer says it has received by now. That computer does not
   * tell the ceiling of a turn there that someone else set off, so it counts as `read`.
   */
  joinRemoteOrigin(request: BotRequest, received: TurnOrigin | undefined): boolean {
    if (!this.joinOrigin(request, received)) return false
    if (request.turnOrigin === 'outside') request.reportCeiling ??= 'read'
    return true
  }
}

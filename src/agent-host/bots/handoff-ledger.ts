// Reads the file of hand-offs entry by entry, so one that is damaged never costs the others.

import type { BotHandoffView, BotRequest } from '@shared/bots'
import { fullAccessHolds, isTurnOrigin, leastTrusted, type TurnOrigin } from '../turn-origin'
import type { UnreadableEntries, UnreadableEntry } from '../unreadable'
import type { HandoffDeletion } from './records/calls'
import type { BotChildHandoffOutcome, BotHandoffRecord } from './storage'

export interface HandoffHistoryEntry extends BotHandoffView {
  /** History drops the request ids, so a later lookup cannot see a gap at settlement. */
  allRequestsPresent?: boolean
  /** Retain the least trusted source, even if one of the works later disappears. */
  workOrigin?: TurnOrigin
  workCount?: number
}

export function historyView(entry: HandoffHistoryEntry): BotHandoffView {
  const view = { ...entry }
  delete view.allRequestsPresent
  delete view.workOrigin
  delete view.workCount
  return view
}

/** Surviving work can lower trust, but cannot establish ownership for a missing part. */
export function historyOrigin(
  entry: HandoffHistoryEntry,
  count: number,
  current: TurnOrigin | undefined,
): TurnOrigin | undefined {
  const origin = leastTrusted(entry.workOrigin, current)
  return entry.workCount !== count && fullAccessHolds(origin) ? undefined : origin
}

export interface HandoffLedger {
  handoffs: BotHandoffRecord[]
  history: HandoffHistoryEntry[]
  requestChildHandoffs: Record<string, BotChildHandoffOutcome[]>
}

export function handoffRequestIds(
  handoff: Pick<BotHandoffRecord, 'requestId' | 'requestIds'>,
): string[] {
  const { requestId, requestIds } = handoff
  return requestId && !requestIds.includes(requestId) ? [requestId, ...requestIds] : requestIds
}

/** What names the work done for a hand-off, in flight or ended. */
export type HandoffWorkIds = Pick<BotHandoffRecord, 'id' | 'requestId' | 'requestIds'>

/** Include work linked by its source and descendants recorded before their parents. */
export function resolveHandoffRequests(
  handoff: HandoffWorkIds,
  requests: ReadonlyMap<string, BotRequest>,
): BotRequest[] {
  const linked: BotRequest[] = []
  const seen = new Set<string>()
  const add = (req: BotRequest | undefined): void => {
    if (!req || seen.has(req.id)) return
    seen.add(req.id)
    linked.push(req)
  }
  if (handoff.requestId) add(requests.get(handoff.requestId))
  for (const id of handoff.requestIds) add(requests.get(id))
  let grew = true
  while (grew) {
    grew = false
    for (const req of requests.values()) {
      if (seen.has(req.id)) continue
      if (
        (req.parentRequestId && seen.has(req.parentRequestId)) ||
        (req.source.kind === 'handoff' && req.source.handoffId === handoff.id)
      ) {
        add(req)
        grew = true
      }
    }
  }
  return linked
}

/** Only immutable identifiers, never the prompt, result or permissions of the work. */
function deletionIdentity(handoff: BotHandoffRecord, requestId: string): string {
  return JSON.stringify([
    requestId,
    handoff.botId,
    handoff.id,
    handoff.createdAt,
    handoff.entryId,
    handoff.sourceSessionId,
    handoff.fromBotId,
    handoff.sourceRequestId,
    handoff.parentHandoffId,
  ])
}

export function handoffDeletions(
  handoffs: Iterable<BotHandoffRecord>,
  removed: ReadonlyMap<string, string>,
): HandoffDeletion[] {
  const links: HandoffDeletion[] = []
  if (!removed.size) return links
  for (const handoff of handoffs) {
    for (const requestId of handoffRequestIds(handoff)) {
      if (removed.get(requestId) !== handoff.botId) continue
      links.push({
        requestId,
        id: handoff.id,
        at: handoff.createdAt,
        json: deletionIdentity(handoff, requestId),
      })
    }
  }
  return links
}

/** Keep the links for origin checks, even after the work itself goes. */
export function markDeletedHandoffWork(
  handoffs: ReadonlyMap<string, BotHandoffRecord>,
  deletions: readonly HandoffDeletion[],
  missing: (id: string) => boolean,
): boolean {
  let changed = false
  for (const { requestId, id, at, json } of deletions) {
    const handoff = handoffs.get(id)
    if (
      !handoff ||
      handoff.createdAt !== at ||
      deletionIdentity(handoff, requestId) !== json ||
      !handoffRequestIds(handoff).includes(requestId) ||
      !missing(requestId) ||
      handoff.deletedRequestIds?.includes(requestId)
    ) {
      continue
    }
    handoff.deletedRequestIds ??= []
    handoff.deletedRequestIds.push(requestId)
    changed = true
  }
  return changed
}

interface Parsers {
  handoff: (raw: unknown) => BotHandoffRecord | null
  view: (raw: unknown) => BotHandoffView | null
  outcome: (raw: unknown) => BotChildHandoffOutcome | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The settled child hand-offs one by one, each with the request it belongs to. */
function outcomesOf(raw: unknown): { request: string; outcome: unknown }[] {
  if (!isRecord(raw)) return []
  return Object.entries(raw).flatMap(([request, outcomes]) => {
    if (!request) return []
    const items: unknown[] = Array.isArray(outcomes) ? outcomes : [outcomes]
    return items.map((outcome) => ({ request, outcome }))
  })
}

/**
 * The file's hand-offs with those `kept` from earlier starts, and what did not read of them.
 * `whole` is false for a file that is no ledger, or has a list that is none; one that is not there (null) is empty.
 */
export function readHandoffLedger(
  text: string | null,
  kept: UnreadableEntries,
  parse: Parsers,
): { ledger: HandoffLedger; left: UnreadableEntry[]; whole: boolean } {
  const raw = text === null ? {} : parsed(text)
  const file = isRecord(raw) ? raw : {}
  const { requestChildHandoffs: children } = file
  const whole =
    text === null ||
    (isRecord(raw) &&
      Array.isArray(file.handoffs) &&
      (file.history === undefined || Array.isArray(file.history)) &&
      (children === undefined || isRecord(children)))
  const joined = kept.join({
    handoffs: Array.isArray(file.handoffs) ? file.handoffs : [],
    history: Array.isArray(file.history) ? file.history : [],
    outcomes: outcomesOf(children),
  }) as Record<'handoffs' | 'history' | 'outcomes', unknown[]>
  const left: UnreadableEntry[] = []
  const read = <T>(list: keyof typeof joined, one: (value: unknown) => T | null): T[] =>
    joined[list].flatMap((value) => {
      const entry = one(value)
      if (entry === null) left.push({ list, value })
      return entry === null ? [] : [entry]
    })
  const ledger: HandoffLedger = {
    handoffs: read('handoffs', parse.handoff),
    history: read('history', (value) => {
      const view = parse.view(value)
      if (!view || !isRecord(value)) return null
      return {
        ...view,
        allRequestsPresent: value.allRequestsPresent === true,
        workOrigin: isTurnOrigin(value.workOrigin) ? value.workOrigin : undefined,
        workCount: typeof value.workCount === 'number' ? value.workCount : undefined,
      }
    }),
    requestChildHandoffs: {},
  }
  const outcomes = read('outcomes', (value) => {
    if (!isRecord(value) || typeof value.request !== 'string') return null
    const outcome = parse.outcome(value.outcome)
    return outcome && { request: value.request, outcome }
  })
  for (const { request, outcome } of outcomes) {
    const of = (ledger.requestChildHandoffs[request] ??= [])
    if (!of.some((item) => item.id === outcome.id)) of.push(outcome)
  }
  return { ledger, left, whole }
}

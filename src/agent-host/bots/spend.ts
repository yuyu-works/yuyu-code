import {
  SPEND_BATCH,
  sumSpend,
  type BotSpend,
  type SessionSpend,
  type SpendRange,
} from '@shared/bot-spend'
import type { BotRemoteAnswer, BotRemoteCall } from '@shared/bots'
import type { SessionRecord } from '../storage'
import type { UsageManager } from '../usage/manager'
import type { BotPages } from './bot-pages'

type RecordInfo = Pick<
  SessionRecord,
  'id' | 'origin' | 'bot' | 'parentId' | 'acpSessionId' | 'earlier'
>
type Records = Iterable<RecordInfo>
type Reader = Pick<UsageManager, 'sessionSpend'>

function validSpend(value: unknown): value is SessionSpend {
  if (typeof value !== 'object' || !value) return false
  const { costs, tokens, unpricedTokens } = value as SessionSpend
  return (
    Number.isSafeInteger(tokens) &&
    tokens >= 0 &&
    Number.isSafeInteger(unpricedTokens) &&
    unpricedTokens >= 0 &&
    unpricedTokens <= tokens &&
    !!costs &&
    typeof costs === 'object' &&
    !Array.isArray(costs) &&
    Object.entries(costs).every(
      ([code, cost]) => /^[A-Z]{3}$/.test(code) && Number.isFinite(cost) && cost >= 0,
    )
  )
}

function indexSessions(records: Records, visit?: (record: RecordInfo) => void) {
  const byId = new Map<string, RecordInfo>()
  const children = new Map<string, Set<string>>()
  for (const record of records) {
    visit?.(record)
    byId.set(record.id, record)
    if (record.origin !== 'subagent' || !record.parentId) continue
    const group = children.get(record.parentId) ?? new Set<string>()
    group.add(record.id)
    children.set(record.parentId, group)
  }
  return { byId, children }
}

async function readSpend(
  usage: Reader,
  { byId, children }: ReturnType<typeof indexSessions>,
  ids: Set<string>,
  range: SpendRange,
): Promise<SessionSpend> {
  if (!ids.size) return sumSpend([])
  const agentSessions = new Set<string>()
  // Iteration visits newly added descendants, even when the child came first in storage.
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
    const record = byId.get(id)
    if (record?.acpSessionId) agentSessions.add(record.acpSessionId)
    for (const old of record?.earlier ?? [])
      if (old.acpSessionId) agentSessions.add(old.acpSessionId)
  }
  const result = await usage.sessionSpend({
    from: range.from,
    to: range.to,
    sessionIds: [...ids],
    agentSessions: [...agentSessions],
  })
  if (!result) throw new Error('Usage unavailable')
  return result
}

export function sessionSpend(usage: Reader, records: Records, ids: Set<string>, range: SpendRange) {
  return readSpend(usage, indexSessions(records), ids, range)
}

export async function botSpend(
  { botId, from, to }: SpendRange & { botId: string },
  usage: Reader,
  sessions: { allRecords(): Records },
  pages: Pick<BotPages, 'workSessions'>,
  remote: (call: BotRemoteCall) => Promise<BotRemoteAnswer>,
): Promise<BotSpend> {
  const range = { from, to }
  const chats = new Set<string>()
  const local = new Set<string>()
  const away = new Map<string, { name: string; ids: Set<string> }>()
  for (const { hostId, hostName, sessionId } of await pages.workSessions(botId)) {
    if (!hostId) local.add(sessionId)
    else {
      const group = away.get(hostId) ?? { name: hostName || hostId, ids: new Set<string>() }
      group.ids.add(sessionId)
      away.set(hostId, group)
    }
  }
  const index = indexSessions(sessions.allRecords(), (record) => {
    if (record.bot?.botId !== botId || record.bot.homeHostId) return
    if (record.origin === 'bot_main' || record.origin === 'routine') chats.add(record.id)
    else if (record.origin === 'bot_work') local.add(record.id)
  })
  const missingHosts: string[] = []
  const [chat, ...work] = await Promise.all([
    readSpend(usage, index, chats, range),
    readSpend(usage, index, local, range),
    ...Array.from(away, async ([hostId, group]) => {
      const ids = [...group.ids]
      const parts: SessionSpend[] = []
      try {
        for (let i = 0; i < ids.length; i += SPEND_BATCH) {
          const sessionIds = ids.slice(i, i + SPEND_BATCH)
          const answer = await remote({ kind: 'session_spend', hostId, sessionIds, from, to })
          if (!answer.ok || !validSpend(answer.data)) throw new Error('Incomplete spend')
          parts.push(answer.data)
        }
        return sumSpend(parts)
      } catch {
        missingHosts.push(group.name)
        return sumSpend([])
      }
    }),
  ])
  return { chat, work: sumSpend(work), missingHosts }
}

import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { partsTotal } from '@shared/usage'
import { costsOf, unpricedTokensOf } from '@shared/usage-currency'
import { botSpend } from '../bots/spend'
import { UsageDb, type SourceMap } from './db'
import { providerBill, type UsageRow } from './model'

it('matches the usage page across agent switches, child sessions and log ownership changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-spend-'))
  const db = UsageDb.open(join(dir, 'usage.db'), () => {})
  const from = Date.UTC(2027, 0, 1)
  const to = from + 86_400_000
  const sources: SourceMap = {
    codex: 'kettu',
    'codex~work': 'log',
    'claude-code': 'log',
    antigravity: 'kettu',
  }
  const row: UsageRow = {
    key: 'ob:chat:1:unlisted',
    source: 'kettu',
    agentId: 'codex',
    sessionId: 'first',
    project: null,
    model: 'unlisted',
    at: from,
    input: 1_000_000,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    reasoning: null,
    turn: 1,
  }
  const log: UsageRow = { ...row, source: 'log', agentId: 'codex~work', key: 'log:1', turn: 0 }
  const child: UsageRow = {
    ...log,
    key: 'log:child',
    sessionId: 'kid',
    agentId: 'claude-code',
    model: 'gpt-4o',
  }
  try {
    db.write([
      row,
      { ...log, ...providerBill(log, { currency: 'USD', input: 8.1, output: 1 }) },
      { ...row, key: 'ob:chat:2:unlisted', at: from + 20_000, input: 123 },
      { ...child, key: 'log:2', sessionId: 'next', cost: 4.2, currency: 'CNY' },
      child,
      { ...child, key: 'log:unknown', usageUnknown: true },
      { ...child, key: 'log:tomorrow', at: to },
      { ...child, key: 'log:yesterday', at: from - 1 },
    ])
    const span = { from, to, sources }
    const bot = { botId: 'b', role: 'main' as const }
    const remote = { sessionId: 's', workspace: false, projectName: 'app' }
    const { chat, work, missingHosts } = await botSpend(
      { botId: 'b', from, to },
      { sessionSpend: async (query) => db.sessionSpend({ ...query, sources }) },
      {
        allRecords: () => [
          {
            bot,
            id: 'chat',
            origin: 'bot_main',
            parentId: null,
            acpSessionId: 'first',
            earlier: [{ agentId: 'claude-code', acpSessionId: 'next', endedAt: '1' }],
          },
          { id: 'sub', origin: 'subagent', parentId: 'work', acpSessionId: 'kid' },
          {
            bot: { ...bot, role: 'work' },
            id: 'work',
            origin: 'bot_work',
            parentId: null,
            acpSessionId: 'parent',
          },
        ],
      },
      {
        workSessions: async () => [
          { ...remote, hostId: 'old', hostName: 'Studio' },
          { ...remote, hostId: 'off', hostName: 'Laptop' },
        ],
      },
      async (call) => ({
        ok: false,
        code: 'hostId' in call && call.hostId === 'old' ? 'outdated' : 'offline',
        message: '',
      }),
    )
    expect(missingHosts.sort()).toEqual(['Laptop', 'Studio'])
    expect(chat).toEqual({ costs: { USD: 8.1, CNY: 4.2 }, tokens: 2_000_123, unpricedTokens: 123 })
    expect(work.costs.USD).toBeCloseTo(2.5, 10)
    const page = db.summary([from, to], from, to, sources).days
    expect(chat.tokens + work.tokens).toBe(page.reduce((n, day) => n + partsTotal(day), 0))
    expect(chat.unpricedTokens).toBe(page.reduce((n, day) => n + unpricedTokensOf(day), 0))
    for (const { currency, amount } of costsOf(page)) {
      expect((chat.costs[currency] ?? 0) + (work.costs[currency] ?? 0)).toBeCloseTo(amount, 10)
    }
    db.write([
      {
        ...row,
        key: 'ob-sub:antigravity:child:1',
        agentId: 'antigravity',
        sessionId: 'child',
        model: 'gpt-4o',
      },
    ])
    expect(db.sessionSpend({ ...span, sessionIds: ['task'], agentSessions: ['CHILD'] })).toEqual({
      costs: { USD: 2.5 },
      tokens: 1_000_000,
      unpricedTokens: 0,
    })
    db.write([{ ...row, key: 'ob:chat-other:3:unlisted', sessionId: 'other', cost: 999 }])
    expect(db.sessionSpend({ ...span, sessionIds: ['chat'], agentSessions: ['next'] })).toEqual(
      chat,
    )
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('counts each chat and routine once and asks each computer only for its work', async () => {
  const bot = { botId: 'b', role: 'main' as const }
  const from = Date.UTC(2027, 0, 1)
  const to = from + 86_400_000
  const session = { bot, origin: 'bot_main' as const, parentId: null, acpSessionId: '' }
  const request = { sessionId: 'remote', hostId: 'desk', workspace: false, projectName: 'app' }
  const result = await botSpend(
    { botId: 'b', from, to },
    {
      sessionSpend: async ({ sessionIds }) => {
        expect(sessionIds.sort()).toEqual(['main', 'routine', 'side'])
        return { costs: { USD: 8.1 }, tokens: 3000, unpricedTokens: 0 }
      },
    },
    {
      allRecords: () => [
        { ...session, id: 'main' },
        { ...session, id: 'side' },
        { ...session, id: 'routine', origin: 'routine' },
        { ...session, id: 'other', bot: { ...bot, botId: 'c' } },
      ],
    },
    { workSessions: async () => [request, request] },
    async (call) => {
      expect(call).toEqual({
        kind: 'session_spend',
        hostId: 'desk',
        sessionIds: ['remote'],
        from,
        to,
      })
      return { ok: true, data: { costs: { USD: 4.2 }, tokens: 9000, unpricedTokens: 0 } }
    },
  )
  expect(result.missingHosts).toEqual([])
  expect(result.chat.costs.USD! + result.work.costs.USD!).toBeCloseTo(12.3, 10)
})

import { expect, it } from 'vitest'
import { usageWallets, type WalletSource } from './usage-wallets'

function wallet(
  id: string,
  hostId: string | null,
  fetchedAt: number,
  total: number,
  error: string | null = null,
) {
  return {
    id,
    hostId,
    name: 'Shared',
    agents: ['codex'] as string[],
    reader: 'deepseek',
    provider: {
      id,
      presetId: 'deepseek' as string | null,
      endpoints: { chat: 'https://api.example.com/v1' },
      key: { set: true, last4: '1234' as string | null },
      currency: 'USD',
    },
    balance: { total, currency: 'USD', fetchedAt, error },
  } satisfies WalletSource
}

const local = wallet('a', null, 10, 9)
const remote = { ...wallet('b', 'studio', 20, 12), agents: ['codex', 'gemini'] }
const online = new Set(['studio'])

it('combines synced provider cards, agents and totals using the latest successful reading', () => {
  const result = usageWallets([local, remote], online)
  expect(result.visible).toHaveLength(1)
  expect(result.visible[0]).toMatchObject({
    hostId: 'studio',
    provider: { id: 'b' },
    balance: { total: 12 },
    agents: ['codex', 'gemini'],
    showHost: false,
  })
  expect(result.title.sums).toEqual([{ currency: 'USD', amount: 12 }])
  expect(result.readAt).toBe(20)
})
it('collapses duplicate configurations on the same computer and counts each shown alert once', () => {
  const empty = wallet('empty', null, 30, 0)
  const result = usageWallets([local, empty, { ...empty, id: 'alias', name: 'Other' }], online)
  expect(result.visible).toHaveLength(2)
  expect(result.needs).toBe(2)
  expect(result.title.sums).toEqual([{ currency: 'USD', amount: 0 }])
})
it('retains different names and charges the account only once', () => {
  const result = usageWallets([{ ...remote, name: 'Alias' }, local], online)
  expect(result.visible.map((w) => w.name)).toEqual(['Alias', 'Shared'])
  expect(result.title.sums).toEqual([{ currency: 'USD', amount: 12 }])
})
it.each([null, '', '   '])('keeps lookalikes separate when the key suffix is %j', (last4) => {
  const result = usageWallets(
    [local, remote].map((w) => ({ ...w, provider: { ...w.provider, key: { set: true, last4 } } })),
    online,
  )
  expect(result.visible.map((w) => w.showHost)).toEqual([true, true])
  expect(result.title).toEqual({ kind: 'separate', failed: 0 })
})
it('separates currencies, presets and key suffixes even with matching labels', () => {
  const result = usageWallets(
    [
      local,
      { ...remote, balance: { ...remote.balance, currency: 'CNY' } },
      {
        ...remote,
        id: 'other',
        provider: {
          ...remote.provider,
          presetId: 'other',
          endpoints: { chat: 'https://b.example' },
        },
      },
      { ...remote, id: 'key', provider: { ...remote.provider, key: { set: true, last4: '5678' } } },
    ],
    online,
  )
  expect(result.all.map((w) => w.showHost)).toEqual([true, true, true, true])
  expect(result.title.sums).toEqual([
    { currency: 'CNY', amount: 12 },
    { currency: 'USD', amount: 12 },
  ])
  expect(result.separate).toBe(true)
})
it('matches custom providers by hostname instead of path, port or case', () => {
  const custom = (id: string, url: string) => ({
    ...local,
    id,
    provider: { ...local.provider, presetId: null, endpoints: { chat: url } },
  })
  const result = usageWallets(
    [
      custom('a', 'https://EXAMPLE.com/v1'),
      custom('b', 'https://example.com:8443/chat'),
      custom('c', 'https://other.example.com'),
      custom('d', ''),
      custom('e', ''),
    ],
    online,
  )
  expect(result.visible).toHaveLength(4)
  expect(result.title.sums).toEqual([{ currency: 'USD', amount: 36 }])
})
it('takes the newest success, even from a copy whose refresh failed since', () => {
  const failed = wallet('err', 'studio', 30, 18, 'read failed')
  const stale = usageWallets([failed, local], online)
  expect(stale.visible[0]).toMatchObject({
    hostId: 'studio',
    provider: { id: 'err' },
    balance: { total: 18, fetchedAt: 30, error: 'read failed' },
  })
  expect(stale.title).toEqual({ kind: 'failed', failed: 1 })
  for (const at of [5, 10]) {
    const older = { ...failed, balance: { ...failed.balance, fetchedAt: at } }
    for (const copies of [
      [older, local],
      [local, older],
    ])
      expect(usageWallets(copies, online).title.sums).toEqual([{ currency: 'USD', amount: 9 }])
  }
  const never = { ...failed, balance: { ...failed.balance, total: null } }
  expect(usageWallets([never, local], online).visible[0]!.balance).toMatchObject({ total: 9 })
  const unread = { ...local, balance: null }
  for (const copies of [
    [never, unread],
    [unread, never],
  ])
    expect(usageWallets(copies, online).title.kind).toBe('failed')
  const both = usageWallets([failed, wallet('a', null, 10, 11, 'offline')], online)
  expect(both.visible[0]).toMatchObject({
    hostId: 'studio',
    provider: { id: 'err' },
    balance: { total: 18, error: 'read failed' },
  })
})
it('keeps the best reading while routing settings and retries to an online copy', () => {
  const result = usageWallets([remote, local], new Set())
  expect(result.visible[0]).toMatchObject({
    hostId: null,
    provider: { id: 'a' },
    balance: { total: 12, fetchedAt: 20 },
  })
  const failures = usageWallets(
    [wallet('a', null, 1, 10, 'failed'), wallet('b', 'studio', 2, 8, 'failed')],
    new Set(),
  )
  expect(failures.visible[0]).toMatchObject({
    hostId: null,
    provider: { id: 'a' },
    balance: { total: 8 },
  })
})

it.each([
  { scope: 'key', limit: 50, error: 'offline' },
  { scope: 'key', error: null },
  { scope: 'key', error: 'offline' },
  { limit: 50, error: 'offline' },
  { error: null },
] as const)('keeps key credit separate from account balances with %o', (reading) => {
  const account = wallet('account', null, 10, 10)
  const key = {
    ...wallet('key', 'studio', 10, 30),
    reader: 'new-api',
    provider: {
      ...remote.provider,
      presetId: 'gateway',
      endpoints: { chat: 'https://gateway.example' },
    },
    balance: { ...remote.balance, total: 30, ...reading },
  }
  const both = usageWallets([account, key], online)
  expect(both.title).toMatchObject({ kind: 'sum', sums: [{ currency: 'USD', amount: 10 }] })
  expect(both.keysOnly).toBe(false)
  const only = usageWallets([key], online)
  expect(only.title.sums).toEqual(reading.error ? undefined : [{ currency: 'USD', amount: 30 }])
  expect(only.title.kind).toBe(reading.error ? 'failed' : 'keys')
  expect(only.keysOnly).toBe(true)
})

it('honors the account scope even when a gateway reports a limit', () => {
  const account = {
    ...local,
    reader: 'sub2api',
    balance: { ...local.balance, scope: 'account' as const, limit: 50 },
  }
  expect(usageWallets([account], online).title).toEqual({
    kind: 'sum',
    failed: 0,
    sums: [{ currency: 'USD', amount: 9 }],
  })
})

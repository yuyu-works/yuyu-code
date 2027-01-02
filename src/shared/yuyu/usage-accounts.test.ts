import { expect, it } from 'vitest'
import {
  agents,
  backAt,
  cell,
  count,
  dueRows,
  dueSlot,
  fit,
  kindOf,
  line,
  money,
  moneyNeeds,
  moneyOrder,
  moneyTitle,
  order,
  resetRows,
  resetSlot,
  rings,
  second,
  series,
  step,
  title,
  type UsageAccount,
  type UsageProvider,
} from './usage-accounts'
import { usageWallets, type WalletSource } from './usage-wallets'
import cases from './usage-page-cases.json'

// The examples use a fixed UTC offset, independent of the computer running the tests.
const day = (ms: number) => Math.floor((ms + cases.offset * 60_000) / 86_400_000)

it.each(cases.accounts)('classifies an account and chooses its windows: $name', (row) => {
  const account = row.account as UsageAccount
  const kind = kindOf(account)
  const back = kind === 'used' ? backAt(account) : null
  expect({
    kind,
    cell: cell(account),
    rings: rings(account),
    line: line(account),
    back: Number.isFinite(back) ? back : null,
  }).toEqual(row.want)
})

it.each(cases.titles)('summarizes accounts: $name', ({ accounts, left, want }) => {
  expect(title(accounts as UsageAccount[], { left })).toEqual(want)
})

it.each(cases.orders)('orders and counts accounts: $name', (row) => {
  const accounts = row.accounts as UsageAccount[]
  expect(order(accounts).map((account) => account.id)).toEqual(row.want.ids)
  expect(count(accounts)).toEqual(row.want.count)
})

it.each(cases.agents)('groups accounts and averages usage: $name', ({ accounts, max, want }) => {
  expect(agents(accounts as UsageAccount[], max)).toEqual(want)
})

it.each(cases.steps)('chooses a shade for $percent percent', ({ percent, want }) => {
  expect(step(percent)).toBe(want)
})

it.each(cases.fits)('fits the grid to its bounds: $name', ({ counts, want, ...box }) => {
  expect(fit(counts, box)).toEqual(want)
})

it.each(cases.resetSlots)('assigns a reset time: $name', ({ at, now, want }) => {
  expect(resetSlot(at, now, day)).toBe(want)
})

it.each(cases.resetRows)('counts upcoming resets: $name', ({ accounts, want }) => {
  expect(resetRows(accounts as UsageAccount[], cases.now, day)).toEqual(want)
})

it.each(cases.dueSlots)('groups dates by days=$days and attention=$attention', (row) => {
  const account = {
    id: 'example',
    agent: 'codex',
    state: 'ready',
    groups: [],
    attention: row.attention as UsageAccount['attention'],
    days: row.days,
  } satisfies UsageAccount
  expect(dueSlot(account)).toBe(row.want)
  expect(dueRows([account])).toEqual(Array.from({ length: 6 }, (_, i) => Number(i === row.want)))
})

it.each(cases.balances)('interprets a balance: $name', ({ provider, want }) => {
  expect(money(provider as UsageProvider)).toEqual(want)
})

it.each(cases.balancePages)('orders and summarizes balances: $name', (row) => {
  const providers = row.providers as UsageProvider[]
  expect(moneyTitle(providers)).toEqual(row.want.title)
  expect(moneyNeeds(providers)).toBe(row.want.needs)
  expect(moneyOrder(providers)).toEqual(row.want.order)
})

it.each(cases.balanceAccounts)('adds up the balances of several computers: $name', (row) => {
  const sources = row.sources.map(
    ({ host, provider }) =>
      ({
        id: host + '/' + provider.id,
        hostId: host,
        name: provider.name,
        agents: [],
        reader: provider.balanceSpec.reader,
        balance: provider.balance,
        provider,
      }) as unknown as WalletSource,
  )
  const { visible, title, separate } = usageWallets(sources, new Set(['a', 'b', 'c']))
  expect({
    cards: visible.map(money),
    kind: title.kind,
    sums: title.sums ?? [],
    failed: title.failed,
    separate,
  }).toEqual(row.want)
})

it.each(cases.secondTab)(
  'chooses the second tab for $plans plans and $providers providers',
  (row) => {
    expect(second(row as Parameters<typeof second>[0])).toBe(row.want)
  },
)

it.each(cases.colors)('assigns chart colors for $seen', ({ seen, want }) => {
  expect(series(seen)).toEqual(want)
})

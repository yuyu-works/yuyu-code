import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { sumSpend } from '@shared/bot-spend'
import type { HostConnection } from '@shared/remote/hosts'
import { BOT_WORK_SPEND_FEATURE } from '@shared/remote/protocol'
import { BotSpendSummary } from '@renderer/features/bots/profile-spend'
import { applyLanguage } from '@renderer/lib/i18n'
import { useHostsStore } from '@renderer/stores/hosts'
import { seedStores } from './fixtures'

const offline: HostConnection = { state: 'offline' }
const outdated: HostConnection = { state: 'online', peer: true, features: [] }

beforeEach(async () => {
  seedStores()
  await applyLanguage('zh-CN')
})
afterEach(cleanup)

function summary(connections: HostConnection[], amounts = false, home: string | null = null) {
  const status = useHostsStore.getState().status!
  const missingHosts = ['Mac mini', 'Studio'].slice(0, connections.length)
  const hosts = connections.map((connection, i) => ({
    ...status.hosts![i]!,
    name: missingHosts[i]!,
    connection,
  }))
  useHostsStore.setState({ status: { ...status, hosts } })
  const chat = sumSpend([])
  const work = sumSpend([])
  if (amounts) {
    chat.costs.USD = 8.1
    work.costs.USD = 4.2
  }
  return render(<BotSpendSummary home={home} spend={{ chat, work, missingHosts }} />).container
}

it('keeps missing spend separate from the daily amounts', () => {
  const view = summary([offline], true)
  expect([...view.querySelectorAll('span')].map((e) => e.textContent).join('')).toBe(
    '今天 $12.30 · 对话 $8.10 · 派出去的活 $4.20',
  )
  expect(view.lastElementChild?.matches('small')).toBe(true)
  expect(view.lastElementChild?.textContent).toBe('Mac mini 没连上，那边花的没算进来')
})

it.each([
  [[offline], 'Mac mini 没连上，那边花的没算进来'],
  [[outdated], 'Mac mini 版本太旧，那边花的没算进来'],
  [[offline, offline], 'Mac mini 等 2 台没连上，那边花的没算进来'],
  [[outdated, outdated], 'Mac mini 等 2 台版本太旧，那边花的没算进来'],
  [[offline, outdated], 'Mac mini 等 2 台没连上或版本太旧，那边花的没算进来'],
] as const)('shows just the note without amounts for %j', (connections, note) => {
  const view = summary([...connections])
  expect(view.textContent).toBe(note)
  expect(view.querySelector('small')?.textContent).toBe(note)
})

it('does not infer why a capable computer failed to report spend', () => {
  expect(
    summary([{ state: 'online', peer: true, features: [BOT_WORK_SPEND_FEATURE] }]).textContent,
  ).toBe('Mac mini 那边花的没算进来')
})

it('does not use local connections to explain a remote Bot’s missing spend', () => {
  expect(summary([offline], false, 'another').textContent).toBe('Mac mini 那边花的没算进来')
})

it('explains offline and outdated computers in English', async () => {
  await applyLanguage('en')
  expect(summary([offline]).textContent).toBe(
    'Mac mini isn’t connected, so its spend isn’t included',
  )
  expect(summary([outdated]).textContent).toBe(
    'Mac mini needs an update, so its spend isn’t included',
  )
})

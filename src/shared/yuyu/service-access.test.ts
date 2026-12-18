import { expect, it, vi } from 'vitest'
import { presentRows, showSyncSettings } from '../settings-catalog'

const flags = vi.hoisted(() => ({ paid: false, points: false, sharing: false, sync: false }))
vi.mock(import('./features'), async (original) => ({
  ...(await original()),
  get CLOUD_SHARING() {
    return flags.sharing
  },
  get CLOUD_SYNC() {
    return flags.sync
  },
  get PAID_PLANS() {
    return flags.paid
  },
  get ACCOUNT_POINTS() {
    return flags.points
  },
}))

it('lists only available account rows for settings tools, retaining the free plan', () => {
  const rows = (hasAccountStorage: boolean) =>
    presentRows({
      platform: 'darwin',
      desktop: true,
      cloud: true,
      hasAccountStorage,
      agents: [],
      harnesses: [],
      modes: {},
      plugins: [],
    }).map((row) => row.id)
  expect(rows(false)).toContain('account.plan')
  expect(rows(false)).not.toContain('account.storage')
  expect(rows(false)).not.toContain('account.points')
  expect(showSyncSettings(true)).toBe(false)
  expect(rows(true)).not.toContain('account.storage')
  expect(rows(true).filter((id) => id === 'account.sync' || id.startsWith('sync.'))).toEqual([])
  flags.sync = true
  expect(showSyncSettings(false)).toBe(false)
  expect(showSyncSettings(true)).toBe(true)
  expect(rows(true)).toEqual(
    expect.arrayContaining(['account.sync', 'sync.master', 'sync.relay-push']),
  )
  flags.points = true
  expect(rows(true)).toEqual(expect.arrayContaining(['account.points', 'account.storage']))
})

it('offers device removal without a paid plan, restoring the upstream upgrade hint when enabled', async () => {
  flags.sync = true
  for (const paid of [false, true]) {
    flags.paid = paid
    vi.resetModules()
    const { YUYU_STRINGS, DEVICE_LIMIT_MESSAGE } = await import('./strings')
    for (const [locale, message] of [
      ['en', DEVICE_LIMIT_MESSAGE.en],
      ['zh-CN', DEVICE_LIMIT_MESSAGE.zh],
    ] as const) {
      const settings = YUYU_STRINGS[locale]!.settings!
      expect(settings['hosts.add.device_limit']).toBe(paid ? undefined : message)
      expect(settings['sync.backend.description'] === undefined).toBe(paid)
    }
  }
})

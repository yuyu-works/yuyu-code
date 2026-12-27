import { expect, it, vi } from 'vitest'
import { presentRows, showSyncSettings } from '../settings-catalog'

const flags = vi.hoisted(() => ({
  beta: false,
  paid: false,
  points: false,
  sharing: false,
  sync: false,
}))
vi.mock(import('./features'), async (original) => ({
  ...(await original()),
  get BETA_VERIFICATION() {
    return flags.beta
  },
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

it('offers device removal regardless of account features', async () => {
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
      expect(settings['hosts.add.device_limit']).toBe(message)
      expect(settings['account.failures.device-limit']).toBe(message)
      expect(settings['sync.backend.description'] === undefined).toBe(paid)
    }
  }
})

it('keeps beta verification copy free of points while beta verification is off', async () => {
  const betaKeys = [
    'signedOutDesc',
    'attachLogsLabel',
    'wellBlockedMetaPlain',
    'cardReportNote',
  ] as const
  const enUpdates = (await import('../locales/en/updates.json')).default
  const zhUpdates = (await import('../locales/zh-CN/updates.json')).default
  const enSettings = (await import('../locales/en/settings.json')).default
  const zhSettings = (await import('../locales/zh-CN/settings.json')).default

  try {
    flags.beta = false
    for (const points of [false, true]) {
      flags.points = points
      vi.resetModules()
      const { brandResources } = await import('./brand-text')
      const branded = brandResources({
        en: { updates: enUpdates, settings: enSettings },
        'zh-CN': { updates: zhUpdates, settings: zhSettings },
      })
      for (const locale of ['en', 'zh-CN'] as const) {
        const beta = (branded[locale]!.updates as { beta: Record<string, string> }).beta
        for (const key of betaKeys) {
          expect(beta[key], `${locale} updates:beta.${key} (points=${points})`).not.toMatch(
            /points|积分/i,
          )
        }
        const keywords = (branded[locale]!.settings as { about: { channel: { keywords: string } } })
          .about.channel.keywords
        expect(
          keywords,
          `${locale} settings:about.channel.keywords (points=${points})`,
        ).not.toMatch(/points|积分/i)
      }
    }

    flags.beta = true
    flags.points = true
    vi.resetModules()
    const { YUYU_STRINGS } = await import('./strings')
    for (const locale of ['en', 'zh-CN'] as const) {
      const updates = YUYU_STRINGS[locale]!.updates!
      for (const key of betaKeys) {
        expect(updates[`beta.${key}`]).toBeUndefined()
      }
    }
  } finally {
    flags.beta = false
    flags.points = false
  }
})

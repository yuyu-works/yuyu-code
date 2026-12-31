import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { windowParts } from '@shared/plan-limits'
import { t } from '../i18n'
import { parseDevEcoQuota } from '../vendor-usage/deveco-quota'

const quota = { enabled: true, total: 100, used: 25 }
const account = { kind: 'external', label: t('usageRead.deveco.account'), email: null }
const reset = Date.UTC(2026, 10, 13, 10)

beforeAll(() => {
  vi.stubEnv('TZ', 'Asia/Shanghai')
})

afterAll(() => {
  vi.unstubAllEnvs()
})

describe('DevEco Code quota replies', () => {
  it('reads the token windows and treats timestamps without an offset as UTC', () => {
    expect(new Date(reset).getHours()).toBe(18)
    const usage = parseDevEcoQuota({
      hourly: { ...quota, periodHours: 5, remaining: 0, nextResetTime: '2026-11-13 10:00:00' },
      weekly: { ...quota, used: 110, nextResetTime: '2026-11-13T19:00:00+09:00' },
      monthly: { ...quota, used: 0, nextResetTime: 'invalid' },
    })
    expect(usage).toMatchObject({
      account,
      limits: [
        {
          window: 'five_hour',
          usedPercent: 25,
          state: 'ok',
          amount: { used: 25, total: 100, unit: 'tokens' },
          resetsAt: reset,
        },
        {
          window: 'seven_day',
          usedPercent: 100,
          state: 'reached',
          amount: { used: 110, total: 100, unit: 'tokens' },
          resetsAt: reset,
        },
        { window: 'monthly', usedPercent: 0, resetsAt: null },
      ],
      balances: [],
    })
  })

  it('defaults an hourly window to five hours and keeps other periods in hours', () => {
    expect(parseDevEcoQuota({ hourly: quota })?.limits).toMatchObject([{ window: 'five_hour' }])
    const usage = parseDevEcoQuota({ hourly: { ...quota, periodHours: 24 } })
    expect(usage?.limits.map(windowParts)).toMatchObject([{ kind: 'hours', count: 24 }])
  })

  it('skips disabled or incomplete windows without affecting other windows', () => {
    for (const hourly of [
      { ...quota, enabled: false },
      { enabled: true, used: 25, remaining: 75 },
      { ...quota, total: 0 },
      { ...quota, used: -1 },
      { ...quota, used: '25' },
    ]) {
      expect(parseDevEcoQuota({ hourly, weekly: quota })?.limits).toMatchObject([
        { window: 'seven_day' },
      ])
    }
  })

  it('recognizes a sign-in even when all windows are disabled', () => {
    const off = { enabled: false }
    expect(parseDevEcoQuota({ hourly: off, weekly: off, monthly: off })).toEqual({
      account,
      limits: [],
      balances: [],
    })
  })

  it.each([-1.5, 0, 12])('keeps a credit balance of %s with its UTC expiry', (balance) => {
    expect(
      parseDevEcoQuota({
        credits: { status: 'ok', balance, expireTime: '2026-11-13 10:00:00' },
      }),
    ).toMatchObject({
      account,
      limits: [],
      balances: [{ amount: balance, currency: 'credits', expiresAt: reset }],
    })
  })

  it.each(['disabled', 'not_deployed'])('uses token windows for %s credits', (status) => {
    expect(() => parseDevEcoQuota({ credits: { status } })).toThrow(t('agent.unknownUsageReply'))
    const usage = parseDevEcoQuota({ credits: { status }, monthly: quota })
    expect(usage?.limits).toMatchObject([{ window: 'monthly' }])
  })

  it('distinguishes either signed-out reply from a failed read', () => {
    expect(parseDevEcoQuota({})).toBeNull()
    expect(() => parseDevEcoQuota({ error: 'offline' })).toThrow(t('agent.unknownUsageReply'))
    expect(parseDevEcoQuota({ credits: { status: 'unauthenticated' } })).toBeNull()
    const credits = { status: 'unavailable', message: 'private details' }
    expect(() => parseDevEcoQuota({ credits })).toThrow(t('usageRead.deveco.unavailable'))
    expect(() => parseDevEcoQuota({ hourly: { enabled: true, used: 5 } })).toThrow()
    for (const invalid of [[], '', 'invalid', null, { credits: { status: 'ok' } }]) {
      expect(() => parseDevEcoQuota(invalid)).toThrow()
    }
  })
})

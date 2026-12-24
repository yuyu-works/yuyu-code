import { readFileSync } from 'node:fs'
import i18next, { type Resource } from 'i18next'
import { describe, expect, it } from 'vitest'
import { i18nOptions, type Locale } from '../locale'
import type { Schedule } from '../routines'
import { plainScheduleWords, type PlainWordOptions } from './schedule-words'

function translator(locale: Locale) {
  const catalog = (name: Locale) =>
    JSON.parse(
      readFileSync(new URL(`../locales/${name}/routines.json`, import.meta.url), 'utf8'),
    ) as Record<string, unknown>
  const resources = {
    en: { routines: catalog('en') },
    'zh-CN': { routines: catalog('zh-CN') },
  } as Resource
  const instance = i18next.createInstance()
  void instance.init(i18nOptions(locale, resources, 'routines'))
  return (key: string, params?: Record<string, string | number>): string =>
    (instance.t as (k: string, p?: Record<string, string | number>) => string)(key, params)
}

const EN = translator('en')
const ZH = translator('zh-CN')

/** The words in English and in Chinese; the time formats' narrow spaces read as plain ones. */
function words(schedule: Schedule, options?: PlainWordOptions): [string, string] {
  return [
    plainScheduleWords(schedule, EN, 'en', options).replace(/\u202f/g, ' '),
    plainScheduleWords(schedule, ZH, 'zh-CN', options),
  ]
}

const every = (minutes: number): Schedule => ({ kind: 'every', minutes, from: 0 })
const weekly = (days: number[], time = '09:00'): Schedule => ({ kind: 'weekly', days, time })
const cron = (expression: string): Schedule => ({ kind: 'cron', expression })

describe('plain schedule words', () => {
  it.each<[string, Schedule, string, string]>([
    ['15 minutes', every(15), 'Every 15 minutes', '每 15 分钟'],
    ['30 minutes', every(30), 'Every 30 minutes', '每 30 分钟'],
    ['90 minutes', every(90), 'Every 90 minutes', '每 90 分钟'],
    ['an hour', every(60), 'Every hour', '每小时'],
    ['hours', every(180), 'Every 3 hours', '每 3 小时'],
    ['every day', weekly([0, 1, 2, 3, 4, 5, 6]), 'Every day', '每天'],
    ['weekdays', weekly([5, 4, 3, 2, 1]), 'Weekdays', '工作日'],
    ['one day', weekly([1]), 'Every Monday', '每周一'],
    ['Sunday', weekly([0]), 'Every Sunday', '每周日'],
    ['some days, Monday first', weekly([0, 3, 1]), 'Mon, Wed, Sun', '每周一、三、日'],
    ['once', { kind: 'once', at: '2026-12-30T10:00' }, 'Once', '只跑一次'],
  ])('says %s', (_, schedule, en, zh) => {
    expect(words(schedule)).toEqual([en, zh])
  })

  it.each<[string, string, string]>([
    ['*/15 * * * *', 'Every 15 minutes', '每 15 分钟'],
    ['5,35 * * * *', 'Every 30 minutes', '每 30 分钟'],
    ['50,10,30 * * * *', 'Every 20 minutes', '每 20 分钟'],
    ['20 * * * *', 'Every hour', '每小时'],
    ['@hourly', 'Every hour', '每小时'],
    ['0 */2 * * *', 'Every 2 hours', '每 2 小时'],
    ['15 3,15 * * *', 'Every 12 hours', '每 12 小时'],
    ['0 9 * * *', 'Every day', '每天'],
    ['0 9 1-31 * 1', 'Every day', '每天'],
    ['0 9 * * 1-5', 'Weekdays', '工作日'],
    ['30 9 * * MON,WED', 'Mon, Wed', '每周一、三'],
    ['0 20 * * 7', 'Every Sunday', '每周日'],
  ])('reads the cron %s as the schedule it comes to', (expression, en, zh) => {
    expect(words(cron(expression))).toEqual([en, zh])
  })

  it('lists the minutes of an hour that are not evenly spaced', () => {
    expect(words(cron('5,20 * * * *'))).toEqual(['Hourly at :05, :20', '每小时 5、20 分'])
    // 40 minutes, then 20: every other gap is even, but not the one across the hour.
    expect(words(cron('*/40 * * * *'))).toEqual(['Hourly at :00, :40', '每小时 0、40 分'])
  })

  it.each([
    '*/7 * * * *',
    '0 */5 * * *',
    '0 9-17 * * *',
    '0 9,18 * * *',
    '*/30 9-17 * * *',
    '0 * * * 1-5',
    '0 9 1 * *',
    '0 9 1 * 1',
    '0 9 */2 * *',
    '0 9 * 1 *',
    'not a schedule',
  ])('calls the cron %s a custom schedule', (expression) => {
    expect(words(cron(expression))).toEqual(['Custom schedule', '自定义计划'])
    expect(words(cron(expression), { withTime: true })).toEqual(['Custom schedule', '自定义计划'])
  })

  it('adds the time of day where the schedule has one', () => {
    const withTime = true
    expect(words(weekly([1], '10:00'), { withTime })).toEqual([
      'Every Monday at 10:00 AM',
      '每周一 10:00',
    ])
    expect(words(weekly([1, 2, 3, 4, 5], '18:30'), { withTime })).toEqual([
      'Weekdays at 6:30 PM',
      '工作日 18:30',
    ])
    expect(words(cron('5 9 * * *'), { withTime })).toEqual(['Every day at 9:05 AM', '每天 9:05'])
    expect(words({ kind: 'once', at: '2026-12-30T10:00' }, { withTime })).toEqual([
      'Wed, Dec 30 at 10:00 AM, once',
      '12月30日周三 10:00，只跑一次',
    ])
    expect(words(every(30), { withTime })).toEqual(['Every 30 minutes', '每 30 分钟'])
  })

  it('starts small within a sentence, unless a date or a weekday comes first', () => {
    const said = (schedule: Schedule) => words(schedule, { withTime: true, inText: true })
    expect(said(every(30))).toEqual(['every 30 minutes', '每 30 分钟'])
    expect(said(every(60))).toEqual(['every hour', '每小时'])
    expect(said(weekly([1, 2, 3, 4, 5]))).toEqual(['weekdays at 9:00 AM', '工作日 9:00'])
    expect(said(weekly([1]))).toEqual(['every Monday at 9:00 AM', '每周一 9:00'])
    expect(said(weekly([1, 3]))).toEqual(['Mon, Wed at 9:00 AM', '每周一、三 9:00'])
    expect(said(cron('5,20 * * * *'))).toEqual(['hourly at :05, :20', '每小时 5、20 分'])
    expect(said(cron('0 9 1 * *'))).toEqual(['custom schedule', '自定义计划'])
    expect(said({ kind: 'once', at: '2026-12-30T10:00' })[0]).toBe('Wed, Dec 30 at 10:00 AM, once')
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { RAW_FOLDED } from '@shared/model-requests'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { formatRawJson } from './raw-json'

const initialLocale = currentLocale()

afterEach(() => {
  applyLanguage(initialLocale)
})

describe('formatRawJson folded placeholder localization', () => {
  it('localizes folded byte placeholders in en and zh-CN', async () => {
    const records = [{ content: { [RAW_FOLDED]: 2500 } }]

    await i18n.changeLanguage('en')
    const enJson = formatRawJson(records, i18n.getFixedT('en', 'requests'))
    expect(enJson).toContain('… 2.5 KB folded')

    await i18n.changeLanguage('zh-CN')
    const zhJson = formatRawJson(records, i18n.getFixedT('zh-CN', 'requests'))
    expect(zhJson).toContain('… 已折叠 2.5 KB')
    expect(zhJson).not.toContain('folded')
  })
})

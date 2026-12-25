import { describe, expect, it, vi } from 'vitest'
import { i18n } from '@renderer/lib/i18n'
import { scheduleModeLabel } from './command-runs-model'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  TITLE_ROW: 44,
}))

describe('scheduleModeLabel localization', () => {
  it('returns localized mode labels in en and zh-CN', () => {
    const tEn = i18n.getFixedT('en', 'board')
    expect(scheduleModeLabel('cron', tEn)).toBe('Recurring cron')
    expect(scheduleModeLabel('timer', tEn)).toBe('One-shot timer')

    const tZh = i18n.getFixedT('zh-CN', 'board')
    expect(scheduleModeLabel('cron', tZh)).toBe('周期性 Cron')
    expect(scheduleModeLabel('timer', tZh)).toBe('单次定时器')
  })
})

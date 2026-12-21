import { describe, expect, it } from 'vitest'
import { i18n } from '@renderer/lib/i18n'
import { defaultOutcomeName } from './outcome-name'

describe('workflow editor localization helpers', () => {
  it('formats default branch names in en and zh-CN', () => {
    expect(defaultOutcomeName(1, i18n.getFixedT('en', 'tasks'))).toBe('Branch 2')
    expect(defaultOutcomeName(1, i18n.getFixedT('zh-CN', 'tasks'))).toBe('分支 2')
  })

  it('resolves common:actions.back in both languages without falling back to English', () => {
    expect(i18n.t('common:actions.back', { lng: 'en' })).toBe('Back')
    expect(i18n.t('common:actions.back', { lng: 'zh-CN' })).toBe('返回')
  })
})

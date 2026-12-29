import { expect, it } from 'vitest'
import {
  formatCredentialOriginSummary,
  formatLoginRowSummary,
} from '@renderer/features/settings/ssh-servers/ssh-format'
import { i18n, loadLanguage } from '@renderer/lib/i18n'

it.each(['en', 'zh-CN'] as const)(
  'names local SSH logins without assuming they have synced (%s)',
  async (locale) => {
    await loadLanguage(locale)
    const t = i18n.getFixedT(locale, 'settings')
    const local = { id: 'local', name: 'Build', updatedAt: 1 }
    const key = {
      ...local,
      authType: 'managed_key',
      keyAlgorithm: 'ssh-ed25519',
      keyFingerprint: 'SHA256:example',
    } as const
    const password = { ...local, authType: 'managed_password' } as const
    const keyLabel = locale === 'en' ? 'Managed key' : '托管密钥'
    const keySummary = `${keyLabel} · ED25519 · SHA256:example`
    const passwordLabel = locale === 'en' ? 'Managed password' : '托管密码'
    expect(formatCredentialOriginSummary(key, t)).toBe(keySummary)
    expect(formatLoginRowSummary(key, [], t)).toBe(keySummary)
    expect(formatCredentialOriginSummary(password, t)).toBe(passwordLabel)
    expect(formatLoginRowSummary(password, [], t)).toBe(passwordLabel)
  },
)

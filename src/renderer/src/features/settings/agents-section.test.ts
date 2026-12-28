import { createInstance } from 'i18next'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { i18n } from '@renderer/lib/i18n'
import { AgentListItem } from './agents-section'

const flags = vi.hoisted(() => ({ notices: false }))
vi.mock('@shared/subscription-expiry', async (original) => ({
  ...(await original<typeof import('@shared/subscription-expiry')>()),
  get SUBSCRIPTION_NOTICES() {
    return flags.notices
  },
}))

vi.mock(import('@renderer/lib/use-now'), async (original) => ({
  ...(await original()),
  useNow: () => new Date(2026, 11, 26, 23, 55).getTime(),
}))

vi.mock('@renderer/lib/platform', () => ({
  isMac: false,
  isWindows: true,
  isWeb: false,
  isHosted: false,
  platform: 'win32',
  TITLE_ROW: 44,
}))

const translations = createInstance()
beforeAll(async () => {
  await translations.init({ lng: 'cimode' })
})

function agentStatus(overrides: Partial<AgentStatus> = {}): AgentStatus {
  return {
    id: 'codex',
    name: 'Codex',
    harnessId: 'codex',
    harnessName: 'Codex',
    isDefault: true,
    hidden: false,
    apiKey: null,
    state: 'ready',
    version: null,
    package: null,
    signIn: 'signed-in',
    authMethods: [],
    canLogout: false,
    account: null,
    limits: [],
    detail: null,
    installUrl: null,
    progress: [],
    launchCommand: 'codex',
    binaryOverride: null,
    binaryCommand: null,
    update: null,
    updateCheckedAt: null,
    updateSkipped: false,
    task: null,
    installMethods: [],
    cli: null,
    configDir: null,
    kettuServer: { runs: false, active: null },
    capabilities: {
      loadSession: false,
      listSessions: false,
      resumeSession: false,
      closeSession: false,
      deleteSession: false,
      forkSession: false,
      forkAtMessage: false,
      steering: false,
      reports: true,
      context: false,
      liveContext: false,
      account: true,
      mcpHttp: null,
      prompt: null,
    },
    ...overrides,
  }
}

function renderRow(overrides: Partial<AgentStatus>, language = translations): string {
  return renderToStaticMarkup(
    createElement(I18nextProvider, {
      i18n: language,
      children: createElement(AgentListItem, { status: agentStatus(overrides) }),
    }),
  )
}

const subscription = { kind: 'account', label: 'ChatGPT Plus', email: null } as const

describe('subscription state in the agent list', () => {
  const stopped = { at: new Date(2026, 11, 25, 12).getTime() }
  const soon = { day: '2026-12-29', source: 'exact' } as const

  afterEach(async () => {
    flags.notices = false
    await i18n.changeLanguage('en')
  })

  it('keeps the original row with the switch off or a host without subscription data', () => {
    const original = renderRow({ account: subscription })
    expect(renderRow({ account: subscription, subscription: { renews: false, stopped } })).toBe(
      original,
    )
    flags.notices = true
    expect(renderRow({ account: subscription })).toBe(original)
  })

  it('replaces usage with the refusal date and names it on the settings button', async () => {
    flags.notices = true
    const status = { account: subscription, subscription: { renews: true, stopped, date: soon } }
    const row = renderRow(status, i18n)
    expect(row).toContain('data-item-row="codex"')
    expect(row).toContain('aria-label="Codex · Stopped · Since Dec 25"')
    expect(row).toContain('>Stopped</span>')
    expect(row).toContain('>Since Dec 25</span>')
    expect(row).not.toContain('k-list-meter')
    await i18n.changeLanguage('zh-CN')
    expect(renderRow(status, i18n)).toContain('aria-label="Codex · 已停 · 12月25日停的"')
  })

  it('retains the sign-in prompt alongside a confirmed stop', () => {
    flags.notices = true
    const row = renderRow({ signIn: 'required', subscription: { renews: false, stopped } })
    expect(row).toContain('subscriptionState.stopped')
    expect(row).toContain('agents.needsSignInLine')
    expect(row).toContain('agents.signInPill')
  })

  it.each([
    ['2026-12-26', 'exact', 'Ends today'],
    ['2026-12-27', 'user', 'Ends in 1 day'],
    ['2026-12-29', 'estimated', 'Ends in about 3 days'],
    ['2027-01-02', 'exact', 'Ends in 7 days'],
  ] as const)('counts local calendar days through %s and keeps usage', (day, source, text) => {
    flags.notices = true
    const row = renderRow(
      { account: subscription, subscription: { renews: false, date: { day, source } } },
      i18n,
    )
    expect(row).toContain(`aria-label="Codex · ${text}"`)
    expect(row).toContain(`>${text}</span>`)
    expect(row).toContain('k-list-meter')
  })

  it.each(['exact', 'estimated'] as const)('uses the shared %s subscription label', (source) => {
    flags.notices = true
    const row = renderRow({ subscription: { renews: false, date: { ...soon, source } } })
    expect(row).toContain(
      source === 'estimated' ? 'subscriptionState.estimated' : 'subscriptionState.ends',
    )
  })

  it('marks an estimated end today in Chinese', async () => {
    flags.notices = true
    await i18n.changeLanguage('zh-CN')
    const row = renderRow(
      { subscription: { renews: false, date: { day: '2026-12-26', source: 'estimated' } } },
      i18n,
    )
    expect(row).toContain('>约在今天到期</span>')
  })

  it.each([
    { renews: false, date: { ...soon, day: '2026-12-25' } },
    { renews: false, date: { ...soon, day: '2026-12-25', source: 'estimated' as const } },
    { renews: false, date: { ...soon, day: '2027-01-03' } },
    { renews: true, date: soon },
    { renews: false },
  ])('leaves usage alone without a refusal or an approaching end', (state) => {
    flags.notices = true
    expect(renderRow({ account: subscription, subscription: state })).toBe(
      renderRow({ account: subscription }),
    )
  })

  it('keeps sign-in and disabled states ahead of an approaching end', () => {
    flags.notices = true
    const state = { renews: false, date: soon }
    const signIn = renderRow({ signIn: 'required', subscription: state })
    expect(signIn).toContain('agents.signInPill')
    expect(signIn).toBe(renderRow({ signIn: 'required' }))
    expect(renderRow({ disabled: true, subscription: state })).toBe(renderRow({ disabled: true }))
    expect(renderRow({ officialDisabled: true, subscription: state })).toBe(
      renderRow({ officialDisabled: true }),
    )
  })
})

describe('agent list usage', () => {
  it.each(['api_key', 'gateway'] as const)('omits an empty meter for %s accounts', (kind) => {
    const row = renderRow({ account: { kind, label: 'Per-request billing', email: null } })

    expect(row).not.toContain('k-list-meter')
  })

  it('omits an empty meter when usage is console-managed', () => {
    expect(renderRow({ limitsReason: 'console-managed' })).not.toContain('k-list-meter')
  })

  it('shows the reading placeholder for a subscription with no limits yet', () => {
    const row = renderRow({ account: subscription })

    expect(row).toContain('aria-label="agents.readingUsage"')
  })

  it('shows a subscription limit with its actual percentage', () => {
    const row = renderRow({
      account: subscription,
      limits: [
        {
          window: 'five_hour',
          label: '5-hour',
          usedPercent: 42,
          resetsAt: null,
          state: 'ok',
          observedAt: 1,
        },
      ],
    })

    expect(row).toContain('role="progressbar"')
    expect(row).toContain('aria-valuenow="42"')
    expect(row).not.toContain('agents.readingUsage')
  })
})

describe('Gemini CLI account in the agent list', () => {
  it.each([
    { state: 'signed in', signIn: 'signed-in', keySet: false, line: 'geminiSignedIn' },
    { state: 'signed out', signIn: 'required', keySet: false, line: 'needsSignInLine' },
    {
      state: 'using a configured key',
      signIn: 'unknown',
      keySet: true,
      line: 'geminiKeyConfigured',
    },
    { state: 'unknown', signIn: 'unknown', keySet: false, line: 'geminiCheckSignIn' },
  ] as const)('shows the account line when $state', ({ signIn, keySet, line }) => {
    const row = renderRow({
      id: 'gemini',
      harnessId: 'gemini',
      name: 'Gemini CLI',
      harnessName: 'Gemini CLI',
      signIn,
      authMethods: [
        {
          id: 'gemini-api-key',
          name: 'Gemini API key',
          type: 'env',
          envVars: [{ name: 'GEMINI_API_KEY', optional: false, set: keySet }],
        },
      ],
    })

    expect(row).toContain(`>agents.${line}</small>`)
    if (signIn === 'required') expect(row).toContain('agents.signInPill')
  })
})

import { createInstance } from 'i18next'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { AgentListItem } from './agents-section'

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

function renderRow(overrides: Partial<AgentStatus>): string {
  return renderToStaticMarkup(
    createElement(I18nextProvider, {
      i18n: translations,
      children: createElement(AgentListItem, { status: agentStatus(overrides) }),
    }),
  )
}

const subscription = { kind: 'account', label: 'ChatGPT Plus', email: null } as const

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

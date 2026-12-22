import { afterEach, describe, expect, it } from 'vitest'
import {
  threadFromSnapshot,
  type SessionView,
  type ThreadEntry,
  type ThreadState,
} from '@shared/thread'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { extractRecentChatItems } from './preview-chat-model'

const SESSION: SessionView = {
  id: 's1',
  agentId: 'fake-agent',
  projectPath: '/tmp/project',
  acpSessionId: 'acp-1',
  status: 'ready',
  title: null,
  config: [],
  commands: [],
  usage: null,
  error: null,
  turnStartedAt: null,
  turnStartUsed: null,
  createdAt: 1,
  updatedAt: 1,
  parentId: null,
  origin: 'user',
  subagent: null,
  routine: null,
  queue: [],
  queuePaused: false,
}

function thread(entries: ThreadEntry[]): ThreadState {
  return threadFromSnapshot({ session: SESSION, entries, seq: 0 })
}

describe('extractRecentChatItems turn failure heading localization', () => {
  const initialLocale = currentLocale()
  const english = i18n.t('yuyu:turnFailure.generic', { lng: 'en' })
  const chinese = i18n.t('yuyu:turnFailure.generic', { lng: 'zh-CN' })

  afterEach(() => {
    applyLanguage(initialLocale)
  })

  it('follows interface language switches for stored built-in headings in both directions', () => {
    const fromChinese: ThreadEntry = {
      kind: 'notice',
      id: 'e:fail-zh',
      severity: 'error',
      cause: 'turn_failed',
      title: chinese,
      description: 'Upstream HTTP 502',
      after: null,
    }
    const fromEnglish: ThreadEntry = {
      kind: 'notice',
      id: 'e:fail-en',
      severity: 'error',
      cause: 'turn_failed',
      title: english,
      description: 'Connection reset',
      after: 'e:1',
    }
    const originalChinese = { ...fromChinese }
    const originalEnglish = { ...fromEnglish }
    const state = thread([fromChinese, fromEnglish])

    expect(english).not.toBe(chinese)

    applyLanguage('en')
    expect(extractRecentChatItems(state)).toEqual([
      {
        kind: 'notice',
        id: 'e:fail-zh',
        severity: 'error',
        title: english,
        description: 'Upstream HTTP 502',
      },
      {
        kind: 'notice',
        id: 'e:fail-en',
        severity: 'error',
        title: english,
        description: 'Connection reset',
      },
    ])

    applyLanguage('zh-CN')
    expect(extractRecentChatItems(state)).toEqual([
      {
        kind: 'notice',
        id: 'e:fail-zh',
        severity: 'error',
        title: chinese,
        description: 'Upstream HTTP 502',
      },
      {
        kind: 'notice',
        id: 'e:fail-en',
        severity: 'error',
        title: chinese,
        description: 'Connection reset',
      },
    ])

    expect(fromChinese).toEqual(originalChinese)
    expect(fromEnglish).toEqual(originalEnglish)
  })

  it('localizes host turn failures without a retry cause when anchored by after', () => {
    const state = thread([
      {
        kind: 'notice',
        id: 'e:agent-null',
        severity: 'error',
        title: chinese,
        description: 'Agent turn error',
        after: null,
      },
      {
        kind: 'notice',
        id: 'e:agent-after',
        severity: 'error',
        title: english,
        description: 'Second error',
        after: 'e:1',
      },
    ])

    applyLanguage('en')
    expect(
      extractRecentChatItems(state).map((item) => item.kind === 'notice' && item.title),
    ).toEqual([english, english])

    applyLanguage('zh-CN')
    expect(
      extractRecentChatItems(state).map((item) => item.kind === 'notice' && item.title),
    ).toEqual([chinese, chinese])
  })

  it('preserves provider titles, error details, warnings and unrelated notices', () => {
    const provider: ThreadEntry = {
      kind: 'notice',
      id: 'e:provider',
      severity: 'error',
      cause: 'turn_failed',
      title: 'Example API is out of balance',
      description: 'Top up, then choose Retry.',
      after: null,
    }
    const warning: ThreadEntry = {
      kind: 'notice',
      id: 'e:warn',
      severity: 'warning',
      cause: 'turn_failed',
      title: chinese,
      after: null,
    }
    const stopped: ThreadEntry = {
      kind: 'notice',
      id: 'e:stopped',
      severity: 'error',
      cause: 'agent_stopped',
      title: english,
      after: null,
    }
    const unanchored: ThreadEntry = {
      kind: 'notice',
      id: 'e:external',
      severity: 'error',
      title: english,
    }
    const state = thread([provider, warning, stopped, unanchored])

    for (const locale of ['en', 'zh-CN'] as const) {
      applyLanguage(locale)
      expect(extractRecentChatItems(state)).toEqual([
        {
          kind: 'notice',
          id: 'e:provider',
          severity: 'error',
          title: 'Example API is out of balance',
          description: 'Top up, then choose Retry.',
        },
        {
          kind: 'notice',
          id: 'e:warn',
          severity: 'warning',
          title: chinese,
          description: undefined,
        },
        {
          kind: 'notice',
          id: 'e:stopped',
          severity: 'error',
          title: english,
          description: undefined,
        },
        {
          kind: 'notice',
          id: 'e:external',
          severity: 'error',
          title: english,
          description: undefined,
        },
      ])
    }
  })

  it('uses an explicit localized heading when provided by the caller', () => {
    const state = thread([
      {
        kind: 'notice',
        id: 'e:generic',
        severity: 'error',
        cause: 'turn_failed',
        title: english,
        after: null,
      },
      {
        kind: 'notice',
        id: 'e:custom',
        severity: 'error',
        cause: 'turn_failed',
        title: 'Custom provider heading',
        after: null,
      },
    ])

    applyLanguage('en')
    expect(
      extractRecentChatItems(state, undefined, chinese).map(
        (item) => item.kind === 'notice' && item.title,
      ),
    ).toEqual([chinese, 'Custom provider heading'])
  })

  it('re-localizes structured error and warning notices (title and description) on language switch', () => {
    const providerFail: ThreadEntry = {
      kind: 'notice',
      id: 'e:pf',
      severity: 'error',
      cause: 'turn_failed',
      title: 'Relay is out of balance',
      description: 'Top up, then choose Retry.\nhttps://example.com/topup\nHTTP 402 · low credit',
      after: null,
      noticeCopy: {
        kind: 'provider_failure',
        failure: 'balance',
        provider: 'Relay',
        model: 'gpt-6.2',
        link: 'https://example.com/topup',
        detail: 'HTTP 402 · low credit',
      },
    }
    const stopped: ThreadEntry = {
      kind: 'notice',
      id: 'e:stop',
      severity: 'error',
      cause: 'agent_stopped',
      title: 'Codex exited before finishing this turn',
      description: 'Stopped by signal SIGKILL.',
      after: null,
      noticeCopy: {
        kind: 'agent_stopped',
        agent: 'Codex',
        exit: { kind: 'signal', signal: 'SIGKILL' },
      },
    }
    const snapshot = [structuredClone(providerFail), structuredClone(stopped)]
    const state = thread([providerFail, stopped])

    applyLanguage('zh-CN')
    expect(extractRecentChatItems(state)).toEqual([
      {
        kind: 'notice',
        id: 'e:pf',
        severity: 'error',
        title: 'Relay 余额不足',
        description: '充值后点「重试」。\nhttps://example.com/topup\nHTTP 402 · low credit',
      },
      {
        kind: 'notice',
        id: 'e:stop',
        severity: 'error',
        title: 'Codex 在本轮对话完成前退出了',
        description: '进程被 SIGKILL 信号终止。',
      },
    ])

    applyLanguage('en')
    expect(extractRecentChatItems(state)).toEqual([
      {
        kind: 'notice',
        id: 'e:pf',
        severity: 'error',
        title: 'Relay is out of balance',
        description: 'Top up, then choose Retry.\nhttps://example.com/topup\nHTTP 402 · low credit',
      },
      {
        kind: 'notice',
        id: 'e:stop',
        severity: 'error',
        title: 'Codex exited before finishing this turn',
        description: 'Stopped by signal SIGKILL.',
      },
    ])

    expect([providerFail, stopped]).toEqual(snapshot)
  })
})

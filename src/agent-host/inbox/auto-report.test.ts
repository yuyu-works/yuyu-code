import { afterEach, describe, expect, it } from 'vitest'
import type { Locale } from '@shared/locale'
import enYuyu from '@shared/locales/en/yuyu.json'
import zhYuyu from '@shared/locales/zh-CN/yuyu.json'
import { currentLocale, setLocale } from '../i18n'
import {
  autoInboxPolicy,
  buildAutoTurnFailure,
  isUnattendedInboxSession,
  type InboxSessionMeta,
} from './auto-report'

const META: InboxSessionMeta = {
  sessionId: 'sess-1',
  projectPath: '/repo',
  agentId: 'claude-code',
  agentName: 'Claude Code',
  harness: 'claude-code',
  taskTitle: 'Implement inbox host',
  turnId: 'turn-1-1000',
}

describe('auto-report admission gate and failure builder', () => {
  const initialLocale = currentLocale() as Locale

  afterEach(() => {
    setLocale(initialLocale)
  })

  it('admits only unattended Routine, Workflow task step, and Bot work sessions', () => {
    // Ordinary interactive user sessions and Bot main chats stay out of auto-failed admission.
    expect(isUnattendedInboxSession({ origin: 'user' })).toBe(false)
    expect(
      isUnattendedInboxSession({
        origin: 'bot_main',
        bot: { botId: 'bot-1', role: 'main' },
      }),
    ).toBe(false)
    expect(isUnattendedInboxSession({ origin: 'subagent' })).toBe(false)
    expect(
      isUnattendedInboxSession({
        origin: 'subagent',
        task: { taskId: 'task-1' },
      }),
    ).toBe(false)
    expect(
      isUnattendedInboxSession({
        origin: 'user',
        startedBy: 'sess-parent',
      }),
    ).toBe(false)
    expect(
      isUnattendedInboxSession({
        origin: 'routine',
        startedBy: 'sess-parent',
        routine: { routineId: 'r-1', runId: 'run-1' },
      }),
    ).toBe(false)

    // Unattended automated runs are admitted.
    expect(
      isUnattendedInboxSession({
        origin: 'routine',
        routine: { routineId: 'r-1', runId: 'run-1' },
      }),
    ).toBe(true)
    expect(isUnattendedInboxSession({ origin: 'routine' })).toBe(true)
    expect(
      isUnattendedInboxSession({
        origin: 'task',
        task: { taskId: 'task-1' },
      }),
    ).toBe(true)
    expect(
      isUnattendedInboxSession({
        origin: 'bot_work',
        bot: { botId: 'bot-1', role: 'work', requestId: 'req-1' },
      }),
    ).toBe(true)
    expect(isUnattendedInboxSession({ origin: 'bot_work' })).toBe(true)
    // Legacy/partial records carrying task, routine, or bot work request metadata also qualify.
    expect(
      isUnattendedInboxSession({
        origin: 'user',
        task: { taskId: 'task-legacy' },
      }),
    ).toBe(true)
    expect(
      isUnattendedInboxSession({
        origin: 'user',
        bot: { botId: 'bot-1', role: 'work', requestId: 'req-legacy' },
      }),
    ).toBe(true)
  })

  it('allows automatic failures only for routines, workflow steps, and Bot chats', () => {
    // Ordinary user sessions never post automatic reports or failures.
    expect(autoInboxPolicy({ origin: 'user' })).toBe('never')

    // Routines, workflow steps, and Bot chats keep automatic failures only.
    expect(
      autoInboxPolicy({
        origin: 'routine',
        routine: { routineId: 'r-1', runId: 'run-1' },
      }),
    ).toBe('failed-only')
    // Bot-owned routine runs still post failures as their routine.
    expect(
      autoInboxPolicy({
        origin: 'routine',
        routine: { routineId: 'r-2', runId: 'run-2' },
        bot: { botId: 'bot-1', role: 'work' },
      }),
    ).toBe('failed-only')
    expect(
      autoInboxPolicy({
        origin: 'task',
        task: { taskId: 'task-1' },
      }),
    ).toBe('failed-only')
    expect(
      autoInboxPolicy({
        origin: 'bot_main',
        bot: { botId: 'bot-1', role: 'main' },
      }),
    ).toBe('failed-only')

    // Bot work sessions, subagents, sub-sessions, side chats, and hidden/prepared sessions never post.
    expect(
      autoInboxPolicy({
        origin: 'bot_work',
        bot: { botId: 'bot-1', role: 'work', requestId: 'req-1' },
      }),
    ).toBe('never')
    expect(autoInboxPolicy({ origin: 'bot_work' })).toBe('never')
    expect(autoInboxPolicy({ origin: 'subagent' })).toBe('never')
    expect(
      autoInboxPolicy({
        origin: 'subagent',
        task: { taskId: 'task-1' },
      }),
    ).toBe('never')
    expect(
      autoInboxPolicy({
        origin: 'user',
        startedBy: 'sess-parent',
      }),
    ).toBe('never')
    expect(
      autoInboxPolicy({
        origin: 'user',
        remoteStartedBy: { hostId: 'h1', sessionId: 's-remote' },
      }),
    ).toBe('never')
    expect(
      autoInboxPolicy({
        origin: 'user',
        side: { at: 1 },
      }),
    ).toBe('never')
    expect(
      autoInboxPolicy({
        origin: 'user',
        prepared: true,
      }),
    ).toBe('never')
  })

  it('builds retryable and non-retryable failure items with exit code extraction', () => {
    const retryable = buildAutoTurnFailure({
      meta: META,
      title: 'Turn failed',
      description: 'Command exited with code 1 while running pnpm test',
      error: 'Command exited with code 1 while running pnpm test',
      retryable: true,
      branch: 'feat/inbox-host',
      unread: true,
    })
    expect(retryable).toMatchObject({
      kind: 'failed',
      renderKind: 'decision',
      autoGenerated: true,
      options: [{ id: 'retry', title: 'Retry turn', recommended: true }],
    })
    expect(retryable.facts).toEqual(
      expect.arrayContaining([
        { label: 'Exit code', value: '1', mono: true },
        { label: 'Branch', value: 'feat/inbox-host', mono: true },
      ]),
    )

    const authError = buildAutoTurnFailure({
      meta: META,
      title: 'Sign in required',
      error: 'Authentication token expired',
      retryable: false,
      branch: null,
      unread: true,
    })
    expect(authError.renderKind).toBe('question')
    expect(authError.options).toBeUndefined()
  })

  it('uses the yuyu locale catalogs for fallback title, facts, and retry copy', () => {
    setLocale('zh-CN')
    const zhItem = buildAutoTurnFailure({
      meta: META,
      title: '',
      description: 'Command exited with code 2 while running pnpm test',
      error: 'Command exited with code 2 while running pnpm test',
      retryable: true,
      branch: 'main',
      unread: true,
    })
    expect(zhItem.title).toBe(zhYuyu.turnFailure.generic)
    expect(zhItem.options).toEqual([
      {
        id: 'retry',
        title: zhYuyu.turnFailure.inbox.retryTitle,
        summary: zhYuyu.turnFailure.inbox.retrySummary,
        recommended: true,
      },
    ])
    expect(zhItem.facts).toEqual([
      {
        label: zhYuyu.turnFailure.inbox.errorLabel,
        value: 'Command exited with code 2 while running pnpm test',
        mono: true,
      },
      { label: zhYuyu.turnFailure.inbox.exitCodeLabel, value: '2', mono: true },
      { label: zhYuyu.turnFailure.inbox.branchLabel, value: 'main', mono: true },
    ])

    const zhProvider = buildAutoTurnFailure({
      meta: META,
      title: 'Example API is out of balance',
      error: 'HTTP 402',
      retryable: true,
      branch: null,
      unread: true,
    })
    expect(zhProvider.title).toBe('Example API is out of balance')

    setLocale('en')
    const enItem = buildAutoTurnFailure({
      meta: META,
      title: '',
      description: 'Command exited with code 2 while running pnpm test',
      error: 'Command exited with code 2 while running pnpm test',
      retryable: true,
      branch: 'main',
      unread: true,
    })
    expect(enItem.title).toBe(enYuyu.turnFailure.generic)
    expect(enItem.options).toEqual([
      {
        id: 'retry',
        title: enYuyu.turnFailure.inbox.retryTitle,
        summary: enYuyu.turnFailure.inbox.retrySummary,
        recommended: true,
      },
    ])
    expect(enItem.facts).toEqual([
      {
        label: enYuyu.turnFailure.inbox.errorLabel,
        value: 'Command exited with code 2 while running pnpm test',
        mono: true,
      },
      { label: enYuyu.turnFailure.inbox.exitCodeLabel, value: '2', mono: true },
      { label: enYuyu.turnFailure.inbox.branchLabel, value: 'main', mono: true },
    ])
  })
})

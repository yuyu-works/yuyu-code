import { describe, expect, it } from 'vitest'
import { attentionSoundScenario, attentionText } from '@shared/attention'
import { DEFAULT_NOTIFICATION_SOUNDS } from '@shared/notification-sounds'
import type { ToolContent } from '@shared/thread'
import {
  allowOnceOption,
  requestText,
  shouldSuppressBotWorkAttention,
  turnEndedSoundScenario,
} from './attention'

describe('bot_work notification filtering and sound routing (#5503)', () => {
  it('routes bot_work finished-turn sound scenario to subtask (default muted) instead of bot', () => {
    expect(turnEndedSoundScenario('bot_work')).toBe('subtask')
    expect(turnEndedSoundScenario('bot_main')).toBe('bot')
    expect(turnEndedSoundScenario('subagent')).toBe('subtask')
    expect(turnEndedSoundScenario('task')).toBe('subtask')
    expect(turnEndedSoundScenario('user', 'parent-session')).toBe('subtask')
    expect(turnEndedSoundScenario('user')).toBeUndefined()

    expect(
      attentionSoundScenario({
        kind: 'turn-ended',
        sessionId: 'work-1',
        soundScenario: turnEndedSoundScenario('bot_work'),
        title: 'Work done',
        body: 'Finished',
      }),
    ).toBe('subtask')
    expect(DEFAULT_NOTIFICATION_SOUNDS.subtask).toBe('none')

    expect(
      attentionSoundScenario({
        kind: 'turn-ended',
        sessionId: 'main-1',
        soundScenario: turnEndedSoundScenario('bot_main'),
        title: 'Bot reply',
        body: 'Summary ready',
      }),
    ).toBe('bot')

    expect(
      attentionSoundScenario({
        kind: 'turn-ended',
        sessionId: 'user-1',
        soundScenario: turnEndedSoundScenario('user'),
        title: 'Turn done',
        body: 'All set',
      }),
    ).toBe('turnEnded')
  })

  it('suppresses bot_work turn-ended and error attention by default, restores on opt-in, and keeps permissions and non-work sessions untouched', () => {
    // Default off: bot_work turn-ended and error are suppressed; direct permissions still notify.
    expect(shouldSuppressBotWorkAttention('turn-ended', true, false)).toBe(true)
    expect(shouldSuppressBotWorkAttention('error', true, false)).toBe(true)
    expect(shouldSuppressBotWorkAttention('permission', true, false)).toBe(false)

    // Explicit opt-in: bot_work turn-ended and error are allowed through.
    expect(shouldSuppressBotWorkAttention('turn-ended', true, true)).toBe(false)
    expect(shouldSuppressBotWorkAttention('error', true, true)).toBe(false)
    expect(shouldSuppressBotWorkAttention('permission', true, true)).toBe(false)

    // Regular user sessions and bot_main chats are never suppressed by the bot_work toggle.
    expect(shouldSuppressBotWorkAttention('turn-ended', false, false)).toBe(false)
    expect(shouldSuppressBotWorkAttention('error', false, false)).toBe(false)
    expect(shouldSuppressBotWorkAttention('permission', false, false)).toBe(false)
  })
})

it('keeps the internal server id out of built-in approval labels', () => {
  const label = (title: string) =>
    requestText(
      {
        kind: 'tool',
        id: 't',
        title,
        toolKind: 'other',
        status: 'pending',
        content: [],
        locations: [],
        permission: null,
        permissionResult: null,
      },
      '/project',
    )
  for (const title of [
    'kettu: terminal_run',
    'kettu：terminal_run',
    'mcp__kettu__read_kettu_guide',
    'kettu.call_kettu_tool',
    'read_kettu_guide',
    'call_kettu_tool',
  ]) {
    expect(label(title)).not.toMatch(/kettu/i)
  }
  expect(label('kettu: terminal_run')).toBe('Wants to use Yuyu Code: terminal_run')
  expect(
    attentionText({
      kind: 'permission',
      sessionId: 's',
      title: 'Demo',
      body: '想使用 kettu: terminal_run',
    }).body,
  ).toBe('想使用 鱼鱼 Code：terminal_run')
  expect(label('mcp__kettu_docs__read')).toContain('mcp__kettu_docs__read')
  expect(label('mcp__other__read_kettu_guide')).toContain('mcp__other__read_kettu_guide')
})

it('offers no Allow once for a command that asks for more access than its line says', () => {
  const allow = (content: ToolContent[]) =>
    allowOnceOption(
      {
        kind: 'tool',
        id: 't',
        title: 'Run a command',
        toolKind: 'execute',
        rawInput: 'npm ci',
        status: 'pending',
        content,
        locations: [],
        permission: null,
        permissionResult: null,
      },
      [{ id: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
    )
  expect(allow([])).toBe('allow_once')
  expect(
    allow([
      {
        type: 'markdown',
        markdown: '- Network access',
        permissionLines: [{ key: 'codex.approval.network' }],
      },
    ]),
  ).toBeNull()
})

// Unit tests for cross-host Bot work dispatch: scope/bot propagation and fail-closed checks
// against older remote hosts that do not advertise SESSION_SCOPE_FEATURE.

import { describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@shared/agent-host'
import {
  countHostWorkingSessions,
  type BotAccountContextData,
  type BotMoveBundle,
  type BotRemoteCall,
  type BotWorkSessionState,
} from '@shared/bots'
import { REMOTE_BOT_CALLS } from './testing/bot-remote-calls'
import { BOT_MOVE_VERIFIED_SINCE } from '@shared/bot-move'
import { PortRequestError } from '@shared/port-rpc'
import { hostDisplayName, type HostStatus } from '@shared/remote/hosts'
import {
  ARCHIVED_SESSIONS_LAZY_FEATURE,
  LOAD_FEATURE,
  SESSION_AUTHORIZED_ROOT_FEATURE,
  SESSION_SCOPE_FEATURE,
} from '@shared/remote/protocol'
import { TURN_ORIGINS } from '@shared/turn-origin'
import type { WorktreeInspection } from '@shared/git'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { SINCE_KETTU_0_1_107, SINCE_KETTU_0_2_0 } from '@shared/yuyu/kettu-version'
import {
  archiveRemoteBotSession,
  botRemoteErrorAnswer,
  botRemoteSessionUpdateEvent,
  checkRemoteBotFolder,
  deleteRemoteBotSession,
  dispatchRemoteBotSession,
  handleBotRemoteCall,
  readRemoteBotSessionReply,
  listRemoteBotTargets,
  listRemoteHostBots,
  readRemoteBotSessionState,
  remoteBotWorkDelivery,
  REMOTE_HOST_DISCOVERY_TIMEOUT_MS,
  stopRemoteBotSession,
  type BotDispatchRemoteCall,
} from './bot-remote-dispatch'

function makeHost(features?: string[]): HostStatus {
  return {
    id: '0123456789abcdef0123456789abcdef',
    publicKey: 'AAAA',
    name: 'Linux Build Box',
    platform: 'linux',
    version: '0.1.30',
    addresses: [],
    deviceName: 'MacBook Pro',
    addedAt: 1,
    lastOnlineAt: 2,
    removed: false,
    connection: {
      state: 'online',
      relay: 'https://relay.kettu.sh',
      ...(features ? { features } : {}),
    },
  }
}

function makeCall(overrides: Partial<BotDispatchRemoteCall> = {}): BotDispatchRemoteCall {
  return {
    kind: 'dispatch_session',
    hostId: '0123456789abcdef0123456789abcdef',
    projectPath: '/srv/api',
    agentId: 'codex',
    model: 'o3',
    prompt: 'Run integration tests',
    title: 'Integration tests',
    scope: { level: 'read', web: false },
    worktree: true,
    bot: {
      botId: 'bot-aabbcc112233',
      role: 'work',
      requestId: 'req-001122334455',
      homeHostId: null,
      botName: 'Reviewer',
      botHandle: 'reviewer',
      sourceKind: 'main',
    },
    ...overrides,
  }
}

describe('dispatchRemoteBotSession', () => {
  it('forwards scope, bot metadata, title, model, and worktree for write-capable dispatches when the remote host supports SESSION_SCOPE_FEATURE', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-session-1', branch: 'feat/tests' }))
    const call = makeCall({ scope: { level: 'edit', web: false }, worktree: false })
    const res = await dispatchRemoteBotSession({
      call,
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })

    expect(res).toEqual({
      ok: true,
      data: { sessionId: 'remote-session-1', branch: 'feat/tests' },
    })
    expect(callHost).toHaveBeenCalledTimes(1)
    expect(callHost).toHaveBeenCalledWith(call.hostId, 'sessions.create', {
      agentId: 'codex',
      projectPath: '/srv/api',
      prompt: [{ type: 'text', text: 'Run integration tests' }],
      title: 'Integration tests',
      scope: { level: 'edit', web: false },
      bot: call.bot,
      options: { model: 'o3' },
      worktree: { base: 'HEAD' },
    })

    // Read-only dispatches run in the project folder even when the caller passed worktree: true.
    callHost.mockClear()
    const readCall = makeCall({ scope: { level: 'read', web: false }, worktree: true })
    await dispatchRemoteBotSession({
      call: readCall,
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    const readPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(readPayload?.worktree).toBeUndefined()
  })

  it('fails closed without calling sessions.create when an older remote host lacks SESSION_SCOPE_FEATURE', async () => {
    const callHost = vi.fn(async () => ({ id: 'should-not-happen', branch: null }))

    for (const scope of [
      { level: 'read' as const, web: false },
      { level: 'edit' as const, web: true },
      { level: 'commands' as const, web: true },
    ]) {
      const res = await dispatchRemoteBotSession({
        call: makeCall({ scope }),
        host: makeHost([LOAD_FEATURE]),
        callHost,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe('failed')
        expect(res.message).toMatch(/upgrade yuyu code/i)
        expect(res.message).toContain('Linux Build Box')
      }
    }

    // Also refuses when features are completely absent on an older host record.
    const noFeatures = await dispatchRemoteBotSession({
      call: makeCall(),
      host: makeHost(undefined),
      callHost,
    })
    expect(noFeatures.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()
  })

  it('never falls back to stripping scope when the remote host rejects scope with invalid_params', async () => {
    const callHost = vi.fn(async () => {
      throw { code: 'invalid_params', message: 'scope is not supported' }
    })
    const res = await dispatchRemoteBotSession({
      call: makeCall(),
      host: makeHost([SESSION_SCOPE_FEATURE]),
      callHost,
    })

    expect(callHost).toHaveBeenCalledTimes(1)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.code).toBe('failed')
      expect(res.message).toMatch(/upgrade yuyu code/i)
    }
  })

  describe.each(['full-access', 'auto'] as const)('creating work with %s', (permissionMode) => {
    const cases: [string, Partial<BotDispatchRemoteCall>][] = [
      ['找不到起点 "origin/fix/example"', { baseBranch: 'origin/fix/example' }],
      ['Base "origin/fix/example" not found', { baseBranch: 'origin/fix/example' }],
      ['No se encuentra el punto de partida', {}],
      ['Invalid input', {}],
      ['scope is invalid', {}],
      ['authorizedRoots requires a projectPath', { authorizedRoots: ['/srv'] }],
      [
        'authorizedRoots[0] must not contain ".." traversal segments',
        { authorizedRoots: ['/srv/..'] },
      ],
      [
        'Base "origin/from-scope/authorizedRoots" not found',
        { baseBranch: 'origin/from-scope/authorizedRoots' },
      ],
      [
        'Repository "/srv/api/authorizedRoots" is not supported',
        { repositories: ['authorizedRoots'], authorizedRoots: ['/srv'] },
      ],
      ['Role "from" is not supported', { role: 'from' }],
      ['Role "scope" is not supported', { role: 'scope' }],
      ['Cannot read session origin from "/srv/api"', {}],
    ]
    it.each(cases)('preserves remote create errors: %s', async (message, options) => {
      const host = makeHost([SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE])
      const data = { reason: 'bad_input', details: { index: 0 } }
      const error = { code: 'invalid_params' as const, message, data }
      const call = makeCall({
        scope: { level: 'commands', web: true },
        permissionMode,
        from: { sessionId: 's1', title: 'Origin' },
        ...options,
      })
      const callHost = vi
        .fn()
        .mockRejectedValue(permissionMode === 'full-access' ? error : new PortRequestError(error))
      const answer = await dispatchRemoteBotSession({ call, host, callHost })
      expect(callHost).toHaveBeenCalledTimes(1)
      expect(callHost).toHaveBeenCalledWith(
        call.hostId,
        'sessions.create',
        expect.objectContaining({ permissionMode, scope: call.scope, from: call.from }),
      )
      expect(answer).toEqual({ ok: false, code: 'failed', remoteCode: error.code, message, data })
    })
  })

  it.each(['git_error', 'busy', 'agent_error'] as const)(
    'does not treat %s on a path containing offline as a lost connection',
    async (code) => {
      const message = 'Cannot use /srv/work/offline/closed'
      const data = { reason: 'rejected' }
      const callHost = vi.fn().mockRejectedValue({ code, message, data })
      const answer = await dispatchRemoteBotSession({
        call: makeCall({
          scope: { level: 'edit', web: true },
          projectPath: '/srv/work/offline/closed',
        }),
        host: makeHost([SESSION_SCOPE_FEATURE]),
        callHost,
      })
      expect(callHost).toHaveBeenCalledTimes(1)
      expect(answer).toEqual({ ok: false, code: 'failed', remoteCode: code, message, data })
    },
  )

  it.each([
    ['unknown field "scope"', 'Bot scope'],
    ['unsupported parameter: authorizedRoots', 'Bot authorized root'],
  ])('reports an explicit field rejection without retrying: %s', async (message, field) => {
    const callHost = vi.fn().mockRejectedValue({ code: 'invalid_params', message })
    const answer = await dispatchRemoteBotSession({
      call: makeCall({ authorizedRoots: ['/srv/api'], from: { sessionId: 's1', title: 'Origin' } }),
      host: makeHost([SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE]),
      callHost,
    })
    expect(callHost).toHaveBeenCalledTimes(1)
    expect(answer).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining(`${field} parameters (${message}). Upgrade`),
    })
  })

  it('keeps outside origins even when the peer explicitly rejects from', async () => {
    const origin = { sessionId: 's1', title: 'Origin' }
    const { bot } = makeCall()
    const message = 'unknown field from'
    for (const call of [
      makeCall({ from: { ...origin, outside: true } }),
      makeCall({ from: { ...origin, turnOrigin: 'outside' } }),
      makeCall({ from: { ...origin, ceiling: 'read' } }),
      makeCall({ from: { ...origin, webhookCall: 'delivery-1' } }),
      makeCall({ from: { ...origin, channelMessage: 'message-1' } }),
      makeCall({ from: origin, bot: { ...bot, sourceKind: 'webhook' } }),
      makeCall({ from: origin, bot: { ...bot, sourceKind: 'channel' } }),
    ]) {
      const callHost = vi.fn().mockRejectedValue({ code: 'invalid_params', message })
      const host = makeHost([SESSION_SCOPE_FEATURE])
      const answer = await dispatchRemoteBotSession({ call, host, callHost })
      expect(callHost).toHaveBeenCalledTimes(1)
      expect(answer).toMatchObject({ ok: false, code: 'failed', message })
    }
  })

  it('only omits from once and returns the second create error intact', async () => {
    const call = makeCall({
      scope: { level: 'commands', web: true },
      permissionMode: 'auto',
      authorizedRoots: ['/srv/api'],
      from: { sessionId: 's1', title: 'Origin' },
    })
    const message = '找不到起点 "origin/from-scope/authorizedRoots"'
    const data = { reason: 'missing_base' }
    const callHost = vi
      .fn()
      .mockRejectedValueOnce({ code: 'invalid_params', message: 'unknown field "from"' })
      .mockRejectedValueOnce({ code: 'invalid_params', message, data })
    const host = makeHost([SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE])
    const answer = await dispatchRemoteBotSession({ call, host, callHost })
    expect(callHost).toHaveBeenCalledTimes(2)
    const { from, ...rest } = callHost.mock.calls[0]![2] as Record<string, unknown>
    expect(from).toEqual(call.from)
    expect(callHost.mock.calls[1]).toEqual([call.hostId, 'sessions.create', rest])
    expect(answer).toEqual({
      ok: false,
      code: 'failed',
      remoteCode: 'invalid_params',
      message,
      data,
    })
  })

  it('forwards owner permissionMode, explicit mode, and serviceTier only for main-origin dispatches and strips them for external channels', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-session-2', branch: null }))
    const ownerRes = await dispatchRemoteBotSession({
      call: makeCall({
        permissionMode: 'full-access',
        mode: 'agent-full-access',
        serviceTier: 'fast',
        role: 'reviewer',
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(ownerRes.ok).toBe(true)
    expect(callHost).toHaveBeenCalledWith(
      expect.any(String),
      'sessions.create',
      expect.objectContaining({
        permissionMode: 'full-access',
        role: 'reviewer',
        options: { model: 'o3', mode: 'agent-full-access', service_tier: 'fast' },
      }),
    )

    callHost.mockClear()
    const channelRes = await dispatchRemoteBotSession({
      call: makeCall({
        permissionMode: 'full-access',
        mode: 'agent-full-access',
        serviceTier: 'fast',
        bot: {
          ...makeCall().bot,
          sourceKind: 'channel',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(channelRes.ok).toBe(true)
    const sentPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(sentPayload?.permissionMode).toBeUndefined()
    expect(sentPayload?.options).toEqual({ model: 'o3', service_tier: 'fast' })
  })

  it('derives worktree allocation from owner permissionMode tier and guards non-full tiers on older hosts', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-tier-1', branch: 'feat/tier' }))

    // Owner 'auto' and 'accept-edits' forward permissionMode and allocate a worktree.
    for (const tier of ['auto', 'accept-edits'] as const) {
      callHost.mockClear()
      const res = await dispatchRemoteBotSession({
        call: makeCall({
          scope: { level: tier === 'auto' ? 'commands' : 'edit', web: true },
          permissionMode: tier,
          worktree: true,
        }),
        host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        callHost,
      })
      expect(res.ok).toBe(true)
      const payload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
      expect(payload?.permissionMode).toBe(tier)
      expect(payload?.worktree).toEqual({ base: 'HEAD' })
    }

    // Owner 'ask' maps to read-only (no worktree even if scope/worktree hinted otherwise).
    callHost.mockClear()
    const askRes = await dispatchRemoteBotSession({
      call: makeCall({
        scope: { level: 'read', web: true },
        permissionMode: 'ask',
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(askRes.ok).toBe(true)
    const askPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(askPayload?.permissionMode).toBe('ask')
    expect(askPayload?.worktree).toBeUndefined()

    // Older remote host lacking SESSION_SCOPE_FEATURE still fails closed for 'auto' / 'accept-edits' / 'ask'.
    callHost.mockClear()
    const oldAuto = await dispatchRemoteBotSession({
      call: makeCall({
        scope: { level: 'commands', web: true },
        permissionMode: 'auto',
      }),
      host: makeHost([LOAD_FEATURE]),
      callHost,
    })
    expect(oldAuto.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()
  })

  it.each([
    ['routine', 'commands', 'full-access'],
    ['routine', 'read', undefined],
    ['routine', 'edit', undefined],
    ['webhook', 'commands', undefined],
    ['channel', 'commands', undefined],
  ] as const)(
    'forwards Full access only for eligible %s work at %s',
    async (sourceKind, level, expected) => {
      const callHost = vi.fn<Parameters<typeof dispatchRemoteBotSession>[0]['callHost']>(
        async () => ({ id: 'work', branch: null }),
      )
      const result = await dispatchRemoteBotSession({
        call: makeCall({
          scope: { level, web: true },
          permissionMode: 'full-access',
          bot: { ...makeCall().bot, sourceKind },
        }),
        host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        callHost,
      })
      expect(result.ok).toBe(true)
      const payload = callHost.mock.calls[0]?.[2] as BotDispatchRemoteCall
      expect(payload.permissionMode).toBe(expected)
      expect(payload.scope.level).toBe(level)
      expect(payload.bot.sourceKind).toBe(sourceKind)
    },
  )

  it('forwards native permissionMode and narrowed mode for trusted handoff dispatches while keeping external sources scoped (#5780, #6722)', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-handoff-1', branch: 'kettu/handoff' }))

    const fullHandoff = await dispatchRemoteBotSession({
      call: makeCall({
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'handoff',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(fullHandoff.ok).toBe(true)
    const fullPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(fullPayload?.permissionMode).toBe('full-access')
    expect(fullPayload?.worktree).toEqual({ base: 'HEAD' })

    // Non-full trusted handoffs forward matching native permissionMode (auto / accept-edits)
    // and narrowed mode, while still refusing older hosts without SESSION_SCOPE_FEATURE.
    callHost.mockClear()
    const autoHandoff = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'auto',
        mode: 'acceptEdits',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'handoff',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(autoHandoff.ok).toBe(true)
    const autoPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(autoPayload?.permissionMode).toBe('accept-edits')
    expect(autoPayload?.scope).toEqual({ level: 'edit', web: true })
    expect(autoPayload?.options).toMatchObject({ mode: 'acceptEdits' })
    expect(autoPayload?.worktree).toEqual({ base: 'HEAD' })

    // Widening mode on a handoff dispatch never escalates permissionMode.
    callHost.mockClear()
    const clampedHandoff = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'auto',
        mode: 'bypassPermissions',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'handoff',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(clampedHandoff.ok).toBe(true)
    const clampedPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(clampedPayload?.permissionMode).toBe('auto')

    // Non-full handoffs still fail closed against older remote hosts lacking SESSION_SCOPE_FEATURE.
    callHost.mockClear()
    const oldHostHandoff = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'auto',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'handoff',
        },
      }),
      host: makeHost([LOAD_FEATURE]),
      callHost,
    })
    expect(oldHostHandoff.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()

    // Trusted non-outside routine dispatches forward their configured permissionMode and narrowing
    // mode (matching main/handoff), while enforcing SESSION_SCOPE_FEATURE on non-full tiers (#13479).
    callHost.mockClear()
    const routineFull = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'routine',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(routineFull.ok).toBe(true)
    const routineFullPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(routineFullPayload?.permissionMode).toBe('full-access')
    expect(routineFullPayload?.scope).toEqual({ level: 'commands', web: true })

    // Narrowing mode on a trusted routine narrows permissionMode cleanly; widening is ignored.
    callHost.mockClear()
    const routineNarrow = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        mode: 'accept-edits',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'routine',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(routineNarrow.ok).toBe(true)
    const routineNarrowPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(routineNarrowPayload?.permissionMode).toBe('accept-edits')
    expect((routineNarrowPayload?.options as Record<string, unknown> | undefined)?.mode).toBe(
      'accept-edits',
    )

    callHost.mockClear()
    const routineCapped = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'auto',
        mode: 'bypassPermissions',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'routine',
        },
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(routineCapped.ok).toBe(true)
    const routineCappedPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(routineCappedPayload?.permissionMode).toBe('auto')

    // Older remote hosts lacking SESSION_SCOPE_FEATURE still reject non-full routine dispatches.
    callHost.mockClear()
    const oldHostRoutine = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'auto',
        worktree: true,
        bot: {
          ...makeCall().bot,
          sourceKind: 'routine',
        },
      }),
      host: makeHost([LOAD_FEATURE]),
      callHost,
    })
    expect(oldHostRoutine.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()

    // External channel/webhook and outside-held routine dispatches stay strictly scope-gated
    // without forwarding an owner permissionMode or explicit mode.
    for (const [sourceKind, outside] of [
      ['channel', false],
      ['webhook', false],
      ['routine', true],
    ] as const) {
      callHost.mockClear()
      const res = await dispatchRemoteBotSession({
        call: makeCall({
          agentId: 'claude-code',
          scope: { level: 'commands', web: true },
          permissionMode: 'full-access',
          mode: 'bypassPermissions',
          worktree: true,
          bot: {
            ...makeCall().bot,
            sourceKind,
          },
          ...(outside
            ? { from: { sessionId: 'ext-rt', title: 'Outside Routine', outside: true as const } }
            : {}),
        }),
        host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        callHost,
      })
      expect(res.ok).toBe(true)
      const payload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
      expect(payload?.permissionMode).toBeUndefined()
      expect((payload?.options as Record<string, unknown> | undefined)?.mode).toBeUndefined()
    }
  })

  it('narrows explicit read-only mode to read scope and skips worktree allocation (#5701)', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-ro-1', branch: null }))

    const roRes = await dispatchRemoteBotSession({
      call: makeCall({
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        mode: 'read-only',
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(roRes.ok).toBe(true)
    const payload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(payload?.permissionMode).toBeUndefined()
    expect(payload?.scope).toEqual({ level: 'read', web: true })
    expect(payload?.worktree).toBeUndefined()
    expect(payload?.options).toEqual({ model: 'o3', mode: 'read-only' })

    // Explicit read-only still fails closed against older hosts without SESSION_SCOPE_FEATURE.
    callHost.mockClear()
    const oldHost = await dispatchRemoteBotSession({
      call: makeCall({
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        mode: 'read-only',
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE]),
      callHost,
    })
    expect(oldHost.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()
  })

  it.each(['auto', 'yolo'])('forwards the exact Kimi %s choice at Full access', async (mode) => {
    const callHost = vi.fn(async () => ({ id: 'remote-kimi', branch: null }))
    const answer = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'kimi',
        permissionMode: 'full-access',
        scope: { level: 'commands', web: true },
        mode,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(answer.ok).toBe(true)
    expect(callHost).toHaveBeenCalledWith(
      expect.any(String),
      'sessions.create',
      expect.objectContaining({
        permissionMode: 'full-access',
        options: { model: 'o3', mode },
      }),
    )
  })

  it('narrows permissionMode, scope, and worktree for explicit non-read-only and plan/default modes (#7424)', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-narrow-1', branch: 'feat/narrow' }))

    // Explicit mode="auto" narrows full-access to auto and keeps worktree isolation.
    const autoRes = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'antigravity',
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        mode: 'auto',
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(autoRes.ok).toBe(true)
    expect(callHost.mock.calls[0]?.[2]).toMatchObject({
      permissionMode: 'auto',
      scope: { level: 'commands', web: true },
      worktree: { base: 'HEAD' },
      options: { model: 'o3', mode: 'auto' },
    })

    // Explicit mode="auto" fails closed on older remote hosts lacking SESSION_SCOPE_FEATURE.
    callHost.mockClear()
    const oldAuto = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'antigravity',
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        mode: 'auto',
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE]),
      callHost,
    })
    expect(oldAuto.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()

    // Explicit mode="accept-edits" narrows to accept-edits + edit scope + worktree.
    callHost.mockClear()
    const editRes = await dispatchRemoteBotSession({
      call: makeCall({
        agentId: 'claude-code',
        scope: { level: 'commands', web: true },
        permissionMode: 'full-access',
        mode: 'accept-edits',
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(editRes.ok).toBe(true)
    expect(callHost.mock.calls[0]?.[2]).toMatchObject({
      permissionMode: 'accept-edits',
      scope: { level: 'edit', web: true },
      worktree: { base: 'HEAD' },
      options: { model: 'o3', mode: 'accept-edits' },
    })

    // Explicit mode="plan" and mode="default" narrow to read scope without worktree.
    for (const mode of ['plan', 'default'] as const) {
      callHost.mockClear()
      const res = await dispatchRemoteBotSession({
        call: makeCall({
          agentId: 'antigravity',
          scope: { level: 'commands', web: true },
          permissionMode: 'full-access',
          mode,
          worktree: true,
        }),
        host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        callHost,
      })
      expect(res.ok).toBe(true)
      const payload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
      expect(payload?.permissionMode).toBeUndefined()
      expect(payload?.scope).toEqual({ level: 'read', web: true })
      expect(payload?.worktree).toBeUndefined()
      expect(payload?.options).toEqual({ model: 'o3', mode })
    }
  })

  it('forwards registerProject: false when dispatching to an extra authorized folder (#3472)', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-extra-1', branch: null }))
    const res = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/data/reports',
        scope: { level: 'edit', web: true },
        extraFolder: true,
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(res.ok).toBe(true)
    expect(callHost).toHaveBeenCalledWith(
      expect.any(String),
      'sessions.create',
      expect.objectContaining({
        projectPath: '/data/reports',
        registerProject: false,
      }),
    )
    const extraPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(extraPayload?.worktree).toBeUndefined()

    callHost.mockClear()
    await dispatchRemoteBotSession({
      call: makeCall({ projectPath: '/srv/api', extraFolder: false }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    const normalPayload = callHost.mock.calls[0]?.[2] as Record<string, unknown> | undefined
    expect(normalPayload?.registerProject).toBeUndefined()
  })

  it('透传并按远端平台解析 repositories，且不把 worktree/repositories 报错误包成升级提示 (#4476)', async () => {
    const callHost = vi.fn<
      (
        hostId: string,
        method: string,
        payload: unknown,
      ) => Promise<{ id: string; branch: string | null }>
    >(async () => ({ id: 'remote-multi-1', branch: 'kettu/fix' }))

    const okRes = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/srv/Projects',
        scope: { level: 'edit', web: true },
        worktree: true,
        repositories: ['kettu', '/srv/Projects/relay'],
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(okRes.ok).toBe(true)
    expect(callHost).toHaveBeenCalledWith(
      expect.any(String),
      'sessions.create',
      expect.objectContaining({
        worktree: {
          base: 'HEAD',
          repositories: ['/srv/Projects/kettu', '/srv/Projects/relay'],
        },
      }),
    )

    // 远端抛出 tooManyRepos 时，应保留原始可选仓库报错，不能被误包成 "Upgrade Kettu" 提示。
    const tooManyMsg =
      'Select which repositories to include in this worktree (12 Git repositories found). Pass `repositories` to `start_session`.'
    const failHost = vi.fn(async () => {
      throw { code: 'invalid_params', message: tooManyMsg }
    })
    const errRes = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/srv/Projects',
        scope: { level: 'edit', web: true },
        worktree: true,
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost: failHost,
    })
    expect(errRes.ok).toBe(false)
    if (!errRes.ok) {
      expect(errRes.message).toContain('repositories')
      expect(errRes.message).not.toContain('Upgrade Yuyu Code')
    }
  })

  it('forwards explicit baseBranch, returns normalized worktree baseBranch, and preserves remote base errors (#7492)', async () => {
    const callHost = vi.fn(async () => ({
      id: 'remote-dev-1',
      branch: 'kettu/dev-fix',
      worktree: {
        path: '/srv/Projects-worktrees/dev-fix',
        branch: 'kettu/dev-fix',
        base: 'origin/dev',
        baseOid: 'a'.repeat(40),
        state: 'ready',
      },
    }))

    const okRes = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/srv/api',
        scope: { level: 'edit', web: true },
        worktree: true,
        baseBranch: 'dev',
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(okRes).toEqual({
      ok: true,
      data: {
        sessionId: 'remote-dev-1',
        branch: 'kettu/dev-fix',
        worktree: true,
        baseBranch: 'dev',
      },
    })
    expect(callHost).toHaveBeenCalledWith(
      expect.any(String),
      'sessions.create',
      expect.objectContaining({
        worktree: { base: 'dev' },
      }),
    )

    // Remote invalid baseBranch errors must stay verbatim rather than being wrapped as Upgrade Kettu.
    const badBaseHost = vi.fn(async () => {
      throw { code: 'invalid_params', message: 'Base branch "nope" not found in repository.' }
    })
    const badBaseRes = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/srv/api',
        scope: { level: 'edit', web: true },
        worktree: true,
        baseBranch: 'nope',
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost: badBaseHost,
    })
    expect(badBaseRes.ok).toBe(false)
    if (!badBaseRes.ok) {
      expect(badBaseRes.message).toContain('nope')
      expect(badBaseRes.message).not.toContain('Upgrade Yuyu Code')
    }
  })
})

describe('checkRemoteBotFolder (#3472)', () => {
  it('blocks dangerous paths locally without issuing any remote RPC', async () => {
    const callHost = vi.fn()
    const host = makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE])
    const res = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: host.id, path: '/etc' },
      host,
      callHost,
    })
    expect(res).toMatchObject({
      ok: true,
      data: { ok: false, code: 'system_directory' },
    })
    expect(callHost).not.toHaveBeenCalled()
  })

  it('uses remote bots.checkFolder directly when supported by the remote host', async () => {
    const callHost = vi.fn(async () => ({
      ok: true,
      path: '/data/reports',
      name: 'reports',
    }))
    const host = makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE])
    const res = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: host.id, path: '/data/reports' },
      host,
      callHost,
    })
    expect(callHost).toHaveBeenCalledWith(host.id, 'bots.checkFolder', {
      hostId: null,
      path: '/data/reports',
    })
    expect(res).toEqual({
      ok: true,
      data: {
        ok: true,
        path: '/data/reports',
        name: 'reports',
      },
    })
  })

  it('falls back to paths.complete on older remote hosts without bots.checkFolder', async () => {
    const host = makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE])
    const callHost = vi.fn(async (_hostId: string, method: string, payload?: unknown) => {
      if (method === 'bots.checkFolder') {
        throw { code: 'unknown_method', message: 'Unknown method bots.checkFolder' }
      }
      if (method === 'paths.complete') {
        const input = (payload as { path: string }).path
        if (input === '~/workspace/docs') {
          return {
            folder: '/home/dev/workspace',
            exact: { kind: 'folder', path: '/home/dev/workspace/docs', name: 'docs' },
            entries: [],
          }
        }
        if (input === '~/workspace/docs/') {
          return {
            folder: '/home/dev/workspace/docs',
            exact: { kind: 'folder', path: '/home/dev/workspace/docs', name: 'docs' },
            entries: [],
          }
        }
        if (input === '/data/readme.txt') {
          return {
            folder: '/data',
            exact: { kind: 'file', path: '/data/readme.txt', name: 'readme.txt' },
            entries: [],
          }
        }
        if (input === '~/secret-alias') {
          return {
            folder: '/home/dev',
            exact: { kind: 'folder', path: '/home/dev/secret-alias', name: 'secret-alias' },
            entries: [],
          }
        }
        if (input === '~/secret-alias/') {
          return {
            folder: '/home/dev/.ssh',
            exact: { kind: 'folder', path: '/home/dev/.ssh', name: '.ssh' },
            entries: [],
          }
        }
        return { folder: null, exact: null, entries: [] }
      }
      throw new Error(`Unexpected method ${method}`)
    })

    // Existing folder with ~ expansion succeeds and returns expanded path.
    const okRes = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: host.id, path: '~/workspace/docs' },
      host,
      callHost,
    })
    expect(okRes).toEqual({
      ok: true,
      data: {
        ok: true,
        path: '/home/dev/workspace/docs',
        name: 'docs',
      },
    })

    // File path returns not_directory.
    const fileRes = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: host.id, path: '/data/readme.txt' },
      host,
      callHost,
    })
    expect(fileRes).toMatchObject({
      ok: true,
      data: { ok: false, code: 'not_directory' },
    })

    // Missing path returns not_found.
    const missingRes = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: host.id, path: '/data/missing' },
      host,
      callHost,
    })
    expect(missingRes).toMatchObject({
      ok: true,
      data: { ok: false, code: 'not_found' },
    })

    // Expanded path landing on a secret directory is blocked as secret_directory.
    const expandedSecret = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: host.id, path: '~/secret-alias' },
      host,
      callHost,
    })
    expect(expandedSecret).toMatchObject({
      ok: true,
      data: { ok: false, code: 'secret_directory' },
    })
  })
})

describe('listRemoteBotTargets workingSessions consistency (#3272)', () => {
  it('asks only for the Bot target details needed and keeps explicit agent probes live', async () => {
    const host = makeHost([ARCHIVED_SESSIONS_LAZY_FEATURE])
    const calls: string[] = []
    const params = {
      hosts: [host],
      openHostIds: new Set([host.id]),
      getAccountContext: async () => {
        throw new Error('unexpected account read')
      },
      targetSnapshot: () => ({ agents: [], workingSessions: 7 }),
      callHost: async (_id: string, method: string) => {
        calls.push(method)
        if (method === 'projects.list') return [{ path: '/repo', name: 'repo' }]
        if (method === 'agents.list') return [{ id: 'codex', name: 'Current', state: 'ready' }]
        return []
      },
    }
    const list = (detail?: 'hosts' | 'projects') =>
      handleBotRemoteCall({ ...params, call: { kind: 'list_targets', detail } })
    expect(await list('hosts')).toMatchObject({
      data: [{ hostId: host.id, online: true, projects: [], agents: [], load: null }],
    })
    expect(calls).toEqual([])
    expect(await list('projects')).toMatchObject({
      data: [{ projects: [{ path: '/repo' }], agents: [], load: null }],
    })
    expect(calls.splice(0)).toEqual(['projects.list'])
    expect(await list()).toMatchObject({
      data: [{ agents: [{ name: 'Current' }], load: { workingSessions: 7 } }],
    })
    expect(calls).toEqual(['projects.list', 'agents.list'])
  })

  /**
   * The timers of this length that were set and not cleared since. The clock's own count takes in
   * those that tests of other files left running in this worker.
   */
  function watchTimers(ms: number): () => number {
    const set = vi.spyOn(globalThis, 'setTimeout')
    const cleared = vi.spyOn(globalThis, 'clearTimeout')
    return () => {
      const timers = set.mock.calls.flatMap(([, delay], i) =>
        delay === ms ? [set.mock.results[i]!.value as unknown] : [],
      )
      expect(timers.length).toBeGreaterThan(0)
      const gone = new Set(cleared.mock.calls.map(([timer]) => timer as unknown))
      return timers.filter((timer) => !gone.has(timer)).length
    }
  }

  it('counts starting, running, and awaiting_permission listed sessions identically to local countHostWorkingSessions', async () => {
    const onlineHost = makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE])
    const offlineHost: HostStatus = {
      ...makeHost(),
      id: 'fedcba9876543210fedcba9876543210',
      name: 'Offline Mac',
      platform: 'darwin',
      connection: { state: 'offline' },
    }
    const sampleSessions = [
      { id: 's1', status: 'starting', origin: 'user' },
      { id: 's2', status: 'running', origin: 'bot_main' },
      { id: 's3', status: 'awaiting_permission', origin: 'bot_work' },
      { id: 's4', status: 'ready', origin: 'user' },
      { id: 's5', status: 'closed', origin: 'user' },
      { id: 's6', status: 'failed', origin: 'bot_work' },
      { id: 's7', status: 'running', origin: 'routine' },
      { id: 's8', status: 'running', origin: 'task' },
      { id: 's9', status: 'running', origin: 'user', prepared: { token: 'p1' } },
    ]

    const callHost = vi.fn(async (_hostId: string, method: string) => {
      if (method === 'projects.list') {
        return [
          { path: '/srv/api', name: 'api', missing: false },
          { path: '/srv/gone', name: 'gone', missing: true },
        ]
      }
      if (method === 'agents.list') {
        return [
          {
            id: 'codex',
            name: 'Codex',
            state: 'ready',
            disabled: false,
            uninstalled: false,
            kettuServer: { runs: true },
            capabilities: { mcpHttp: true },
          },
        ]
      }
      if (method === 'sessions.list') return sampleSessions
      return []
    })

    const targets = await listRemoteBotTargets({
      hosts: [onlineHost, offlineHost],
      openHostIds: new Set([onlineHost.id]),
      callHost,
    })

    expect(targets).toHaveLength(2)
    expect(targets[0]).toMatchObject({
      hostId: onlineHost.id,
      name: 'Linux Build Box',
      online: true,
      self: false,
      projects: [{ path: '/srv/api', name: 'api' }],
      load: { cpuPct: null, memPct: null, workingSessions: 3 },
    })
    expect(targets[0]?.version).toBe(onlineHost.version)
    expect(targets[0]?.load?.workingSessions).toBe(countHostWorkingSessions(sampleSessions))
    expect(targets[1]).toEqual({
      hostId: offlineHost.id,
      name: 'Offline Mac',
      platform: 'darwin',
      version: '0.1.30',
      online: false,
      self: false,
      projects: [],
      agents: [],
      load: null,
    })
  })

  it('bounds discovery per host so one hung remote host degrades only itself without blocking healthy hosts (#5862)', async () => {
    vi.useFakeTimers()
    try {
      const healthyHost: HostStatus = {
        ...makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        id: 'host-healthy-1',
        name: 'Healthy Linux',
        platform: 'linux',
      }
      const hungHost: HostStatus = {
        ...makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        id: 'host-hung-2',
        name: 'Stalled Mac',
        platform: 'darwin',
      }
      const partialHost: HostStatus = {
        ...makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
        id: 'host-partial-3',
        name: 'Slow Sessions Box',
        platform: 'linux',
      }

      const lateRejectors: ((err: Error) => void)[] = []
      const callHost = vi.fn((hostId: string, method: string): Promise<unknown> => {
        if (hostId === hungHost.id) {
          if (method === 'projects.list') {
            return new Promise((_resolve, reject) => {
              lateRejectors.push(reject)
            })
          }
          return new Promise(() => {})
        }
        if (hostId === partialHost.id) {
          if (method === 'projects.list') {
            return Promise.resolve([{ path: '/srv/partial', name: 'partial', missing: false }])
          }
          if (method === 'agents.list') {
            return Promise.resolve([
              {
                id: 'codex',
                name: 'Codex',
                state: 'ready',
                disabled: false,
                uninstalled: false,
                kettuServer: { runs: true },
                capabilities: { mcpHttp: true },
              },
            ])
          }
          return new Promise(() => {})
        }
        if (method === 'projects.list') {
          return Promise.resolve([{ path: '/srv/api', name: 'api', missing: false }])
        }
        if (method === 'agents.list') {
          return Promise.resolve([
            {
              id: 'claude-code',
              name: 'Claude Code',
              state: 'ready',
              disabled: false,
              uninstalled: false,
              kettuServer: { runs: true },
              capabilities: { mcpHttp: true },
            },
          ])
        }
        if (method === 'sessions.list') {
          return Promise.resolve([{ id: 's1', status: 'running', origin: 'user' }])
        }
        return Promise.resolve([])
      })

      expect(REMOTE_HOST_DISCOVERY_TIMEOUT_MS).toBeGreaterThan(0)
      expect(REMOTE_HOST_DISCOVERY_TIMEOUT_MS).toBeLessThan(10_000)

      const left = watchTimers(250)
      const pending = listRemoteBotTargets({
        hosts: [healthyHost, hungHost, partialHost],
        openHostIds: new Set([healthyHost.id, hungHost.id, partialHost.id]),
        callHost,
        perHostTimeoutMs: 250,
      })

      await vi.advanceTimersByTimeAsync(250)
      const targets = await pending

      expect(left()).toBe(0)
      expect(targets).toHaveLength(3)
      expect(targets[0]).toMatchObject({
        hostId: healthyHost.id,
        name: 'Healthy Linux',
        online: true,
        projects: [{ path: '/srv/api', name: 'api' }],
        agents: [{ id: 'claude-code', name: 'Claude Code', ready: true, mcp: true }],
        load: { cpuPct: null, memPct: null, workingSessions: 1 },
      })
      expect(targets[1]).toEqual({
        hostId: hungHost.id,
        name: 'Stalled Mac',
        platform: 'darwin',
        version: '0.1.30',
        online: false,
        self: false,
        projects: [],
        agents: [],
        load: null,
      })
      expect(targets[2]).toMatchObject({
        hostId: partialHost.id,
        name: 'Slow Sessions Box',
        online: true,
        projects: [{ path: '/srv/partial', name: 'partial' }],
        agents: [{ id: 'codex', name: 'Codex', ready: true, mcp: true }],
        load: { cpuPct: null, memPct: null, workingSessions: 0 },
      })

      // Late rejection after timeout must be safely absorbed without unhandled rejection.
      for (const reject of lateRejectors) reject(new Error('late disconnect'))
      await Promise.resolve()
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('clears discovery timers immediately when hosts settle early and degrades all-failed probes to offline (#5862)', async () => {
    vi.useFakeTimers()
    try {
      const okHost: HostStatus = { ...makeHost(), id: 'host-ok', name: 'Fast Box' }
      const failingHost: HostStatus = { ...makeHost(), id: 'host-fail', name: 'Broken Box' }

      const callHost = vi.fn(async (hostId: string, method: string) => {
        if (hostId === failingHost.id) {
          throw new PortRequestError({ code: 'host_offline', message: 'Host disconnected' })
        }
        if (method === 'projects.list') return [{ path: '/srv/fast', name: 'fast', missing: false }]
        return []
      })

      const left = watchTimers(5_000)
      const res = await handleBotRemoteCall({
        call: { kind: 'list_targets' },
        hosts: [okHost, failingHost],
        openHostIds: new Set([okHost.id, failingHost.id]),
        getAccountContext: async () => ({
          hostId: 'home',
          accessToken: null,
          webhookRoute: null,
          webhookUnavailable: null,
        }),
        callHost,
        perHostTimeoutMs: 5_000,
      })

      expect(left()).toBe(0)
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.data).toEqual([
          {
            hostId: 'host-ok',
            version: okHost.version,
            name: 'Fast Box',
            platform: 'linux',
            online: true,
            self: false,
            projects: [{ path: '/srv/fast', name: 'fast' }],
            agents: [],
            load: { cpuPct: null, memPct: null, workingSessions: 0 },
          },
          {
            hostId: 'host-fail',
            name: 'Broken Box',
            platform: 'linux',
            version: '0.1.30',
            online: false,
            self: false,
            projects: [],
            agents: [],
            load: null,
          },
        ])
      }
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})

describe('stopRemoteBotSession (#3712)', () => {
  it('forwards a routine revocation to the computer stopping the work', async () => {
    const callHost = vi.fn(async () => ({ stoppedTurn: true }))
    await stopRemoteBotSession({
      call: {
        kind: 'stop_session',
        hostId: 'devbox',
        sessionId: 'work-1',
        routineAccessRevoked: true,
      },
      callHost,
    })
    expect(callHost).toHaveBeenCalledWith('devbox', 'sessions.toolStop', {
      sessionId: 'work-1',
      cascade: true,
      routineAccessRevoked: true,
    })
  })

  it('stops the work session with every sub-session it started on that computer', async () => {
    const callHost = vi.fn(async () => ({ stoppedTurn: true }))
    const res = await stopRemoteBotSession({
      call: { kind: 'stop_session', hostId: 'devbox', sessionId: 'work-1' },
      callHost,
    })
    expect(res.ok).toBe(true)
    expect(callHost).toHaveBeenCalledTimes(1)
    expect(callHost).toHaveBeenCalledWith('devbox', 'sessions.toolStop', {
      sessionId: 'work-1',
      cascade: true,
    })
  })

  it('cancels the turn on a computer too old to stop a session tree', async () => {
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      if (method === 'sessions.toolStop') {
        throw new PortRequestError({
          code: 'unknown_method',
          message: 'Unknown method sessions.toolStop',
        })
      }
      return null
    })
    await stopRemoteBotSession({
      call: { kind: 'stop_session', hostId: 'devbox', sessionId: 'work-1' },
      callHost,
    })
    expect(callHost).toHaveBeenLastCalledWith('devbox', 'sessions.cancel', { sessionId: 'work-1' })
  })
})

describe('archiveRemoteBotSession', () => {
  it('has the other computer look whether it is used only when nobody asked for it', async () => {
    const callHost = vi.fn(async () => null)
    const call = { kind: 'archive_session', hostId: 'devbox', sessionId: 'work-1' } as const
    await archiveRemoteBotSession({ call, callHost })
    await archiveRemoteBotSession({ call: { ...call, ifUnused: true }, callHost })
    const params = { sessionId: 'work-1', subSessions: true }
    expect(callHost.mock.calls).toEqual([
      ['devbox', 'sessions.toolArchive', params],
      ['devbox', 'sessions.toolArchive', { ...params, ifUnused: true }],
    ])
  })
})

describe('deleteRemoteBotSession', () => {
  it('deletes the remote Bot work session via sessions.deleteBotWork', async () => {
    const callHost = vi.fn(async () => null)
    const res = await deleteRemoteBotSession({
      call: { kind: 'delete_session', hostId: 'devbox', sessionId: 'work-1' },
      callHost,
    })
    expect(res.ok).toBe(true)
    expect(callHost).toHaveBeenCalledTimes(1)
    expect(callHost).toHaveBeenCalledWith('devbox', 'sessions.deleteBotWork', {
      sessionId: 'work-1',
    })
  })

  it('falls back to archiving on an older computer that lacks sessions.deleteBotWork', async () => {
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      if (method === 'sessions.deleteBotWork') {
        throw new PortRequestError({
          code: 'unknown_method',
          message: 'Unknown method sessions.deleteBotWork',
        })
      }
      return null
    })
    const res = await deleteRemoteBotSession({
      call: { kind: 'delete_session', hostId: 'devbox', sessionId: 'work-1' },
      callHost,
    })
    expect(res.ok).toBe(true)
    expect(callHost).toHaveBeenLastCalledWith('devbox', 'sessions.toolArchive', {
      sessionId: 'work-1',
      subSessions: true,
    })
  })
})

describe('remote host displayName formatting in Bot dispatch and folder checks', () => {
  it('uses hostDisplayName in dispatchRemoteBotSession error messages when a custom alias is set', async () => {
    const aliasedHost: HostStatus = {
      ...makeHost([LOAD_FEATURE]),
      name: 'DESKTOP-RAW',
      displayName: 'Build Box',
    }
    const callHost = vi.fn()
    const unsupported = await dispatchRemoteBotSession({
      call: makeCall(),
      host: aliasedHost,
      callHost,
    })
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) {
      expect(unsupported.message).toContain('"Build Box"')
      expect(unsupported.message).not.toContain('DESKTOP-RAW')
    }

    const rejectedHost: HostStatus = {
      ...makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      name: 'DESKTOP-RAW',
      displayName: 'Build Box',
    }
    const rejected = await dispatchRemoteBotSession({
      call: makeCall(),
      host: rejectedHost,
      callHost: vi.fn(async () => {
        throw new PortRequestError({ code: 'invalid_params', message: 'scope unsupported' })
      }),
    })
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) {
      expect(rejected.message).toContain('"Build Box"')
      expect(rejected.message).not.toContain('DESKTOP-RAW')
    }
  })

  it('uses hostDisplayName in checkRemoteBotFolder fallback not_found messages', async () => {
    const aliasedHost: HostStatus = {
      ...makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      name: 'DESKTOP-RAW',
      displayName: 'Build Box',
    }
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      if (method === 'bots.checkFolder') {
        throw new PortRequestError({
          code: 'unknown_method',
          message: 'Unknown method bots.checkFolder',
        })
      }
      return { folder: null, exact: null, entries: [] }
    })
    const res = await checkRemoteBotFolder({
      call: { kind: 'check_folder', hostId: aliasedHost.id, path: '/data/missing' },
      host: aliasedHost,
      callHost,
    })
    expect(res).toMatchObject({
      ok: true,
      data: {
        ok: false,
        code: 'not_found',
      },
    })
    if (res.ok) {
      const data = res.data as { ok: false; reason: string }
      expect(data.reason).toContain('"Build Box"')
      expect(data.reason).not.toContain('DESKTOP-RAW')
    }
  })
})

describe('handleBotRemoteCall exhaustive dispatcher', () => {
  const HOST_ID = '0123456789abcdef0123456789abcdef'
  const OFFLINE_HOST_ID = 'fedcba9876543210fedcba9876543210'

  const sampleMoveBundle: BotMoveBundle = {
    toHostId: HOST_ID,
    bot: {
      id: 'bot-move-1',
      name: 'Mover',
      handle: 'mover',
      description: '',
      avatar: { kind: 'preset', preset: 'fox', palette: 'indigo' },
      agentId: 'codex',
      model: null,
      effort: null,
      grants: [],
      limits: {
        maxConcurrent: null,
        maxDaily: null,
        timeLimitMinutes: null,
        maxUnattendedRounds: null,
      },
      paused: false,
      mainSessionId: null,
      chats: [],
      unread: false,
      createdAt: 1,
      updatedAt: 2,
    },
    roleMarkdown: '# Role',
    avatar: null,
    memory: [],
    workspace: [],
    requests: [],
  }

  it('asks the computer behind the sending device whether its work may run again', async () => {
    const DEVICE_ID = 'd'.repeat(32)
    const asked: string[] = []
    const retry = (hostOfDevice: (id: string) => string | null, hostId = DEVICE_ID) =>
      handleBotRemoteCall({
        call: { kind: 'work_retry', hostId, sessionId: 'work-1', action: 'check' },
        hosts: [makeHost()],
        openHostIds: new Set([HOST_ID]),
        getAccountContext: async () => ({ hostId: 'host-self', accessToken: null }),
        callHost: async (id) => {
          asked.push(id)
          return true
        },
        hostOfDevice,
      })

    expect(await retry((id) => (id === DEVICE_ID ? HOST_ID : null))).toEqual({
      ok: true,
      data: true,
    })
    expect(asked).toEqual([HOST_ID])
    // Without a confirmed pairing nobody is asked.
    expect(await retry(() => null)).toMatchObject({ ok: false, code: 'offline' })
    expect(asked).toEqual([HOST_ID])
  })

  it('forwards the exact remote retry attempt and execution level for confirmation', async () => {
    const params = {
      sessionId: 'work-1',
      action: 'confirm',
      level: 'commands',
      attempt: 'selected',
    } as const
    const callHost = vi.fn(async () => true)
    await handleBotRemoteCall({
      call: { kind: 'work_retry', hostId: HOST_ID, ...params },
      hosts: [makeHost()],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'host-self', accessToken: null }),
      callHost,
    })
    expect(callHost).toHaveBeenCalledWith(HOST_ID, 'bots.workRetry', params)
  })

  it.each([true, false])(
    'returns the grant decision for the pending work check (%s)',
    async (holds) => {
      const summary = {
        id: 'work-1',
        origin: 'bot_work',
        botReceived: 'owner',
        botGrantCheck: 'check-1',
      } as SessionSummary
      const event = botRemoteSessionUpdateEvent(HOST_ID, summary)
      expect(event).toMatchObject({ received: 'owner', grantCheck: 'check-1' })
      const callHost = vi.fn(async () => undefined)
      const payload = { sessionId: event.sessionId, id: event.grantCheck!, holds }
      const result = await handleBotRemoteCall({
        call: { kind: 'confirm_full_access', hostId: HOST_ID, ...payload },
        hosts: [makeHost([])],
        openHostIds: new Set([HOST_ID]),
        getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
        callHost,
      })
      expect(result.ok).toBe(true)
      expect(callHost).toHaveBeenCalledWith(HOST_ID, 'sessions.botWorkFullAccess', payload)
    },
  )

  it('does not treat missing remote work history as an empty list', async () => {
    const callHost = vi.fn(async () => ({ bots: [] }))
    const answer = await handleBotRemoteCall({
      call: { kind: 'count_bot_requests', hostId: HOST_ID },
      hosts: [makeHost([])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(callHost).toHaveBeenCalledWith(HOST_ID, 'bots.list', undefined)
    expect(answer.ok).toBe(false)
  })

  it('asks the receiving computer to cancel the exact move before keeping a Bot here', async () => {
    const botId = 'bot-aabbcc112233'
    const moveId = '12345678-1234-1234-1234-123456789abc'
    const callHost = vi.fn(async () => ({ cancelled: moveId }))
    const cancel = (version: string) =>
      handleBotRemoteCall({
        call: { kind: 'has_bot', hostId: HOST_ID, botId, moveId },
        hosts: [{ ...makeHost(), version }],
        openHostIds: new Set([HOST_ID]),
        getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
        callHost,
      })
    await expect(cancel('0.2.17')).resolves.toMatchObject({ ok: false, code: 'outdated' })
    expect(callHost).not.toHaveBeenCalled()
    await expect(cancel(BOT_MOVE_VERIFIED_SINCE)).resolves.toEqual({
      ok: true,
      data: { cancelled: moveId },
    })
    expect(callHost).toHaveBeenCalledExactlyOnceWith(HOST_ID, 'bots.moveIn', {
      botId,
      cancelMove: moveId,
    })
  })

  it('forwards an explicit withdrawal after receipt with the original move id', async () => {
    const botId = 'bot-aabbcc112233'
    const moveId = '12345678-1234-1234-1234-123456789abc'
    const withdraw = { retire: true as const }
    const callHost = vi.fn(async () => ({ cancelled: moveId }))
    await handleBotRemoteCall({
      call: { kind: 'has_bot', hostId: HOST_ID, botId, moveId, withdraw },
      hosts: [{ ...makeHost(), version: BOT_MOVE_VERIFIED_SINCE }],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(callHost).toHaveBeenCalledWith(HOST_ID, 'bots.moveIn', {
      botId,
      cancelMove: moveId,
      withdraw,
    })
  })

  it('ends a move withdrawal only when the full pairing list confirms removal', async () => {
    const moveId = '12345678-1234-1234-1234-123456789abc'
    const callHost = vi.fn(async () => undefined)
    const check = (known: HostStatus[] | null, withdraw = true) =>
      handleBotRemoteCall({
        call: {
          kind: 'has_bot',
          hostId: HOST_ID,
          botId: 'bot-aabbcc112233',
          ...(withdraw ? { moveId } : {}),
        },
        hosts: [],
        knownHosts: known,
        openHostIds: new Set<string>(),
        getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
        callHost,
      })
    // The visible list can be empty during startup or while signed into another account.
    const offline = { ok: false, code: 'offline' }
    await expect(check(null)).resolves.toMatchObject(offline)
    await expect(check([makeHost()])).resolves.toMatchObject(offline)
    await expect(check([], false)).resolves.toMatchObject(offline)
    const unpaired = { ok: true, data: { unpaired: true } }
    await expect(check([])).resolves.toEqual(unpaired)
    await expect(check([{ ...makeHost(), removed: true }])).resolves.toEqual(unpaired)
    expect(callHost).not.toHaveBeenCalled()
  })

  it('distinguishes Bot discovery from handoff support on older hosts', async () => {
    const hosts = ['0.2.14', '0.2.17', '0.2.18', SINCE_KETTU_0_2_0, '0.0.0'].map((version) => ({
      ...makeHost(),
      id: version,
      version,
    }))
    const bots = [{ id: 'helper' }]
    const listed = await listRemoteHostBots({
      hosts,
      openHostIds: new Set(hosts.map((host) => host.id)),
      callHost: async () => ({ bots }),
    })
    for (const host of listed) expect(host).toMatchObject({ online: true, bots })
    expect(listed.map((item) => item.handoffUnavailable)).toEqual([
      expect.stringContaining('Upgrade'),
      expect.stringContaining('Upgrade'),
      expect.stringContaining('Upgrade'),
      undefined,
      undefined,
    ])
  })

  it('routes all remote Bot calls and their results', async () => {
    const onlineHost = {
      ...makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE, 'bot-work-spend']),
      version: BOT_MOVE_VERIFIED_SINCE ?? '99.0.0',
    }
    const accountContext: BotAccountContextData = {
      hostId: 'home-host',
      accessToken: 'tok-123',
    }
    const rpcCalls: { hostId: string; method: string; payload: unknown }[] = []

    const callHost = vi.fn(async (hostId: string, method: string, payload: unknown) => {
      rpcCalls.push({ hostId, method, payload })
      switch (method) {
        case 'projects.list':
          return [{ path: '/srv/api', name: 'api', missing: false }]
        case 'agents.list':
          return [
            {
              id: 'codex',
              name: 'Codex',
              state: 'ready',
              disabled: false,
              uninstalled: false,
              kettuServer: { runs: true },
              capabilities: { mcpHttp: true },
            },
          ]
        case 'sessions.list':
          return [
            {
              id: 'work-1',
              status: 'awaiting_permission',
              permissionCount: 1,
              origin: 'bot_work',
              archivedAt: null,
              workPending: true,
              lastTurn: { endedAt: 1234, reason: 'end_turn', error: null },
            },
          ]
        case 'sessions.create':
          return { id: 'remote-work-1', branch: 'bot/fix' }
        case 'bots.list':
          return { bots: [{ id: 'bot-1' }], requests: [{ botId: 'a' }, { botId: 'b' }] }
        case 'bots.checkFolder':
          return { ok: true, path: '/srv/api', name: 'api' }
        case 'sessions.checkSend':
          return { sent: true }
        case 'sessions.toolSend':
        case 'sessions.toolArchive':
        case 'sessions.deleteBotWork':
        case 'bots.detachSession':
        case 'sessions.toolStop':
        case 'bots.moveIn':
          return null
        case 'sessions.snapshot':
          return {
            entries: [
              { kind: 'agent', markdown: 'First reply' },
              { kind: 'agent', markdown: '   ' },
              { kind: 'agent', markdown: 'Latest reply' },
            ],
          }
        case 'usage.sessions':
          return { costs: { USD: 2 }, tokens: 42, unpricedTokens: 0 }
        case 'sessions.requests':
          return { entries: [{ kind: 'tool', id: 'entry-1', permission: { requestId: 'perm-1' } }] }
        case 'sessions.toolRespondPermission':
          return { permissionResult: { optionId: 'allow', kind: 'allow_once' } }
        case 'sessions.copyBotWork':
          return { session: { id: 'copy-1', title: 'Copied' } }
        case 'bots.workRetry':
          return true
        case 'sessions.botWorkFullAccess':
          return null
        case 'bots.agentHandoff':
          return {
            handoffId: 'ho-remote-1',
            botId: 'bot-1',
            botName: 'Helper',
            botHandle: 'helper',
            botSessionId: 'remote-ho-sess-1',
          }
        case 'bots.agentHandoffResult':
          return { found: true, status: 'running', botSessionId: 'remote-ho-sess-1' }
        case 'bots.agentHandoffFollowUp':
          return { delivered: 'sent' }
        case 'sessions.botWorkDelivery':
          return { delivery: null }
        case 'artifacts.versions':
          return [{ version: 1, createdAt: 1000, author: 'work', note: null, size: 12 }]
        default:
          throw new Error(`Unexpected RPC method: ${method}`)
      }
    })

    const run = (call: BotRemoteCall) =>
      handleBotRemoteCall({
        call,
        hosts: [onlineHost],
        openHostIds: new Set([HOST_ID]),
        getAccountContext: async () => accountContext,
        callHost,
      })

    const allCalls: Record<BotRemoteCall['kind'], BotRemoteCall> = {
      confirm_full_access: {
        kind: 'confirm_full_access',
        hostId: HOST_ID,
        sessionId: 'work-1',
        id: 'check-1',
        holds: true,
      },
      work_retry: { kind: 'work_retry', hostId: HOST_ID, sessionId: 'work-1', action: 'check' },
      account_context: { kind: 'account_context' },
      list_targets: { kind: 'list_targets' },
      dispatch_session: makeCall({ hostId: HOST_ID }),
      check_folder: { kind: 'check_folder', hostId: HOST_ID, path: '/srv/api' },
      check_send: {
        kind: 'check_send',
        hostId: HOST_ID,
        sessionId: 'work-1',
        requestId: 'send-1',
      },
      send_session: {
        kind: 'send_session',
        hostId: HOST_ID,
        sessionId: 'work-1',
        text: 'Please continue',
        from: { sessionId: 'main-1', title: 'Bot' },
      },
      archive_session: { kind: 'archive_session', hostId: HOST_ID, sessionId: 'work-1' },
      delete_session: { kind: 'delete_session', hostId: HOST_ID, sessionId: 'work-1' },
      detach_session: { kind: 'detach_session', hostId: HOST_ID, sessionId: 'work-1' },
      stop_session: { kind: 'stop_session', hostId: HOST_ID, sessionId: 'work-1' },
      read_session_reply: { kind: 'read_session_reply', hostId: HOST_ID, sessionId: 'work-1' },
      read_session_artifacts: {
        kind: 'read_session_artifacts',
        hostId: HOST_ID,
        sessionId: 'work-1',
      },
      read_artifact: {
        kind: 'read_artifact',
        hostId: HOST_ID,
        op: 'versions',
        id: 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3',
      },
      session_spend: {
        kind: 'session_spend',
        hostId: HOST_ID,
        sessionIds: ['work-1'],
        from: 1,
        to: 2,
      },
      read_work_requests: { kind: 'read_work_requests', hostId: HOST_ID, sessionId: 'work-1' },
      respond_permission: {
        kind: 'respond_permission',
        hostId: HOST_ID,
        sessionId: 'work-1',
        requestId: 'perm-1',
        answer: { optionId: 'allow', note: 'ok' },
        from: { sessionId: 'main-1', title: 'Bot', outside: true, ceiling: 'write' },
      },
      copy_work_session: { kind: 'copy_work_session', hostId: HOST_ID, sessionId: 'work-1' },
      session_state: { kind: 'session_state', hostId: HOST_ID, sessionId: 'work-1' },
      find_request_session: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-1',
      },
      has_bot: { kind: 'has_bot', hostId: HOST_ID, botId: 'bot-1' },
      count_bot_requests: { kind: 'count_bot_requests', hostId: HOST_ID },
      move_bot: { kind: 'move_bot', hostId: HOST_ID, bundle: sampleMoveBundle },
      work_delivery: { kind: 'work_delivery', hostId: HOST_ID, sessionId: 'work-1', op: 'read' },
      list_remote_bots: { kind: 'list_remote_bots' },
      agent_handoff: {
        kind: 'agent_handoff',
        hostId: HOST_ID,
        payload: {
          botId: 'bot-1',
          sourceSessionId: 'sess-a',
          sourceHostId: 'host-a',
          text: 'Take over this task',
          callerLevel: 'commands',
          origin: 'owner',
          chain: [],
          fromBotId: null,
        },
      },
      read_remote_handoff: {
        kind: 'read_remote_handoff',
        hostId: HOST_ID,
        handoffId: 'ho-remote-1',
      },
      agent_handoff_follow_up: {
        kind: 'agent_handoff_follow_up',
        hostId: HOST_ID,
        payload: {
          handoffId: 'ho-remote-1',
          sourceSessionId: 'sess-a',
          text: 'One more detail',
          now: false,
        },
      },
    }

    const kinds = Object.keys(allCalls) as BotRemoteCall['kind'][]
    expect([...kinds].sort()).toEqual(REMOTE_BOT_CALLS)
    for (const kind of kinds) expect(allCalls[kind].kind).toBe(kind)

    const results = {} as Record<BotRemoteCall['kind'], Awaited<ReturnType<typeof run>>>
    for (const kind of kinds) {
      if (kind === 'list_remote_bots') callHost.mockResolvedValueOnce({ bots: [], requests: [] })
      results[kind] = await run(allCalls[kind])
      if (kind === 'move_bot' && BOT_MOVE_VERIFIED_SINCE === null) {
        expect(results[kind]).toMatchObject({ ok: false, code: 'outdated', unsent: true })
        continue
      }
      expect(results[kind].ok, `kind=${kind} should succeed`).toBe(true)
    }

    expect(results.has_bot).toEqual({ ok: true, data: true })
    expect(results.count_bot_requests).toEqual({ ok: true, data: 2 })
    expect(results.check_send).toEqual({ ok: true, data: { delivered: 'queued', arrived: true } })
    expect(rpcCalls.filter((c) => c.method === 'sessions.checkSend')).toEqual([
      {
        hostId: HOST_ID,
        method: 'sessions.checkSend',
        payload: { scope: 'work-1', requestId: 'send-1' },
      },
    ])
    expect(results.account_context).toEqual({ ok: true, data: accountContext })
    expect(results.dispatch_session).toEqual({
      ok: true,
      data: { sessionId: 'remote-work-1', branch: 'bot/fix' },
    })
    expect(results.read_session_reply).toEqual({ ok: true, data: 'Latest reply' })
    expect(results.session_spend).toMatchObject({ ok: true, data: { tokens: 42 } })
    expect(rpcCalls).toContainEqual({
      hostId: HOST_ID,
      method: 'usage.sessions',
      payload: { sessionIds: ['work-1'], from: 1, to: 2 },
    })
    expect(results.read_work_requests).toEqual({
      ok: true,
      data: [{ kind: 'tool', id: 'entry-1', permission: { requestId: 'perm-1' } }],
    })
    expect(results.respond_permission).toEqual({
      ok: true,
      data: { permissionResult: { optionId: 'allow', kind: 'allow_once' } },
    })
    expect(results.copy_work_session).toEqual({ ok: true, data: { id: 'copy-1', title: 'Copied' } })
    expect(results.confirm_full_access).toEqual({ ok: true, data: null })
    expect(rpcCalls.filter((call) => call.method === 'sessions.botWorkFullAccess')).toEqual([
      {
        hostId: HOST_ID,
        method: 'sessions.botWorkFullAccess',
        payload: { sessionId: 'work-1', id: 'check-1', holds: true },
      },
    ])
    expect(results.work_delivery).toEqual({ ok: true, data: { delivery: null } })
    expect(results.list_remote_bots).toEqual({
      ok: true,
      data: [
        {
          hostId: HOST_ID,
          hostName: onlineHost.name,
          platform: onlineHost.platform,
          online: true,
          bots: [],
        },
      ],
    })
    expect(results.agent_handoff).toEqual({
      ok: true,
      data: {
        handoffId: 'ho-remote-1',
        botId: 'bot-1',
        botName: 'Helper',
        botHandle: 'helper',
        botSessionId: 'remote-ho-sess-1',
      },
    })
    expect(results.read_remote_handoff).toEqual({
      ok: true,
      data: { found: true, status: 'running', botSessionId: 'remote-ho-sess-1' },
    })
    expect(results.agent_handoff_follow_up).toEqual({ ok: true, data: { delivered: 'sent' } })
    await run({
      kind: 'read_remote_handoff',
      hostId: HOST_ID,
      handoffId: 'ho-original',
      requestBotId: 'bot-1',
    })
    expect(callHost).toHaveBeenLastCalledWith(HOST_ID, 'bots.agentHandoffResult', {
      handoffId: 'ho-original',
      requestBotId: 'bot-1',
    })

    // Outdated remote host rejecting bots.agentHandoff with unknown_method fails closed as outdated.
    const outdated = await handleBotRemoteCall({
      call: allCalls.agent_handoff,
      hosts: [onlineHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => accountContext,
      callHost: async () => {
        throw { code: 'unknown_method', message: 'Unknown method: bots.agentHandoff' }
      },
    })
    expect(outdated).toMatchObject({ ok: false, code: 'outdated' })
    if (!outdated.ok) {
      expect(outdated.message).toContain(`older version of ${PRODUCT_NAME}`)
    }

    // Explicit <kettu-bot-work-rules> context is forwarded even on non-worktree remote dispatches (#11661).
    let forwardedNonWtPayload: Record<string, unknown> | undefined
    const nonWtRes = await handleBotRemoteCall({
      call: makeCall({
        hostId: HOST_ID,
        scope: { level: 'read', web: true },
        worktree: false,
        context:
          '<kettu-bot-work-rules>\n## Work rules (from ROLE.md)\n- Keep files small.\n</kettu-bot-work-rules>',
      }),
      hosts: [onlineHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => accountContext,
      callHost: async (_hostId, method, payload) => {
        if (method === 'sessions.create') forwardedNonWtPayload = payload as Record<string, unknown>
        return { id: 'remote-ro-1', branch: null }
      },
    })
    expect(nonWtRes.ok).toBe(true)
    expect(forwardedNonWtPayload?.botContext).toContain('<kettu-bot-work-rules>')
    expect(results.session_state).toEqual({
      ok: true,
      data: {
        status: 'awaiting_permission',
        permissionCount: 1,
        model: null,
        error: null,
        lastTurnEndedAt: 1234,
        lastTurnReason: 'end_turn',
        workPending: true,
      },
    })

    // 校验 send_session 精确透传 from，work_delivery 去掉 kind/hostId 仅透传业务字段
    const sends = rpcCalls.filter((c) => c.method === 'sessions.toolSend')
    expect(sends).toHaveLength(1)
    expect(sends[0]?.payload).toEqual({
      sessionId: 'work-1',
      text: 'Please continue',
      from: { sessionId: 'main-1', title: 'Bot' },
      now: false,
    })
    expect(
      rpcCalls.find((c) => c.method === 'sessions.toolRespondPermission')?.payload,
    ).toMatchObject({
      sessionId: 'work-1',
      from: { sessionId: 'main-1', title: 'Bot', outside: true, ceiling: 'write' },
    })
    expect(rpcCalls.find((c) => c.method === 'sessions.botWorkDelivery')?.payload).toEqual({
      sessionId: 'work-1',
      op: 'read',
    })
    expect(rpcCalls.find((c) => c.method === 'bots.moveIn')?.payload).toEqual(
      BOT_MOVE_VERIFIED_SINCE === null ? undefined : sampleMoveBundle,
    )

    // move_bot must return bots.moveIn's verification payload rather than discarding it.
    const moveRes = await handleBotRemoteCall({
      call: { kind: 'move_bot', hostId: HOST_ID, bundle: sampleMoveBundle },
      hosts: [onlineHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'local-host', accessToken: null }),
      callHost: async () => ({
        id: 'bot-move-1',
        moveVerification: {
          workspace: [],
          memory: [],
          avatars: [],
          preservesExecutable: true,
        },
      }),
    })
    if (BOT_MOVE_VERIFIED_SINCE === null) {
      expect(moveRes).toMatchObject({ ok: false, code: 'outdated', unsent: true })
    } else {
      expect(moveRes).toEqual({
        ok: true,
        data: {
          id: 'bot-move-1',
          moveVerification: {
            workspace: [],
            memory: [],
            avatars: [],
            preservesExecutable: true,
          },
        },
      })
    }

    // Older target hosts must be rejected before sending bots.moveIn.
    const oldCallHost = vi.fn(async () => ({ id: 'should-not-run' }))
    const oldMoveRes = await handleBotRemoteCall({
      call: { kind: 'move_bot', hostId: HOST_ID, bundle: sampleMoveBundle },
      hosts: [{ ...makeHost([SESSION_SCOPE_FEATURE]), version: SINCE_KETTU_0_1_107 }],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'local-host', accessToken: null }),
      callHost: oldCallHost,
    })
    expect(oldCallHost).not.toHaveBeenCalled()
    expect(oldMoveRes).toMatchObject({ ok: false, code: 'outdated', unsent: true })
    if (!oldMoveRes.ok) {
      expect(oldMoveRes.message).toContain('Linux Build Box')
      expect(oldMoveRes.message).not.toContain('null')
    }
  })

  it('never treats a malformed remote approval list as an empty one', async () => {
    const result = await handleBotRemoteCall({
      call: { kind: 'read_work_requests', hostId: HOST_ID, sessionId: 'work-1' },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost: async () => ({}),
    })
    expect(result).toMatchObject({ ok: false, code: 'failed' })
  })

  it('passes on what a work session has received, and nothing it does not know (#1087)', async () => {
    const entries = [{ kind: 'tool', id: 'entry-1', permission: { requestId: 'perm-1' } }]
    const told = async (received: unknown, fullAccess?: unknown) => {
      const summary = {
        id: 'work-1',
        status: 'awaiting_permission',
        permissionCount: 1,
        title: 'Fix',
        branch: null,
        archivedAt: null,
        ...(received !== undefined ? { botReceived: received } : {}),
      } as unknown as SessionSummary
      const read = async (kind: 'session_state' | 'read_work_requests') => {
        const answer = await handleBotRemoteCall({
          call: { kind, hostId: HOST_ID, sessionId: 'work-1' },
          hosts: [makeHost([SESSION_SCOPE_FEATURE])],
          openHostIds: new Set([HOST_ID]),
          getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
          callHost: async (_id, method) =>
            method === 'sessions.requests' ? { entries, received, fullAccess } : [summary],
        })
        if (!answer.ok) throw new Error(answer.message)
        return answer.data
      }
      return {
        event: botRemoteSessionUpdateEvent(HOST_ID, summary),
        state: await read('session_state'),
        requests: await read('read_work_requests'),
      }
    }

    for (const received of TURN_ORIGINS) {
      expect(await told(received, ['perm-1'])).toMatchObject({
        event: { received },
        state: { received },
        requests: { entries, received, fullAccess: ['perm-1'] },
      })
      expect((await told(received)).requests).toEqual({ entries, received })
    }
    // An older computer says nothing about it, and a newer one may say what is not known here.
    for (const received of [undefined, 'someone', true, null]) {
      const { event, state, requests } = await told(received)
      expect(event).not.toHaveProperty('received')
      expect(state).not.toHaveProperty('received')
      expect(requests).toEqual(entries)
      expect((await told(received, ['perm-1'])).requests).toEqual({
        entries,
        fullAccess: ['perm-1'],
      })
    }
  })

  it('在旧版远端主机缺失新 RPC 时，archive_session / respond_permission 自动回退兼容方法', async () => {
    const unknown = (method: string) =>
      new PortRequestError({ code: 'unknown_method', message: `Unknown method ${method}` })
    const methods: string[] = []
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      methods.push(method)
      if (method === 'sessions.toolArchive' || method === 'sessions.toolRespondPermission') {
        throw unknown(method)
      }
      return null
    })

    const base = {
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    }

    expect(
      await handleBotRemoteCall({
        ...base,
        call: { kind: 'archive_session', hostId: HOST_ID, sessionId: 's1' },
      }),
    ).toEqual({ ok: true, data: null })

    expect(
      await handleBotRemoteCall({
        ...base,
        call: {
          kind: 'respond_permission',
          hostId: HOST_ID,
          sessionId: 's1',
          requestId: 'req-1',
          answer: { optionId: 'allow' },
        },
      }),
    ).toEqual({ ok: true, data: null })

    expect(methods).toEqual([
      'sessions.toolArchive',
      'sessions.archive',
      'sessions.toolRespondPermission',
      'permissions.respond',
    ])
  })

  it.each([
    ['invalid_params', 'Invalid text: "unknown method"'],
    ['forbidden', 'Unknown method sessions.toolSend'],
    ['not_found', 'Session "unknown method" not found'],
  ] as const)('preserves %s from the Bot send method', async (code, message) => {
    const data = { reason: 'rejected' }
    const callHost = vi.fn().mockRejectedValue(new PortRequestError({ code, message, data }))
    const answer = await handleBotRemoteCall({
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
      call: { kind: 'send_session', hostId: HOST_ID, sessionId: 's1', text: 'hi' },
    })
    expect(callHost.mock.calls.map(([, method]) => method)).toEqual(['sessions.toolSend'])
    expect(answer).toMatchObject({
      ok: false,
      code: code === 'invalid_params' ? 'failed' : code,
      message,
      data,
    })
  })

  it('only falls back on an untyped error naming the actual folder method', async () => {
    const call = { kind: 'check_folder', hostId: HOST_ID, path: '/srv/api' } as const
    const host = makeHost()
    for (const method of ['other.method', 'bots.checkFolder']) {
      const message = `Unknown method "${method}"`
      const callHost = vi
        .fn()
        .mockRejectedValueOnce(new Error(message))
        .mockResolvedValueOnce({ exact: { kind: 'folder' } })
      const answer = await checkRemoteBotFolder({ call, host, callHost })
      if (method === 'bots.checkFolder') {
        expect(callHost).toHaveBeenCalledTimes(2)
        expect(answer).toMatchObject({ ok: true, data: { ok: true } })
      } else {
        expect(callHost).toHaveBeenCalledTimes(1)
        expect(answer).toEqual({ ok: false, code: 'failed', message })
      }
    }
  })

  it.each([
    ['from a Bot', { from: { sessionId: 'main-1', title: 'Bot' } }],
    ['from the owner', {}],
  ])('sends nothing %s to a computer without the method, and names it', async (_who, from) => {
    const host = makeHost([SESSION_SCOPE_FEATURE])
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      if (method !== 'sessions.toolSend') return null
      throw new PortRequestError({ code: 'unknown_method', message: `Unknown method ${method}` })
    })
    const answer = await handleBotRemoteCall({
      hosts: [host],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
      call: { kind: 'send_session', hostId: HOST_ID, sessionId: 's1', text: 'hi', ...from },
    })
    expect(answer).toEqual({
      ok: false,
      code: 'outdated',
      message: expect.stringContaining(
        `Nothing was sent: ${PRODUCT_NAME} on ${hostDisplayName(host)} is too old`,
      ),
    })
    expect(answer.ok ? '' : answer.message).toContain(
      `Update ${PRODUCT_NAME} on ${hostDisplayName(host)} to 0.1.43`,
    )
    expect(callHost.mock.calls.map(([, method]) => method)).toEqual(['sessions.toolSend'])
  })

  it('marks a Bot move as unsent when its destination is offline before dispatch', async () => {
    const callHost = vi.fn()
    const answer = await handleBotRemoteCall({
      call: { kind: 'move_bot', hostId: OFFLINE_HOST_ID, bundle: sampleMoveBundle },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(answer).toMatchObject({ ok: false, code: 'offline', unsent: true })
    expect(callHost).not.toHaveBeenCalled()
  })

  it('目标主机离线时返回 offline，并准确映射纯对象 PortError 避免出现 [object Object] 或误报离线', async () => {
    const callHost = vi.fn()
    const offline = await handleBotRemoteCall({
      call: { kind: 'session_state', hostId: OFFLINE_HOST_ID, sessionId: 's1' },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(offline).toEqual({
      ok: false,
      code: 'offline',
      message: `Host ${OFFLINE_HOST_ID} is offline.`,
    })
    expect(callHost).not.toHaveBeenCalled()

    // 纯对象 PortError：host_offline / host_restarted -> offline；not_found -> not_found；internal -> failed
    expect(botRemoteErrorAnswer({ code: 'host_offline', message: 'Host is offline.' })).toEqual({
      ok: false,
      code: 'offline',
      message: 'Host is offline.',
    })
    expect(botRemoteErrorAnswer(new Error('Connection closed'))).toMatchObject({ code: 'offline' })
    expect(
      botRemoteErrorAnswer({
        code: 'host_restarted',
        message: 'The connection to the host ended.',
      }),
    ).toEqual({ ok: false, code: 'offline', message: 'The connection to the host ended.' })
    expect(botRemoteErrorAnswer({ code: 'not_found', message: 'Session not found.' })).toEqual({
      ok: false,
      code: 'not_found',
      message: 'Session not found.',
    })
    // What the error carries comes along: it tells a session that did not read from one that is gone.
    const data = { reason: 'record_damaged' }
    for (const [code, answered] of [
      ['not_found', 'not_found'],
      ['timeout', 'timeout'],
      ['forbidden', 'forbidden'],
      ['internal', 'failed'],
    ] as const) {
      const answer = botRemoteErrorAnswer({ code, message: 'It did not read.', data })
      expect(answer).toEqual({ ok: false, code: answered, message: 'It did not read.', data })
    }
    expect(botRemoteErrorAnswer({ code: 'conflict', message: 'Worktree changed.' })).toEqual({
      ok: false,
      code: 'conflict',
      message: 'Worktree changed.',
    })
    expect(
      botRemoteErrorAnswer({ code: 'forbidden', message: 'Session was widened by owner.' }),
    ).toEqual({
      ok: false,
      code: 'forbidden',
      message: 'Session was widened by owner.',
    })
    expect(botRemoteErrorAnswer({ code: 'internal', message: 'Database locked' })).toEqual({
      ok: false,
      code: 'failed',
      message: 'Database locked',
    })
  })

  it('botRemoteSessionUpdateEvent 完整保留 deliveryAt、interrupted 与当前智能体、模型和强度', () => {
    const summary = {
      id: 'work-9',
      status: 'awaiting_permission',
      agentId: 'codex',
      model: 'gpt-a',
      effort: 'low',
      permissionCount: 2,
      title: 'Fix build',
      branch: 'bot/fix-build',
      archivedAt: null,
      workPending: true,
      lastTurn: { endedAt: 5000, reason: 'end_turn', error: null, botTurnId: 'end-2' },
      interrupted: { reason: 'restart', at: 4500 },
      botDeliveryAt: 6000,
    } as unknown as SessionSummary

    expect(botRemoteSessionUpdateEvent(HOST_ID, summary)).toEqual({
      kind: 'session_update',
      hostId: HOST_ID,
      sessionId: 'work-9',
      status: 'awaiting_permission',
      agentId: 'codex',
      model: 'gpt-a',
      effort: 'low',
      permissionCount: 2,
      error: null,
      title: 'Fix build',
      branch: 'bot/fix-build',
      archivedAt: null,
      workPending: true,
      lastTurnEndedAt: 5000,
      lastTurnId: 'end-2',
      lastTurnReason: 'end_turn',
      interrupted: { reason: 'restart', at: 4500 },
      deliveryAt: 6000,
    })
  })

  it('keeps the delivery timestamp on a reconnect probe when the runner reports it', async () => {
    for (const lazy of [true, false]) {
      const read = (extra: Partial<SessionSummary>) => {
        const work = { id: 'work-1', status: 'ready', permissionCount: 0, ...extra }
        return readRemoteBotSessionState({
          call: { kind: 'session_state', hostId: HOST_ID, sessionId: work.id },
          host: makeHost(lazy ? [ARCHIVED_SESSIONS_LAZY_FEATURE] : []),
          callHost: async (_, method) => {
            expect(method).toBe(lazy ? 'sessions.summary' : 'sessions.list')
            return lazy ? { summary: work } : [work]
          },
        })
      }
      const older = await read({})
      expect(older.ok).toBe(true)
      expect(older).not.toHaveProperty('data.deliveryAt')
      expect(await read({ botDeliveryAt: 6000 })).toMatchObject({
        ok: true,
        data: { deliveryAt: 6000 },
      })
    }
  })

  it('keeps the runner turn and resume marker on a reconnect probe', async () => {
    const work = {
      id: 'work-1',
      status: 'ready',
      permissionCount: 0,
      botResumedAt: 100,
      lastTurn: { endedAt: 100, reason: 'end_turn', botTurnId: 'end-2' },
    }
    const answer = await readRemoteBotSessionState({
      call: { kind: 'session_state', hostId: HOST_ID, sessionId: 'work-1' },
      callHost: async () => [work],
    })
    expect(answer).toMatchObject({ ok: true, data: { resumedAt: 100, lastTurnId: 'end-2' } })
  })

  it('says a session runs each call at its own level only when its computer says so', async () => {
    const read = async (more: Partial<SessionSummary>) => {
      const work = { id: 'work-1', status: 'ready', permissionCount: 0, ...more }
      const answer = await readRemoteBotSessionState({
        call: { kind: 'session_state', hostId: HOST_ID, sessionId: 'work-1' },
        callHost: async () => [work],
      })
      return answer.ok && (answer.data as BotWorkSessionState).outsideTurns
    }
    expect(await read({ botOutsideTurns: true })).toBe(true)
    expect(await read({ botOutsideOnly: true })).toBeUndefined()
  })

  it('forwards now=true and returns ToolDelivery on sendRemoteBotSession (#6061)', async () => {
    const callHost = vi.fn(async () => ({ delivered: 'interrupted' }))
    const answer = await handleBotRemoteCall({
      call: {
        kind: 'send_session',
        hostId: HOST_ID,
        sessionId: 'work-1',
        text: 'Stop and deliver',
        from: { sessionId: 'orch-1', title: 'Orchestrator', report: false },
        now: true,
      },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(callHost).toHaveBeenCalledWith(HOST_ID, 'sessions.toolSend', {
      sessionId: 'work-1',
      text: 'Stop and deliver',
      from: { sessionId: 'orch-1', title: 'Orchestrator', report: false },
      now: true,
    })
    expect(answer).toEqual({ ok: true, data: { delivered: 'interrupted' } })
  })

  it('forwards `from` on dispatch_session and retries without `from` on legacy remote hosts', async () => {
    const from = {
      sessionId: 'chat-1',
      title: 'Issue #6594',
      hostName: 'Home Mac',
      bot: {
        id: 'bot-1',
        name: 'Issue Bot',
        avatar: { kind: 'preset' as const, preset: 'owl' as const, palette: 'indigo' as const },
        level: 'commands' as const,
      },
    }
    const callHost = vi.fn(async () => ({ id: 'remote-sess-1', branch: 'bot/fix' }))
    const ok = await dispatchRemoteBotSession({
      call: makeCall({ from }),
      host: makeHost([SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(ok).toEqual({ ok: true, data: { sessionId: 'remote-sess-1', branch: 'bot/fix' } })
    expect(callHost).toHaveBeenCalledWith(
      HOST_ID,
      'sessions.create',
      expect.objectContaining({ from }),
    )

    // Older remote host rejecting `from` falls back cleanly without `from`.
    const legacyPayloads: Record<string, unknown>[] = []
    const legacyCallHost = vi.fn(async (_hostId: string, _method: string, payload: unknown) => {
      const record = { ...(payload as Record<string, unknown>) }
      legacyPayloads.push(record)
      if ('from' in record) {
        throw { code: 'invalid_params', message: 'from must be a valid session origin' }
      }
      return { id: 'legacy-sess-1', branch: null }
    })
    const fallback = await dispatchRemoteBotSession({
      call: makeCall({ from }),
      host: makeHost([SESSION_SCOPE_FEATURE]),
      callHost: legacyCallHost,
    })
    expect(fallback).toEqual({ ok: true, data: { sessionId: 'legacy-sess-1', branch: null } })
    expect(legacyPayloads).toHaveLength(2)
    expect(legacyPayloads[0]?.from).toEqual(from)
    expect(legacyPayloads[1]?.from).toBeUndefined()

    // What someone else's text opened is never started as if it were the owner's.
    const outside = await dispatchRemoteBotSession({
      call: makeCall({ from: { ...from, outside: true } }),
      host: makeHost([SESSION_SCOPE_FEATURE]),
      callHost: legacyCallHost,
    })
    expect(outside).toMatchObject({
      ok: false,
      message: expect.stringContaining('from must be a valid session origin'),
    })
    expect(legacyPayloads).toHaveLength(3)
  })

  it('reports real worktree status from remote SessionSummary for non-Git and Git projects (#6622)', async () => {
    const plainCallHost = vi.fn(async () => ({
      id: 'remote-plain-1',
      origin: 'bot_work',
      branch: null,
    }))
    const plainRes = await dispatchRemoteBotSession({
      call: makeCall(),
      host: makeHost([SESSION_SCOPE_FEATURE]),
      callHost: plainCallHost,
    })
    expect(plainRes).toEqual({
      ok: true,
      data: { sessionId: 'remote-plain-1', branch: null, worktree: false },
    })

    const gitCallHost = vi.fn(async () => ({
      id: 'remote-git-1',
      origin: 'bot_work',
      branch: 'kettu/remote-fix',
      worktree: {
        path: '/tmp/wt-1',
        branch: 'kettu/remote-fix',
        base: 'dev',
        baseOid: 'a'.repeat(40),
        state: 'copying',
      },
    }))
    const gitRes = await dispatchRemoteBotSession({
      call: makeCall(),
      host: makeHost([SESSION_SCOPE_FEATURE]),
      callHost: gitCallHost,
    })
    expect(gitRes).toEqual({
      ok: true,
      data: {
        sessionId: 'remote-git-1',
        branch: 'kettu/remote-fix',
        worktree: true,
        baseBranch: 'dev',
      },
    })
  })

  it('exposes multi-repo metadata and default worktree hints in listRemoteBotTargets (#7726)', async () => {
    const repoNames = Array.from({ length: 12 }, (_, i) => `svc-${String(i + 1).padStart(2, '0')}`)
    const host: HostStatus = { ...makeHost(), id: 'host-mono', name: 'Mono Box' }
    const callHost = vi.fn(async (_hostId: string, method: string, payload: unknown) => {
      if (method === 'projects.list') {
        return [
          {
            path: '/srv/mono',
            name: 'mono',
            missing: false,
            repositories: [
              { path: '/srv/mono', name: 'mono', source: 'root', git: false },
              ...repoNames.map((name) => ({
                path: `/srv/mono/${name}`,
                name,
                source: 'discovered',
                git: true,
              })),
            ],
          },
          {
            path: '/srv/mono-all',
            name: 'mono-all',
            missing: false,
            repositories: [
              { path: '/srv/mono-all', name: 'mono-all', source: 'root', git: false },
              ...repoNames.map((name) => ({
                path: `/srv/mono-all/${name}`,
                name,
                source: 'discovered',
                git: true,
              })),
            ],
            worktreeRepositories: 'all',
          },
        ]
      }
      if (method === 'projects.worktreeSettings') {
        expect(payload).toEqual({ path: '/srv/mono' })
        return { branchTemplate: 'kettu/{slug}', copy: [], setup: null, waitForSetup: true }
      }
      return []
    })

    const targets = await listRemoteBotTargets({
      hosts: [host],
      openHostIds: new Set([host.id]),
      callHost,
    })
    expect(targets[0]?.projects).toEqual([
      {
        path: '/srv/mono',
        name: 'mono',
        multiRepo: true,
        repositories: repoNames,
        defaultWorktreeRepositories: 'explicit_required',
      },
      {
        path: '/srv/mono-all',
        name: 'mono-all',
        multiRepo: true,
        repositories: repoNames,
        defaultWorktreeRepositories: 'all',
      },
    ])
    // Only /srv/mono (which omitted worktreeRepositories) triggers the fallback settings probe.
    expect(callHost.mock.calls.filter(([, m]) => m === 'projects.worktreeSettings')).toHaveLength(1)
  })

  it('keeps late dispatches with their original home after a Bot moves', async () => {
    const call = {
      kind: 'find_request_session',
      hostId: HOST_ID,
      botId: 'bot-1',
      requestId: 'req-1',
    } as const
    const session = (id: string, createdAt: number, homeHostId: string | null) =>
      ({
        id,
        createdAt,
        origin: 'bot_work',
        status: 'running',
        permissionCount: 0,
        archivedAt: null,
        bot: { botId: call.botId, role: 'work', requestId: call.requestId, homeHostId },
      }) as SessionSummary
    const old = session('old', 1, 'sender')
    const next = session('next', 2, 'new-home')
    const local = session('local', 3, null)
    const lookup = (...rows: SessionSummary[]) =>
      handleBotRemoteCall({
        call,
        deviceId: 'sender',
        hosts: [makeHost()],
        openHostIds: new Set([HOST_ID]),
        getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
        callHost: async () => rows,
      })
    await expect(lookup(old, next, local)).resolves.toMatchObject({ data: { sessionId: 'old' } })
    await expect(lookup(next, local)).resolves.toEqual({ ok: true, data: null })
    expect(botRemoteSessionUpdateEvent(HOST_ID, old, 'sender').botRequestId).toBe(call.requestId)
    for (const row of [next, local]) {
      const event = botRemoteSessionUpdateEvent(HOST_ID, row, 'sender')
      expect(event.sessionId).toBe(row.id)
      expect(event.botRequestId).toBeUndefined()
    }
  })

  it('finds existing remote Bot work sessions by (botId, requestId), excludes prior attempts, and preserves bot metadata on session_update (#7705)', async () => {
    const onlineHost = makeHost([SESSION_SCOPE_FEATURE])
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      expect(method).toBe('sessions.list')
      return [
        {
          id: 'remote-old-failed',
          origin: 'bot_work',
          status: 'failed',
          permissionCount: 0,
          branch: 'kettu/old-attempt',
          createdAt: 1000,
          updatedAt: 1100,
          archivedAt: null,
          error: 'Old failure',
          bot: { botId: 'bot-1', role: 'work', requestId: 'req-7705', homeHostId: 'home-1' },
        },
        {
          id: 'remote-newest-closed',
          origin: 'bot_work',
          status: 'closed',
          permissionCount: 0,
          branch: 'kettu/new-attempt',
          createdAt: 2000,
          updatedAt: 2500,
          archivedAt: null,
          lastTurn: { endedAt: 2450, reason: 'end_turn', error: null },
          botDeliveryAt: 2400,
          worktree: { path: 'C:\\worktrees\\new-attempt', base: 'dev', state: 'active' },
          bot: { botId: 'bot-1', role: 'work', requestId: 'req-7705', homeHostId: 'home-1' },
        },
        {
          id: 'remote-other-bot',
          origin: 'bot_work',
          status: 'running',
          permissionCount: 0,
          branch: 'kettu/other',
          createdAt: 3000,
          updatedAt: 3000,
          archivedAt: null,
          bot: { botId: 'bot-2', role: 'work', requestId: 'req-7705', homeHostId: 'home-1' },
        },
      ] as unknown as SessionSummary[]
    })

    const matched = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-7705',
      },
      hosts: [onlineHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(matched).toEqual({
      ok: true,
      data: {
        sessionId: 'remote-newest-closed',
        branch: 'kettu/new-attempt',
        worktree: true,
        baseBranch: 'dev',
        createdAt: 2000,
        deliveryAt: 2400,
        state: {
          status: 'closed',
          permissionCount: 0,
          model: null,
          error: null,
          lastTurnEndedAt: 2450,
          lastTurnReason: 'end_turn',
          workPending: false,
        },
      },
    })

    // Excluding both prior session ids reports `{ ok: true, data: null }` while host stays online.
    const noneLeft = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-7705',
        excludeSessionIds: ['remote-old-failed', 'remote-newest-closed'],
      },
      hosts: [onlineHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(noneLeft).toEqual({ ok: true, data: null })

    // botRemoteSessionUpdateEvent preserves botId, botRequestId, createdAt, worktree, and baseBranch.
    const event = botRemoteSessionUpdateEvent(HOST_ID, {
      id: 'remote-newest-closed',
      status: 'running',
      permissionCount: 0,
      title: 'Fix multi-repo',
      branch: 'kettu/new-attempt',
      archivedAt: null,
      createdAt: 2000,
      worktree: { path: 'C:\\worktrees\\new-attempt', base: 'dev', state: 'active' },
      bot: { botId: 'bot-1', role: 'work', requestId: 'req-7705', homeHostId: 'home-1' },
    } as unknown as SessionSummary)
    expect(event).toMatchObject({
      kind: 'session_update',
      hostId: HOST_ID,
      sessionId: 'remote-newest-closed',
      botId: 'bot-1',
      botRequestId: 'req-7705',
      createdAt: 2000,
      worktree: true,
      baseBranch: 'dev',
    })

    // Timeout PortErrors map to `timeout` (not `offline`), and explicit application errors stay `failed`.
    expect(botRemoteErrorAnswer({ code: 'timeout', message: 'Request timed out' })).toEqual({
      ok: false,
      code: 'timeout',
      message: 'Request timed out',
    })
    expect(
      botRemoteErrorAnswer({
        code: 'invalid_params',
        message: 'Target repository unavailable or closed',
      }),
    ).toEqual({
      ok: false,
      code: 'failed',
      remoteCode: 'invalid_params',
      message: 'Target repository unavailable or closed',
    })
  })

  it('forwards authorizedRoots when supported and fails closed on older hosts lacking SESSION_AUTHORIZED_ROOT_FEATURE (#8109)', async () => {
    const callHost = vi.fn(async () => ({ id: 'remote-sub-1', branch: null }))
    const subCall = makeCall({
      projectPath: '/srv/app/packages/core',
      extraFolder: true,
      authorizedRoots: ['/srv/app'],
      scope: { level: 'commands', web: true },
      permissionMode: 'full-access',
    })

    // 1. Upgraded remote host advertising SESSION_AUTHORIZED_ROOT_FEATURE receives authorizedRoots.
    const ok = await dispatchRemoteBotSession({
      call: subCall,
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE]),
      callHost,
    })
    expect(ok).toEqual({ ok: true, data: { sessionId: 'remote-sub-1', branch: null } })
    expect(callHost).toHaveBeenCalledWith(
      subCall.hostId,
      'sessions.create',
      expect.objectContaining({
        projectPath: '/srv/app/packages/core',
        registerProject: false,
        authorizedRoots: ['/srv/app'],
      }),
    )

    // 2. Older remote host lacking SESSION_AUTHORIZED_ROOT_FEATURE fails closed WITHOUT calling
    //    sessions.create, even when it has SESSION_SCOPE_FEATURE and owner permissionMode is full-access.
    callHost.mockClear()
    const olderHost = await dispatchRemoteBotSession({
      call: subCall,
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE]),
      callHost,
    })
    expect(olderHost.ok).toBe(false)
    if (!olderHost.ok) {
      expect(olderHost.code).toBe('failed')
      expect(olderHost.message).toMatch(/upgrade yuyu code/i)
      expect(olderHost.message).toContain('Linux Build Box')
    }
    expect(callHost).not.toHaveBeenCalled()

    // 3. Empty authorizedRoots array fails closed immediately without calling sessions.create.
    const emptyRoots = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/srv/app/sub',
        extraFolder: true,
        authorizedRoots: [],
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE]),
      callHost,
    })
    expect(emptyRoots.ok).toBe(false)
    expect(callHost).not.toHaveBeenCalled()

    // 4. Remote host rejecting symlink escape with `forbidden` surfaces the authorization error
    //    verbatim without misclassifying as offline or scope mismatch.
    const rejectEscape = vi.fn(async () => {
      throw new PortRequestError({
        code: 'forbidden',
        message: 'Path "/srv/app/escape" resolves outside the authorized root.',
      })
    })
    const escaped = await dispatchRemoteBotSession({
      call: makeCall({
        projectPath: '/srv/app/escape',
        extraFolder: true,
        authorizedRoots: ['/srv/app'],
      }),
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE]),
      callHost: rejectEscape,
    })
    expect(escaped).toEqual({
      ok: false,
      code: 'forbidden',
      message: 'Path "/srv/app/escape" resolves outside the authorized root.',
    })

    // 5. Never strips authorizedRoots when retrying without `from`, and reports upgrade-required
    //    if a remote host rejects authorizedRoots with invalid_params.
    const rejectRoots = vi.fn(async () => {
      throw new PortRequestError({
        code: 'invalid_params',
        message: 'authorizedRoots is not supported',
      })
    })
    const rejectedParam = await dispatchRemoteBotSession({
      call: subCall,
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE]),
      callHost: rejectRoots,
    })
    expect(rejectRoots).toHaveBeenCalledTimes(1)
    expect(rejectedParam.ok).toBe(false)
    if (!rejectedParam.ok) {
      expect(rejectedParam.code).toBe('failed')
      expect(rejectedParam.message).toMatch(/upgrade yuyu code/i)
    }

    const retryFrom = vi
      .fn()
      .mockRejectedValueOnce(
        new PortRequestError({ code: 'invalid_params', message: 'from is invalid' }),
      )
      .mockResolvedValueOnce({ id: 'remote-sub-2', branch: null })
    const retried = await dispatchRemoteBotSession({
      call: {
        ...subCall,
        from: { sessionId: 'main-1', title: 'Ops' },
      },
      host: makeHost([LOAD_FEATURE, SESSION_SCOPE_FEATURE, SESSION_AUTHORIZED_ROOT_FEATURE]),
      callHost: retryFrom,
    })
    expect(retried).toEqual({ ok: true, data: { sessionId: 'remote-sub-2', branch: null } })
    expect(retryFrom).toHaveBeenCalledTimes(2)
    expect(retryFrom.mock.calls[1]?.[2]).toMatchObject({
      authorizedRoots: ['/srv/app'],
    })
  })

  it('uses lazy archived RPCs for find_request_session, session_state, and list_targets when supported and fails closed on malformed or truncated probes (#8130)', async () => {
    const lazyHost = makeHost([SESSION_SCOPE_FEATURE, ARCHIVED_SESSIONS_LAZY_FEATURE])
    const legacyHost = makeHost([SESSION_SCOPE_FEATURE])
    const accountContext = async (): Promise<BotAccountContextData> => ({
      hostId: 'home',
      accessToken: null,
    })

    // 1. listRemoteBotTargets passes excludeArchived: true for hosts advertising lazy archived support.
    const discoveryCalls: Array<{ method: string; payload: unknown }> = []
    await listRemoteBotTargets({
      hosts: [lazyHost],
      openHostIds: new Set([HOST_ID]),
      callHost: async (_hostId, method, payload) => {
        discoveryCalls.push({ method, payload })
        if (method === 'projects.list') return []
        if (method === 'agents.list') return []
        if (method === 'sessions.list') return []
        return null
      },
    })
    expect(discoveryCalls.find((c) => c.method === 'sessions.list')?.payload).toEqual({
      excludeArchived: true,
    })

    // 2. find_request_session matches active sessions via excludeArchived: true without touching archives.
    const activeOnlyCalls: string[] = []
    const activeRes = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-active',
      },
      hosts: [lazyHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: accountContext,
      callHost: async (_hostId, method, payload) => {
        activeOnlyCalls.push(method)
        expect(method).toBe('sessions.list')
        expect(payload).toEqual({ excludeArchived: true })
        return [
          {
            id: 'remote-active-1',
            origin: 'bot_work',
            status: 'running',
            permissionCount: 0,
            branch: 'kettu/active',
            createdAt: 1000,
            updatedAt: 1100,
            archivedAt: null,
            bot: { botId: 'bot-1', role: 'work', requestId: 'req-active', homeHostId: 'home' },
          },
        ] as unknown as SessionSummary[]
      },
    })
    expect(activeRes).toMatchObject({
      ok: true,
      data: { sessionId: 'remote-active-1', branch: 'kettu/active' },
    })
    expect(activeOnlyCalls).toEqual(['sessions.list'])

    // 3. When no active match exists and archivedStats shows 0 archived work sessions for this Bot,
    //    returns { ok: true, data: null } without paginating sessions.listArchived.
    const zeroArchiveCalls: string[] = []
    const zeroArchiveRes = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-none',
      },
      hosts: [lazyHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: accountContext,
      callHost: async (_hostId, method) => {
        zeroArchiveCalls.push(method)
        if (method === 'sessions.list') return []
        if (method === 'sessions.archivedStats') {
          return {
            total: 5000,
            topLevel: 4900,
            lastUserStartedAt: 100,
            byProject: {},
            byProjectTopLevel: {},
            byBot: { 'other-bot': { mainChats: 1, workSessions: 20 } },
          }
        }
        throw new Error(`Unexpected RPC ${method}`)
      },
    })
    expect(zeroArchiveRes).toEqual({ ok: true, data: null })
    expect(zeroArchiveCalls).toEqual(['sessions.list', 'sessions.archivedStats'])

    // 4. When archivedStats reports archived work for this Bot, paginates sessions.listArchived
    //    and locates an archived match while honoring excludeSessionIds.
    const pagedCalls: Array<{ method: string; payload: unknown }> = []
    const archivedMatchRes = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-archived',
        excludeSessionIds: ['remote-excluded'],
      },
      hosts: [lazyHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: accountContext,
      callHost: async (_hostId, method, payload) => {
        pagedCalls.push({ method, payload })
        if (method === 'sessions.list') return []
        if (method === 'sessions.archivedStats') {
          return {
            total: 3,
            topLevel: 3,
            lastUserStartedAt: null,
            byProject: {},
            byProjectTopLevel: {},
            byBot: { 'bot-1': { mainChats: 0, workSessions: 2 } },
          }
        }
        if (method === 'sessions.listArchived') {
          const cursor = (payload as { cursor?: string }).cursor
          if (!cursor) {
            return {
              items: [
                {
                  summary: {
                    id: 'remote-excluded',
                    origin: 'bot_work',
                    status: 'failed',
                    permissionCount: 0,
                    branch: 'kettu/old',
                    createdAt: 1000,
                    updatedAt: 1500,
                    archivedAt: 1600,
                    bot: {
                      botId: 'bot-1',
                      role: 'work',
                      requestId: 'req-archived',
                      homeHostId: 'home',
                    },
                  },
                  parentTitle: null,
                  subSessionCount: 0,
                },
              ],
              nextCursor: '1500:remote-excluded',
              total: 2,
              totalArchived: 2,
              projectFacets: [],
              agentFacets: [],
            }
          }
          return {
            items: [
              {
                summary: {
                  id: 'remote-archived-2',
                  origin: 'bot_work',
                  status: 'closed',
                  permissionCount: 0,
                  branch: 'kettu/archived-2',
                  createdAt: 2000,
                  updatedAt: 2100,
                  archivedAt: 2200,
                  lastTurn: { endedAt: 2050, reason: 'end_turn', error: null },
                  bot: {
                    botId: 'bot-1',
                    role: 'work',
                    requestId: 'req-archived',
                    homeHostId: 'home',
                  },
                },
                parentTitle: null,
                subSessionCount: 0,
              },
            ],
            nextCursor: null,
            total: 2,
            totalArchived: 2,
            projectFacets: [],
            agentFacets: [],
          }
        }
        throw new Error(`Unexpected RPC ${method}`)
      },
    })
    expect(archivedMatchRes).toMatchObject({
      ok: true,
      data: {
        sessionId: 'remote-archived-2',
        branch: 'kettu/archived-2',
        state: { status: 'closed', archivedAt: 2200 },
      },
    })
    expect(pagedCalls.filter((c) => c.method === 'sessions.listArchived')).toHaveLength(2)

    // 5. Looping cursor or malformed sessions.list response fails closed (code: 'failed'), never not_found.
    const loopingRes = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-loop',
      },
      hosts: [lazyHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: accountContext,
      callHost: async (_hostId, method) => {
        if (method === 'sessions.list') return []
        if (method === 'sessions.archivedStats') {
          return {
            total: 2,
            topLevel: 2,
            lastUserStartedAt: null,
            byProject: {},
            byProjectTopLevel: {},
            byBot: { 'bot-1': { mainChats: 0, workSessions: 2 } },
          }
        }
        return {
          items: [],
          nextCursor: '100:stuck',
          total: 2,
          totalArchived: 2,
          projectFacets: [],
          agentFacets: [],
        }
      },
    })
    expect(loopingRes).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('cursor'),
    })

    const malformedLegacy = await handleBotRemoteCall({
      call: {
        kind: 'find_request_session',
        hostId: HOST_ID,
        botId: 'bot-1',
        requestId: 'req-bad',
      },
      hosts: [legacyHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: accountContext,
      callHost: async () => ({ notAnArray: true }),
    })
    expect(malformedLegacy).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('Invalid sessions.list'),
    })

    // 6. session_state uses single-session sessions.summary on hosts advertising lazy archived support.
    const summaryCall = vi.fn(async (_hostId: string, method: string, payload: unknown) => {
      expect(method).toBe('sessions.summary')
      expect(payload).toEqual({ sessionId: 'remote-work-9' })
      return {
        summary: {
          id: 'remote-work-9',
          status: 'running',
          permissionCount: 0,
          archivedAt: null,
          pinnedAt: 1500,
          workPending: false,
          lastTurn: null,
        },
      }
    })
    const stateRes = await handleBotRemoteCall({
      call: {
        kind: 'session_state',
        hostId: HOST_ID,
        sessionId: 'remote-work-9',
      },
      hosts: [lazyHost],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: accountContext,
      callHost: summaryCall,
    })
    expect(stateRes).toEqual({
      ok: true,
      data: {
        status: 'running',
        permissionCount: 0,
        model: null,
        error: null,
        lastTurnEndedAt: null,
        lastTurnReason: null,
        workPending: false,
        pinnedAt: 1500,
      },
    })
  })

  it('collects remote session artifacts and proxies single-hop read-only artifact RPCs', async () => {
    const artDoc = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
    const artDel = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D4'
    const callHost = vi.fn(async (_hostId: string, method: string, payload: unknown) => {
      if (method === 'sessions.snapshot') {
        return {
          session: { projectPath: '/remote/app' },
          entries: [
            {
              kind: 'artifact',
              id: 'e1',
              artifactId: artDoc,
              title: 'Doc v1',
              action: 'create',
              version: 1,
              writes: 1,
              after: null,
            },
            {
              kind: 'artifact',
              id: 'e2',
              artifactId: artDel,
              title: 'Temp',
              action: 'create',
              version: 1,
              writes: 1,
              after: null,
            },
            {
              kind: 'artifact',
              id: 'e3',
              artifactId: artDoc,
              title: 'Doc v2',
              action: 'update',
              version: 2,
              writes: 1,
              after: null,
            },
            {
              kind: 'artifact',
              id: 'e4',
              artifactId: artDel,
              title: 'Temp',
              action: 'delete',
              version: null,
              writes: 1,
              after: null,
            },
          ],
        }
      }
      if (method === 'artifacts.list') {
        return [
          {
            id: artDoc,
            title: 'Doc Final',
            project: '/remote/app',
            version: 2,
            canvas: false,
            type: 'document',
            deletedAt: null,
          },
        ]
      }
      if (method === 'artifacts.read') {
        expect(payload).toEqual({ id: artDoc, version: 2 })
        return {
          title: 'Doc Final',
          version: 2,
          html: '',
          type: { name: 'document', format: 'v1' },
          strict: false,
          files: [],
        }
      }
      if (method === 'artifacts.versions') {
        expect(payload).toEqual({ id: artDoc })
        return [{ version: 2, createdAt: 1000, author: 'work', note: null, size: 10 }]
      }
      return null
    })

    const collected = await handleBotRemoteCall({
      call: { kind: 'read_session_artifacts', hostId: HOST_ID, sessionId: 'remote-work-1' },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(collected).toEqual({
      ok: true,
      data: [
        {
          kind: 'artifact',
          artifactId: artDoc,
          version: 2,
          title: 'Doc Final',
          artifactType: 'document',
          hostId: HOST_ID,
          projectPath: '/remote/app',
        },
      ],
    })

    const readAns = await handleBotRemoteCall({
      call: { kind: 'read_artifact', hostId: HOST_ID, op: 'read', id: artDoc, version: 2 },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(readAns.ok).toBe(true)

    const offlineAns = await handleBotRemoteCall({
      call: { kind: 'read_artifact', hostId: HOST_ID, op: 'versions', id: artDoc },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set(),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })
    expect(offlineAns).toMatchObject({ ok: false, code: 'offline' })
  })

  it('collects remote session artifacts across older cursor pages while preserving newest action including deletion', async () => {
    const artEarlier = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E1'
    const artDeleted = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2E2'
    const callHost = vi.fn(async (_hostId: string, method: string, payload: unknown) => {
      if (method === 'sessions.snapshot') {
        return {
          session: { projectPath: '/remote/long-repo' },
          older: 5,
          entries: [
            {
              kind: 'artifact',
              id: 'e-del',
              artifactId: artDeleted,
              title: 'Temp Draft',
              action: 'delete',
              version: null,
              writes: 1,
              after: null,
            },
            { kind: 'agent', id: 'e-msg', markdown: 'All done.' },
          ],
        }
      }
      if (method === 'sessions.page') {
        const { before } = payload as { before: number }
        if (before === 5) {
          return {
            older: 2,
            entries: [
              {
                kind: 'artifact',
                id: 'e-upd',
                artifactId: artEarlier,
                title: 'Earlier Doc v2',
                action: 'update',
                version: 2,
                writes: 1,
                after: null,
              },
            ],
          }
        }
        if (before === 2) {
          return {
            older: null,
            entries: [
              {
                kind: 'artifact',
                id: 'e-create-1',
                artifactId: artEarlier,
                title: 'Earlier Doc v1',
                action: 'create',
                version: 1,
                writes: 1,
                after: null,
              },
              {
                kind: 'artifact',
                id: 'e-create-2',
                artifactId: artDeleted,
                title: 'Temp Draft',
                action: 'create',
                version: 1,
                writes: 1,
                after: null,
              },
            ],
          }
        }
      }
      if (method === 'artifacts.list') {
        return [
          {
            id: artEarlier,
            title: 'Earlier Doc Final',
            project: '/remote/long-repo',
            version: 2,
            canvas: false,
            type: 'document',
            deletedAt: null,
          },
        ]
      }
      return null
    })

    const collected = await handleBotRemoteCall({
      call: { kind: 'read_session_artifacts', hostId: HOST_ID, sessionId: 'remote-long-1' },
      hosts: [makeHost([SESSION_SCOPE_FEATURE])],
      openHostIds: new Set([HOST_ID]),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost,
    })

    expect(collected).toEqual({
      ok: true,
      data: [
        {
          kind: 'artifact',
          artifactId: artEarlier,
          version: 2,
          title: 'Earlier Doc Final',
          artifactType: 'document',
          hostId: HOST_ID,
          projectPath: '/remote/long-repo',
        },
      ],
    })
  })
})

describe('the reply of work on another computer', () => {
  const user = (id: string) => ({ kind: 'user', id, content: [{ type: 'text', text: 'Go on' }] })
  const agent = (id: string, markdown: string) => ({ kind: 'agent', id, markdown, attachments: [] })
  const end = (id: string) => ({ kind: 'turn_end', id, stopReason: 'end_turn', durationMs: 1 })
  const first = [user('u1'), agent('a1', 'First reply'), end('e1')]

  it.each([
    ['its latest turn', [...first, user('u2'), agent('a2', 'Second'), end('e2')], 'Second'],
    ['nothing at all', [...first, user('u2'), agent('a2', '\n'), end('e2')], { empty: true }],
    ['work without words', [...first, user('u2'), { kind: 'tool', id: 't2' }, end('e2')], null],
    ['the turn that ended', [...first, user('u2'), { kind: 'tool', id: 't2' }], 'First reply'],
  ])('is that of %s', async (_what, entries, data) => {
    const call = { kind: 'read_session_reply', hostId: 'far', sessionId: 'work-1' } as const
    const answer = await readRemoteBotSessionReply({ call, callHost: async () => ({ entries }) })
    expect(answer).toEqual({ ok: true, data })
  })
})

describe('remoteBotWorkDelivery discard safety on older hosts', () => {
  const baseInspection: WorktreeInspection = {
    exists: true,
    branchExists: true,
    head: 'abc1234',
    uncommitted: 0,
    unpushed: 0,
    merged: true,
  }

  function hostWithVersion(version?: string): HostStatus {
    const h = { ...makeHost() }
    if (version !== undefined) h.version = version
    else Reflect.deleteProperty(h, 'version')
    return h
  }

  const reworked = {
    summary: 'Updated the project',
    checks: [],
    checksMs: null,
    rule: null,
    steps: [],
    base: 'dev',
    added: 1,
    removed: 0,
    files: 1,
    reportedAt: 100,
    passedAt: 200,
  }
  const chatOnly = { ...reworked, passedInChat: true as const }

  it.each([
    ['0.2.17', hostWithVersion('0.2.17')],
    ['0.2.18', hostWithVersion('0.2.18')],
    ['an unknown version', hostWithVersion()],
  ])('keeps a chat-only pass at home for a work host with %s', async (_label, host) => {
    const delivery = { ...chatOnly }
    const callHost = vi.fn(async () => ({}))
    const answer = await remoteBotWorkDelivery({
      call: { kind: 'work_delivery', hostId: host.id, sessionId: 'work-1', op: 'sync', delivery },
      host,
      callHost,
    })

    expect(answer).toEqual({ ok: true, data: {} })
    expect(callHost).not.toHaveBeenCalled()
    expect(delivery).toEqual(chatOnly)
    const discussed = { ...chatOnly, passedAt: undefined }
    await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: host.id,
        sessionId: 'work-1',
        op: 'sync',
        delivery: discussed,
      },
      host,
      callHost,
    })
    expect(callHost).not.toHaveBeenCalled()
  })

  it.each([
    { version: '0.2.17', delivery: reworked },
    { version: SINCE_KETTU_0_2_0, delivery: chatOnly },
  ])('forwards the supported pass to $version unchanged', async ({ version, delivery }) => {
    const host = hostWithVersion(version)
    const update = { sessionId: 'work-1', op: 'sync' as const, delivery: { ...delivery } }
    const callHost = vi.fn(async () => ({}))
    await remoteBotWorkDelivery({
      call: { kind: 'work_delivery', hostId: host.id, ...update },
      host,
      callHost,
    })

    expect(callHost).toHaveBeenCalledWith(host.id, 'sessions.botWorkDelivery', {
      sessionId: 'work-1',
      op: 'sync',
      delivery,
    })
  })

  it.each([
    ['0.2.11', hostWithVersion('0.2.11')],
    ['0.2.12', hostWithVersion('0.2.12')],
    ['0.2.13', hostWithVersion('0.2.13')],
    ['0.2.14-beta.1', hostWithVersion('0.2.14-beta.1')],
    ['0.0.0', hostWithVersion('0.0.0')],
    ['0.0.0-dev', hostWithVersion('0.0.0-dev')],
    ['empty version', hostWithVersion('')],
    ['non-semver v0.2.12', hostWithVersion('v0.2.12')],
    ['missing version', hostWithVersion(undefined)],
    ['missing host record', undefined],
  ])('keeps without sending discard to %s when expected is omitted', async (_label, host) => {
    const called: string[] = []
    const answer = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
      },
      host,
      callHost: async (_hostId, method) => {
        called.push(method)
        return { result: 'removed' }
      },
    })

    expect(answer).toEqual({ ok: true, data: { result: 'kept' } })
    expect(called).toEqual([])
  })

  it('refuses discard with conflict on 0.2.12 when the worktree changed since expected inspection', async () => {
    const called: string[] = []
    const answer = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: baseInspection,
      },
      host: hostWithVersion('0.2.12'),
      callHost: async (_hostId, method) => {
        called.push(method)
        if (method === 'worktrees.inspect') return { ...baseInspection, uncommitted: 1 }
        return { result: 'removed' }
      },
    })

    expect(answer).toMatchObject({ ok: false, code: 'conflict' })
    expect(called).toEqual(['worktrees.inspect'])
  })

  it('returns conflict when outOfReach or unreachable changes since expected inspection', async () => {
    for (const patch of [{ outOfReach: true as const }, { unreachable: true as const }]) {
      const called: string[] = []
      const answer = await remoteBotWorkDelivery({
        call: {
          kind: 'work_delivery',
          hostId: 'h-old',
          sessionId: 'work-1',
          op: 'clean',
          why: 'discarded',
          expected: baseInspection,
        },
        host: hostWithVersion('0.2.12'),
        callHost: async (_hostId, method) => {
          called.push(method)
          if (method === 'worktrees.inspect') return { ...baseInspection, ...patch }
          return { result: 'removed' }
        },
      })
      expect(answer).toMatchObject({ ok: false, code: 'conflict' })
      expect(called).toEqual(['worktrees.inspect'])
    }
  })

  it('uses atomic worktrees.remove with expected on 0.2.12 and never sends botWorkDelivery discard', async () => {
    const dirty: WorktreeInspection = { ...baseInspection, uncommitted: 1 }
    const calls: Array<{ method: string; payload: unknown }> = []
    const answer = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: dirty,
      },
      host: hostWithVersion('0.2.12'),
      callHost: async (_hostId, method, payload) => {
        calls.push({ method, payload })
        if (method === 'worktrees.inspect') return dirty
        if (method === 'worktrees.remove') {
          return { id: 'work-1', worktree: { path: '/wt', state: 'removed' } }
        }
        return { result: 'removed' }
      },
    })

    expect(answer).toEqual({ ok: true, data: { result: 'removed' } })
    expect(calls).toEqual([
      { method: 'worktrees.inspect', payload: { sessionId: 'work-1' } },
      {
        method: 'worktrees.remove',
        payload: { sessionId: 'work-1', branch: 'delete', expected: dirty },
      },
    ])
  })

  it('returns kept when old host worktrees.remove refuses bot_private session or leaves folder present', async () => {
    const restricted = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: baseInspection,
      },
      host: hostWithVersion('0.2.12'),
      callHost: async (_hostId, method) => {
        if (method === 'worktrees.inspect') return baseInspection
        throw new PortRequestError({ code: 'restricted', message: 'Bot work session is read-only' })
      },
    })
    expect(restricted).toEqual({ ok: true, data: { result: 'kept' } })

    const partial = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: baseInspection,
      },
      host: hostWithVersion('0.2.12'),
      callHost: async (_hostId, method) => {
        if (method === 'worktrees.inspect') return baseInspection
        return {
          id: 'work-1',
          worktree: {
            path: '/wt',
            state: 'ready',
            kept: [{ repo: '/repo', path: '/wt/repo', reason: 'uncommitted' }],
          },
        }
      },
    })
    expect(partial).toEqual({ ok: true, data: { result: 'kept' } })
  })

  it('keeps when another session shares the worktree on an old host', async () => {
    const called: string[] = []
    const answer = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: baseInspection,
      },
      host: hostWithVersion('0.2.12'),
      callHost: async (_hostId, method) => {
        called.push(method)
        return { ...baseInspection, others: ['other-session'] }
      },
    })
    expect(answer).toEqual({ ok: true, data: { result: 'kept' } })
    expect(called).toEqual(['worktrees.inspect'])
  })

  it('propagates conflict from old host atomic worktrees.remove check', async () => {
    const answer = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-old',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: baseInspection,
      },
      host: hostWithVersion('0.2.12'),
      callHost: async (_hostId, method) => {
        if (method === 'worktrees.inspect') return baseInspection
        throw new PortRequestError({
          code: 'conflict',
          message: 'The worktree changed since it was inspected.',
        })
      },
    })
    expect(answer).toEqual({
      ok: false,
      code: 'conflict',
      message: 'The worktree changed since it was inspected.',
    })
  })

  it('forwards directly on 0.2.14+ hosts and preserves conflict errors', async () => {
    const called: string[] = []
    const answer = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-new',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
      },
      host: hostWithVersion(SINCE_KETTU_0_1_107),
      callHost: async (_hostId, method) => {
        called.push(method)
        return { result: 'kept' }
      },
    })

    expect(answer).toEqual({ ok: true, data: { result: 'kept' } })
    expect(called).toEqual(['sessions.botWorkDelivery'])

    const conflict = await remoteBotWorkDelivery({
      call: {
        kind: 'work_delivery',
        hostId: 'h-new',
        sessionId: 'work-1',
        op: 'clean',
        why: 'discarded',
        expected: baseInspection,
      },
      host: hostWithVersion(SINCE_KETTU_0_1_107),
      callHost: async () => {
        throw new PortRequestError({ code: 'conflict', message: 'Changed on remote' })
      },
    })
    expect(conflict).toEqual({ ok: false, code: 'conflict', message: 'Changed on remote' })
  })

  it('preserves forbidden when send_session is refused by the remote host', async () => {
    const answer = await handleBotRemoteCall({
      call: {
        kind: 'send_session',
        hostId: 'h-new',
        sessionId: 'work-1',
        text: 'follow up',
      },
      hosts: [hostWithVersion(SINCE_KETTU_0_1_107)],
      openHostIds: new Set(['h-new']),
      getAccountContext: async () => ({ hostId: 'home', accessToken: null }),
      callHost: async () => {
        throw new PortRequestError({
          code: 'forbidden',
          message: 'This session was widened by the owner.',
        })
      },
    })
    expect(answer).toEqual({
      ok: false,
      code: 'forbidden',
      message: 'This session was widened by the owner.',
    })
  })
})

describe('Bot remote dispatch on-demand SSH wake', () => {
  const standbyHost: HostStatus = {
    id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    publicKey: 'pub-a',
    name: 'CloudSandbox',
    platform: 'linux',
    version: '0.1.90',
    addresses: [],
    deviceName: 'Mac',
    addedAt: 1,
    lastOnlineAt: null,
    removed: false,
    ssh: { target: 'dev@sandbox', port: 47821, startup: 'on_demand' },
    connection: { state: 'offline', sshPaused: 'idle' },
  }
  const accountContext = async () => ({
    hostId: 'local',
    accessToken: null,
    webhookRoute: null,
    webhookUnavailable: null,
  })

  it('does not probe ordinary online hosts when retrying a failed SSH wake', async () => {
    const host = makeHost()
    const callHost = vi.fn(async () => [])
    await handleBotRemoteCall({
      call: { kind: 'list_targets', retryHostId: host.id },
      hosts: [host],
      openHostIds: new Set([host.id]),
      getAccountContext: accountContext,
      callHost,
    })
    expect(callHost).not.toHaveBeenCalled()
  })

  it('waits for a welcomed host port only when listing its Bots explicitly', async () => {
    const remote = makeHost()
    const params = {
      hosts: [remote],
      openHostIds: new Set<string>(),
      getAccountContext: accountContext,
      callHost: vi.fn(async () => ({ bots: [], requests: [] })),
      ensureHostOnline: vi.fn(async () => true),
    }
    await handleBotRemoteCall({ ...params, call: { kind: 'list_remote_bots' } })
    expect(params.ensureHostOnline).not.toHaveBeenCalled()
    expect(params.callHost).not.toHaveBeenCalled()

    await handleBotRemoteCall({
      ...params,
      call: { kind: 'list_remote_bots', hostId: remote.id },
    })
    expect(params.ensureHostOnline).toHaveBeenCalledWith(remote.id)
    expect(params.callHost).toHaveBeenCalledWith(remote.id, 'bots.list', undefined)
  })

  it('skips old hosts before listing possible conflicts with a local Bot', async () => {
    const hosts = ['0.2.14', '0.2.15', '0.2.16', '0.2.17', SINCE_KETTU_0_2_0].map((version) => ({
      ...makeHost(),
      id: version,
      version,
    }))
    const callHost = vi.fn(async () => ({ bots: [{ id: 'bot' }] }))
    const params = {
      hosts,
      openHostIds: new Set(hosts.map((host) => host.id)),
      getAccountContext: accountContext,
      callHost,
    }
    await handleBotRemoteCall({ ...params, call: { kind: 'list_remote_bots', handoffOnly: true } })
    expect(callHost).toHaveBeenCalledTimes(1)
    expect(callHost).toHaveBeenCalledWith(SINCE_KETTU_0_2_0, 'bots.list', undefined)
    callHost.mockClear()
    await handleBotRemoteCall({ ...params, call: { kind: 'list_remote_bots' } })
    expect(callHost).toHaveBeenCalledTimes(hosts.length)
  })

  it('wakes for dispatch but only rechecks worktrees on open connections', async () => {
    const params = {
      hosts: [{ ...standbyHost, version: '0.2.18' }],
      openHostIds: new Set<string>(),
      getAccountContext: accountContext,
      callHost: vi.fn(async () => ({ result: 'kept' })),
      ensureHostOnline: vi.fn(async () => false),
    }
    const call: BotRemoteCall = {
      kind: 'work_delivery',
      hostId: standbyHost.id,
      sessionId: 'work-1',
      op: 'recheck_gone',
    }
    for (let sweep = 0; sweep < 2; sweep++) {
      const answer = await handleBotRemoteCall({ ...params, call })
      expect(answer).toMatchObject({ ok: false, code: 'offline' })
    }
    expect(params.ensureHostOnline).not.toHaveBeenCalled()
    expect(params.callHost).not.toHaveBeenCalled()

    await handleBotRemoteCall({ ...params, call: makeCall({ hostId: standbyHost.id }) })
    expect(params.ensureHostOnline).toHaveBeenCalledWith(standbyHost.id)

    params.openHostIds.add(standbyHost.id)
    const answer = await handleBotRemoteCall({ ...params, call })
    expect(answer).toEqual({ ok: true, data: { result: 'kept' } })
    expect(params.callHost).toHaveBeenCalledWith(standbyHost.id, 'sessions.botWorkDelivery', {
      sessionId: 'work-1',
      op: 'recheck_gone',
    })
  })

  it('marks standby hosts onDemand on list_targets, skips wake on session_state, and wakes on explicit sends', async () => {
    const ensureHostOnline = vi.fn(async () => true)
    const callHost = vi.fn(async (_hostId: string, method: string) => {
      if (method === 'sessions.toolSend') return { delivered: 'sent' }
      return null
    })

    const listed = await handleBotRemoteCall({
      call: { kind: 'list_targets' },
      hosts: [standbyHost],
      openHostIds: new Set(),
      getAccountContext: accountContext,
      callHost,
      ensureHostOnline,
    })
    expect(listed.ok).toBe(true)
    expect(ensureHostOnline).not.toHaveBeenCalled()
    if (listed.ok) {
      expect(listed.data).toEqual([
        expect.objectContaining({ hostId: standbyHost.id, online: false, onDemand: true }),
      ])
    }

    const polled = await handleBotRemoteCall({
      call: { kind: 'session_state', hostId: standbyHost.id, sessionId: 'work-1' },
      hosts: [standbyHost],
      openHostIds: new Set(),
      getAccountContext: accountContext,
      callHost,
      ensureHostOnline,
    })
    expect(polled).toMatchObject({ ok: false, code: 'offline' })
    expect(ensureHostOnline).not.toHaveBeenCalled()

    const sent = await handleBotRemoteCall({
      call: {
        kind: 'send_session',
        hostId: standbyHost.id,
        sessionId: 'work-1',
        text: 'hello',
      },
      hosts: [standbyHost],
      openHostIds: new Set(),
      getAccountContext: accountContext,
      callHost,
      ensureHostOnline,
    })
    expect(ensureHostOnline).toHaveBeenCalledWith(standbyHost.id)
    expect(sent).toEqual({ ok: true, data: { delivered: 'sent' } })
  })

  it.each([false, true])(
    'checks who owns the turn after waking a runner (taken over: %s)',
    async (takenOver) => {
      const calls: string[] = []
      const owner = { botId: 'bot', requestId: 'request' }
      const result = await handleBotRemoteCall({
        call: {
          kind: 'stop_session',
          hostId: standbyHost.id,
          sessionId: 'work',
          guard: { ...owner, resumedAt: 0, turnEndedAt: null },
        },
        hosts: [standbyHost],
        openHostIds: new Set(),
        getAccountContext: accountContext,
        ensureHostOnline: async () => true,
        callHost: async (_, method) => {
          calls.push(method)
          if (method !== 'sessions.list') return null
          return [
            {
              id: 'work',
              bot: { ...owner, role: 'work' },
              status: 'running',
              botResumedAt: takenOver ? 123 : undefined,
            },
          ]
        },
      })
      expect(result.ok).toBe(true)
      expect(calls).toEqual(takenOver ? ['sessions.list'] : ['sessions.list', 'sessions.toolStop'])
    },
  )
})

import { describe, expect, it } from 'vitest'
import {
  AT_LIMIT_FALLBACK_WAIT_MS,
  chooseAtLimitWait,
  isQuotaLimitLastTurn,
  resolveAtLimitRule,
} from './at-limit'

describe('resolveAtLimitRule', () => {
  it('uses an agent own rule directly when set', () => {
    const atLimit = { codex: { mode: 'stop' }, 'claude-code': { mode: 'wait' } } as const
    expect(resolveAtLimitRule({ agentId: 'codex', atLimit, continueAfterLimit: true })).toEqual({
      mode: 'stop',
    })
    expect(
      resolveAtLimitRule({ agentId: 'claude-code', atLimit, continueAfterLimit: false }),
    ).toEqual({
      mode: 'wait',
    })
  })

  it('falls back to stop when continueAfterLimit is false, else wait', () => {
    expect(resolveAtLimitRule({ agentId: 'codex', continueAfterLimit: false })).toEqual({
      mode: 'stop',
    })
    expect(resolveAtLimitRule({ agentId: 'codex', continueAfterLimit: true })).toEqual({
      mode: 'wait',
    })
    expect(resolveAtLimitRule({ agentId: 'codex' })).toEqual({ mode: 'wait' })
  })

  it('caps unranked sources fail-closed to rank 1 unless explicitly in full access (#13174, #13529)', () => {
    const openCodeToClaudeRule = resolveAtLimitRule({
      agentId: 'opencode',
      atLimit: {
        opencode: {
          mode: 'swap',
          to: [{ agent: 'claude-code', model: 'claude-opus-4-6' }],
        },
      },
      agentOrder: ['opencode', 'claude-code'],
    })
    const claudeCandidate = candidate({
      id: 'claude-code',
      name: 'Claude Code',
      config: [
        modelOpt('claude-opus-4-6', CLAUDE_MODELS),
        modeOpt('bypassPermissions', ['default', 'acceptEdits', 'auto', 'bypassPermissions']),
      ],
      limits: [],
    })

    // Path 1: OpenCode in plan mode -> Claude default bypassPermissions must clamp to rank 1 (`default`).
    const fromPlan = chooseAtLimitTakeover({
      home: { agentId: 'opencode', model: 'claude-opus-4-6', mode: 'plan' },
      currentAgentId: 'opencode',
      rule: openCodeToClaudeRule,
      homeConfig: [modeOpt('plan', ['plan', 'build'])],
      candidates: [claudeCandidate],
      now: NOW,
    })
    expect(fromPlan.target).toMatchObject({
      agentId: 'claude-code',
      maxRank: 1,
      modeValue: 'default',
      options: expect.objectContaining({ mode: 'default' }),
    })

    // Unranked source with no mode option fails closed to rank 1.
    const fromMissingMode = chooseAtLimitTakeover({
      home: { agentId: 'opencode', model: 'claude-opus-4-6' },
      currentAgentId: 'opencode',
      rule: openCodeToClaudeRule,
      homeConfig: [],
      candidates: [claudeCandidate],
      now: NOW,
    })
    expect(fromMissingMode.target).toMatchObject({
      agentId: 'claude-code',
      maxRank: 1,
      modeValue: 'default',
      options: expect.objectContaining({ mode: 'default' }),
    })

    // ZCode explicitly in known full-access `yolo` preserves rank 4 cap.
    const zcodeRule = resolveAtLimitRule({
      agentId: 'zcode',
      atLimit: {
        zcode: {
          mode: 'swap',
          to: [{ agent: 'claude-code', model: 'claude-opus-4-6' }],
        },
      },
      agentOrder: ['zcode', 'claude-code'],
    })
    const fromZcodeYolo = chooseAtLimitTakeover({
      home: { agentId: 'zcode', mode: 'yolo' },
      currentAgentId: 'zcode',
      rule: zcodeRule,
      homeConfig: [modeOpt('yolo', ['default', 'yolo'])],
      candidates: [claudeCandidate],
      now: NOW,
    })
    expect(fromZcodeYolo.target?.maxRank).toBe(4)

    // Kimi `yolo` is Ask When Needed (not full access) -> clamps to 1; Kimi `auto` is full access -> 4.
    const kimiRule = resolveAtLimitRule({
      agentId: 'kimi',
      atLimit: {
        kimi: {
          mode: 'swap',
          to: [{ agent: 'claude-code', model: 'claude-opus-4-6' }],
        },
      },
      agentOrder: ['kimi', 'claude-code'],
    })
    const fromKimiYolo = chooseAtLimitTakeover({
      home: { agentId: 'kimi', mode: 'yolo' },
      currentAgentId: 'kimi',
      rule: kimiRule,
      homeConfig: [modeOpt('yolo', ['default', 'plan', 'yolo', 'auto'])],
      candidates: [claudeCandidate],
      now: NOW,
    })
    expect(fromKimiYolo.target).toMatchObject({
      maxRank: 1,
      modeValue: 'default',
    })
    const fromKimiAuto = chooseAtLimitTakeover({
      home: { agentId: 'kimi', mode: 'auto' },
      currentAgentId: 'kimi',
      rule: kimiRule,
      homeConfig: [modeOpt('auto', ['default', 'plan', 'yolo', 'auto'])],
      candidates: [claudeCandidate],
      now: NOW,
    })
    expect(fromKimiAuto.target?.maxRank).toBe(4)

    // Claude in ask (`default`) -> OpenCode (`build`/`plan`) clamps to `plan` and sets maxRank 1.
    const claudeToOpenCodeRule = resolveAtLimitRule({
      agentId: 'claude-code',
      atLimit: {
        'claude-code': {
          mode: 'swap',
          to: [{ agent: 'opencode', model: 'claude-opus-4-6' }],
        },
      },
      agentOrder: ['claude-code', 'opencode'],
    })
    const toOpenCode = chooseAtLimitTakeover({
      home: { agentId: 'claude-code', model: 'claude-opus-4-6', mode: 'default' },
      currentAgentId: 'claude-code',
      rule: claudeToOpenCodeRule,
      homeConfig: [modeOpt('default', ['default', 'acceptEdits', 'auto', 'bypassPermissions'])],
      candidates: [
        candidate({
          id: 'opencode',
          name: 'OpenCode',
          config: [modelOpt('claude-opus-4-6', CLAUDE_MODELS), modeOpt('build', ['build', 'plan'])],
          limits: [],
        }),
      ],
      now: NOW,
    })
    expect(toOpenCode.target).toMatchObject({
      agentId: 'opencode',
      maxRank: 1,
      modeValue: 'plan',
      options: expect.objectContaining({ mode: 'plan' }),
    })
  })
})

describe('chooseAtLimitWait', () => {
  const NOW = Date.UTC(2026, 11, 27, 10, 0, 0)
  const MIN = 60_000
  const HOUR = 60 * MIN
  const base = { currentAgentId: 'codex', now: NOW, rule: { mode: 'wait' } } as const

  it('uses retryAt when limit reset is absent, else falls back to 30 minutes', () => {
    const fromRetryAt = chooseAtLimitWait({ ...base, currentRetryAt: NOW + 45 * MIN })
    expect(fromRetryAt).toMatchObject({
      agentId: 'codex',
      resetsAt: NOW + 45 * MIN,
      source: 'retry_at',
    })
    expect(chooseAtLimitWait(base)).toMatchObject({
      agentId: 'codex',
      resetsAt: NOW + AT_LIMIT_FALLBACK_WAIT_MS,
      source: 'fallback_30m',
    })
    expect(chooseAtLimitWait({ ...base, plannedAt: NOW + MIN })).toMatchObject({
      resetsAt: NOW + MIN,
      source: 'planned',
    })
  })

  it('waits for the current agent whatever its status and model list say meanwhile', () => {
    const wait = (current: { disabled?: boolean; config?: string[]; state?: string }) =>
      chooseAtLimitWait({ ...base, current, currentLimitResetsAt: NOW + HOUR })?.resetsAt ?? null
    expect(wait({ config: ['gpt-5.4'] })).toBe(NOW + HOUR)
    expect(wait({ state: 'starting' })).toBe(NOW + HOUR)
    expect(wait({ disabled: true })).toBeNull()
  })

  it('returns null for stop unless forceWait is set', () => {
    const stop = { ...base, rule: { mode: 'stop' }, currentLimitResetsAt: NOW + HOUR } as const
    expect(chooseAtLimitWait(stop)).toBeNull()
    expect(chooseAtLimitWait({ ...stop, forceWait: true })).toMatchObject({
      agentId: 'codex',
      resetsAt: NOW + HOUR,
      source: 'limit',
    })
  })
})

describe('isQuotaLimitLastTurn', () => {
  it('matches limit and failed usage_limit, never out_of_credit or auth failures', () => {
    expect(isQuotaLimitLastTurn({ reason: 'limit' })).toBe(true)
    expect(isQuotaLimitLastTurn({ reason: 'failed', failureReason: 'usage_limit' })).toBe(true)
    expect(isQuotaLimitLastTurn({ reason: 'failed', failureReason: 'out_of_credit' })).toBe(false)
    expect(isQuotaLimitLastTurn({ reason: 'failed', failureReason: 'auth_required' })).toBe(false)
    expect(isQuotaLimitLastTurn({ reason: 'end_turn' })).toBe(false)
  })
})

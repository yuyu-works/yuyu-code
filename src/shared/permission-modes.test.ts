import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_FULL_ACCESS, isFullAccessMode, isUnrestrictedSandboxMode } from './agents'
import type { ConfigOption } from './thread'
import { stepPermissionCapMode } from './workflow'
import {
  botModeAllowedByCeiling,
  captureTaskPermissionFromConfig,
  DROID_MODE_OPTION_ID,
  effectiveModeOf,
  effectiveTaskPermissionLevel,
  explicitTaskPermission,
  fullAccessModeId,
  isPlanMode,
  isRankedHarness,
  isTaskPermissionPolicy,
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  modeOptionIdFor,
=======
  needsStepDefaultPermissionFallback,
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
  narrowTaskPermissionPolicy,
  normalizeModeAlias,
  permissionModeRank,
  resolveInheritedParentMode,
  resolveSessionAlwaysAllowAction,
  stripReservedPermissionOptions,
  resolveStepEffectivePermission,
  resolveStepPermissionPolicy,
  resolveWorkflowStepPermission,
} from './permission-modes'

const modeSelect = (value: string, choices: string[], id = 'mode'): ConfigOption => ({
  id,
  name: 'Mode',
  category: 'mode',
  type: 'select',
  value,
  choices: choices.map((c) => ({ value: c, name: c })),
})

const collabSelect = (value: string): ConfigOption => ({
  id: 'collaboration_mode',
  name: 'Collaboration',
  category: 'other',
  type: 'select',
  value,
  choices: [
    { value: 'default', name: 'Default' },
    { value: 'plan', name: 'Plan' },
  ],
})

const CLAUDE_CHOICES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']
const CODEX_CHOICES = ['read-only', 'workspace-write', 'agent', 'agent-full-access']
const AGY_CHOICES = ['default', 'accept-edits', 'auto', 'plan', ANTIGRAVITY_FULL_ACCESS]
const PI_CHOICES = ['default', 'accept-edits', 'auto', 'plan', 'full-access']
const OMP_CHOICES = ['default', 'auto', 'plan', 'full-access']
const DSH_CHOICES = ['plan', 'read-only', 'workspace-write', 'danger-full-access']

describe('permission mode inheritance mapping', () => {
  it('inherits exact modes within the same ranked harness and clamps when unavailable', () => {
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'bypassPermissions' })

    // Added agent of the same harness preserves the parent mode as well.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('acceptEdits', CLAUDE_CHOICES)],
        targetAgentId: 'claude-code~work',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'acceptEdits' })

    // When Full access is unavailable on the host, clamp down to the widest safe non-full mode.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', ['default', 'acceptEdits', 'plan', 'auto'])],
        allowFullAccess: false,
      }),
    ).toEqual({ optionId: 'mode', value: 'auto' })

    // When target config omits the parent's exact mode (e.g. auto), clamp down without widening.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('auto', CLAUDE_CHOICES)],
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', ['default', 'acceptEdits', 'bypassPermissions'])],
      }),
    ).toEqual({ optionId: 'mode', value: 'acceptEdits' })

    // Unknown parent mode on a ranked harness fails closed to rank 1.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('future-unknown-mode', ['future-unknown-mode'])],
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'default' })
  })

  it('maps cross-harness parent modes without ever widening beyond the parent rank', () => {
    // Full access (rank 4) propagates across all ranked harnesses.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'agent-full-access' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'antigravity',
        targetConfig: [modeSelect('default', AGY_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: ANTIGRAVITY_FULL_ACCESS })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: [modeSelect('agent-full-access', CODEX_CHOICES)],
        targetAgentId: 'deepseek',
        targetConfig: [modeSelect('workspace-write', DSH_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'danger-full-access' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'grok',
        targetConfig: [modeSelect('default', ['default', 'auto', 'plan', 'bypassPermissions'])],
      }),
    ).toEqual({ optionId: 'mode', value: 'bypassPermissions' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'grok',
        parentConfig: [modeSelect('auto', ['default', 'auto', 'plan', 'bypassPermissions'])],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('read-only', CODEX_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'agent' })

    // Rank 3 (auto) clamps to rank 2 (workspace-write) on DeepSeek rather than widening to rank 4.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('auto', CLAUDE_CHOICES)],
        targetAgentId: 'deepseek',
        targetConfig: [modeSelect('workspace-write', DSH_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'workspace-write' })

    // Rank 2 maps cleanly across harnesses.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('acceptEdits', CLAUDE_CHOICES)],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'workspace-write' })

    // Codex collaboration plan mode reduces effective permissions to rank 1 for both same and cross harness.
    const codexPlanning = [modeSelect('agent', CODEX_CHOICES), collabSelect('plan')]
    expect(effectiveModeOf('codex', codexPlanning)).toEqual({
      optionId: 'mode',
      value: 'agent',
      planning: true,
    })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: codexPlanning,
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'read-only' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: codexPlanning,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'default' })
  })

  it('handles unranked harnesses and missing parent modes safely without crashing', () => {
    // Same unranked harness preserves exact mode when supported by the target.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'opencode',
        parentConfig: [modeSelect('build', ['plan', 'build'])],
        targetAgentId: 'opencode',
        targetConfig: [modeSelect('plan', ['plan', 'build'])],
      }),
    ).toEqual({ optionId: 'mode', value: 'build' })

    // Same unranked harness returns null if the target no longer offers that mode.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'opencode',
        parentConfig: [modeSelect('removed', ['removed'])],
        targetAgentId: 'opencode',
        targetConfig: [modeSelect('plan', ['plan', 'build'])],
      }),
    ).toBeNull()

    // Cross-harness involving an unranked harness returns null gracefully.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'opencode',
        parentConfig: [modeSelect('build', ['plan', 'build'])],
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toBeNull()
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'opencode',
        targetConfig: [modeSelect('plan', ['plan', 'build'])],
      }),
    ).toBeNull()

    // Missing parent config returns null so target defaults apply.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [],
        targetAgentId: 'codex',
      }),
    ).toBeNull()
  })

  it('treats Antigravity pending Full access upgrade as effective Full access for inheritance and task capture', () => {
    const agyPendingFull: ConfigOption[] = [
      {
        ...modeSelect('auto', AGY_CHOICES),
        pending: { value: ANTIGRAVITY_FULL_ACCESS, wait: 'turn' },
      },
    ]

    expect(effectiveModeOf('antigravity', agyPendingFull)).toEqual({
      optionId: 'mode',
      value: ANTIGRAVITY_FULL_ACCESS,
      planning: false,
    })

    expect(
      resolveInheritedParentMode({
        parentAgentId: 'antigravity',
        parentConfig: agyPendingFull,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'bypassPermissions' })

    expect(captureTaskPermissionFromConfig('antigravity', agyPendingFull)).toEqual({
      source: 'inherited',
      level: 'full-access',
      agentId: 'antigravity',
      mode: ANTIGRAVITY_FULL_ACCESS,
    })

    // Pending downgrade (e.g. Full access -> auto) does NOT pre-apply before restart.
    const agyPendingDowngrade: ConfigOption[] = [
      {
        ...modeSelect(ANTIGRAVITY_FULL_ACCESS, AGY_CHOICES),
        pending: { value: 'auto', wait: 'turn' },
      },
    ]
    expect(effectiveModeOf('antigravity', agyPendingDowngrade)?.value).toBe(ANTIGRAVITY_FULL_ACCESS)
  })
})

describe('workflow step permission capture and resolution (#3312)', () => {
  it('captures task permission snapshots from session config and clamps plan modes to ask', () => {
    expect(
      captureTaskPermissionFromConfig('claude-code', [modeSelect('auto', CLAUDE_CHOICES)]),
    ).toEqual({
      source: 'inherited',
      level: 'auto',
      agentId: 'claude-code',
      mode: 'auto',
    })

    // Plan mode on Claude or Codex collaboration plan mode clamps safely to rank 1 (ask) without carrying 'plan'.
    expect(
      captureTaskPermissionFromConfig('claude-code', [modeSelect('plan', CLAUDE_CHOICES)]),
    ).toEqual({
      source: 'inherited',
      level: 'ask',
      agentId: 'claude-code',
    })
    expect(
      captureTaskPermissionFromConfig('codex', [
        modeSelect('agent-full-access', CODEX_CHOICES),
        collabSelect('plan'),
      ]),
    ).toEqual({
      source: 'inherited',
      level: 'ask',
      agentId: 'codex',
    })
    expect(captureTaskPermissionFromConfig('pi', [modeSelect('plan', PI_CHOICES)])).toEqual({
      source: 'inherited',
      level: 'ask',
      agentId: 'pi',
    })
    expect(captureTaskPermissionFromConfig('omp', [modeSelect('plan', OMP_CHOICES)])).toEqual({
      source: 'inherited',
      level: 'ask',
      agentId: 'omp',
    })

    // Unknown mode on a ranked harness fails closed to ask.
    expect(
      captureTaskPermissionFromConfig('claude-code', [modeSelect('mystery', ['mystery'])]),
    ).toEqual({
      source: 'inherited',
      level: 'ask',
      agentId: 'claude-code',
    })

    // Unranked harness preserves exact mode with null cross-harness level.
    expect(
      captureTaskPermissionFromConfig('opencode', [modeSelect('build', ['plan', 'build'])]),
    ).toEqual({
      source: 'inherited',
      level: null,
      agentId: 'opencode',
      mode: 'build',
    })

    // Agents with no mode config (such as Pi) return null.
    expect(captureTaskPermissionFromConfig('pi', [])).toBeNull()
  })

  it('builds and validates explicit task permission policies', () => {
    expect(explicitTaskPermission({ permissionMode: 'full-access' })).toEqual({
      source: 'explicit',
      level: 'full-access',
    })
    expect(explicitTaskPermission({ agentId: 'claude-code', mode: 'acceptEdits' })).toEqual({
      source: 'explicit',
      level: 'accept-edits',
      agentId: 'claude-code',
      mode: 'acceptEdits',
    })
    expect(explicitTaskPermission({ agentId: 'claude-code', mode: 'plan' })).toEqual({
      source: 'explicit',
      level: 'ask',
      agentId: 'claude-code',
    })
    expect(explicitTaskPermission({ agentId: 'opencode', mode: 'build' })).toEqual({
      source: 'explicit',
      level: null,
      agentId: 'opencode',
      mode: 'build',
    })
    expect(explicitTaskPermission({})).toBeNull()

    expect(isTaskPermissionPolicy({ source: 'explicit', level: 'auto' })).toBe(true)
    expect(
      isTaskPermissionPolicy({
        source: 'inherited',
        level: null,
        agentId: 'opencode',
        mode: 'build',
      }),
    ).toBe(true)
    expect(isTaskPermissionPolicy(null)).toBe(false)
    expect(isTaskPermissionPolicy({ source: 'other', level: 'ask' })).toBe(false)
    expect(isTaskPermissionPolicy({ source: 'explicit', level: 'plan' })).toBe(false)
    expect(isTaskPermissionPolicy({ source: 'explicit', level: 'ask', mode: '' })).toBe(false)
  })

<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
  it.each(['gemini', 'zcode'] as const)(
    'keeps the native %s workflow choice when the host offers no ranked Full access',
    (agentId) => {
      const policy = captureTaskPermissionFromConfig(agentId, [modeSelect('yolo', ['yolo'])])
      const target = { targetAgentId: agentId, allowFullAccess: false }
      const expected = { mode: { optionId: 'mode', value: 'yolo' }, fullAccess: false }
      expect(resolveWorkflowStepPermission({ ...target, policy })).toEqual(expected)

      const initial = agentId === 'zcode' ? 'build' : 'default'
      const targetConfig = [modeSelect(initial, [initial, 'yolo'])]
      const live = { ...target, targetConfig }
      expect(resolveWorkflowStepPermission({ ...live, policy })).toEqual(expected)
      expect(
        resolveWorkflowStepPermission({
          ...live,
          policy: narrowTaskPermissionPolicy(policy, { level: 'auto' }),
        }).mode,
      ).toBeNull()
      expect(
        resolveWorkflowStepPermission({
          ...target,
          policy,
          targetConfig: [modeSelect(initial, [initial])],
        }).mode,
      ).toBeNull()
    },
  )

=======
  it.each(['codebuddy', 'qoder', 'qoder-cn'] as const)(
    'applies the same step cap to saved and new %s modes',
    (agentId) => {
      const saved = { source: 'explicit' as const, level: null, agentId, mode: 'acceptEdits' }
      expect(isTaskPermissionPolicy(saved)).toBe(true)
      const fresh = explicitTaskPermission({ agentId, mode: saved.mode })
      const optionId = agentId === 'codebuddy' ? 'mode' : '__mode'
      for (const task of [saved, fresh]) {
        const policy = resolveStepEffectivePermission(task, null, null, { level: 'ask' })
        expect(resolveWorkflowStepPermission({ policy, targetAgentId: agentId })).toEqual({
          mode: { optionId, value: 'default' },
          fullAccess: false,
        })
      }
    },
  )

  it.each([
    ['acceptEdits', null, 'workspace-write'],
    ['acceptEdits', 'auto', 'workspace-write'],
    ['acceptEdits', 'ask', 'read-only'],
    ['default', 'accept-edits', 'read-only'],
    ['bypassPermissions', null, 'agent-full-access'],
  ] as const)('maps a saved %s across agents before applying %s', (mode, level, expected) => {
    const saved = { source: 'explicit', level: null, agentId: 'codebuddy', mode } as const
    const needsDefault = needsStepDefaultPermissionFallback(saved, 'codex')
    const fallback = needsDefault ? explicitTaskPermission({ permissionMode: 'full-access' }) : null
    const policy = resolveStepEffectivePermission(saved, null, fallback, level && { level })
    expect(resolveWorkflowStepPermission({ policy, targetAgentId: 'codex' }).mode?.value).toBe(
      expected,
    )
    expect(needsDefault).toBe(false)
  })

  it.each([
    ['opencode', 'build'],
    ['kimi', 'default'],
    ['kimi', 'yolo'],
    ['gemini', 'autoEdit'],
    ['codebuddy', 'unknown'],
  ] as const)('keeps the configured default for a nonportable %s choice %s', (agentId, mode) => {
    const policy = { source: 'explicit', agentId, mode, level: null } as const
    const fallback = explicitTaskPermission({ agentId: 'codex', mode: 'workspace-write' })
    expect(needsStepDefaultPermissionFallback(policy, 'codex')).toBe(true)
    expect(resolveStepEffectivePermission(policy, null, fallback, null)).toEqual(fallback)
    expect(
      effectiveTaskPermissionLevel({ agentId, policy: { ...policy, ceiling: 'accept-edits' } }),
    ).toBe('accept-edits')
  })

  it('honors saved limits and explicit step overrides when restoring a native choice', () => {
    const saved = {
      source: 'explicit',
      level: null,
      agentId: 'qoder',
      mode: 'yolo',
      ceiling: 'ask',
    } as const
    const resolve = (override: 'full-access' | null) =>
      resolveWorkflowStepPermission({
        policy: resolveStepEffectivePermission(saved, override, null, { level: 'auto' }),
        targetAgentId: 'codex',
      }).mode?.value
    expect(resolve(null)).toBe('read-only')
    expect(resolve('full-access')).toBe('agent-full-access')
  })

  it('bounds both native and substitute modes by the saved step ceiling', () => {
    const policy = {
      source: 'inherited',
      level: null,
      agentId: 'codebuddy',
      mode: 'auto',
      ceiling: 'ask',
    } as const
    const resolve = (choices: string[]) =>
      resolveWorkflowStepPermission({
        policy,
        targetAgentId: 'codebuddy',
        targetConfig: [modeSelect('acceptEdits', choices)],
      })
    expect(resolve(['default', 'acceptEdits', 'auto']).mode?.value).toBe('default')
    expect(resolve(['default', 'acceptEdits']).mode?.value).toBe('default')
    expect(resolve(['acceptEdits'])).toEqual({ mode: null, fullAccess: false })
  })

  it('retains a stricter native choice and uncapped Full access on resume', () => {
    const saved = { source: 'explicit', level: null, agentId: 'codebuddy' } as const
    const policy = resolveStepEffectivePermission({ ...saved, mode: 'dontAsk' }, null, null, {
      level: 'auto',
    })
    expect(resolveWorkflowStepPermission({ policy, targetAgentId: 'codebuddy' }).mode?.value).toBe(
      'dontAsk',
    )
    expect(
      resolveWorkflowStepPermission({
        policy: { ...saved, mode: 'bypassPermissions' },
        targetAgentId: 'codebuddy',
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'bypassPermissions' }, fullAccess: true })
  })

>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
  it('resolves workflow step permissions safely across harnesses, Full access limits, and Pi', () => {
    const claudeAuto = captureTaskPermissionFromConfig('claude-code', [
      modeSelect('auto', CLAUDE_CHOICES),
    ])
    // Same harness preserves exact mode.
    expect(
      resolveWorkflowStepPermission({
        policy: claudeAuto,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })

    // Cross-harness clamps without widening (auto rank 3 -> workspace-write rank 2 on DeepSeek).
    expect(
      resolveWorkflowStepPermission({
        policy: claudeAuto,
        targetAgentId: 'deepseek',
        targetConfig: [modeSelect('read-only', DSH_CHOICES)],
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'workspace-write' }, fullAccess: false })

    // Cross-harness full-access maps across Claude, Codex, DeepSeek, Antigravity, and Pi.
    const fullPolicy = explicitTaskPermission({ permissionMode: 'full-access' })
    expect(
      resolveWorkflowStepPermission({
        policy: fullPolicy,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'bypassPermissions' }, fullAccess: true })
    expect(
      resolveWorkflowStepPermission({
        policy: fullPolicy,
        targetAgentId: 'codex',
        targetConfig: [modeSelect('read-only', CODEX_CHOICES)],
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'agent-full-access' }, fullAccess: true })
    expect(
      resolveWorkflowStepPermission({
        policy: fullPolicy,
        targetAgentId: 'antigravity',
        targetConfig: [modeSelect('default', AGY_CHOICES)],
      }),
    ).toEqual({ mode: { optionId: 'mode', value: ANTIGRAVITY_FULL_ACCESS }, fullAccess: true })
    expect(
      resolveWorkflowStepPermission({
        policy: fullPolicy,
        targetAgentId: 'pi',
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'full-access' }, fullAccess: true })

    // Disallowing Full access on the host clamps both ranked harnesses and Pi cleanly.
    expect(
      resolveWorkflowStepPermission({
        policy: fullPolicy,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
        allowFullAccess: false,
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        policy: fullPolicy,
        targetAgentId: 'pi',
        allowFullAccess: false,
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })

    // Pi maps all non-full-access workflow tiers onto its ranked mode scale.
    expect(
      resolveWorkflowStepPermission({
        policy: explicitTaskPermission({ permissionMode: 'auto' }),
        targetAgentId: 'pi',
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        policy: explicitTaskPermission({ permissionMode: 'accept-edits' }),
        targetAgentId: 'pi',
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'accept-edits' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        policy: explicitTaskPermission({ permissionMode: 'ask' }),
        targetAgentId: 'pi',
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'default' }, fullAccess: false })

    // Unranked same-harness carries exact mode only when offered; cross-harness returns null.
    const unranked = explicitTaskPermission({ agentId: 'opencode', mode: 'build' })
    expect(
      resolveWorkflowStepPermission({
        policy: unranked,
        targetAgentId: 'opencode',
        targetConfig: [modeSelect('plan', ['plan', 'build'])],
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'build' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        policy: unranked,
        targetAgentId: 'opencode',
        targetConfig: [modeSelect('plan', ['plan'])],
      }),
    ).toEqual({ mode: null, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        policy: unranked,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
      }),
    ).toEqual({ mode: null, fullAccess: false })
  })
})

describe('resolveSessionAlwaysAllowAction (#3312)', () => {
  const allowOnceAndReject = [
    { id: 'allow-once', kind: 'allow_once' as const },
    { id: 'reject', kind: 'reject_once' as const },
  ]

  it('offers in-process gate always-allow for legacy Pi workflow steps and mode upgrades when mode option is present', () => {
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'task',
        config: [],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toEqual({ kind: 'gate' })

    // Legacy Pi user sessions without a mode config option or enforced gate cannot synthesize a gate action.
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toBeNull()

    // Enforced Pi delegated user sub-sessions without a mode config option offer gate always-allow
    // for safe tool calls while refusing risky, destructive, or outer-scoped calls (#7281).
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
        hasEnforcedGate: true,
      }),
    ).toEqual({ kind: 'gate' })
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'read',
        risk: 'risky',
        heuristicRisky: false,
        options: allowOnceAndReject,
        hasEnforcedGate: true,
      }),
    ).toBeNull()
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [],
        hasRoutineScope: true,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
        hasEnforcedGate: true,
      }),
    ).toBeNull()

    // Pi with its Kettu-managed mode option upgrades in place like other ranked harnesses.
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [modeSelect('default', PI_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'full-access' })
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [modeSelect('default', PI_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
        allowFullAccess: false,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'auto' })
    // Never offer jumping out of Pi Plan mode on a sensitive-read prompt.
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'pi',
        origin: 'user',
        config: [modeSelect('plan', PI_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'read',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toBeNull()
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'omp',
        origin: 'user',
        config: [modeSelect('default', OMP_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'full-access' })
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'omp',
        origin: 'user',
        config: [modeSelect('plan', OMP_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toBeNull()
  })

  it('offers mode upgrade on ranked harnesses when no protocol allow_always option is present', () => {
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'claude-code',
        origin: 'task',
        config: [modeSelect('default', CLAUDE_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'bypassPermissions' })

    // When Full access is disallowed, falls back to Auto (rank 3).
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'claude-code',
        origin: 'user',
        config: [modeSelect('default', ['default', 'acceptEdits', 'auto'])],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
        allowFullAccess: false,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'auto' })

    // Rank 2 only auto-approves edits; do not promise session-wide allow on execute when capped at rank 2.
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'deepseek',
        origin: 'user',
        config: [modeSelect('read-only', ['read-only', 'workspace-write'])],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
        allowFullAccess: false,
      }),
    ).toBeNull()
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'deepseek',
        origin: 'user',
        config: [modeSelect('read-only', ['read-only', 'workspace-write'])],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'edit',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
        allowFullAccess: false,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'workspace-write' })
  })

  it('only offers managed Auto on Antigravity (never restart-requiring Full access)', () => {
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'antigravity',
        origin: 'task',
        config: [modeSelect('default', AGY_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toEqual({ kind: 'mode', optionId: 'mode', value: 'auto' })

    // Already in Auto or in Plan: do not offer switching.
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'antigravity',
        origin: 'task',
        config: [modeSelect('auto', AGY_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toBeNull()
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'antigravity',
        origin: 'task',
        config: [modeSelect('plan', AGY_CHOICES)],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toBeNull()
  })

  it('refuses to synthesize always-allow for destructive, risky, non-plain, already-always, or restricted scopes', () => {
    const base = {
      agentId: 'pi' as const,
      origin: 'task',
      config: [],
      hasRoutineScope: false,
      isPlainToolRequest: true,
      toolKind: 'execute' as const,
      risk: 'safe' as const,
      heuristicRisky: false,
      options: allowOnceAndReject,
    }

    expect(resolveSessionAlwaysAllowAction({ ...base, risk: 'destructive' })).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, heuristicRisky: true })).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, isPlainToolRequest: false })).toBeNull()
    expect(
      resolveSessionAlwaysAllowAction({
        ...base,
        options: [...allowOnceAndReject, { id: 'allow-always', kind: 'allow_always' }],
      }),
    ).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, origin: 'routine' })).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, origin: 'bot_work' })).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, origin: 'subagent' })).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, hasRoutineScope: true })).toBeNull()
    expect(resolveSessionAlwaysAllowAction({ ...base, isAutoFix: true })).toBeNull()
  })

  it('按 Bot 入口权限上限正确校验各智能体原生权限模式', () => {
    // full 上限放行全部模式。
    expect(botModeAllowedByCeiling('antigravity', ANTIGRAVITY_FULL_ACCESS, 'full')).toBe(true)
    expect(botModeAllowedByCeiling('claude-code', 'bypassPermissions', 'full')).toBe(true)
    expect(botModeAllowedByCeiling('grok', 'bypassPermissions', 'full')).toBe(true)

    // commands 上限禁止所有 Full access，允许 auto / agent / accept-edits / default。
    expect(botModeAllowedByCeiling('antigravity', ANTIGRAVITY_FULL_ACCESS, 'commands')).toBe(false)
    expect(botModeAllowedByCeiling('antigravity', 'auto', 'commands')).toBe(true)
    expect(botModeAllowedByCeiling('claude-code', 'bypassPermissions', 'commands')).toBe(false)
    expect(botModeAllowedByCeiling('claude-code', 'auto', 'commands')).toBe(true)
    expect(botModeAllowedByCeiling('grok', 'bypassPermissions', 'commands')).toBe(false)
    expect(botModeAllowedByCeiling('grok', 'auto', 'commands')).toBe(true)
    expect(botModeAllowedByCeiling('codex', 'agent-full-access', 'commands')).toBe(false)
    expect(botModeAllowedByCeiling('codex', 'agent', 'commands')).toBe(true)

    // write 上限只允许到 rank 2（accept-edits / acceptEdits / workspace-write），拦截 rank 3/4。
    expect(botModeAllowedByCeiling('antigravity', 'accept-edits', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('antigravity', 'auto', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('claude-code', 'acceptEdits', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('claude-code', 'auto', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('grok', 'default', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('grok', 'auto', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('codex', 'workspace-write', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('codex', 'agent', 'write')).toBe(false)

    // read 上限仅允许 rank 1（default / plan / read-only）。
    expect(botModeAllowedByCeiling('antigravity', 'default', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('antigravity', 'plan', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('antigravity', 'accept-edits', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('claude-code', 'default', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('claude-code', 'acceptEdits', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('grok', 'default', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('grok', 'plan', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('grok', 'auto', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('codex', 'read-only', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('codex', 'workspace-write', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('pi', 'plan', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('pi', 'accept-edits', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('omp', 'plan', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('omp', 'auto', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('omp', 'auto', 'commands')).toBe(true)
    expect(botModeAllowedByCeiling('omp', 'full-access', 'commands')).toBe(false)
  })

  it('normalizes cross-harness permission mode aliases across ranked harnesses while keeping native ids', () => {
    // Exact native ids on the target harness remain untouched (including plan).
    expect(normalizeModeAlias('claude-code', 'acceptEdits')).toBe('acceptEdits')
    expect(normalizeModeAlias('claude-code', 'plan')).toBe('plan')
    expect(normalizeModeAlias('codex', 'agent')).toBe('agent')

    // All 4 unified WorkflowPermissionMode tiers map cleanly across every ranked harness.
    expect(normalizeModeAlias('codex', 'ask')).toBe('read-only')
    expect(normalizeModeAlias('codex', 'accept-edits')).toBe('workspace-write')
    expect(normalizeModeAlias('codex', 'auto')).toBe('agent')
    expect(normalizeModeAlias('codex', 'full-access')).toBe('agent-full-access')

    expect(normalizeModeAlias('claude-code', 'ask')).toBe('default')
    expect(normalizeModeAlias('claude-code', 'accept-edits')).toBe('acceptEdits')
    expect(normalizeModeAlias('claude-code', 'auto')).toBe('auto')
    expect(normalizeModeAlias('claude-code', 'full-access')).toBe('bypassPermissions')

    expect(normalizeModeAlias('antigravity', 'full-access')).toBe(ANTIGRAVITY_FULL_ACCESS)
    expect(normalizeModeAlias('deepseek', 'auto')).toBe('workspace-write')
    expect(normalizeModeAlias('deepseek', 'full-access')).toBe('danger-full-access')
    expect(normalizeModeAlias('omp', 'accept-edits')).toBe('default')
    expect(normalizeModeAlias('omp', 'auto')).toBe('auto')

    // Common native synonyms cross-translate cleanly.
    expect(normalizeModeAlias('codex', 'bypassPermissions')).toBe('agent-full-access')
    expect(normalizeModeAlias('claude-code', 'workspace-write')).toBe('acceptEdits')
    expect(normalizeModeAlias('claude-code', 'agent')).toBe('auto')
  })

  it('resolves per-step permission overrides and effective task permission levels', () => {
    const taskFull = { source: 'inherited' as const, level: 'full-access' as const }
    const taskAuto = { source: 'inherited' as const, level: 'auto' as const }

    // Inherits task policy when override is absent or null.
    expect(resolveStepPermissionPolicy(taskFull, undefined)).toEqual(taskFull)
    expect(resolveStepPermissionPolicy(taskFull, null)).toEqual(taskFull)
    // Downward override (full-access -> auto) and upward override (auto -> full-access).
    expect(resolveStepPermissionPolicy(taskFull, 'auto')).toEqual({
      source: 'explicit',
      level: 'auto',
    })
    expect(resolveStepPermissionPolicy(taskAuto, 'full-access')).toEqual({
      source: 'explicit',
      level: 'full-access',
    })

    // effectiveTaskPermissionLevel clamps plan mode to ask, honors policy.level, and falls back to live mode.
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'claude-code',
        config: [modeSelect('plan', CLAUDE_CHOICES)],
        policy: taskFull,
      }),
    ).toBe('ask')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'codex',
        config: [modeSelect('agent-full-access', CODEX_CHOICES), collabSelect('plan')],
        policy: taskFull,
      }),
    ).toBe('ask')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'opencode',
        config: [modeSelect('build', ['build'])],
        policy: taskFull,
      }),
    ).toBe('full-access')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'codex',
        config: [modeSelect('agent', CODEX_CHOICES)],
        policy: null,
      }),
    ).toBe('auto')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'opencode',
        config: [modeSelect('build', ['build'])],
        policy: null,
      }),
    ).toBeNull()
  })

  it('#7709: narrowTaskPermissionPolicy strictly narrows without ever widening and honors readOnly', () => {
    const taskFull = { source: 'inherited' as const, level: 'full-access' as const }
    const taskAsk = { source: 'explicit' as const, level: 'ask' as const }
    const taskAccept = { source: 'inherited' as const, level: 'accept-edits' as const }

    // Narrowing full-access down to read-only sets level='ask' + readOnly=true.
    const narrowedReadOnly = narrowTaskPermissionPolicy(taskFull, {
      level: stepPermissionCapMode('read-only'),
      readOnly: true,
    })
    expect(narrowedReadOnly).toEqual({ source: 'explicit', level: 'ask', readOnly: true })
    expect(isTaskPermissionPolicy(narrowedReadOnly)).toBe(true)
    expect(isTaskPermissionPolicy({ source: 'explicit', level: 'ask', readOnly: 'yes' })).toBe(
      false,
    )

    // Narrowing full-access down to accept-edits lowers the ceiling without marking readOnly.
    expect(
      narrowTaskPermissionPolicy(taskFull, { level: stepPermissionCapMode('accept-edits') }),
    ).toEqual({
      source: 'explicit',
      level: 'accept-edits',
    })

    // Step cap MUST NOT widen a stricter task policy (ask + cap='auto' stays ask; accept-edits + cap='auto' stays accept-edits).
    expect(narrowTaskPermissionPolicy(taskAsk, { level: stepPermissionCapMode('auto') })).toEqual(
      taskAsk,
    )
    expect(
      narrowTaskPermissionPolicy(taskAccept, { level: stepPermissionCapMode('auto') }),
    ).toEqual(taskAccept)

    // Already readOnly policy stays readOnly even when narrowed by 'ask' or 'auto'.
    expect(
      narrowTaskPermissionPolicy(narrowedReadOnly, { level: stepPermissionCapMode('ask') }),
    ).toEqual(narrowedReadOnly)
    expect(
      narrowTaskPermissionPolicy(narrowedReadOnly, { level: stepPermissionCapMode('auto') }),
    ).toEqual(narrowedReadOnly)

    // Null base policy + read-only cap yields explicit readOnly policy; null cap returns base.
    expect(
      narrowTaskPermissionPolicy(null, {
        level: stepPermissionCapMode('read-only'),
        readOnly: true,
      }),
    ).toEqual({
      source: 'explicit',
      level: 'ask',
      readOnly: true,
    })
    expect(narrowTaskPermissionPolicy(taskFull, null)).toEqual(taskFull)

    // resolveWorkflowStepPermission clamps readOnly policies to rank 1 (fullAccess=false) on every harness.
    expect(
      resolveWorkflowStepPermission({
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        policy: narrowedReadOnly,
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'default' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent-full-access', CODEX_CHOICES)],
        policy: narrowedReadOnly,
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'read-only' }, fullAccess: false })
  })

  it('#8544: guards Codex danger-full-access-ask across Bot ceilings, inheritance, workflows, and session allow', () => {
    const CODEX_ASK_CHOICES = [
      'read-only',
      'workspace-write',
      'agent',
      'danger-full-access-ask',
      'agent-full-access',
    ]

    expect(isFullAccessMode('danger-full-access-ask')).toBe(false)
    expect(isUnrestrictedSandboxMode('danger-full-access-ask')).toBe(true)

    // Unrestricted sandbox is blocked under read / write / commands Bot ceilings and allowed only at full.
    expect(botModeAllowedByCeiling('codex', 'danger-full-access-ask', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('codex', 'danger-full-access-ask', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('codex', 'danger-full-access-ask', 'commands')).toBe(false)
    expect(botModeAllowedByCeiling('codex', 'danger-full-access-ask', 'full')).toBe(true)

    // Same-harness inheritance preserves danger-full-access-ask when offered and allowed, clamps
    // to agent when full access is disallowed or the mode is not offered, and NEVER escalates to
    // agent-full-access or bypassPermissions.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: [modeSelect('danger-full-access-ask', CODEX_ASK_CHOICES)],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_ASK_CHOICES)],
        allowFullAccess: true,
      }),
    ).toEqual({ optionId: 'mode', value: 'danger-full-access-ask' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: [modeSelect('danger-full-access-ask', CODEX_ASK_CHOICES)],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_CHOICES)],
        allowFullAccess: true,
      }),
    ).toEqual({ optionId: 'mode', value: 'agent' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: [modeSelect('danger-full-access-ask', CODEX_ASK_CHOICES)],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_ASK_CHOICES)],
        allowFullAccess: false,
      }),
    ).toEqual({ optionId: 'mode', value: 'agent' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'codex',
        parentConfig: [modeSelect('danger-full-access-ask', CODEX_ASK_CHOICES)],
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
        allowFullAccess: true,
      }),
    ).toEqual({ optionId: 'mode', value: 'auto' })

    // Workflow task capture never escalates an asking danger-full-access-ask origin to full-access.
    const captured = captureTaskPermissionFromConfig('codex', [
      modeSelect('danger-full-access-ask', CODEX_ASK_CHOICES),
    ])
    expect(captured).toEqual({
      source: 'inherited',
      level: 'auto',
      agentId: 'codex',
      mode: 'danger-full-access-ask',
    })
    expect(
      resolveWorkflowStepPermission({
        policy: captured,
        targetAgentId: 'claude-code',
        targetConfig: [modeSelect('default', CLAUDE_CHOICES)],
        allowFullAccess: true,
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({
        policy: captured,
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_ASK_CHOICES)],
        allowFullAccess: false,
      }),
    ).toEqual({ mode: { optionId: 'mode', value: 'agent' }, fullAccess: false })

    // "Always allow in this session" offers upgrading to agent-full-access when allowed and
    // returns null when full access is disabled (never downgrading to agent).
    const plainTool = {
      agentId: 'codex' as const,
      origin: 'user',
      config: [modeSelect('danger-full-access-ask', CODEX_ASK_CHOICES)],
      hasRoutineScope: false,
      isPlainToolRequest: true,
      toolKind: 'execute' as const,
      risk: 'safe' as const,
      heuristicRisky: false,
      options: [{ id: 'allow_once', kind: 'allow_once' as const }],
    }
    expect(resolveSessionAlwaysAllowAction({ ...plainTool, allowFullAccess: true })).toEqual({
      kind: 'mode',
      optionId: 'mode',
      value: 'agent-full-access',
    })
    expect(resolveSessionAlwaysAllowAction({ ...plainTool, allowFullAccess: false })).toBeNull()
  })

  it('narrowTaskPermissionPolicy never widens null or unranked bases and preserves unranked agentId/mode', () => {
    const cap = (c: 'read-only' | 'ask' | 'accept-edits' | 'auto') => ({
      level: stepPermissionCapMode(c),
      ...(c === 'read-only' ? { readOnly: true } : {}),
    })

    // 1. Null base + non-read-only ceiling records only `ceiling` (level stays null) so it
    //    never turns into a granted mode on Claude Code or Codex.
    const nullAuto = narrowTaskPermissionPolicy(null, cap('auto'))
    expect(nullAuto).toEqual({ source: 'explicit', level: null, ceiling: 'auto' })
    expect(isTaskPermissionPolicy(nullAuto)).toBe(true)
    expect(isTaskPermissionPolicy({ source: 'explicit', level: null, ceiling: 'invalid' })).toBe(
      false,
    )
    expect(
      resolveWorkflowStepPermission({ policy: nullAuto, targetAgentId: 'claude-code' }),
    ).toEqual({ mode: null, fullAccess: false })
    expect(resolveWorkflowStepPermission({ policy: nullAuto, targetAgentId: 'codex' })).toEqual({
      mode: null,
      fullAccess: false,
    })

    // 2. Unranked base (OpenCode plan) preserves agentId and mode under every ceiling and never
    //    widens on same-harness or cross-harness steps.
    const opencodePlan = explicitTaskPermission({ agentId: 'opencode', mode: 'plan' })
    expect(opencodePlan).toEqual({
      source: 'explicit',
      level: null,
      agentId: 'opencode',
      mode: 'plan',
    })
    const planCapAsk = narrowTaskPermissionPolicy(opencodePlan, cap('ask'))
    expect(planCapAsk).toEqual({
      source: 'explicit',
      level: null,
      agentId: 'opencode',
      mode: 'plan',
      ceiling: 'ask',
    })
    expect(
      resolveWorkflowStepPermission({ policy: planCapAsk, targetAgentId: 'opencode' }),
    ).toEqual({ mode: { optionId: 'mode', value: 'plan' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({ policy: planCapAsk, targetAgentId: 'claude-code' }),
    ).toEqual({ mode: null, fullAccess: false })

    const planCapAuto = narrowTaskPermissionPolicy(opencodePlan, cap('auto'))
    expect(planCapAuto).toEqual({
      source: 'explicit',
      level: null,
      agentId: 'opencode',
      mode: 'plan',
      ceiling: 'auto',
    })
    expect(
      resolveWorkflowStepPermission({ policy: planCapAuto, targetAgentId: 'opencode' }),
    ).toEqual({ mode: { optionId: 'mode', value: 'plan' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({ policy: planCapAuto, targetAgentId: 'claude-code' }),
    ).toEqual({ mode: null, fullAccess: false })

    const planCapReadOnly = narrowTaskPermissionPolicy(opencodePlan, cap('read-only'))
    expect(planCapReadOnly).toEqual({
      source: 'explicit',
      level: null,
      agentId: 'opencode',
      mode: 'plan',
      ceiling: 'ask',
      readOnly: true,
    })
    expect(
      resolveWorkflowStepPermission({ policy: planCapReadOnly, targetAgentId: 'opencode' }),
    ).toEqual({ mode: { optionId: 'mode', value: 'plan' }, fullAccess: false })
    expect(
      resolveWorkflowStepPermission({ policy: planCapReadOnly, targetAgentId: 'claude-code' }),
    ).toEqual({ mode: { optionId: 'mode', value: 'default' }, fullAccess: false })

    // 3. Repeated narrowing on a ceiling-only or unranked policy only narrows, never widens.
    expect(narrowTaskPermissionPolicy(planCapAsk, cap('auto'))).toEqual(planCapAsk)
    expect(narrowTaskPermissionPolicy(nullAuto, cap('accept-edits'))).toEqual({
      source: 'explicit',
      level: null,
      ceiling: 'accept-edits',
    })

    // 4. An unranked full-access mode (`yolo`) is not carried over when capped below full-access.
    const unrankedYolo = explicitTaskPermission({ agentId: 'opencode', mode: 'yolo' })
    const yoloCapped = narrowTaskPermissionPolicy(unrankedYolo, cap('auto'))
    expect(
      resolveWorkflowStepPermission({ policy: yoloCapped, targetAgentId: 'opencode' }),
    ).toEqual({ mode: null, fullAccess: false })

    // 5. effectiveTaskPermissionLevel respects ceiling and readOnly without widening.
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'claude-code',
        config: [modeSelect('default', CLAUDE_CHOICES)],
        policy: nullAuto,
      }),
    ).toBe('ask')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'claude-code',
        config: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        policy: nullAuto,
      }),
    ).toBe('auto')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'claude-code',
        policy: nullAuto,
      }),
    ).toBeNull()
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'opencode',
        config: [modeSelect('build', ['plan', 'build'])],
        policy: { source: 'explicit', level: null, ceiling: 'ask' },
      }),
    ).toBe('ask')
    expect(
      effectiveTaskPermissionLevel({
        agentId: 'opencode',
        config: [modeSelect('build', ['plan', 'build'])],
        policy: { source: 'explicit', level: null, readOnly: true },
      }),
    ).toBe('ask')
  })

  it('ranks Factory Droid autonomy_level modes conservatively without elevating auto-high to Full access (#12895)', () => {
    const DROID_CHOICES = ['spec', 'normal', 'auto-low', 'auto-medium', 'auto-high']
    const droidSelect = (value: string) => modeSelect(value, DROID_CHOICES, DROID_MODE_OPTION_ID)

    expect(isRankedHarness('droid')).toBe(true)
    expect(modeOptionIdFor('droid')).toBe('autonomy_level')
    expect(modeOptionIdFor('droid~work')).toBe('autonomy_level')
    expect(fullAccessModeId('droid')).toBeNull()
    expect(isFullAccessMode('auto-high')).toBe(false)
    expect(isPlanMode('droid', 'spec')).toBe(true)
    expect(isPlanMode('droid', 'normal')).toBe(false)

    expect(permissionModeRank('droid', 'spec')).toBe(1)
    expect(permissionModeRank('droid', 'normal')).toBe(1)
    expect(permissionModeRank('droid', 'auto-low')).toBe(2)
    expect(permissionModeRank('droid', 'auto-medium')).toBe(2)
    expect(permissionModeRank('droid', 'auto-high')).toBe(3)
    expect(permissionModeRank('droid', 'unknown-autonomy')).toBeNull()

    expect(effectiveModeOf('droid', [droidSelect('spec')])).toEqual({
      optionId: 'autonomy_level',
      value: 'spec',
      planning: true,
    })
    expect(effectiveModeOf('droid', [droidSelect('auto-high')])).toEqual({
      optionId: 'autonomy_level',
      value: 'auto-high',
      planning: false,
    })

    // Cross-harness alias normalization never elevates auto-high to Full access.
    expect(normalizeModeAlias('droid', 'ask')).toBe('normal')
    expect(normalizeModeAlias('droid', 'accept-edits')).toBe('auto-medium')
    expect(normalizeModeAlias('droid', 'auto')).toBe('auto-high')
    expect(normalizeModeAlias('droid', 'full-access')).toBe('full-access')
    expect(normalizeModeAlias('droid', 'spec')).toBe('spec')
    expect(normalizeModeAlias('droid', 'auto-high')).toBe('auto-high')

    // Bot ceiling checks keep read/write/commands boundaries intact.
    expect(botModeAllowedByCeiling('droid', 'spec', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('droid', 'normal', 'read')).toBe(true)
    expect(botModeAllowedByCeiling('droid', 'auto-low', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('droid', 'auto-medium', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('droid', 'auto-high', 'read')).toBe(false)
    expect(botModeAllowedByCeiling('droid', 'auto-low', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('droid', 'auto-medium', 'write')).toBe(true)
    expect(botModeAllowedByCeiling('droid', 'auto-high', 'write')).toBe(false)
    expect(botModeAllowedByCeiling('droid', 'auto-high', 'commands')).toBe(true)

    // Task policy capture & workflow resolution clamp spec to ask and cap full-access at auto-high.
    expect(captureTaskPermissionFromConfig('droid', [droidSelect('spec')])).toEqual({
      source: 'inherited',
      level: 'ask',
      agentId: 'droid',
    })
    expect(captureTaskPermissionFromConfig('droid', [droidSelect('auto-high')])).toEqual({
      source: 'inherited',
      level: 'auto',
      agentId: 'droid',
      mode: 'auto-high',
    })
    expect(explicitTaskPermission({ agentId: 'droid', mode: 'spec' })).toEqual({
      source: 'explicit',
      level: 'ask',
      agentId: 'droid',
    })
    expect(
      resolveWorkflowStepPermission({
        policy: { source: 'explicit', level: 'full-access' },
        targetAgentId: 'droid',
        targetConfig: [droidSelect('normal')],
      }),
    ).toEqual({
      mode: { optionId: 'autonomy_level', value: 'auto-high' },
      fullAccess: false,
    })
    expect(
      resolveWorkflowStepPermission({
        policy: { source: 'explicit', level: 'ask' },
        targetAgentId: 'droid',
        targetConfig: [droidSelect('auto-high')],
      }),
    ).toEqual({
      mode: { optionId: 'autonomy_level', value: 'normal' },
      fullAccess: false,
    })

    // Parent inheritance uses autonomy_level and never widens beyond parent rank.
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'droid',
        parentConfig: [droidSelect('auto-high')],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('read-only', CODEX_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'agent' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'droid',
        parentConfig: [droidSelect('spec')],
        targetAgentId: 'codex',
        targetConfig: [modeSelect('agent', CODEX_CHOICES)],
      }),
    ).toEqual({ optionId: 'mode', value: 'read-only' })
    expect(
      resolveInheritedParentMode({
        parentAgentId: 'claude-code',
        parentConfig: [modeSelect('bypassPermissions', CLAUDE_CHOICES)],
        targetAgentId: 'droid',
        targetConfig: [droidSelect('normal')],
      }),
    ).toEqual({ optionId: 'autonomy_level', value: 'auto-high' })

    // Session always-allow upgrades normal to auto-high via autonomy_level and stops at auto-high.
    const allowOnceAndReject = [
      { id: 'allow-once', kind: 'allow_once' as const },
      { id: 'reject-once', kind: 'reject_once' as const },
    ]
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'droid',
        origin: 'user',
        config: [droidSelect('normal')],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toEqual({ kind: 'mode', optionId: 'autonomy_level', value: 'auto-high' })
    expect(
      resolveSessionAlwaysAllowAction({
        agentId: 'droid',
        origin: 'user',
        config: [droidSelect('auto-high')],
        hasRoutineScope: false,
        isPlainToolRequest: true,
        toolKind: 'execute',
        risk: 'safe',
        heuristicRisky: false,
        options: allowOnceAndReject,
      }),
    ).toBeNull()
  })
})

describe.each(['qoder', 'qoder-cn'] as const)('Qoder permissions for %s', (targetAgentId) => {
  const choices = ['default', 'dontAsk', 'acceptEdits', 'auto', 'yolo']
  const targetConfig = [modeSelect('default', choices, '__mode')]
  it.each([
    ['full-access', 'yolo', true],
    ['auto', 'auto', true],
    ['accept-edits', 'acceptEdits', true],
    ['ask', 'default', true],
    ['full-access', 'auto', false],
  ] as const)('maps %s to %s', (level, value, allowFullAccess) => {
    expect(
      resolveWorkflowStepPermission({
        targetAgentId,
        targetConfig,
        allowFullAccess,
        policy: { source: 'explicit', level },
      }),
    ).toEqual({ mode: { optionId: '__mode', value }, fullAccess: value === 'yolo' })
  })

  it('maps read-only to default before the agent connects', () => {
    expect(
      resolveWorkflowStepPermission({
        targetAgentId,
        policy: { source: 'explicit', level: 'full-access', readOnly: true },
      }).mode,
    ).toEqual({ optionId: '__mode', value: 'default' })
  })

  it.each(['yolo', 'auto', 'acceptEdits', 'dontAsk', 'unknown'])(
    'inherits %s by rank across editions',
    (mode) => {
      const parentAgentId = targetAgentId === 'qoder' ? 'qoder-cn' : 'qoder'
      const parentConfig = [modeSelect(mode, choices, '__mode')]
      expect(
        resolveInheritedParentMode({
          parentAgentId,
          parentConfig,
          targetAgentId,
          targetConfig: [modeSelect('default', choices)],
        }),
      ).toEqual({
        optionId: 'mode',
        value: ['dontAsk', 'unknown'].includes(mode) ? 'default' : mode,
      })
    },
  )
})

it('strips forged read-only step approvals', () => {
  expect(
    stripReservedPermissionOptions([{ id: '__kettu_allow_read_only__' }, { id: 'once' }]),
  ).toEqual([{ id: 'once' }])
})

it('keeps Kimi auto and yolo at Full access across helpers', () => {
  expect(isFullAccessMode('auto', 'kimi')).toBe(true)
  expect(isFullAccessMode('yolo', 'kimi')).toBe(true)
  expect(isFullAccessMode('auto', 'claude-code')).toBe(false)
  expect(isFullAccessMode('yolo', 'zcode')).toBe(true)
  expect(isFullAccessMode('yolo')).toBe(true)

  expect(botModeAllowedByCeiling('kimi', 'auto', 'read')).toBe(false)
  expect(botModeAllowedByCeiling('kimi', 'auto', 'write')).toBe(false)
  expect(botModeAllowedByCeiling('kimi', 'auto', 'commands')).toBe(false)
  expect(botModeAllowedByCeiling('kimi', 'auto', 'full')).toBe(true)

  expect(botModeAllowedByCeiling('kimi', 'yolo', 'read')).toBe(false)
  expect(botModeAllowedByCeiling('kimi', 'yolo', 'write')).toBe(false)
  expect(botModeAllowedByCeiling('kimi', 'yolo', 'commands')).toBe(false)
  expect(botModeAllowedByCeiling('kimi', 'yolo', 'full')).toBe(true)

  const kimiPendingAuto: ConfigOption = {
    ...modeSelect('default', ['default', 'plan', 'yolo', 'auto']),
    pending: { value: 'auto', wait: 'turn' },
  }
  const kimiPendingYolo: ConfigOption = {
    ...modeSelect('default', ['default', 'plan', 'yolo', 'auto']),
    pending: { value: 'yolo', wait: 'turn' },
  }
  expect(effectiveModeOf('kimi', [kimiPendingAuto])?.value).toBe('auto')
  expect(effectiveModeOf('kimi', [kimiPendingYolo])?.value).toBe('yolo')

  const kimiConfig = [modeSelect('default', ['default', 'plan', 'yolo', 'auto'])]
  const inherited = {
    parentAgentId: 'kimi' as const,
    parentConfig: [modeSelect('auto', ['default', 'yolo', 'auto'])],
    targetAgentId: 'kimi~work' as const,
    targetConfig: kimiConfig,
  }
  expect(
    resolveInheritedParentMode({
      ...inherited,
      targetConfig: [
        { ...modeSelect('plain', ['plain', 'auto']), category: 'other' },
        modeSelect('default', ['default', 'auto'], '__mode'),
      ],
    }),
  ).toEqual({ optionId: '__mode', value: 'auto' })
  expect(resolveInheritedParentMode({ ...inherited, allowFullAccess: false })).toBeNull()
  expect(resolveInheritedParentMode({ ...inherited, allowFullAccess: true })).toEqual({
    optionId: 'mode',
    value: 'auto',
  })
  expect(
    resolveWorkflowStepPermission({
      policy: {
        source: 'inherited',
        level: null,
        agentId: 'kimi',
        mode: 'auto',
        ceiling: 'auto',
      },
      targetAgentId: 'kimi',
      targetConfig: kimiConfig,
    }),
  ).toEqual({ mode: { optionId: 'mode', value: 'auto' }, fullAccess: false })
  expect(
    resolveWorkflowStepPermission({
      policy: { source: 'inherited', level: null, agentId: 'kimi', mode: 'auto' },
      targetAgentId: 'kimi',
      targetConfig: kimiConfig,
      allowFullAccess: false,
    }),
  ).toEqual({ mode: null, fullAccess: false })
  expect(
    resolveWorkflowStepPermission({
      policy: {
        source: 'inherited',
        level: null,
        agentId: 'kimi',
        mode: 'yolo',
        ceiling: 'auto',
      },
      targetAgentId: 'kimi',
      targetConfig: kimiConfig,
    }),
  ).toEqual({ mode: { optionId: 'mode', value: 'yolo' }, fullAccess: false })
})

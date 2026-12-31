import { describe, expect, it } from 'vitest'
import type { HostBridgeTarget, RemoteAgentCatalog } from '@shared/host-dispatch'
import {
  effectiveTaskPermissionLevel,
  needsStepDefaultPermissionFallback,
  resolveStepEffectivePermission,
  resolveWorkflowStepPermission,
  type TaskPermissionPolicy,
} from '@shared/permission-modes'
import type { AgentId } from '@shared/thread'
import { parseWorkflow } from './format'
import { buildRemoteCreateParams, resolveRemoteProject, resolveStepHostTarget } from './remote'

describe('remote workflow step permissions', () => {
  const step = parseWorkflow(`format: 2
name: Audit
steps:
  - id: check
    name: Check
    prompt: Check the file
    next: done
`).workflow!.steps[0]!

  it('does not wait for an offline host from an ignored workflow pin', () => {
    const task = { pins: {}, projectPath: '/repo', ignoredWorkflowPins: [step.id] }
    const pinned = {
      agentId: 'codex',
      model: null,
      effort: null,
      host: 'away',
      project: 'old',
    } as const
    const result = resolveStepHostTarget({
      task,
      step,
      workflowPins: { [step.id]: pinned },
      hasRemote: true,
      selfHostId: 'here',
      selfHostName: 'Here',
      targets: [],
      fetchedAt: 1,
      now: 2,
      ttlMs: 100,
    })
    expect(result.kind).toBe('local')
  })

  function create(
    agentId: AgentId,
    permission: TaskPermissionPolicy | null,
    catalog: RemoteAgentCatalog | null = null,
    replacementMode?: string | null,
  ) {
    return buildRemoteCreateParams({
      step,
      pick: { agentId, model: null, effort: null },
      projectPath: '/repo',
      permission,
      replacementMode,
      catalog,
      promptText: step.prompt,
      title: step.name,
      selfHostId: 'local',
      coordinatorName: 'Local',
      originSessionId: 'origin',
    })
  }

  it('caps a Droid Medium handover at the native Low task choice', () => {
    const policy = {
      source: 'explicit',
      agentId: 'droid',
      level: 'accept-edits',
      mode: 'auto-low',
    } as const
    expect(create('droid', policy, null, 'auto-medium').options?.autonomy_level).toBe('auto-low')
  })

  // v0.2.17 mapped known tiers, kept native choices on their own harness and used a
  // configured default only on the local machine. Goose has no mode option in this fixture.
  const ranked = {
    'claude-code': {
      'accept-edits': 'acceptEdits',
      auto: 'auto',
      'full-access': 'bypassPermissions',
    },
    codex: { 'accept-edits': 'workspace-write', auto: 'agent', 'full-access': 'agent-full-access' },
  }
  const targets = ['claude-code', 'codex', 'opencode', 'kimi', 'goose'] as const
  it.each([
    ['claude-code', 'auto', 'auto'],
    ['claude-code', 'acceptEdits', 'accept-edits'],
    ['claude-code', 'bypassPermissions', 'full-access'],
    ['codex', 'workspace-write', 'accept-edits'],
    ['opencode', 'build', null],
    ['kimi', 'default', null],
    ['kimi', 'auto', null],
    ['kimi', 'yolo', null],
    ['cline', 'act', null],
    ['goose', null, null],
  ] as const)('matches v0.2.17 local and remote steps from %s %s', (agentId, mode, level) => {
    const saved = mode ? ({ source: 'inherited', agentId, mode, level } as const) : null
    for (const target of targets) {
      const modes = target === 'claude-code' || target === 'codex' ? ranked[target] : null
      const fallback: TaskPermissionPolicy | null =
        modes && needsStepDefaultPermissionFallback(saved, target)
          ? { source: 'inherited', agentId: target, mode: modes.auto, level: 'auto' }
          : null
      for (const ceiling of [null, 'accept-edits'] as const) {
        // All ranked rows are at or above this ceiling. The old engine applied it
        // before local default selection and did not send a local default to a peer.
        const expected = ceiling ?? level
        const native = agentId === target ? mode : null
        const cap = ceiling && { level: ceiling }
        const label = `${target} with ${ceiling ?? 'no ceiling'}`
        const policy = resolveStepEffectivePermission(saved, null, fallback, cap)
        const local = resolveWorkflowStepPermission({
          policy,
          targetAgentId: target,
          ...(target === 'goose' ? { targetConfig: [] } : {}),
        })
        expect(effectiveTaskPermissionLevel({ agentId: target, policy }), label).toBe(
          expected ?? (modes ? 'auto' : null),
        )
        // For capped same-agent steps the fixture starts in the source's native mode.
        const initial = ceiling ? native : null
        expect(local.mode?.value ?? initial, label).toBe(modes ? modes[expected ?? 'auto'] : native)

        const remote = create(target, resolveStepEffectivePermission(saved, null, null, cap))
        expect(remote.permissionMode ?? null, label).toBe(expected)
        const sent = modes && expected ? modes[expected] : ceiling ? null : native
        expect(remote.options?.mode ?? null, label).toBe(sent)
      }
    }
  })

  it.each([
    ['codebuddy', 'acceptEdits', null, 'accept-edits', 'acceptEdits'],
    ['codebuddy', 'default', 'accept-edits', 'ask', 'default'],
    ['codebuddy', 'acceptEdits', 'auto', 'accept-edits', 'acceptEdits'],
    ['codebuddy', 'acceptEdits', 'ask', 'ask', 'default'],
    ['qoder', 'default', null, 'ask', 'default'],
    ['qoder', 'default', 'auto', 'ask', 'default'],
    ['qoder-cn', 'acceptEdits', 'auto', 'accept-edits', 'acceptEdits'],
  ] as const)('restores %s %s within %s', (agentId, mode, ceiling, permissionMode, value) => {
    const saved = { source: 'explicit', level: null, agentId, mode } as const
    const policy = resolveStepEffectivePermission(saved, null, null, ceiling && { level: ceiling })
    expect(needsStepDefaultPermissionFallback(saved, 'codex')).toBe(false)
    expect(policy?.level).toBe(permissionMode)
    const optionId = agentId === 'codebuddy' ? 'mode' : '__mode'
    expect(resolveWorkflowStepPermission({ policy, targetAgentId: agentId }).mode).toEqual({
      optionId,
      value,
    })
    const remote = create(agentId, ceiling ? { ...saved, ceiling } : saved)
    expect(remote.permissionMode).toBe(permissionMode)
    expect(remote.options).toEqual({ [optionId]: value })
  })

  it.each(['auto', 'yolo'])('keeps Kimi %s when the remote menu offers it', (mode) => {
    const policy = { source: 'explicit', agentId: 'kimi', level: null, mode } as const
    const params = create('kimi', policy, {
      agents: [
        {
          id: 'kimi',
          name: 'Kimi',
          harnessId: 'kimi',
          harnessName: 'Kimi',
          status: 'ready',
          offersFullAccess: false,
          modes: [{ id: mode, name: mode, description: '' }],
          models: null,
          efforts: null,
        },
      ],
      roles: [],
    })
    expect(params.options).toEqual({ mode })
    expect(params.permissionMode).toBeUndefined()
  })

  it('maps a saved native choice before sending a step to a different agent', () => {
    const saved = { source: 'explicit', level: null, agentId: 'codebuddy' } as const
    expect(create('codex', { ...saved, mode: 'acceptEdits' })).toMatchObject({
      permissionMode: 'accept-edits',
      options: { mode: 'workspace-write' },
    })
    expect(create('codex', { ...saved, mode: 'default', ceiling: 'auto' })).toMatchObject({
      permissionMode: 'ask',
      options: { mode: 'read-only' },
    })
    expect(create('codex', { ...saved, mode: 'unknown', ceiling: 'auto' })).toMatchObject({
      permissionMode: 'auto',
      options: { mode: 'agent' },
    })
    expect(create('codex', { ...saved, mode: 'bypassPermissions', readOnly: true })).toMatchObject({
      permissionMode: 'ask',
      options: { mode: 'read-only' },
    })
    expect(create('deepseek', { ...saved, mode: 'auto' })).toMatchObject({
      permissionMode: 'accept-edits',
      options: { mode: 'workspace-write' },
    })
    const plan = { ...saved, agentId: 'opencode', mode: 'plan', ceiling: 'auto' } as const
    expect(create('codex', plan)).toMatchObject({
      permissionMode: 'auto',
      options: { mode: 'agent' },
    })
  })
})

function makeTarget(
  projects: HostBridgeTarget['projects'],
  overrides: Partial<HostBridgeTarget> = {},
): HostBridgeTarget {
  return {
    hostId: 'host-mini',
    name: 'mac-mini',
    platform: 'darwin',
    online: true,
    self: false,
    projects,
    agents: [],
    load: null,
    ...overrides,
  }
}

describe('resolveRemoteProject', () => {
  it('blocks with project_unknown instead of falling back to a same-name remote repo when explicit project misses', () => {
    const target = makeTarget([
      { path: '/remote/repo', name: 'repo' },
      { path: '/remote/ios-app', name: 'ios-app' },
    ])

    expect(resolveRemoteProject(target, 'ios-app-typo', '/local/repo')).toEqual({
      blocked: {
        kind: 'project_unknown',
        host: 'mac-mini',
        project: 'ios-app-typo',
      },
    })
  })

  it('blocks with project_unknown instead of returning null when explicit project misses and no same-name repo exists', () => {
    const target = makeTarget([{ path: '/remote/other', name: 'other' }])

    expect(resolveRemoteProject(target, 'missing-repo', '/local/repo')).toEqual({
      blocked: {
        kind: 'project_unknown',
        host: 'mac-mini',
        project: 'missing-repo',
      },
    })
  })

  it('blocks non-absolute relative project paths instead of falling back to local basename', () => {
    const target = makeTarget([{ path: '/remote/repo', name: 'repo' }])

    expect(resolveRemoteProject(target, './repo', '/local/repo')).toEqual({
      blocked: {
        kind: 'project_unknown',
        host: 'mac-mini',
        project: './repo',
      },
    })
    expect(resolveRemoteProject(target, 'apps/ios-app', '/local/repo')).toEqual({
      blocked: {
        kind: 'project_unknown',
        host: 'mac-mini',
        project: 'apps/ios-app',
      },
    })
  })

  it('matches explicit project by exact path, case-insensitive name, or path basename', () => {
    const target = makeTarget([
      { path: '/remote/repo', name: 'repo' },
      { path: '/srv/services/mobile-client', name: 'iOS App' },
      { path: 'C:\\Work\\WinTool\\', name: 'Windows Tool' },
    ])

    expect(resolveRemoteProject(target, '/srv/services/mobile-client', '/local/repo')).toEqual({
      projectPath: '/srv/services/mobile-client',
    })
    expect(resolveRemoteProject(target, '  /srv/services/mobile-client  ', '/local/repo')).toEqual({
      projectPath: '/srv/services/mobile-client',
    })
    expect(resolveRemoteProject(target, 'ios app', '/local/repo')).toEqual({
      projectPath: '/srv/services/mobile-client',
    })
    expect(resolveRemoteProject(target, 'MOBILE-CLIENT', '/local/repo')).toEqual({
      projectPath: '/srv/services/mobile-client',
    })
    expect(resolveRemoteProject(target, 'wintool', '/local/repo')).toEqual({
      projectPath: 'C:\\Work\\WinTool\\',
    })
  })

  it('passes through explicit absolute paths across Unix, home, Windows drive, and UNC forms', () => {
    const target = makeTarget([{ path: '/remote/repo', name: 'repo' }])

    expect(resolveRemoteProject(target, '/srv/unregistered', '/local/repo')).toEqual({
      projectPath: '/srv/unregistered',
    })
    expect(resolveRemoteProject(target, '~/work/unregistered', '/local/repo')).toEqual({
      projectPath: '~/work/unregistered',
    })
    expect(resolveRemoteProject(target, 'D:\\repos\\unregistered', '/local/repo')).toEqual({
      projectPath: 'D:\\repos\\unregistered',
    })
    expect(resolveRemoteProject(target, '\\\\fileserver\\share\\repo', '/local/repo')).toEqual({
      projectPath: '\\\\fileserver\\share\\repo',
    })
  })

  it('falls back to matching local project basename (or null) only when project is omitted or blank', () => {
    const withMatch = makeTarget([{ path: '/remote/repo', name: 'repo' }])
    const withoutMatch = makeTarget([{ path: '/remote/other', name: 'other' }])

    expect(resolveRemoteProject(withMatch, null, '/local/repo')).toEqual({
      projectPath: '/remote/repo',
    })
    expect(resolveRemoteProject(withMatch, '   ', '/local/repo')).toEqual({
      projectPath: '/remote/repo',
    })
    expect(resolveRemoteProject(withoutMatch, null, '/local/repo')).toEqual({
      projectPath: null,
    })
  })
})

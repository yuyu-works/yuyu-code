import { describe, expect, it } from 'vitest'
import type { HostBridgeTarget, RemoteAgentCatalog } from '@shared/host-dispatch'
import type { TaskPermissionPolicy } from '@shared/permission-modes'
import type { AgentId } from '@shared/thread'
import { parseWorkflow } from './format'
import { buildRemoteCreateParams, resolveRemoteProject } from './remote'

describe('remote workflow step permissions', () => {
  const step = parseWorkflow(`format: 2
name: Audit
steps:
  - id: check
    name: Check
    prompt: Check the file
    next: done
`).workflow!.steps[0]!

  function create(
    agentId: AgentId,
    permission: TaskPermissionPolicy,
    catalog: RemoteAgentCatalog | null = null,
  ) {
    return buildRemoteCreateParams({
      step,
      pick: { agentId, model: null, effort: null },
      projectPath: '/repo',
      permission,
      catalog,
      promptText: step.prompt,
      title: step.name,
      selfHostId: 'local',
      coordinatorName: 'Local',
      originSessionId: 'origin',
    })
  }

  it.each([
    ['codebuddy', 'default', 'accept-edits', 'ask', 'default'],
    ['codebuddy', 'acceptEdits', 'auto', 'accept-edits', 'acceptEdits'],
    ['codebuddy', 'acceptEdits', 'ask', 'ask', 'default'],
    ['qoder', 'default', 'auto', 'ask', 'default'],
    ['qoder-cn', 'acceptEdits', 'auto', 'accept-edits', 'acceptEdits'],
  ] as const)('sends %s %s within %s', (agentId, mode, ceiling, permissionMode, value) => {
    const params = create(agentId, { source: 'explicit', level: null, agentId, mode, ceiling })
    expect(params.permissionMode).toBe(permissionMode)
    expect(params.options).toEqual({ [agentId === 'codebuddy' ? 'mode' : '__mode']: value })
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
    expect(params).toMatchObject({ permissionMode: 'full-access', options: { mode } })
  })

  it('maps a saved native choice before sending a step to a different agent', () => {
    const saved = { source: 'explicit', level: null, agentId: 'codebuddy' } as const
    expect(create('codex', { ...saved, mode: 'acceptEdits' })).toMatchObject({
      permissionMode: 'accept-edits',
      options: { mode: 'workspace-write' },
    })
    for (const mode of ['default', 'unknown']) {
      expect(create('codex', { ...saved, mode, ceiling: 'auto' })).toMatchObject({
        permissionMode: 'ask',
        options: { mode: 'read-only' },
      })
    }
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
      permissionMode: 'ask',
      options: { mode: 'read-only' },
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

import { describe, expect, it } from 'vitest'
import { isOtherHostMethod } from './host-sessions'
import {
  evaluateTeamExecutionSupport,
  excludedPersonalState,
  intersectTeamPermissions,
  normalizeTeamApiEndpoint,
  TEAM_FORBIDDEN_CAPABILITIES,
  teamAttemptBranchName,
  validateTeamModelDestination,
  type TeamPolicyLimits,
} from './team-isolation'

function basePolicy(overrides: Partial<TeamPolicyLimits> = {}): TeamPolicyLimits {
  return {
    policyVersion: 'v1',
    expiresAt: Date.now() + 60_000,
    maxLevel: 'commands',
    allowedHarnesses: ['pi'],
    allowedApiOrigins: ['http://10.0.1.50:8080', 'https://llm.corp.internal:8443'],
    allowNetworkEgress: true,
    allowWorktreeWrite: true,
    allowShellCommands: true,
    ...overrides,
  }
}

describe('team isolation permission intersection', () => {
  it('takes the minimum across team policy, project role, project policy, local binding, user choice, and adapter', () => {
    const res = intersectTeamPermissions({
      teamPolicy: basePolicy({ maxLevel: 'commands' }),
      projectRole: 'member',
      projectMaxLevel: 'write',
      localBindingMaxLevel: 'commands',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    expect(res.effectiveLevel).toBe('write')
    expect(res.workspaceAccess).toBe('isolated_worktree_rw')
    expect(res.clampedBy).toEqual(['project_policy'])
    expect(res.commandsRequireConfirmation).toBe(true)
    expect(res.allowAlwaysDisabled).toBe(true)
    expect(res.forbiddenCapabilities).toEqual(TEAM_FORBIDDEN_CAPABILITIES)
  })

  it('defaults user read choice to read_only workspace even when team policy allows commands', () => {
    const res = intersectTeamPermissions({
      teamPolicy: basePolicy({ maxLevel: 'commands' }),
      projectRole: 'lead',
      userChoice: 'read',
      adapterMaxLevel: 'commands',
    })
    expect(res.effectiveLevel).toBe('read')
    expect(res.workspaceAccess).toBe('read_only')
    expect(res.clampedBy).toEqual(['user_choice'])
  })

  it('clamps team policy flags allowWorktreeWrite=false and allowShellCommands=false', () => {
    const noShell = intersectTeamPermissions({
      teamPolicy: basePolicy({ maxLevel: 'commands', allowShellCommands: false }),
      projectRole: 'owner',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    expect(noShell.effectiveLevel).toBe('write')

    const noWrite = intersectTeamPermissions({
      teamPolicy: basePolicy({ maxLevel: 'commands', allowWorktreeWrite: false }),
      projectRole: 'owner',
      userChoice: 'commands',
      adapterMaxLevel: 'commands',
    })
    expect(noWrite.effectiveLevel).toBe('read')
    expect(noWrite.workspaceAccess).toBe('read_only')
  })

  it('fails closed on missing policy, expired policy, non-executing role, or unsupported adapter', () => {
    expect(
      intersectTeamPermissions({
        teamPolicy: null,
        projectRole: 'owner',
        userChoice: 'read',
        adapterMaxLevel: 'commands',
      }).effectiveLevel,
    ).toBe('none')

    expect(
      intersectTeamPermissions({
        now: 1000,
        teamPolicy: basePolicy({ expiresAt: 1000 }),
        projectRole: 'member',
        userChoice: 'read',
        adapterMaxLevel: 'commands',
      }).effectiveLevel,
    ).toBe('none')

    expect(
      intersectTeamPermissions({
        teamPolicy: basePolicy(),
        projectRole: 'viewer',
        userChoice: 'read',
        adapterMaxLevel: 'commands',
      }).effectiveLevel,
    ).toBe('none')

    expect(
      intersectTeamPermissions({
        teamPolicy: basePolicy(),
        projectRole: 'member',
        userChoice: 'read',
        adapterMaxLevel: 'none',
      }).effectiveLevel,
    ).toBe('none')
  })

  it('rejects full-access inputs by failing closed when an invalid level is supplied at runtime', () => {
    const res = intersectTeamPermissions({
      teamPolicy: basePolicy(),
      projectRole: 'owner',
      userChoice: 'full-access' as never,
      adapterMaxLevel: 'commands',
    })
    expect(res.effectiveLevel).toBe('none')
  })
})

describe('team isolation compatibility matrix and hard boundaries', () => {
  const validDest = {
    providerName: 'Corp vLLM',
    protocol: 'chat' as const,
    baseUrl: 'http://10.0.1.50:8080/v1',
    modelId: 'qwen-coder',
    authKind: 'bearer' as const,
    credentialSource: 'member_local_intranet_api' as const,
  }

  it('supports only Linux + pi + direct intranet API + verified Linux sandbox', () => {
    const ok = evaluateTeamExecutionSupport({
      platform: 'linux',
      harnessId: 'pi',
      sandboxBackend: 'linux-unshare',
      teamPolicy: basePolicy(),
      modelDestination: validDest,
    })
    expect(ok).toEqual({
      supported: true,
      mode: 'isolated_auto',
      platform: 'linux',
      harnessId: 'pi',
      sandboxBackend: 'linux-unshare',
    })
  })

  it('marks macOS and Windows explicitly as manual_only', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const res = evaluateTeamExecutionSupport({
        platform,
        harnessId: 'pi',
        sandboxBackend: 'none',
        teamPolicy: basePolicy(),
        modelDestination: validDest,
      })
      expect(res.supported).toBe(false)
      expect(res.mode).toBe('manual_only')
      expect(res.reasonCode).toBe('unsupported_platform')
    }
  })

  it('marks non-verified adapters explicitly as manual_only on Linux', () => {
    for (const harnessId of ['claude-code', 'codex', 'opencode', 'deepseek'] as const) {
      const res = evaluateTeamExecutionSupport({
        platform: 'linux',
        harnessId,
        sandboxBackend: 'linux-unshare',
        teamPolicy: basePolicy({ allowedHarnesses: [harnessId] }),
        modelDestination: validDest,
      })
      expect(res.supported).toBe(false)
      expect(res.mode).toBe('manual_only')
      expect(res.reasonCode).toBe('unsupported_adapter')
    }
  })

  it('fails closed as sandbox_unavailable when Linux namespace sandbox is absent', () => {
    const sandboxRemedy = {
      ...{ kind: 'ubuntu_user_namespaces' as const, affects: 'whole_computer' as const },
      commands: ['sudo apparmor_parser -r /etc/apparmor.d/bwrap'],
    }
    const input = {
      platform: 'linux' as const,
      harnessId: 'pi' as const,
      sandboxBackend: 'none' as const,
      sandboxReason: 'AppArmor restricted userns',
      sandboxRemedy,
      teamPolicy: basePolicy(),
      modelDestination: validDest,
    }
    const res = evaluateTeamExecutionSupport(input)
    expect(res.supported).toBe(false)
    expect(res.mode).toBe('manual_only')
    expect(res.reasonCode).toBe('sandbox_unavailable')
    expect(res.remedy).toEqual(sandboxRemedy)
    // Nothing to run where it would not help.
    const elsewhere = evaluateTeamExecutionSupport({ ...input, platform: 'darwin' })
    expect(elsewhere).not.toHaveProperty('remedy')
  })

  it('enforces hard boundaries against subscription OAuth forwarding, shared keys, and Yuyu servers', () => {
    const oauth = validateTeamModelDestination(
      { ...validDest, credentialSource: 'official_subscription_oauth' },
      basePolicy(),
    )
    expect(oauth.ok).toBe(false)
    if (!oauth.ok) expect(oauth.code).toBe('subscription_not_allowed')

    const sharedKey = validateTeamModelDestination(
      { ...validDest, credentialSource: 'shared_team_key' },
      basePolicy(),
    )
    expect(sharedKey.ok).toBe(false)

    const yuyuProxy = validateTeamModelDestination(
      { ...validDest, credentialSource: 'yuyu_server_proxy' },
      basePolicy(),
    )
    expect(yuyuProxy.ok).toBe(false)

    const yuyuHost = validateTeamModelDestination(
      { ...validDest, baseUrl: 'https://api.code.anzhiyu.com/v1' },
      basePolicy({ allowedApiOrigins: ['https://api.code.anzhiyu.com'] }),
    )
    expect(yuyuHost.ok).toBe(false)

    const unallowlisted = validateTeamModelDestination(
      { ...validDest, baseUrl: 'https://api.openai.com/v1' },
      basePolicy(),
    )
    expect(unallowlisted.ok).toBe(false)
    if (!unallowlisted.ok) expect(unallowlisted.code).toBe('model_destination_not_allowed')

    expect(normalizeTeamApiEndpoint('http://user:pass@10.0.1.50:8080/v1')).toBeNull()
  })

  it('blocks all teamIsolation RPC methods from paired remote devices', () => {
    expect(isOtherHostMethod('teamIsolation.checkSupport')).toBe(false)
    expect(isOtherHostMethod('teamIsolation.previewManifest')).toBe(false)
    expect(isOtherHostMethod('teamIsolation.startRun')).toBe(false)
    expect(isOtherHostMethod('teamIsolation.answerToolConfirmation')).toBe(false)
    expect(isOtherHostMethod('teamIsolation.hold')).toBe(false)
    expect(isOtherHostMethod('teamIsolation.emergencyStop')).toBe(false)
    expect(isOtherHostMethod('teamIsolation.revoke')).toBe(false)
  })

  it('exposes clean excluded personal state and deterministic attempt branch names', () => {
    const excluded = excludedPersonalState()
    expect(Object.values(excluded).every((v) => v === false)).toBe(true)
    expect(teamAttemptBranchName('TASK-42 / Fix Auth', 2)).toBe('team/task-42-fix-auth/attempt-2')
  })
})

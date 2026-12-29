import { describe, expect, it } from 'vitest'
import {
  parseAcknowledgedAlarmId,
  parseActivateProjectResourcesInput,
  parseApproveDeviceInput,
  parseCreateInviteInput,
  parseCreateProjectInput,
  parseCreateTeamInput,
  parseLeaveInput,
  parsePublishResourceInput,
  parseRecoverTeamInput,
  parseRegisterRepoInput,
  parseRemoveOrSuspendInput,
  parseRestoredListArgs,
  parseRestoreMemberInput,
  parseRolledBackItems,
  parseUpdateProjectMetadataInput,
  parseWithdrawResourceInput,
} from './ipc-validate'

const VALID_UUID = '11111111-1111-4111-8111-111111111111'
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222'
const VALID_DIGEST = 'a'.repeat(64)
const VALID_GROUPS = [
  { index: 1, value: 'ABCD' },
  { index: 4, value: 'EFGH' },
  { index: 9, value: 'JKLM' },
  { index: 14, value: 'NPQR' },
]

describe('team IPC field-level validators', () => {
  it('limits a member restoration to the two accounts and their team and server', () => {
    const input = {
      teamId: VALID_UUID,
      instanceId: 'official',
      myAccountId: VALID_UUID_2,
      accountId: VALID_UUID,
    }
    expect(parseRestoreMemberInput({ ...input, role: 'admin', force: true })).toEqual(input)
    for (const key of Object.keys(input)) {
      expect(() => parseRestoreMemberInput({ ...input, [key]: '' })).toThrow(TypeError)
    }
    expect(() => parseRestoreMemberInput({ ...input, accountId: '../members' })).toThrow(TypeError)
  })

  it('requires an explicit leave scope and a separate confirmation', () => {
    const input = {
      teamId: VALID_UUID,
      instanceId: 'inst-1',
      myAccountId: VALID_UUID_2,
      projectId: null,
      confirmedEmptyProjects: null,
    }
    expect(parseLeaveInput(input)).toEqual(input)
    const project = { ...input, projectId: VALID_UUID_2, confirmedEmptyProjects: [] }
    expect(parseLeaveInput(project)).toEqual(project)
    for (const projectId of [undefined, '', '../leave', 0, true]) {
      expect(() => parseLeaveInput({ ...input, projectId })).toThrow(TypeError)
    }
    for (const confirmedEmptyProjects of [undefined, false, 'yes', [1], ['../leave']]) {
      expect(() => parseLeaveInput({ ...input, confirmedEmptyProjects })).toThrow(TypeError)
    }
  })

  it('accepts only a UUID or no value for the current alarm', () => {
    expect(parseAcknowledgedAlarmId(undefined)).toBeUndefined()
    expect(parseAcknowledgedAlarmId(VALID_UUID)).toBe(VALID_UUID)
    for (const value of [true, null, 0, {}, [], '', 'anything']) {
      expect(() => parseAcknowledgedAlarmId(value)).toThrow(TypeError)
    }
  })

  it('validates CreateTeamInput fields and rejects malformed groups or modes', () => {
    const ok = parseCreateTeamInput({
      instanceId: 'inst-1',
      name: 'Mobile',
      recoveryMode: 'members-only',
      recoveryDraftToken: 'draft-1',
      confirmedGroups: VALID_GROUPS,
    })
    expect(ok.name).toBe('Mobile')
    expect(() =>
      parseCreateTeamInput({
        instanceId: 'inst-1',
        name: 'Mobile',
        recoveryMode: 'invalid',
        recoveryDraftToken: 'draft-1',
        confirmedGroups: VALID_GROUPS,
      }),
    ).toThrow(TypeError)
    expect(() =>
      parseCreateTeamInput({
        instanceId: 'inst-1',
        name: 'Mobile',
        recoveryMode: 'members-only',
        recoveryDraftToken: 'draft-1',
        confirmedGroups: [{ index: 1, value: 'ABCD' }],
      }),
    ).toThrow(TypeError)
    expect(() =>
      parseCreateTeamInput({
        instanceId: 'inst-1',
        name: 'Mobile',
        recoveryMode: 'members-only',
        recoveryDraftToken: 'draft-1',
        confirmedGroups: [
          { index: 1, value: 'ABCD' },
          { index: 1, value: 'EFGH' },
          { index: 2, value: 'JKLM' },
          { index: 3, value: 'NPQR' },
        ],
      }),
    ).toThrow(TypeError)
  })

  it('accepts only the staged device identifier for an owner recovery retry', () => {
    const retry = { teamId: VALID_UUID, retryPending: VALID_UUID_2 }
    expect(parseRecoverTeamInput({ ...retry, body: 'untrusted' })).toEqual(retry)
    expect(() => parseRecoverTeamInput({ ...retry, retryPending: 'stale' })).toThrow(TypeError)
  })

  it('takes no request to recover a team without a new recovery code', () => {
    const asked = { teamId: VALID_UUID, recoveryCode: 'YTRK-OLD' }
    const fresh = { newRecoveryDraftToken: 'draft-1', confirmedGroups: VALID_GROUPS }
    expect(parseRecoverTeamInput({ ...asked, ...fresh })).toEqual({ ...asked, ...fresh })
    expect(() => parseRecoverTeamInput(asked)).toThrow(TypeError)
    expect(() => parseRecoverTeamInput({ ...asked, newRecoveryDraftToken: 'draft-1' })).toThrow(
      TypeError,
    )
    expect(() => parseRecoverTeamInput({ ...asked, confirmedGroups: VALID_GROUPS })).toThrow(
      TypeError,
    )
  })

  it('validates CreateInviteInput, approveDeviceRequest, and removeOrSuspendMember', () => {
    expect(
      parseCreateInviteInput({ teamId: VALID_UUID, targetAccountId: VALID_UUID_2 }).teamId,
    ).toBe(VALID_UUID)
    expect(() => parseCreateInviteInput({ teamId: 'not-a-uuid' })).toThrow(TypeError)
    expect(() =>
      parseCreateInviteInput({ teamId: VALID_UUID, targetAccountId: 'not-a-uuid' }),
    ).toThrow(TypeError)

    expect(
      parseApproveDeviceInput({
        teamId: VALID_UUID,
        requestId: VALID_UUID_2,
        method: 'admin-sas',
        confirmedSafetyCodeGroups: ['12345', '67890', '54321'],
      }),
    ).toMatchObject({ method: 'admin-sas', projectId: null })
    expect(() =>
      parseApproveDeviceInput({
        teamId: VALID_UUID,
        requestId: VALID_UUID_2,
        method: 'admin-sas',
        projectId: 'not-a-uuid',
      }),
    ).toThrow(TypeError)
    expect(() =>
      parseApproveDeviceInput({
        teamId: VALID_UUID,
        requestId: VALID_UUID_2,
        method: 'admin-sas',
        confirmedSafetyCodeGroups: ['12345', 'abcde', '54321'],
      }),
    ).toThrow(TypeError)
    expect(() =>
      parseApproveDeviceInput({
        teamId: VALID_UUID,
        requestId: VALID_UUID_2,
        method: 'skip',
      }),
    ).toThrow(TypeError)

    expect(
      parseRemoveOrSuspendInput({
        teamId: VALID_UUID,
        accountId: VALID_UUID_2,
        action: 'remove',
        force: true,
      }).force,
    ).toBe(true)
    expect(() =>
      parseRemoveOrSuspendInput({
        teamId: VALID_UUID,
        accountId: VALID_UUID_2,
        action: 'remove',
        force: 'yes',
      }),
    ).toThrow(TypeError)
  })

  it('bounds project metadata updates to a project and its UTF-8 fields', () => {
    const input = { teamId: VALID_UUID, projectId: VALID_UUID_2, name: 'Editor' }
    expect(parseUpdateProjectMetadataInput({ ...input, version: 8 })).toEqual(input)
    const full = { ...input, name: 'a'.repeat(128), description: 'b'.repeat(2048) }
    expect(parseUpdateProjectMetadataInput(full)).toEqual(full)
    for (const change of [
      { teamId: '../team' },
      { projectId: undefined },
      { projectId: '../project' },
      { name: '   ' },
      { name: '\u00e9'.repeat(65) },
      { description: '\u00e9'.repeat(1025) },
      { description: true },
    ]) {
      expect(() => parseUpdateProjectMetadataInput({ ...input, ...change })).toThrow(TypeError)
    }
  })

  it('requires an explicit scope and a valid restored list for it', () => {
    for (const [teamId, projectId, kind] of [
      [VALID_UUID, VALID_UUID_2, 'activations'],
      [VALID_UUID, VALID_UUID_2, 'withdrawals'],
      [VALID_UUID, null, 'withdrawals'],
    ]) {
      expect(parseRestoredListArgs(teamId, projectId, kind)).toEqual([teamId, projectId, kind])
    }
    for (const [teamId, projectId, kind] of [
      ['../team', VALID_UUID_2, 'withdrawals'],
      [VALID_UUID, '../project', 'withdrawals'],
      [VALID_UUID, undefined, 'withdrawals'],
      [VALID_UUID, '', 'withdrawals'],
      [VALID_UUID, null, 'activations'],
      [VALID_UUID, VALID_UUID_2, 'repo'],
    ]) {
      expect(() => parseRestoredListArgs(teamId, projectId, kind)).toThrow(TypeError)
    }
  })

  it('requires a valid scope, explicit action and published version to rebuild a list', () => {
    const rebuild = { action: 'rebuild', kind: 'activations', publishedVersion: 3 }
    expect(parseRestoredListArgs(VALID_UUID, VALID_UUID_2, rebuild)).toEqual([
      VALID_UUID,
      VALID_UUID_2,
      'activations',
      3,
    ])
    expect(parseRestoredListArgs(VALID_UUID, null, { ...rebuild, kind: 'withdrawals' })).toEqual([
      VALID_UUID,
      null,
      'withdrawals',
      3,
    ])
    expect(() => parseRestoredListArgs(VALID_UUID, null, rebuild)).toThrow(TypeError)
    for (const publishedVersion of [0, -1, 0.5, 2 ** 53, '1', null, undefined]) {
      const input = { ...rebuild, publishedVersion }
      expect(() => parseRestoredListArgs(VALID_UUID, VALID_UUID_2, input)).toThrow(TypeError)
    }
    const invalid = [{ action: undefined }, { action: 'save' }, { kind: 'repo' }, { entries: [] }]
    for (const extra of invalid) {
      const input = { ...rebuild, ...extra }
      expect(() => parseRestoredListArgs(VALID_UUID, VALID_UUID_2, input)).toThrow(TypeError)
    }
  })

  it('validates project, repo, resource publish, activate entries, and withdrawal payloads', () => {
    expect(
      parseCreateProjectInput({
        teamId: VALID_UUID,
        name: 'App',
        enableProjectRecovery: false,
      }).name,
    ).toBe('App')
    expect(() =>
      parseCreateProjectInput({
        teamId: VALID_UUID,
        name: 'App',
        enableProjectRecovery: 'true',
      }),
    ).toThrow(TypeError)

    expect(
      parseRegisterRepoInput({
        teamId: VALID_UUID,
        projectId: VALID_UUID_2,
        hostType: 'gitlab',
        remoteUrl: 'https://git.example.com/org/repo',
      }).hostType,
    ).toBe('gitlab')
    expect(() =>
      parseRegisterRepoInput({
        teamId: VALID_UUID,
        projectId: VALID_UUID_2,
        hostType: 'svn',
        remoteUrl: 'https://git.example.com/org/repo',
      }),
    ).toThrow(TypeError)

    expect(
      parsePublishResourceInput({
        teamId: VALID_UUID,
        scope: 'team',
        kind: 'skill',
        name: 'Guide',
        body: 'Hello',
      }).kind,
    ).toBe('skill')
    expect(() =>
      parsePublishResourceInput({
        teamId: VALID_UUID,
        scope: 'team',
        kind: 'binary',
        name: 'Guide',
        body: 'Hello',
      }),
    ).toThrow(TypeError)

    const activated = parseActivateProjectResourcesInput({
      teamId: VALID_UUID,
      projectId: VALID_UUID_2,
      entries: [
        {
          resourceId: VALID_UUID,
          scope: 'team',
          version: 2,
          digestHex: VALID_DIGEST.toUpperCase(),
        },
      ],
    })
    expect(activated.entries[0]!.digestHex).toBe(VALID_DIGEST)
    expect(() =>
      parseActivateProjectResourcesInput({
        teamId: VALID_UUID,
        projectId: VALID_UUID_2,
        entries: [{ resourceId: VALID_UUID, scope: 'team', version: 0, digestHex: VALID_DIGEST }],
      }),
    ).toThrow(TypeError)
    expect(() =>
      parseActivateProjectResourcesInput({
        teamId: VALID_UUID,
        projectId: VALID_UUID_2,
        entries: [{ resourceId: VALID_UUID, scope: 'team', version: 1, digestHex: 'short' }],
      }),
    ).toThrow(TypeError)

    expect(
      parseWithdrawResourceInput({
        teamId: VALID_UUID,
        scope: 'project',
        projectId: VALID_UUID_2,
        resourceId: VALID_UUID,
        resourceScope: 'team',
        version: 1,
        reason: 'security',
        mode: 'security-stop',
      }).mode,
    ).toBe('security-stop')
    expect(() =>
      parseWithdrawResourceInput({
        teamId: VALID_UUID,
        scope: 'project',
        resourceId: VALID_UUID,
        resourceScope: 'team',
        version: -1,
        reason: 'security',
        mode: 'security-stop',
      }),
    ).toThrow(TypeError)
  })

  it('validates the list of what went back and rejects one that names no older version', () => {
    const item = { kind: 'resource', id: VALID_UUID, projectId: null, known: 2, found: 1 }
    const list = [item, { ...item, kind: 'activations', projectId: VALID_UUID_2, found: 0 }]
    expect(parseRolledBackItems(list.map((i) => ({ ...i, extra: 'dropped' })))).toEqual(list)
    for (const wrong of [
      { kind: 'device' },
      { id: 'not-a-uuid' },
      { projectId: undefined },
      { found: 2 },
      { found: -1 },
      { known: 2.5 },
      { known: '2' },
    ]) {
      expect(() => parseRolledBackItems([{ ...item, ...wrong }])).toThrow(TypeError)
    }
    for (const none of [[], item, null, Array(10_001).fill(item)]) {
      expect(() => parseRolledBackItems(none)).toThrow(TypeError)
    }
  })
})

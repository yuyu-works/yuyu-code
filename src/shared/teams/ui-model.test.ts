import { describe, expect, it } from 'vitest'
import enYuyu from '../locales/en/yuyu.json'
import zhYuyu from '../locales/zh-CN/yuyu.json'
import {
  buildConfirmedGroups,
  isYcrsShareInput,
  recoveryAnswersMatch,
  restoreStep,
  restoreWaitsFor,
  sasGroupsComplete,
  teamSwitcherStatusKind,
} from './ui-model'
import type { PreparedRecoveryCode, TeamSummary } from './types'

function flattenValues(obj: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const value of Object.values(obj)) {
    if (typeof value === 'string') out.push(value)
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...flattenValues(value as Record<string, unknown>))
    }
  }
  return out
}

describe('teamWorkspace UI models & locale invariants', () => {
  it('uses plain user-facing language with zero internal protocol jargon in teamWorkspace copy', () => {
    const allStrings = [
      ...flattenValues(enYuyu.teamWorkspace as unknown as Record<string, unknown>),
      ...flattenValues(zhYuyu.teamWorkspace as unknown as Record<string, unknown>),
    ]
    const forbidden = /\b(HPKE|CBOR|Ed25519|X25519|DEK|epoch|worktree|slug)\b/i
    for (const line of allStrings) {
      expect(line).not.toMatch(forbidden)
    }
  })

  it('enforces exact 4-group recovery code confirmation with no partial or skipped matches', () => {
    const prepared: PreparedRecoveryCode = {
      draftToken: 'draft-1',
      fingerprint: '12345 67890 11111 22222 33333 44444',
      code: 'YTRK-7K9M-3P2Q-8V4X-6N5R-2W8T-4H9J-5C3L-9D7B-6F2G-3Y4K-8M5N-7P2Q-4R9S',
      verifyGroups: [
        { index: 2, expected: '3P2Q' },
        { index: 5, expected: '2W8T' },
        { index: 9, expected: '6F2G' },
        { index: 12, expected: '7P2Q' },
      ],
    }

    expect(recoveryAnswersMatch(null, {})).toBe(false)
    expect(recoveryAnswersMatch(prepared, { 2: '3P2Q', 5: '2W8T', 9: '6F2G' })).toBe(false)
    expect(recoveryAnswersMatch(prepared, { 2: '3p2q', 5: ' 2w8t ', 9: '6F2G', 12: '7P2Q' })).toBe(
      true,
    )
    expect(recoveryAnswersMatch(prepared, { 2: '3P2Q', 5: 'XXXX', 9: '6F2G', 12: '7P2Q' })).toBe(
      false,
    )

    const confirmed = buildConfirmedGroups(prepared, {
      2: '3p2q',
      5: ' 2w8t ',
      9: '6F2G',
      12: '7p2q',
    })
    expect(confirmed).toEqual([
      { index: 2, value: '3P2Q' },
      { index: 5, value: '2W8T' },
      { index: 9, value: '6F2G' },
      { index: 12, value: '7P2Q' },
    ])
  })

  it('requires all 3 five-digit SAS groups and immediately flags YCRS company shares', () => {
    expect(sasGroupsComplete(['12345', '67890', '54321'])).toBe(true)
    expect(sasGroupsComplete(['12345', '67890', ''])).toBe(false)
    expect(sasGroupsComplete(['1234', '67890', '54321'])).toBe(false)

    expect(isYcrsShareInput('YCRS-1234-5678')).toBe(true)
    expect(isYcrsShareInput(' ycrs_abcd ')).toBe(true)
    expect(isYcrsShareInput('YTRK-1234-5678')).toBe(false)

    const summary: TeamSummary = {
      teamId: 't1',
      instanceId: 'i1',
      instanceName: 'Srv',
      instanceOrigin: 'https://srv.example',
      company: true,
      name: 'Team',
      myAccountId: 'u1',
      myRole: 'owner',
      recoveryMode: 'members-only',
      companyRecoveryFingerprint: null,
      memberCount: 2,
      projectCount: 1,
      myDeviceId: 'd1',
      myDeviceFingerprint: '11111 22222',
      myDeviceStatus: 'approved',
      chainSeq: 5,
      keyEpoch: 1,
      rekeyPending: false,
      rekeyPendingSince: null,
      restoreReplayMode: false,
      lockState: { level: 'none' },
      pendingApprovalsCount: 2,
      deviceResetNotices: [],
      method4Confirmation: null,
      connection: 'online',
      syncedAt: 1,
    }
    expect(teamSwitcherStatusKind(summary)).toBe('pending-approvals')
    expect(teamSwitcherStatusKind({ ...summary, connection: 'partial' })).toBe('pending-approvals')
    expect(teamSwitcherStatusKind({ ...summary, connection: 'offline' })).toBe('offline')
    expect(teamSwitcherStatusKind({ ...summary, connection: 'signed-out' })).toBe('signed-out')
    expect(
      teamSwitcherStatusKind({
        ...summary,
        connection: 'offline',
        updateRequired: true,
        lockState: { level: 'alarm' },
      }),
    ).toBe('locked')
  })

  it('offers to compare records whenever the server is being restored', () => {
    const summary = { restoreReplayMode: true, myDeviceStatus: 'approved' } as const
    expect(restoreStep(summary)).toBe('compare')
    expect(restoreStep({ ...summary, myDeviceStatus: 'keyring-unavailable' })).toBe('compare')
    expect(restoreStep({ ...summary, missingInRestore: true })).toBe('wait')
    expect(restoreStep({ ...summary, myDeviceStatus: 'waiting-approval' })).toBeNull()
    expect(restoreStep({ ...summary, restoreReplayMode: false })).toBeNull()
  })

  it('waits for the owner, and for all leads of a project without them', () => {
    const person = (accountId: string, role: 'owner' | 'admin' | 'member') => ({ accountId, role })
    const members = [person('a', 'member'), person('b', 'owner'), person('c', 'admin')]
    const project = (projectId: string, people: Record<string, 'lead' | 'member'>) => ({
      projectId,
      members: Object.entries(people).map(([accountId, role]) => ({ accountId, role })),
    })
    const projects = [
      project('with-owner', { a: 'lead', b: 'member' }),
      project('two-leads', { a: 'lead', c: 'lead' }),
      project('no-lead', { a: 'member' }),
      project('empty', {}),
    ]
    expect(restoreWaitsFor({ members, projects } as never)).toEqual({
      ownerId: 'b',
      others: [
        { projectId: 'two-leads', leadIds: ['a', 'c'] },
        { projectId: 'no-lead', leadIds: [] },
      ],
    })
  })
})

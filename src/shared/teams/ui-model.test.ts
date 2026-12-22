import { describe, expect, it } from 'vitest'
import enYuyu from '../locales/en/yuyu.json'
import zhYuyu from '../locales/zh-CN/yuyu.json'
import {
  buildConfirmedGroups,
  isYcrsShareInput,
  recoveryAnswersMatch,
  sasGroupsComplete,
  teamSwitcherStatusKind,
} from './ui-model'
import type { PreparedRecoveryCode, TeamSummary } from './types'

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = []
  for (const [key, value] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...flattenKeys(value as Record<string, unknown>, next))
    } else {
      out.push(next)
    }
  }
  return out.sort()
}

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
  it('keeps en and zh-CN teamWorkspace keys in exact 1:1 parity', () => {
    const enKeys = flattenKeys(enYuyu.teamWorkspace as unknown as Record<string, unknown>)
    const zhKeys = flattenKeys(zhYuyu.teamWorkspace as unknown as Record<string, unknown>)
    expect(zhKeys).toEqual(enKeys)
    expect(enKeys.length).toBeGreaterThan(80)
  })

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
  })
})

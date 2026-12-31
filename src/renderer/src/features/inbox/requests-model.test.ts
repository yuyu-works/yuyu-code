import { describe, expect, it } from 'vitest'
import type { PendingPermission, ThreadEntry } from '@shared/thread'
import {
  isEntryWaiting,
  isHostRequestsBucketFresh,
  isReplicaFresh,
  pickFresherRequestEntry,
  reconcileWaitingEntries,
  shouldIncludeReplicaOnlyEntry,
  shouldIncludeReplicaOnlyWaiting,
  waitingEntriesOfState,
} from './requests-model'

describe('waiting requests and replica reconciliation', () => {
  it('keeps waiting detection for every card kind and narrows ssh_exec phases', () => {
    const perm: PendingPermission = {
      requestId: 'req-1',
      options: [
        { id: 'allow', name: 'Allow once', kind: 'allow_once' },
        { id: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    }
    const pairs: [string, ThreadEntry, ThreadEntry][] = [
      [
        'tool',
        { kind: 'tool', id: 'w', permission: perm } as unknown as ThreadEntry,
        { kind: 'tool', id: 's', permission: null } as unknown as ThreadEntry,
      ],
      [
        'bot_work_request',
        { kind: 'bot_work_request', id: 'w', permission: perm } as unknown as ThreadEntry,
        { kind: 'bot_work_request', id: 's', permission: null } as unknown as ThreadEntry,
      ],
      [
        'browser_origin',
        { kind: 'browser_origin', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'browser_origin', id: 's', decision: 'allow' } as unknown as ThreadEntry,
      ],
      [
        'device_access',
        { kind: 'device_access', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'device_access', id: 's', decision: 'session' } as unknown as ThreadEntry,
      ],
      [
        'surface_access',
        { kind: 'surface_access', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'surface_access', id: 's', decision: 'session' } as unknown as ThreadEntry,
      ],
      [
        'computer_app',
        { kind: 'computer_app', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'computer_app', id: 's', decision: 'session' } as unknown as ThreadEntry,
      ],
      [
        'project_hooks',
        { kind: 'project_hooks', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'project_hooks', id: 's', decision: 'allow' } as unknown as ThreadEntry,
      ],
      [
        'project_mcp',
        { kind: 'project_mcp', id: 'w', decision: null } as unknown as ThreadEntry,
        { kind: 'project_mcp', id: 's', decision: null, notice: true } as unknown as ThreadEntry,
      ],
      [
        'computer_setup',
        { kind: 'computer_setup', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'computer_setup', id: 's', outcome: 'ready' } as unknown as ThreadEntry,
      ],
      [
        'control_ask',
        { kind: 'control_ask', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'control_ask', id: 's', outcome: 'done' } as unknown as ThreadEntry,
      ],
      [
        'problem_report',
        { kind: 'problem_report', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'problem_report', id: 's', outcome: 'sent' } as unknown as ThreadEntry,
      ],
      [
        'market_publish',
        { kind: 'market_publish', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'market_publish', id: 's', outcome: 'published' } as unknown as ThreadEntry,
      ],
      [
        'settings_change',
        { kind: 'settings_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'settings_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'routine_change',
        { kind: 'routine_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'routine_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'mcp_change',
        { kind: 'mcp_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'mcp_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'extension_change',
        { kind: 'extension_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'extension_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'bot_change',
        { kind: 'bot_change', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'bot_change', id: 's', outcome: 'changed' } as unknown as ThreadEntry,
      ],
      [
        'bot_target_access',
        { kind: 'bot_target_access', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'bot_target_access', id: 's', outcome: 'granted' } as unknown as ThreadEntry,
      ],
      [
        'bot_ssh_access',
        { kind: 'bot_ssh_access', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'bot_ssh_access', id: 's', outcome: 'granted' } as unknown as ThreadEntry,
      ],
      [
        'ssh_access',
        { kind: 'ssh_access', id: 'w', outcome: null } as unknown as ThreadEntry,
        { kind: 'ssh_access', id: 's', outcome: 'granted' } as unknown as ThreadEntry,
      ],
      [
        'memory',
        { kind: 'memory', id: 'w', status: 'proposed' } as unknown as ThreadEntry,
        { kind: 'memory', id: 's', status: 'written' } as unknown as ThreadEntry,
      ],
      [
        'bot_channel_reply',
        { kind: 'bot_channel_reply', id: 'w', state: 'waiting' } as unknown as ThreadEntry,
        { kind: 'bot_channel_reply', id: 's', state: 'sent' } as unknown as ThreadEntry,
      ],
      [
        'genui',
        { kind: 'genui', id: 'w', status: 'waiting' } as unknown as ThreadEntry,
        { kind: 'genui', id: 's', status: 'submitted' } as unknown as ThreadEntry,
      ],
      [
        'decision',
        { kind: 'decision', id: 'w', status: 'waiting' } as unknown as ThreadEntry,
        { kind: 'decision', id: 's', status: 'answered' } as unknown as ThreadEntry,
      ],
      [
        'file_access',
        { kind: 'file_access', id: 'w', source: 'tool', outcome: null } as unknown as ThreadEntry,
        {
          kind: 'file_access',
          id: 's',
          source: 'fallback',
          outcome: null,
        } as unknown as ThreadEntry,
      ],
    ]

    for (const [label, waitingEntry, settledEntry] of pairs) {
      expect(isEntryWaiting(waitingEntry), `${label} waiting`).toBe(true)
      expect(isEntryWaiting(settledEntry), `${label} not waiting`).toBe(false)
    }

    expect(
      isEntryWaiting({
        kind: 'file_access',
        id: 'fa-done',
        source: 'tool',
        outcome: 'granted',
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'project_mcp',
        id: 'pmcp-dec',
        decision: 'skip',
      } as unknown as ThreadEntry),
    ).toBe(false)

    // ssh_exec waits only in pending_exec and pending_rollout with a null outcome.
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e1',
        phase: 'pending_exec',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(true)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e2',
        phase: 'pending_rollout',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(true)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e3',
        phase: 'canary_running',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e4',
        phase: 'rolling',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e5',
        phase: 'settled',
        outcome: null,
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e6',
        phase: 'pending_exec',
        outcome: { kind: 'denied' },
      } as unknown as ThreadEntry),
    ).toBe(false)
    expect(
      isEntryWaiting({
        kind: 'ssh_exec',
        id: 'e7',
        phase: 'pending_rollout',
        outcome: { kind: 'cancelled', nodes: [], durationMs: 10 },
      } as unknown as ThreadEntry),
    ).toBe(false)
  })

  it('reconciles host waiting ssh_exec against stale or newer local replicas in both arrival orders', () => {
    const decision = {
      kind: 'decision',
      id: 'dec-1',
      status: 'waiting',
    } as unknown as ThreadEntry
    const ssh = (phase: string, outcome: unknown = null) =>
      ({
        kind: 'ssh_exec',
        id: 'ssh-1',
        phase,
        outcome,
      }) as unknown as ThreadEntry

    // Host returned pending_rollout after reconnect while stale replica still says canary_running.
    const hostAhead = pickFresherRequestEntry(ssh('pending_rollout'), ssh('canary_running'))
    expect(hostAhead).toMatchObject({ id: 'ssh-1', phase: 'pending_rollout' })
    const loadedBucket = (entries: ThreadEntry[], version = 0) => ({
      entries,
      loaded: true,
      error: null,
      version,
    })
    const reconciledHostAhead = reconcileWaitingEntries(
      loadedBucket([decision, ssh('pending_rollout')]),
      {
        order: ['dec-1', 'ssh-1'],
        byId: { 'dec-1': decision, 'ssh-1': ssh('canary_running') },
      } as never,
      false,
    )
    expect(reconciledHostAhead.map((e) => e.id)).toEqual(['dec-1', 'ssh-1'])

    // Opposite arrival order: stale host bucket still says pending_exec or pending_rollout while
    // live replica already moved to canary_running, rolling, or settled.
    expect(pickFresherRequestEntry(ssh('pending_exec'), ssh('canary_running'))).toMatchObject({
      id: 'ssh-1',
      phase: 'canary_running',
    })
    expect(pickFresherRequestEntry(ssh('pending_rollout'), ssh('rolling'))).toMatchObject({
      id: 'ssh-1',
      phase: 'rolling',
    })
    expect(
      pickFresherRequestEntry(ssh('pending_rollout'), ssh('settled', { kind: 'done' })),
    ).toMatchObject({
      id: 'ssh-1',
      phase: 'settled',
    })
    const reconciledReplicaAhead = reconcileWaitingEntries(
      loadedBucket([decision, ssh('pending_exec')]),
      {
        order: ['dec-1', 'ssh-1'],
        byId: { 'dec-1': decision, 'ssh-1': ssh('canary_running') },
      } as never,
      true,
    )
    expect(reconciledReplicaAhead.map((e) => e.id)).toEqual(['dec-1'])
  })

  it('skips non-fresh replica-only entries only when host requests loaded cleanly', () => {
    const kept = {
      kind: 'decision',
      id: 'dec-keep',
      status: 'waiting',
    } as unknown as ThreadEntry
    const staleOnly = {
      kind: 'decision',
      id: 'dec-old',
      status: 'waiting',
    } as unknown as ThreadEntry
    const state = {
      order: ['dec-old', 'dec-keep'],
      byId: { 'dec-old': staleOnly, 'dec-keep': kept },
    } as never

    expect(isReplicaFresh(null)).toBe(false)
    expect(isReplicaFresh({ status: 'ready' })).toBe(true)
    expect(isReplicaFresh({ status: 'ready', stale: true })).toBe(false)
    expect(isReplicaFresh({ status: 'ready', kept: true })).toBe(false)
    expect(isReplicaFresh({ status: 'error' })).toBe(false)
    expect(isReplicaFresh({ status: 'loading' })).toBe(false)

    const freshBucket = { entries: [kept], loaded: true, error: null, version: 1 }
    const failedBucket = { entries: [], loaded: true, error: 'timeout', version: 1 }
    const legacyBucket = { entries: [], loaded: true, error: 'unknown_method', version: 1 }
    const unloadedBucket = { entries: [], loaded: false, error: null, version: 1 }
    const olderVersionBucket = { entries: [kept], loaded: true, error: null, version: 0 }

    expect(isHostRequestsBucketFresh(freshBucket, 1)).toBe(true)
    expect(isHostRequestsBucketFresh(failedBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(legacyBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(unloadedBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(olderVersionBucket, 1)).toBe(false)
    expect(isHostRequestsBucketFresh(null, 0)).toBe(false)

    expect(shouldIncludeReplicaOnlyWaiting(freshBucket, false, 1)).toBe(false)
    expect(shouldIncludeReplicaOnlyWaiting(freshBucket, true, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(failedBucket, false, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(legacyBucket, false, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(unloadedBucket, false, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyWaiting(olderVersionBucket, false, 1)).toBe(true)

    for (const replica of [
      { status: 'ready' as const, stale: true as const },
      { status: 'error' as const },
      { status: 'loading' as const },
      { status: 'ready' as const, kept: true as const },
    ]) {
      expect(
        reconcileWaitingEntries(freshBucket, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-keep'])
      expect(
        reconcileWaitingEntries(failedBucket, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-old', 'dec-keep'])
      expect(
        reconcileWaitingEntries(legacyBucket, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-old', 'dec-keep'])
      expect(
        reconcileWaitingEntries(null, state, isReplicaFresh(replica), 1).map((e) => e.id),
      ).toEqual(['dec-old', 'dec-keep'])
    }

    expect(reconcileWaitingEntries(freshBucket, state, true, 1).map((e) => e.id)).toEqual([
      'dec-keep',
      'dec-old',
    ])
  })

  it('caches waiting entries per ThreadState so repeated reconciliations do not rescan order', () => {
    const waiting = {
      kind: 'decision',
      id: 'dec-1',
      status: 'waiting',
    } as unknown as ThreadEntry
    let orderReads = 0
    const state = {
      get order() {
        orderReads++
        return ['dec-1']
      },
      byId: { 'dec-1': waiting },
    } as never

    const first = waitingEntriesOfState(state)
    const second = waitingEntriesOfState(state)
    expect(second).toBe(first)
    expect(reconcileWaitingEntries(null, state, true, 0).map((e) => e.id)).toEqual(['dec-1'])
    expect(reconcileWaitingEntries(null, state, true, 0).map((e) => e.id)).toEqual(['dec-1'])
    expect(orderReads).toBe(1)
  })

  it('excludes unverified pre-reconnect waiting entries while allowing live cards and RPC fallbacks', () => {
    const w1 = { kind: 'decision', id: 'w1', status: 'waiting' } as unknown as ThreadEntry
    const w2 = { kind: 'decision', id: 'w2', status: 'waiting' } as unknown as ThreadEntry
    const w3 = { kind: 'decision', id: 'w3', status: 'waiting' } as unknown as ThreadEntry
    const state = {
      order: ['w1', 'w2', 'w3'],
      byId: { w1, w2, w3 },
    } as never
    const freshBucket = { entries: [w2], loaded: true, error: null, version: 1 }
    const failedBucket = { entries: [], loaded: true, error: 'timeout', version: 1 }
    const unverified = new Set(['w1'])

    expect(shouldIncludeReplicaOnlyEntry(freshBucket, true, 'w1', unverified, 1)).toBe(false)
    expect(shouldIncludeReplicaOnlyEntry(freshBucket, true, 'w3', unverified, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyEntry(failedBucket, true, 'w1', unverified, 1)).toBe(true)
    expect(shouldIncludeReplicaOnlyEntry(freshBucket, true, 'w1', undefined, 1)).toBe(true)

    expect(
      reconcileWaitingEntries(freshBucket, state, true, 1, unverified).map((e) => e.id),
    ).toEqual(['w2', 'w3'])
    expect(
      reconcileWaitingEntries(failedBucket, state, true, 1, unverified).map((e) => e.id),
    ).toEqual(['w1', 'w2', 'w3'])
    expect(
      reconcileWaitingEntries(freshBucket, state, true, 1, undefined).map((e) => e.id),
    ).toEqual(['w2', 'w1', 'w3'])
  })
})

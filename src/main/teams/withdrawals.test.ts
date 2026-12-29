import { expect, it } from 'vitest'
import type { ActivationTableEntry, WithdrawalEntry } from '@shared/teams'
import { withdrawalsForPublication } from './withdrawals'

it('republishes only the stops that belong to this list and this content', () => {
  const target = { scope: 'team', resourceId: 'skill', version: 2 } as const
  const stop = { mode: 'security-stop', reason: 'security' } as const
  const block = { mode: 'block-new', reason: 'other' } as const
  const next: WithdrawalEntry = { ...target, version: 3, ...block }
  const same = { ...target, digestHex: 'original' }
  const changed = { ...target, digestHex: 'replacement' }
  const old = { ...target, version: 1, ...block }
  const moved = {
    'team:original': { ...stop, target },
    'project:other': { ...stop, target: { ...target, version: 4 } },
  }
  const list = [old, next]
  const publish = (versions: ActivationTableEntry[]) =>
    withdrawalsForPublication('team', list, next, moved, versions)
  expect(publish([same])).toEqual([...list, { ...target, ...stop }])
  expect(publish([changed])).toEqual(list)
  // A stop can also cover an inactive version that has since left the latest snapshot.
  expect(publish([])).toEqual([...list, { ...target, ...stop }])
  const weaker = { ...target, ...block }
  expect(withdrawalsForPublication('team', [weaker], weaker, moved, [same])).toEqual([
    { ...target, ...stop },
  ])
  expect(withdrawalsForPublication('team', list, next, { 'team:original': stop }, [same])).toEqual([
    ...list,
    { ...target, ...stop },
  ])
  // Older copies can still identify the stopped version from a table without its body.
  const tables = { project: { source: 'table', entries: [same] } }
  const legacy = { 'team:original': stop, 'other:original': stop }
  expect(withdrawalsForPublication('team', list, next, legacy, [], tables)).toEqual([
    ...list,
    { ...target, ...stop },
  ])
  // A table in another project cannot identify this old digest.
  expect(withdrawalsForPublication('other', list, next, legacy, [], tables)).toBeNull()
})

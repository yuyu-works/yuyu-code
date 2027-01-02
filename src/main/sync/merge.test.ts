import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SYNC_TOMBSTONE_TTL_MS } from '@shared/config-sync'
import { writeFileAtomic } from '../json-file'
import {
  computeSyncChecksum,
  createActiveRecord,
  createTombstoneRecord,
  mergeCollectionItem,
  mergeScalarFields,
  pruneExpiredTombstones,
  SyncBackupStore,
  type ScalarFieldMap,
} from './merge'
import { sealWith } from './test-devices'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kettu-sync-merge-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('sync merge engine & local backup rollback', () => {
  it('accepts an older computer’s persona edit when only the unused work default was added', () => {
    const base = {
      kind: 'bot_persona',
      id: 'ops',
      name: 'Ops',
      ownTools: ['build'],
      installedTools: true,
    }
    const record = (deviceId: string, value: Record<string, unknown>) =>
      createActiveRecord({
        domain: 'optional',
        itemId: 'bot-persona:ops',
        deviceId,
        value,
        lamport: 2,
        updatedAt: 1000,
        baseChecksum: computeSyncChecksum(base),
      })
    const current = record('new', { ...base, work: null })
    const edited = record('old', { ...base, name: 'Release' })
    expect(mergeCollectionItem(current, edited)).toMatchObject({ winner: 'remote', conflict: null })
    expect(mergeCollectionItem(edited, current)).toMatchObject({ winner: 'local', conflict: null })
    const chosen = record('new', {
      ...base,
      work: { agentId: 'codex', model: 'fast', effort: null },
    })
    expect(mergeCollectionItem(chosen, edited).winner).toBe('conflict')
  })

  it('merges scalar settings per-field with deterministic Lamport LWW', () => {
    const local: ScalarFieldMap = {
      'appearance.theme': { value: 'dark', lamport: 5, updatedAt: 1000, deviceId: 'dev_a' },
      'appearance.zoom': { value: 1.0, lamport: 2, updatedAt: 1000, deviceId: 'dev_a' },
      'general.sendKey': { value: 'enter', lamport: 3, updatedAt: 2000, deviceId: 'dev_a' },
    }
    const remote: ScalarFieldMap = {
      'appearance.theme': { value: 'light', lamport: 4, updatedAt: 9999, deviceId: 'dev_b' },
      'appearance.zoom': { value: 1.2, lamport: 3, updatedAt: 1000, deviceId: 'dev_b' },
      'general.sendKey': { value: 'mod-enter', lamport: 3, updatedAt: 2000, deviceId: 'dev_b' },
      'general.language': { value: 'zh-CN', lamport: 1, updatedAt: 500, deviceId: 'dev_b' },
    }

    const ab = mergeScalarFields(local, remote)
    const ba = mergeScalarFields(remote, local)

    // Lamport 更高者胜出
    expect(ab.merged['appearance.theme']?.value).toBe('dark')
    expect(ab.merged['appearance.zoom']?.value).toBe(1.2)
    // 同 Lamport、同时间戳按 deviceId 确定性打破平局
    expect(ab.merged['general.sendKey']?.value).toBe('mod-enter')
    // 远端独有字段合入
    expect(ab.merged['general.language']?.value).toBe('zh-CN')
    expect(ab.nextLamport).toBe(5)
    // 满足交换律，双端结果严格一致
    expect(ab.merged).toEqual(ba.merged)
  })

  it('prevents tombstone resurrection from stale offline devices and prunes expired tombstones after 90 days', () => {
    const baseVal = { id: 'cmd-1', content: '# Deploy\nrun deploy' }
    const baseChecksum = computeSyncChecksum(baseVal)
    const t0 = 1_700_000_000_000

    // 设备 B 长期离线，持有未修改的旧副本
    const staleOfflineLocal = createActiveRecord({
      domain: 'commands-roles',
      itemId: 'command:deploy',
      value: baseVal,
      lamport: 2,
      updatedAt: t0,
      deviceId: 'dev_b',
      baseChecksum,
    })

    // 设备 A 在 t0 + 1000 删除该条目并写入 90 天墓碑
    const remoteTombstone = createTombstoneRecord({
      domain: 'commands-roles',
      itemId: 'command:deploy',
      lamport: 3,
      deletedAt: t0 + 1_000,
      deviceId: 'dev_a',
      baseChecksum,
    })

    const res = mergeCollectionItem(staleOfflineLocal, remoteTombstone, {
      now: t0 + 10 * 24 * 60 * 60 * 1000,
    })
    expect(res.winner).toBe('remote')
    expect(res.conflict).toBeNull()
    expect(res.record.deleted).toBe(true)
    expect(res.record.value).toBeNull()

    // 超过 90 天 TTL 后可安全清理过期墓碑
    const after91Days = t0 + 1_000 + SYNC_TOMBSTONE_TTL_MS + 1
    const pruned = pruneExpiredTombstones({ 'command:deploy': res.record }, after91Days)
    expect(pruned.prunedIds).toEqual(['command:deploy'])
    expect(Object.keys(pruned.kept)).toEqual([])
  })

  it('preserves newer LATER_FIELDS when one side is an earlier-version subset (#9080, #11620)', () => {
    const record = (deviceId: string, value: Record<string, unknown>) =>
      createActiveRecord({
        domain: 'optional',
        itemId: 'model-provider:openai',
        value: { kind: 'model_provider', id: 'openai', ...value },
        lamport: 1,
        updatedAt: 1,
        deviceId,
        baseChecksum: null,
      })
    const newer = record('dev_a', { name: 'OpenAI', endpointsModified: true, routeId: 'cn' })
    const older = record('dev_b', { name: 'OpenAI' })
    // Remote is an earlier-version subset of local -> keep local instead of wiping newer fields.
    const keepLocal = mergeCollectionItem(newer, older)
    expect(keepLocal).toMatchObject({ winner: 'local', conflict: null })
    expect(keepLocal.record.value).toEqual(newer.value)
    // Local is an earlier-version subset of remote -> adopt remote.
    const adoptRemote = mergeCollectionItem(older, newer)
    expect(adoptRemote).toMatchObject({ winner: 'remote', conflict: null })
    expect(adoptRemote.record.value).toEqual(newer.value)
    expect(adoptRemote.record.baseChecksum).toBe(newer.checksum)
    expect(mergeCollectionItem(newer, record('dev_b', { name: 'Other' })).winner).toBe('conflict')
  })

  it('handles every LATER_FIELDS kind directionally and flags concurrent edits as conflicts (#11620)', () => {
    const make = (
      domain: 'optional' | 'secrets',
      itemId: string,
      deviceId: string,
      value: Record<string, unknown>,
      baseChecksum: string | null = null,
    ) =>
      createActiveRecord({
        domain,
        itemId,
        value,
        lamport: 1,
        updatedAt: 100,
        deviceId,
        baseChecksum,
      })

    // 1. model_provider: modelEdits, models[].priceCleared, endpointsModified, routeId
    const mpBase = {
      kind: 'model_provider',
      id: 'openai',
      name: 'OpenAI',
      models: [{ id: 'm1', name: 'M1', price: null }],
    }
    const mp94 = { ...mpBase }
    const mp97 = { ...mpBase, endpointsModified: true, routeId: 'cn' }
    const mp99 = {
      ...mp97,
      models: [{ id: 'm1', name: 'M1', price: null, priceCleared: true }],
    }
    const mpCurrent = {
      ...mp99,
      modelEdits: [{ id: 'm1', fields: ['name'] }],
    }

    // Earlier-version subsets in either direction converge to the newer form.
    for (const [olderVal, newerVal] of [
      [mp94, mp97],
      [mp94, mp99],
      [mp94, mpCurrent],
      [mp97, mp99],
      [mp97, mpCurrent],
      [mp99, mpCurrent],
    ] as const) {
      const olderRec = make('optional', 'model-provider:openai', 'dev_old', olderVal)
      const newerRec = make('optional', 'model-provider:openai', 'dev_new', newerVal)
      const aSeesOld = mergeCollectionItem(newerRec, olderRec)
      expect(aSeesOld).toMatchObject({ winner: 'local', conflict: null })
      expect(aSeesOld.record.value).toEqual(newerVal)

      const oldSeesNew = mergeCollectionItem(olderRec, newerRec)
      expect(oldSeesNew).toMatchObject({ winner: 'remote', conflict: null })
      expect(oldSeesNew.record.value).toEqual(newerVal)
    }

    // Concurrent edits to modelEdits, priceCleared, endpointsModified, and routeId -> conflict.
    const mpEditA = make('optional', 'model-provider:openai', 'dev_a', {
      ...mp99,
      modelEdits: [{ id: 'm1', fields: ['name'] }],
    })
    const mpEditB = make('optional', 'model-provider:openai', 'dev_b', {
      ...mp99,
      modelEdits: [{ id: 'm1', fields: ['price'] }],
    })
    expect(mergeCollectionItem(mpEditA, mpEditB)).toMatchObject({
      winner: 'conflict',
      conflict: { localValue: mpEditA.value, remoteValue: mpEditB.value },
    })

    const mpPriceClearedA = make('optional', 'model-provider:openai', 'dev_a', {
      ...mp97,
      models: [{ id: 'm1', name: 'M1', price: null, priceCleared: true }],
      modelEdits: [],
    })
    const mpPriceClearedB = make('optional', 'model-provider:openai', 'dev_b', {
      ...mp97,
      models: [{ id: 'm1', name: 'M1', price: null }],
      modelEdits: [],
    })
    expect(mergeCollectionItem(mpPriceClearedA, mpPriceClearedB).winner).toBe('conflict')

    const mpEndpointsModA = make('optional', 'model-provider:openai', 'dev_a', {
      ...mpBase,
      endpointsModified: true,
      modelEdits: [],
    })
    const mpEndpointsModB = make('optional', 'model-provider:openai', 'dev_b', {
      ...mpBase,
      endpointsModified: false,
      modelEdits: [],
    })
    expect(mergeCollectionItem(mpEndpointsModA, mpEndpointsModB).winner).toBe('conflict')

    const mpRouteA = make('optional', 'model-provider:openai', 'dev_a', {
      ...mpBase,
      endpointsModified: true,
      routeId: 'cn',
      modelEdits: [],
    })
    const mpRouteB = make('optional', 'model-provider:openai', 'dev_b', {
      ...mpBase,
      endpointsModified: true,
      routeId: 'us',
      modelEdits: [],
    })
    expect(mergeCollectionItem(mpRouteA, mpRouteB).winner).toBe('conflict')

    // 2. provider_key: addresses
    const pkOld = make('secrets', 'provider-key:openai', 'dev_old', {
      kind: 'provider_key',
      providerId: 'openai',
      apiKey: 'key-test-000000000001',
    })
    const pkNewA = make('secrets', 'provider-key:openai', 'dev_a', {
      kind: 'provider_key',
      providerId: 'openai',
      apiKey: 'key-test-000000000001',
      addresses: ['https://a.example.com/v1'],
    })
    const pkNewB = make('secrets', 'provider-key:openai', 'dev_b', {
      kind: 'provider_key',
      providerId: 'openai',
      apiKey: 'key-test-000000000001',
      addresses: ['https://b.example.com/v1'],
    })
    expect(mergeCollectionItem(pkNewA, pkOld)).toMatchObject({ winner: 'local', conflict: null })
    expect(mergeCollectionItem(pkOld, pkNewA)).toMatchObject({ winner: 'remote', conflict: null })
    expect(mergeCollectionItem(pkNewA, pkNewB)).toMatchObject({
      winner: 'conflict',
      conflict: { localValue: pkNewA.value, remoteValue: pkNewB.value },
    })

    // 3. routine: keepAllRunSessions, hold
    const routineBase = {
      kind: 'routine',
      id: 'r-0123456789ab',
      name: 'Check',
      keptRunSessions: 200,
    }
    const routineOld = make('optional', 'routine:r-0123456789ab', 'dev_old', routineBase)
    const routineMid = make('optional', 'routine:r-0123456789ab', 'dev_mid', {
      ...routineBase,
      keepAllRunSessions: true,
    })
    const routineNewA = make('optional', 'routine:r-0123456789ab', 'dev_a', {
      ...routineBase,
      keepAllRunSessions: true,
      hold: null,
    })
    const routineNewB = make('optional', 'routine:r-0123456789ab', 'dev_b', {
      ...routineBase,
      keepAllRunSessions: false,
      hold: null,
    })
    const routineHoldB = make('optional', 'routine:r-0123456789ab', 'dev_b', {
      ...routineBase,
      keepAllRunSessions: true,
      hold: { outside: true, level: 'read' },
    })
    const routineOnlyHoldB = make('optional', 'routine:r-0123456789ab', 'dev_b', {
      ...routineBase,
      hold: { outside: true, level: 'read' },
    })

    expect(mergeCollectionItem(routineNewA, routineOld)).toMatchObject({
      winner: 'local',
      conflict: null,
    })
    expect(mergeCollectionItem(routineOld, routineNewA)).toMatchObject({
      winner: 'remote',
      conflict: null,
    })
    expect(mergeCollectionItem(routineNewA, routineMid)).toMatchObject({
      winner: 'local',
      conflict: null,
    })
    expect(mergeCollectionItem(routineMid, routineNewA)).toMatchObject({
      winner: 'remote',
      conflict: null,
    })
    expect(mergeCollectionItem(routineMid, routineOld)).toMatchObject({
      winner: 'local',
      conflict: null,
    })
    expect(mergeCollectionItem(routineNewA, routineNewB).winner).toBe('conflict')
    expect(mergeCollectionItem(routineNewA, routineHoldB).winner).toBe('conflict')
    expect(mergeCollectionItem(routineMid, routineOnlyHoldB).winner).toBe('conflict')
  })

  it.each(['before the later fields', 'with the later fields'])(
    'tells a change from fields that an update added, whatever the base was noted %s',
    (noted) => {
      const before = {
        kind: 'model_provider',
        id: 'openai',
        name: 'OpenAI',
        endpoints: { chat: 'https://api.example.com/v1' },
      }
      const here = { ...before, endpointsModified: false }
      const baseChecksum = computeSyncChecksum(noted === 'with the later fields' ? here : before)
      const at = { domain: 'optional', itemId: 'model-provider:openai', lamport: 2 } as const
      const record = (deviceId: string, value: unknown) =>
        createActiveRecord({ ...at, value, updatedAt: 2, deviceId, baseChecksum })
      const removed = (deviceId: string) =>
        createTombstoneRecord({ ...at, deletedAt: 2, deviceId, baseChecksum })
      const renamed = { ...before, name: 'Renamed' }
      const moved = {
        ...here,
        endpoints: { chat: 'https://other.example.com/v1' },
        endpointsModified: true,
      }

      // Unchanged but for the fields added here, it gives way.
      const local = record('dev_a', here)
      const taken = { winner: 'remote', conflict: null }
      expect(mergeCollectionItem(local, record('dev_b', renamed))).toMatchObject(taken)
      expect(mergeCollectionItem(local, removed('dev_b'))).toMatchObject(taken)
      // The other computer's copy does too.
      const kept = { winner: 'local', conflict: null }
      expect(mergeCollectionItem(record('dev_a', renamed), record('dev_b', here))).toMatchObject(
        kept,
      )
      expect(mergeCollectionItem(removed('dev_a'), record('dev_b', here))).toMatchObject(kept)
      // Fields added here still go out when the cloud's copy is as it was.
      const added = { ...before, endpointsModified: false, routeId: 'cn' }
      const asItWas = record('dev_b', noted === 'with the later fields' ? here : before)
      expect(mergeCollectionItem(record('dev_a', added), asItWas)).toMatchObject(kept)
      // An address changed since the update is a change like any other.
      const changed = record('dev_a', moved)
      expect(mergeCollectionItem(changed, record('dev_b', renamed)).winner).toBe('conflict')
      expect(mergeCollectionItem(changed, removed('dev_b')).winner).toBe('conflict')
    },
  )

  it('preserves both local and remote copies on concurrent edits without silent data loss', () => {
    const base = { id: 'role-arch', kind: 'role', name: 'Architect', content: 'v1 prompt' }
    const baseChecksum = computeSyncChecksum(base)

    const localEdited = createActiveRecord({
      domain: 'commands-roles',
      itemId: 'role:role-arch',
      value: { ...base, content: 'v2 local edits' },
      lamport: 4,
      updatedAt: 2000,
      deviceId: 'dev_a',
      baseChecksum,
    })

    const remoteEdited = createActiveRecord({
      domain: 'commands-roles',
      itemId: 'role:role-arch',
      value: { ...base, content: 'v2 remote edits' },
      lamport: 4,
      updatedAt: 2500,
      deviceId: 'dev_b',
      baseChecksum,
    })

    const res = mergeCollectionItem(localEdited, remoteEdited, { now: 3000 })
    expect(res.winner).toBe('conflict')
    expect(res.conflict).not.toBeNull()
    expect(res.conflict?.localValue).toEqual(localEdited.value)
    expect(res.conflict?.remoteValue).toEqual(remoteEdited.value)
    expect(res.conflict?.resolved).toBe(false)
    expect(res.record.value).toEqual(localEdited.value)
    expect(res.conflictCopyItemId).toContain('role:role-arch.conflict-')
  })

  it('creates capped incremental local backups atomically and rolls back cleanly', async () => {
    const dir = await makeTempDir()
    const store = new SyncBackupStore<{ theme: string; count: number }>(dir, sealWith(), 3)

    const s1 = await store.createBackup({
      reason: 'pre-sync-1',
      domains: ['settings'],
      itemCount: 1,
      state: { theme: 'light', count: 1 },
      now: 1001,
    })
    const s2 = await store.createBackup({
      reason: 'pre-sync-2',
      domains: ['settings', 'themes'],
      itemCount: 2,
      state: { theme: 'dark', count: 2 },
      now: 1002,
    })
    const s3 = await store.createBackup({
      reason: 'pre-sync-3',
      domains: ['mcp'],
      itemCount: 3,
      state: { theme: 'dark', count: 3 },
      now: 1003,
    })
    const s4 = await store.createBackup({
      reason: 'pre-sync-4',
      domains: ['workflows'],
      itemCount: 4,
      state: { theme: 'system', count: 4 },
      now: 1004,
    })

    const list = await store.listBackups()
    expect(list.map((s) => s.id)).toEqual([s4.id, s3.id, s2.id])
    expect(await store.readBackup(s1.id)).toBeNull()

    // 确认最旧快照文件已被磁盘清理（仅剩 index.json + 3 个快照文件）
    const diskFiles = await readdir(dir)
    expect(diskFiles.length).toBe(4)

    // 一键回滚到 s2
    let restored: { theme: string; count: number } | null = null
    const rolled = await store.rollback(s2.id, (state) => {
      restored = state
    })
    expect(rolled.id).toBe(s2.id)
    expect(restored).toEqual({ theme: 'dark', count: 2 })
  })

  it('recovers earlier snapshots when index.json is corrupted before creating a new backup (#7570)', async () => {
    const dir = await makeTempDir()
    const store = new SyncBackupStore<{ theme: string; count: number }>(dir, sealWith(), 10)

    const s1 = await store.createBackup({
      reason: 'pre-sync-1',
      domains: ['settings'],
      optionalDomains: {
        botPersonas: true,
        routines: false,
        sshBookmarks: false,
        modelProviders: false,
      },
      itemCount: 1,
      state: { theme: 'light', count: 1 },
      now: 1001,
    })
    const s2 = await store.createBackup({
      reason: 'pre-sync-2',
      domains: ['settings', 'themes'],
      itemCount: 2,
      state: { theme: 'dark', count: 2 },
      now: 1002,
    })
    expect((await store.listBackups()).map((s) => s.id)).toEqual([s2.id, s1.id])

    // Simulate a damaged index while keeping both snapshot files intact on disk.
    const indexPath = join(dir, 'index.json')
    await writeFileAtomic(indexPath, '{')

    // Listing backups while index.json is corrupt recovers both prior snapshots read-only.
    expect((await store.listBackups()).map((s) => s.id)).toEqual([s2.id, s1.id])
    expect(await readFile(indexPath, 'utf8')).toBe('{')

    // Creating a third backup rebuilds index.json with all three snapshots instead of dropping earlier ones.
    const s3 = await store.createBackup({
      reason: 'pre-sync-3',
      domains: ['mcp'],
      itemCount: 3,
      state: { theme: 'system', count: 3 },
      now: 1003,
    })

    const listed = await store.listBackups()
    expect(listed).toEqual([s3, s2, s1])

    // Verify repaired index.json on disk contains all three snapshots in newest-first order.
    const rawIndex = JSON.parse(await readFile(indexPath, 'utf8')) as {
      version: number
      snapshots: Array<{ id: string }>
    }
    expect(rawIndex.version).toBe(1)
    expect(rawIndex.snapshots.map((s) => s.id)).toEqual([s3.id, s2.id, s1.id])

    // Earlier snapshots remain readable and rollback-capable.
    expect((await store.readBackup(s1.id))?.state).toEqual({ theme: 'light', count: 1 })
    let rolledState: { theme: string; count: number } | null = null
    const rolled = await store.rollback(s1.id, (state) => {
      rolledState = state
    })
    expect(rolled).toEqual(s1)
    expect(rolledState).toEqual({ theme: 'light', count: 1 })
  })

  it('applies maxBackups retention cleanly across recovered snapshots when index.json is malformed', async () => {
    const dir = await makeTempDir()
    const store = new SyncBackupStore<{ count: number }>(dir, sealWith(), 3)

    const s1 = await store.createBackup({
      reason: 'pre-sync-1',
      domains: ['settings'],
      itemCount: 1,
      state: { count: 1 },
      now: 1001,
    })
    const s2 = await store.createBackup({
      reason: 'pre-sync-2',
      domains: ['settings'],
      itemCount: 2,
      state: { count: 2 },
      now: 1002,
    })
    const s3 = await store.createBackup({
      reason: 'pre-sync-3',
      domains: ['settings'],
      itemCount: 3,
      state: { count: 3 },
      now: 1003,
    })

    // Corrupt index.json with invalid schema and add unrelated/corrupt side files that must stay untouched.
    await writeFileAtomic(
      join(dir, 'index.json'),
      JSON.stringify({ version: 1, snapshots: [s3, { id: 'broken' }] }),
    )
    await writeFile(join(dir, 'notes.json'), JSON.stringify({ unrelated: true }), 'utf8')
    await writeFile(join(dir, 'snap_999_corrupt0.json'), '{', 'utf8')
    await writeFile(
      join(dir, 'snap_1000_mismatch.json'),
      JSON.stringify({ snapshot: { ...s1, id: 'snap_1000_other' }, state: { count: 0 } }),
      'utf8',
    )
    await writeFile(join(dir, 'snap_1000_partial.json.tmp'), 'partial', 'utf8')

    const s4 = await store.createBackup({
      reason: 'pre-sync-4',
      domains: ['settings'],
      itemCount: 4,
      state: { count: 4 },
      now: 1004,
    })

    expect((await store.listBackups()).map((s) => s.id)).toEqual([s4.id, s3.id, s2.id])
    expect(await store.readBackup(s1.id)).toBeNull()
    expect((await store.readBackup(s2.id))?.state).toEqual({ count: 2 })
    expect((await store.readBackup(s3.id))?.state).toEqual({ count: 3 })

    // Unrelated and unparseable files were ignored during recovery without being deleted.
    const files = await readdir(dir)
    expect(files).toContain('notes.json')
    expect(files).toContain('snap_999_corrupt0.json')
    expect(files).toContain('snap_1000_mismatch.json')
    expect(files).toContain('snap_1000_partial.json.tmp')
  })

  it('distinguishes first use from missing index.json with existing snapshots on disk', async () => {
    const emptyParent = await makeTempDir()
    const freshDir = join(emptyParent, 'not-created-yet')
    const store = new SyncBackupStore<{ step: number }>(freshDir, sealWith(), 10)

    // Genuine first use (missing directory) returns empty list cleanly.
    expect(await store.listBackups()).toEqual([])

    const s1 = await store.createBackup({
      reason: 'first',
      domains: ['settings'],
      itemCount: 1,
      state: { step: 1 },
      now: 2001,
    })
    const s2 = await store.createBackup({
      reason: 'second',
      domains: ['settings'],
      itemCount: 2,
      state: { step: 2 },
      now: 2002,
    })

    // Removing index.json while snapshot files remain recovers earlier snapshots instead of starting empty.
    await rm(join(freshDir, 'index.json'))
    expect((await store.listBackups()).map((s) => s.id)).toEqual([s2.id, s1.id])

    const s3 = await store.createBackup({
      reason: 'third',
      domains: ['settings'],
      itemCount: 3,
      state: { step: 3 },
      now: 2003,
    })
    expect((await store.listBackups()).map((s) => s.id)).toEqual([s3.id, s2.id, s1.id])
  })

  it('rejects real filesystem non-ENOENT errors (EISDIR) and preserves earlier snapshots', async () => {
    const dir = await makeTempDir()
    const store = new SyncBackupStore<{ count: number }>(dir, sealWith(), 10)

    const s1 = await store.createBackup({
      reason: 'pre-sync-1',
      domains: ['settings'],
      itemCount: 1,
      state: { count: 1 },
      now: 4001,
    })
    const indexPath = join(dir, 'index.json')
    await rm(indexPath)
    await mkdir(indexPath)

    await expect(store.listBackups()).rejects.toMatchObject({ code: 'write_failed' })
    await expect(
      store.createBackup({
        reason: 'pre-sync-2',
        domains: ['settings'],
        itemCount: 2,
        state: { count: 2 },
        now: 4002,
      }),
    ).rejects.toMatchObject({ code: 'write_failed' })

    // Snapshot s1 stayed intact and no orphaned s2 file was created.
    expect((await store.readBackup(s1.id))?.state).toEqual({ count: 1 })
    expect((await readdir(dir)).sort()).toEqual(['index.json', `${s1.id}.sealed.json`].sort())
  })

  it('preserves future-version index.json and surfaces an unsupported-version error', async () => {
    const dir = await makeTempDir()
    const store = new SyncBackupStore<{ count: number }>(dir, sealWith(), 10)
    const indexPath = join(dir, 'index.json')
    const futurePayload = JSON.stringify({ version: 2, snapshots: [] })
    await writeFileAtomic(indexPath, futurePayload)

    await expect(store.listBackups()).rejects.toMatchObject({ code: 'write_failed' })
    await expect(
      store.createBackup({
        reason: 'pre-sync',
        domains: ['settings'],
        itemCount: 1,
        state: { count: 1 },
        now: 6001,
      }),
    ).rejects.toMatchObject({ code: 'write_failed' })
    expect(await readFile(indexPath, 'utf8')).toBe(futurePayload)
  })

  it('keeps the snapshots of deletions for 30 days, 60 in all', async () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const dir = await makeTempDir()
    const store = new SyncBackupStore<string>(dir, sealWith())
    const take = (reason: string, at: number, hasDeletions: boolean) =>
      store.createBackup({
        reason,
        domains: ['memory'],
        itemCount: 1,
        state: reason,
        now: at,
        hasDeletions,
      })
    const reasons = async () => (await store.listBackups()).map(({ reason }) => reason)

    await take('old deletion', now - 31 * DAY, true)
    const deletion = await take('deletion', now - 29 * DAY, true)
    await take('change', now - 28 * DAY, false)
    for (let n = 1; n <= 10; n++) await take(`latest ${n}`, now - DAY + n, false)
    expect(await reasons()).toEqual([
      ...Array.from({ length: 10 }, (_, n) => `latest ${10 - n}`),
      'deletion',
    ])
    expect((await store.readBackup(deletion.id))?.state).toBe('deletion')

    for (let n = 1; n <= 70; n++) await take(`deletion ${n}`, now + n, true)
    expect(await reasons()).toHaveLength(60)
    expect((await reasons()).at(-1)).toBe('deletion 11')
    expect(await readdir(dir)).toHaveLength(61)
  })
})

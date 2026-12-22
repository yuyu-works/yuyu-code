import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SYNC_TOMBSTONE_TTL_MS } from '@shared/config-sync'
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

  it('reports no conflict over fields that 0.1.94 and earlier leave out (#9080)', () => {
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
    const local = record('dev_a', { name: 'OpenAI', endpointsModified: true, routeId: 'cn' })
    const same = record('dev_b', { name: 'OpenAI' })
    const merged = mergeCollectionItem(local, same)
    expect(merged).toMatchObject({ winner: 'remote', conflict: null })
    expect(merged.record.baseChecksum).toBe(same.checksum)
    expect(mergeCollectionItem(local, record('dev_b', { name: 'Other' })).winner).toBe('conflict')
  })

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
    const store = new SyncBackupStore<{ theme: string; count: number }>(dir, 3)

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

  it('keeps the snapshots of deletions for 30 days, 60 in all', async () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const dir = await makeTempDir()
    const store = new SyncBackupStore<string>(dir)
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

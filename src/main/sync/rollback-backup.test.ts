import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SYNC_OPTIONAL_DOMAINS, SYNC_MAX_ALL_BACKUPS } from '@shared/config-sync'
import { USER_ROLES_DIR } from '../../agent-host/roles/service'
import { FakeSyncGateway } from './fake-gateway'
import { SyncBackupStore } from './merge'
import { exportPortableWorkspace, type ExportedSyncItems } from './provider'
import { device, manager, removeDevices, service } from './test-devices'

afterEach(removeDevices)

const command = '# Mine\r\n\r\nRun this.  \r\n'
const role = '# Reviewer\n\nCheck the diff.\n'
const optionalDomains = { ...DEFAULT_SYNC_OPTIONAL_DOMAINS, routines: true }

async function workspace() {
  const local = await device()
  const gateway = new FakeSyncGateway()
  const dir = join(local.dir, 'sync', 'acc', 'backups')
  const backups = new SyncBackupStore<ExportedSyncItems>(dir)
  const roles = join(local.dir, USER_ROLES_DIR)
  const reviewer = join(roles, 'reviewer.md')
  await mkdir(roles, { recursive: true })
  await local.write('ship', 'original')
  const state = exportPortableWorkspace(await local.adapter.readLocalInput())
  const save = (reason: string, hasDeletions = false) =>
    backups.createBackup({
      reason,
      domains: ['commands-roles'],
      optionalDomains,
      itemCount: 1,
      state,
      hasDeletions,
    })
  await local.write('ship', 'edited')
  await local.write('mine', command)
  await writeFile(reviewer, role)
  const checkFiles = async () => {
    expect(await local.read('ship')).toBe('edited')
    expect(await local.read('mine')).toBe(command)
    expect(await readFile(reviewer, 'utf8')).toBe(role)
  }
  return { local, gateway, backups, dir, save, reviewer, checkFiles }
}

it.each(['pre-sync-apply', 'pre-conflict-apply', 'pre-approval-apply', 'pre-rollback'])(
  'recovers later roles and commands after restoring %s',
  async (reason) => {
    const { local, gateway, backups, save, reviewer, checkFiles } = await workspace()
    const sync = manager(local, gateway, 'a')
    const target = await save(reason)
    if (reason === 'pre-sync-apply') {
      // A command without a receipt stays on disk and is offered for retry.
      await expect(sync.rollback(target.id)).rejects.toMatchObject({
        failed: [{ itemId: 'command:mine' }],
      })
      expect(await local.read('mine')).toBe(command)
    } else {
      await sync.rollback(target.id)
      expect(await local.read('mine')).toBeNull()
    }
    expect(await local.read('ship')).toBe('original')
    await expect(readFile(reviewer)).rejects.toMatchObject({ code: 'ENOENT' })
    const snapshots = await backups.listBackups()
    expect(snapshots).toHaveLength(2)
    const copy = snapshots[0]!
    expect(copy).toMatchObject({ reason: 'pre-rollback', domains: target.domains, optionalDomains })
    expect((await backups.readBackup(copy.id))?.state.secrets).toEqual({})
    await manager(local, gateway, 'a').rollback(copy.id)
    await checkFiles()
  },
)

it('leaves files untouched if saving the snapshot fails', async () => {
  const { local, gateway, dir, save, checkFiles } = await workspace()
  const target = await save('pre-conflict-apply')
  const files = await readdir(dir)
  const host = service(local, gateway, { id: 'acc' })
  const restore = vi.spyOn(local.adapter, 'restoreBackupState')
  const create = vi.spyOn(SyncBackupStore.prototype, 'createBackup')
  try {
    create.mockRejectedValueOnce(new Error('ENOSPC'))
    await expect(host.restoreSnapshot(target.id)).rejects.toThrow(/\[sync_snapshot_save_failed\]$/)
    expect(restore).not.toHaveBeenCalled()
    expect(await readdir(dir)).toEqual(files)
    await checkFiles()
  } finally {
    create.mockRestore()
    restore.mockRestore()
    host.stop()
  }
})

it('keeps the retry available on backup failure and does not back up a retry', async () => {
  const { local, gateway, save, backups } = await workspace()
  const target = await save('pre-sync-apply')
  const host = service(local, gateway, { id: 'acc' })
  try {
    await expect(host.restoreSnapshot(target.id)).rejects.toThrow(/sync_rollback_partial/)
    const pending = (await host.getState()).snapshotRetries![0]!
    const before = await backups.listBackups()
    expect(before).toHaveLength(2)
    const create = vi.spyOn(SyncBackupStore.prototype, 'createBackup')
    try {
      create.mockRejectedValueOnce(new Error('ENOSPC'))
      await expect(host.restoreSnapshot(target.id)).rejects.toThrow(/sync_snapshot_save_failed/)
      expect((await host.getState()).snapshotRetries).toEqual([pending])
      await local.remove('mine')
      await host.retrySnapshot(target.id, pending.token)
      expect(create).toHaveBeenCalledTimes(1)
      expect(await backups.listBackups()).toEqual(before)
    } finally {
      create.mockRestore()
    }
  } finally {
    host.stop()
  }
})

it.each([1, 2, SYNC_MAX_ALL_BACKUPS])(
  'keeps the oldest target and the new snapshot at a limit of %i',
  async (limit) => {
    const { local, gateway, backups, save } = await workspace()
    const atTotalLimit = limit === SYNC_MAX_ALL_BACKUPS
    const sync = manager(local, gateway, 'a', { maxBackups: atTotalLimit ? 10 : limit })
    const target = await save('pre-conflict-apply', atTotalLimit)
    for (let i = 1; i < limit; i++) await save('pre-approval-apply', atTotalLimit)
    await sync.rollback(target.id)
    const snapshots = await backups.listBackups()
    expect(snapshots).toHaveLength(Math.max(2, limit))
    expect(snapshots[0]?.reason).toBe('pre-rollback')
    expect(snapshots).toContainEqual(target)
    expect(await backups.readBackup(target.id)).not.toBeNull()
    expect(await backups.readBackup(snapshots[0]!.id)).not.toBeNull()
  },
)

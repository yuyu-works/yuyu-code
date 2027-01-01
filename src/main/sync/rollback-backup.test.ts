import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SYNC_OPTIONAL_DOMAINS, SYNC_MAX_ALL_BACKUPS } from '@shared/config-sync'
import { USER_ROLES_DIR } from '../../agent-host/roles/service'
import { FakeSyncGateway } from './fake-gateway'
import { SyncBackupStore } from './merge'
import { exportPortableWorkspace, type ExportedSyncItems } from './provider'
import { host as testHost } from './test-hosts'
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

it.each(['once', 'twice'])('rechecks saved content after it changes %s', async (change) => {
  const { local, gateway, save, reviewer, backups } = await workspace()
  const target = await save('pre-approval-apply')
  const sync = manager(local, gateway, 'a')
  const create = SyncBackupStore.prototype.createBackup
  let writes = 0
  const spy = vi.spyOn(SyncBackupStore.prototype, 'createBackup')
  spy.mockImplementation(async function (this: SyncBackupStore, params) {
    const result = await create.call(this, params)
    writes++
    if (writes === 1 || change === 'twice') {
      await local.write('ship', 'new command ' + writes)
      await writeFile(reviewer, 'new role ' + writes)
    }
    return result
  })
  try {
    const restore = sync.rollback(target.id)
    if (change === 'twice') await expect(restore).rejects.toThrow(/sync_snapshot_save_failed/)
    else await restore
    expect(writes).toBe(2)
  } finally {
    spy.mockRestore()
  }
  if (change === 'once') {
    expect(await local.read('ship')).toBe('original')
    await sync.rollback((await backups.listBackups())[0]!.id)
  }
  const saved = change === 'once' ? 1 : 2
  expect(await local.read('ship')).toBe('new command ' + saved)
  expect(await readFile(reviewer, 'utf8')).toBe('new role ' + saved)
})

it('uses the last read after retiring the previous attempt', async () => {
  const { local, gateway, save, backups } = await workspace()
  await local.write('ship', 'original')
  const target = await save('pre-conflict-apply')
  const sync = manager(local, gateway, 'a')
  await sync.rollback(target.id, { beforeRestore: () => local.write('ship', 'late') })
  expect(await local.read('ship')).toBe('original')
  await sync.rollback((await backups.listBackups())[0]!.id)
  expect(await local.read('ship')).toBe('late')
})

it.each(['too large', 'unreadable', 'multiple extensions'])(
  'lists workflows it cannot save (%s) and leaves them in place',
  async (issue) => {
    let blocked = false
    const local = await device({
      syncDirFs: {
        readFile: async (file) => {
          if (blocked && file.endsWith('flow.yaml')) throw new Error('busy')
          return readFile(file, 'utf8')
        },
      },
    })
    const dir = join(local.dir, 'workflows')
    await mkdir(dir)
    const file = join(dir, 'flow.yaml')
    await writeFile(file, 'name: old')
    const backups = new SyncBackupStore<ExportedSyncItems>(join(local.dir, 'sync/acc/backups'))
    const { id } = await backups.createBackup({
      reason: 'pre-conflict-apply',
      domains: ['workflows'],
      itemCount: 1,
      state: exportPortableWorkspace(await local.adapter.readLocalInput()),
    })
    const content = issue === 'too large' ? 'x'.repeat(262159) : 'name: new'
    await writeFile(file, content)
    blocked = issue === 'unreadable'
    const sibling = join(dir, 'flow.md')
    if (issue === 'multiple extensions') await writeFile(sibling, 'keep')
    await writeFile(join(dir, 'other.yaml'), 'name: other')
    const host = service(local, new FakeSyncGateway(), { id: 'acc' })
    try {
      await expect(host.restoreSnapshot(id)).rejects.toThrow(/sync_rollback_partial/)
      const pending = (await host.getState()).snapshotRetries![0]!
      expect(pending.kept).toMatchObject([{ names: ['flow'] }])
      await expect(host.retrySnapshot(id, pending.token)).rejects.toThrow(/sync_rollback_failed/)
      expect(await readFile(file, 'utf8')).toBe(content)
      if (issue === 'multiple extensions') expect(await readFile(sibling, 'utf8')).toBe('keep')
      expect(await readdir(dir)).not.toContain('other.yaml')
    } finally {
      host.stop()
    }
  },
)

it('preserves a provider with an independent local key on restore', async () => {
  const a = await testHost(new FakeSyncGateway(), 'a')
  const dir = join(a.device.dir, 'sync/acc/backups')
  const backups = new SyncBackupStore<ExportedSyncItems>(dir)
  const target = await backups.createBackup({
    reason: 'pre-approval-apply',
    domains: ['optional'],
    optionalDomains: { ...DEFAULT_SYNC_OPTIONAL_DOMAINS, modelProviders: true },
    itemCount: 0,
    state: exportPortableWorkspace(await a.adapter.readLocalInput()),
  })
  const { id } = await a.providers().create({
    name: 'Private',
    endpoints: { chat: 'https://private.example/v1' },
    models: [],
  })
  const key = 'synthetic-only-provider-key'
  await a.providers().setKey(id, key)
  await expect(a.sync.rollback(target.id)).rejects.toMatchObject({
    failed: [{ itemId: 'model-provider:' + id }],
  })
  expect(a.providers().get(id)).toBeDefined()
  expect(a.keys.contentsForHost().providerKeys?.[id]).toBe(key)
  const [copy] = await backups.listBackups()
  expect(await readFile(join(dir, copy!.id + '.json'), 'utf8')).not.toContain(key)
})

it.each(['hasDeletions', 'hasReplacements'] as const)(
  'does not charge an already protected target twice (%s)',
  async (flag) => {
    const { local, gateway, backups } = await workspace()
    const state = exportPortableWorkspace(await local.adapter.readLocalInput())
    const take = (protectedTarget = false) =>
      backups.createBackup({
        reason: 'pre-sync-apply',
        domains: ['commands-roles'],
        automatic: true,
        itemCount: 3,
        [flag]: protectedTarget,
        state,
      })
    const target = await take(true)
    for (let n = 0; n < 10; n++) await take()
    const before = await backups.listBackups()
    expect(before).toHaveLength(11)
    await manager(local, gateway, 'a').rollback(target.id)
    const [copy, ...rest] = await backups.listBackups()
    expect(rest).toEqual(before)
    expect(copy).not.toHaveProperty('hasDeletions')
    expect(copy).not.toHaveProperty('hasReplacements')
  },
)

it.each(['delete', 'replace', 'both'])('protects a restore for 30 days (%s)', async (operation) => {
  const { local, gateway, backups, save, reviewer } = await workspace()
  const target = await save('pre-approval-apply')
  if (operation === 'replace') {
    await local.remove('mine')
    await rm(reviewer)
  }
  if (operation === 'delete') await local.write('ship', 'original')
  await manager(local, gateway, 'a').rollback(target.id)
  const [copy] = await backups.listBackups()
  expect(Boolean(copy!.hasDeletions)).toBe(operation !== 'replace')
  expect(Boolean(copy!.hasReplacements)).toBe(operation !== 'delete')
  const later = (days: number) =>
    backups.createBackup({
      reason: 'pre-sync-apply',
      domains: ['commands-roles'],
      state: exportPortableWorkspace({ settings: {} }),
      itemCount: 0,
      hasReplacements: true,
      now: copy!.createdAt + days * 86_400_000,
    })
  for (let i = 0; i < 11; i++) await later(29)
  expect(await backups.readBackup(copy!.id)).not.toBeNull()
  await later(30)
  expect(await backups.readBackup(copy!.id)).toBeNull()
})

it('does not mark protected commands as planned deletions', async () => {
  const { local, gateway, backups, save, reviewer } = await workspace()
  await rm(reviewer)
  await local.write('ship', 'original')
  const target = await save('pre-sync-apply')
  await expect(manager(local, gateway, 'a').rollback(target.id)).rejects.toMatchObject({
    failed: [{ itemId: 'command:mine' }],
  })
  const [copy] = await backups.listBackups()
  expect(copy).not.toHaveProperty('hasDeletions')
  expect(copy).not.toHaveProperty('hasReplacements')
})

it.each(['commands-roles', 'optional', 'selected'] as const)(
  'keeps unrelated originals out of the whole restore file (%s)',
  async (domain) => {
    const a = await testHost(new FakeSyncGateway(), 'a')
    const dir = join(a.device.dir, 'sync/acc/backups')
    const backups = new SyncBackupStore<ExportedSyncItems>(dir)
    const target = await backups.createBackup({
      reason: 'pre-approval-apply',
      domains: domain === 'selected' ? ['optional', 'mcp'] : [domain],
      optionalDomains: { ...optionalDomains, modelProviders: domain !== 'optional' },
      state: exportPortableWorkspace(await a.adapter.readLocalInput()),
      itemCount: 0,
    })
    await a.providers().create({
      name: 'Local',
      endpoints: { chat: 'https://unique-endpoint.example/v1' },
      headers: { 'X-Api-Key': 'private-provider-marker' },
      models: [],
    })
    await a.device.settings.update({
      marketplace: {
        mcp: [
          {
            id: 'manual:00000000-0000-4000-8000-000000000001',
            name: 'test',
            title: 'test',
            source: 'manual',
            version: null,
            agents: 'all',
            on: true,
            spec: {
              type: 'http',
              transport: 'streamable-http',
              url: 'https://unique-mcp.example',
              headers: [{ name: 'Authorization', value: 'private-mcp-marker' }],
            },
          },
        ],
      },
    })
    if (domain === 'selected') {
      await expect(a.sync.rollback(target.id)).rejects.toMatchObject({
        failed: expect.arrayContaining([
          expect.objectContaining({ domain: 'mcp' }),
          expect.objectContaining({ domain: 'optional' }),
        ]),
      })
    } else await a.sync.rollback(target.id)
    const [copy] = await backups.listBackups()
    const json = await readFile(join(dir, copy!.id + '.json'), 'utf8')
    expect(json).not.toMatch(
      /unique-endpoint|unique-mcp|private-provider-marker|private-mcp-marker/,
    )
  },
)

it('explains local exceptions and synced deletions in both restore prompts', async () => {
  for (const [language, expected] of [
    ['zh-CN', ['还原前', '密钥', '附件', '可能', '删除', '其他电脑']],
    ['en', ['Before restore', 'keys', 'attachments', 'may', 'deletions', 'other computers']],
  ] as const) {
    const file = new URL('../../shared/locales/' + language + '/settings.json', import.meta.url)
    const prompt = JSON.parse(await readFile(file, 'utf8')).sync.dialogs.conflict.confirmRestoreDesc
    for (const phrase of expected) expect(prompt).toContain(phrase)
    expect(prompt).toContain('{{kind}}')
  }
})

it.each([true, false])(
  'restores and undoes a provider deletion with a synced key: %s',
  async (keyed) => {
    const gateway = new FakeSyncGateway()
    const a = await testHost(gateway, 'dev-a', undefined, ['optional', 'secrets'])
    const b = await testHost(gateway, 'dev-b', a, ['optional', 'secrets'])
    const create = (on: typeof a, name: string) =>
      on.providers().create({ name, endpoints: { chat: 'https://models.example/v1' }, models: [] })
    await create(b, 'Seed')
    await b.sync.sync()
    await a.sync.sync()
    const [target] = await a.sync.listBackups()
    const { id } = await create(a, 'New')
    const key = 'fixture-synced-provider-key'
    if (keyed) await a.providers().setKey(id, key)
    for (const on of [a, b, a]) await on.sync.sync()
    expect(b.providers().get(id)?.name).toBe('New')
    if (keyed) expect(b.keys.contentsForHost().providerKeys?.[id]).toBe(key)
    const restore = a.sync.rollback(target!.id)
    if (keyed) {
      const failed = [
        {
          operation: 'delete' as const,
          domain: 'optional' as const,
          itemId: 'model-provider:' + id,
        },
      ]
      await expect(restore).rejects.toMatchObject({ failed })
      await expect(a.sync.rollback(target!.id, { retryItems: failed })).rejects.toMatchObject({
        failed,
      })
      expect(a.keys.contentsForHost().providerKeys?.[id]).toBe(key)
    } else {
      await restore
      expect(a.providers().get(id)).toBeNull()
    }
    const [copy] = await a.sync.listBackups()
    expect(copy!.reason).toBe('pre-rollback')
    expect(
      await readFile(join(a.device.dir, 'sync/acc/backups', copy!.id + '.json'), 'utf8'),
    ).not.toContain(key)
    await a.sync.rollback(copy!.id)
    expect(a.providers().get(id)?.name).toBe('New')
    expect(a.keys.contentsForHost().providerKeys?.[id]).toBe(keyed ? key : undefined)
  },
)

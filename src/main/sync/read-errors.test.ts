import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  symlink,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeSyncItemId, isConflictNoticeGroup } from '@shared/config-sync'
import type { HostSyncSnapshot, SyncUnavailableItem } from '@shared/config-sync-bridge'
import type { Platform } from '@shared/platform'
import { USER_COMMANDS_DIR } from '../../agent-host/commands/service'
import type { CustomSkillSyncFsOps } from '../../agent-host/marketplace/skill-sync-files'
import {
  MarketSkillsService,
  type SaveSkill,
  skillsCatalogFile,
} from '../../agent-host/marketplace/skills'
import { USER_ROLES_DIR } from '../../agent-host/roles/service'
import { AgentHostSyncBridge } from '../../agent-host/sync-bridge'
import { SettingsStore } from '../settings'
import { InMemorySyncKeyStore } from './crypto'
import {
  DesktopLocalSyncAdapter,
  readMarkdownDir,
  readWorkflowsDir,
  type SyncDirFsOps,
} from './local-adapter'
import { ConfigSyncManager } from './manager'
import { SyncBackupStore } from './merge'
import { exportPortableWorkspace, MAX_SKILL_FILE_BYTES, type ExportedSyncItems } from './provider'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices, sealWith, type TestDevice } from './test-devices'
import { FakeVault } from './testing/fakes'

const CAN_TEST_CHMOD = process.platform !== 'win32' && process.getuid?.() !== 0
const tempDirs: string[] = []
const lockedPaths: Array<{ path: string; mode: number }> = []

afterEach(removeDevices)

afterEach(async () => {
  for (const { path, mode } of lockedPaths.splice(0).reverse()) {
    await chmod(path, mode).catch(() => {})
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function errnoError(code: string, message = code): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException
  err.code = code
  return err
}

function lockPath(targetPath: string, restoreMode: number): Promise<void> {
  lockedPaths.push({ path: targetPath, mode: restoreMode })
  return chmod(targetPath, 0o000)
}

async function unlockPath(targetPath: string, restoreMode: number): Promise<void> {
  await chmod(targetPath, restoreMode)
  const idx = lockedPaths.findIndex((entry) => entry.path === targetPath)
  if (idx >= 0) lockedPaths.splice(idx, 1)
}

type BridgeDeps = ConstructorParameters<typeof AgentHostSyncBridge>[0]

interface SyncDevice {
  dataDir: string
  settings: SettingsStore
  skills: MarketSkillsService
  adapter: DesktopLocalSyncAdapter
  keyStore: InMemorySyncKeyStore
  manager: ConfigSyncManager
  setSkillFsOps: (ops: CustomSkillSyncFsOps | undefined) => void
  setDirFsOps: (ops: SyncDirFsOps | undefined) => void
  readHostSnapshot: () => Promise<HostSyncSnapshot>
  commandsDir: string
  rolesDir: string
  workflowsDir: string
}

async function makeDevice(
  deviceId: string,
  shared: { vault: FakeVault; keyStore: InMemorySyncKeyStore; now: () => number },
  existingDir?: string,
): Promise<SyncDevice> {
  const dataDir = existingDir ?? (await mkdtemp(join(tmpdir(), `kettu-read-err-${deviceId}-`)))
  if (!existingDir) tempDirs.push(dataDir)
  const settings = await SettingsStore.load(dataDir)
  const log = () => {}
  const skills = new MarketSkillsService({
    userDataPath: dataDir,
    file: skillsCatalogFile(dataDir, log),
    log,
    platform: process.platform === 'win32' ? 'win32' : ('darwin' as Platform),
    home: dataDir,
    settings: () => settings.get().marketplace.skills,
    agents: () => [],
    configFolder: () => null,
    codexSkills: () => Promise.resolve(null),
    kettu: () => Promise.reject(new Error('not used')),
    now: shared.now,
  })

  let skillFsOps: CustomSkillSyncFsOps | undefined
  let dirFsOps: SyncDirFsOps | undefined
  const none = async () => []
  const bridge = new AgentHostSyncBridge({
    plugins: {
      listForSync: none,
      syncUpsert: async () => ({ status: 'skipped' }),
      syncRemove: async () => ({ removed: false }),
    },
    marketSkills: {
      exportCustomSkillsForSync: (unavailable: SyncUnavailableItem[]) =>
        skills.exportCustomSkillsForSync(skillFsOps ?? unavailable),
      syncUpsertCustomSkill: skills.syncUpsertCustomSkill.bind(skills),
      syncDeleteCustomSkill: skills.syncDeleteCustomSkill.bind(skills),
      sync: () => skills.sync(),
    },
    bots: {
      exportPersonasForSync: none,
      syncUpsertPersona: async () => ({ status: 'skipped' }),
      syncDeletePersona: async () => false,
    },
    routines: {
      listRawForSync: none,
      syncUpsertTemplate: async () => ({ status: 'skipped' }),
      syncDeleteTemplate: async () => false,
    },
    providers: {
      listForSync: none,
      syncUpsertStructure: async () => ({ status: 'skipped' }),
      syncRemoveStructure: async () => false,
    },
    listProjects: () => [],
    partBudgetMs: 10_000,
  } as unknown as BridgeDeps)

  const syncDirFs: SyncDirFsOps = {
    readdir: (dirPath) => (dirFsOps?.readdir ? dirFsOps.readdir(dirPath) : readdir(dirPath)),
    readFile: (filePath, encoding) =>
      dirFsOps?.readFile ? dirFsOps.readFile(filePath, encoding) : readFile(filePath, encoding),
  }

  const adapter = new DesktopLocalSyncAdapter({
    userDataPath: dataDir,
    settings,
    syncDirFs,
    agentHost: {
      readSnapshot: () => bridge.readSnapshot(),
      applyChanges: (request) => bridge.applyChanges(request),
    },
  })

  const manager = new ConfigSyncManager({
    accountId: 'acc',
    deviceId,
    dataDir: join(dataDir, 'sync'),
    keyStore: shared.keyStore,
    backend: shared.vault,
    adapter,
    enabledDomains: ['skills', 'commands-roles', 'workflows'],
    requireExecutableGate: false,
    now: shared.now,
  })

  return {
    dataDir,
    settings,
    skills,
    adapter,
    keyStore: shared.keyStore,
    manager,
    setSkillFsOps: (ops) => {
      skillFsOps = ops
    },
    setDirFsOps: (ops) => {
      dirFsOps = ops
    },
    readHostSnapshot: () => bridge.readSnapshot(),
    commandsDir: join(dataDir, USER_COMMANDS_DIR),
    rolesDir: join(dataDir, USER_ROLES_DIR),
    workflowsDir: join(dataDir, 'workflows'),
  }
}

async function makePair() {
  const keyStore = new InMemorySyncKeyStore()
  await keyStore.saveKey('acc', new Uint8Array(32).fill(9))
  let clock = 1_720_000_000_000 // Match FakeVault tombstone timestamps.
  const shared = { vault: new FakeVault(), keyStore, now: () => (clock += 100) }
  const a = await makeDevice('dev-a', shared)
  const b = await makeDevice('dev-b', shared)
  const restartA = () => makeDevice('dev-a', shared, a.dataDir)
  const settle = async (first = a) => {
    for (let round = 0; round < 3; round++) {
      expect((await first.manager.sync()).status).toBe('ok')
      expect((await b.manager.sync()).status).toBe('ok')
    }
  }
  return { a, b, vault: shared.vault, settle, restartA }
}

function vaultEntry(vault: FakeVault, domain: string, logicalId: string) {
  const encoded = encodeSyncItemId(logicalId)
  return (
    vault.store.get(encoded) ??
    vault.store.get(logicalId) ??
    [...vault.store.values()].find(
      (entry) =>
        entry.domain === domain && (entry.itemId === encoded || entry.itemId === logicalId),
    )
  )
}

async function fileExists(filePath: string): Promise<boolean> {
  return readFile(filePath, 'utf8')
    .then(() => true)
    .catch((err: NodeJS.ErrnoException) => err.code !== 'ENOENT')
}

describe('readMarkdownDir and readWorkflowsDir error classification (#12421)', () => {
  it('distinguishes ENOENT from EACCES/EPERM/EBUSY for single files and directories', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kettu-dir-read-'))
    tempDirs.push(dir)
    const cmdDir = join(dir, 'commands')
    const wfDir = join(dir, 'workflows')
    await mkdir(cmdDir, { recursive: true })
    await mkdir(wfDir, { recursive: true })
    await writeFile(join(cmdDir, 'ship.md'), 'ship cmd', 'utf8')
    await writeFile(join(cmdDir, 'deploy.md'), 'deploy cmd', 'utf8')
    await writeFile(join(wfDir, 'ship.yaml'), 'name: ship\n', 'utf8')
    await writeFile(join(wfDir, 'ship.yml'), 'name: fallback-yml\n', 'utf8')
    await writeFile(join(wfDir, 'review.yaml'), 'name: review\n', 'utf8')

    // Missing directories (ENOENT) are NOT unavailable.
    expect(await readMarkdownDir(join(dir, 'missing-cmds'), 'command')).toEqual({
      entries: [],
      unreadable: [],
      state: 'missing',
    })
    expect(await readWorkflowsDir(join(dir, 'missing-wfs'), new Set())).toEqual({
      entries: [],
      unreadable: [],
      state: 'missing',
    })

    for (const code of ['EACCES', 'EPERM', 'EBUSY'] as const) {
      // Directory readdir failure marks scope unavailable.
      const unreadableCmdDir = await readMarkdownDir(cmdDir, 'command', {
        readdir: async () => {
          throw errnoError(code)
        },
      })
      expect(unreadableCmdDir.state).toBe('unreadable')
      expect(unreadableCmdDir.entries).toEqual([])

      const unreadableWfDir = await readWorkflowsDir(wfDir, new Set(), {
        readdir: async () => {
          throw errnoError(code)
        },
      })
      expect(unreadableWfDir.state).toBe('unreadable')
      expect(unreadableWfDir.entries).toEqual([])

      // Single command file failure records unreadable items without dropping healthy siblings.
      const failedCmd = await readMarkdownDir(cmdDir, 'command', {
        readFile: async (filePath, encoding) => {
          if (filePath.endsWith('ship.md')) throw errnoError(code)
          return readFile(filePath, encoding)
        },
      })
      expect(failedCmd.state).toBe('ok')
      expect(failedCmd.unreadable.map((item) => item.itemId)).toEqual(['command:ship'])
      expect(failedCmd.entries.map((item) => item.id)).toEqual(['deploy'])

      // Single workflow file failure blocks lower-priority ship.yml fallback and records unreadable items.
      const failedWf = await readWorkflowsDir(wfDir, new Set(), {
        readFile: async (filePath, encoding) => {
          if (filePath.endsWith('ship.yaml')) throw errnoError(code)
          return readFile(filePath, encoding)
        },
      })
      expect(failedWf.state).toBe('ok')
      expect(failedWf.unreadable.map((item) => item.itemId)).toEqual(['ship'])
      expect(failedWf.entries.map((item) => item.id)).toEqual(['review'])
    }

    // Mid-read ENOENT on ship.md does NOT record a failed item.
    const enoentCmd = await readMarkdownDir(cmdDir, 'command', {
      readFile: async (filePath, encoding) => {
        if (filePath.endsWith('ship.md')) await rm(filePath)
        return readFile(filePath, encoding)
      },
    })
    expect(enoentCmd.state).toBe('ok')
    expect(enoentCmd.unreadable.map((item) => item.itemId)).toEqual([])
    expect(enoentCmd.entries.map((item) => item.id)).toEqual(['deploy'])

    // Mid-read ENOENT on ship.yaml falls through to ship.yml cleanly without failing.
    const enoentWf = await readWorkflowsDir(wfDir, new Set(), {
      readFile: async (filePath, encoding) => {
        if (filePath.endsWith('ship.yaml')) await rm(filePath)
        return readFile(filePath, encoding)
      },
    })
    expect(enoentWf.state).toBe('ok')
    expect(enoentWf.unreadable.map((item) => item.itemId)).toEqual([])
    expect(enoentWf.entries.find((item) => item.id === 'ship')?.content).toBe(
      'name: fallback-yml\n',
    )
  })
})

describe('custom skills sync read error isolation (#12438)', () => {
  async function seedCustomSkill(device: SyncDevice) {
    const srcDir = join(device.dataDir, 'skill-src', 'my-skill')
    await mkdir(srcDir, { recursive: true })
    await writeFile(
      join(srcDir, 'SKILL.md'),
      '---\nname: my-skill\ndescription: Custom test skill\n---\nInitial body.\n',
      'utf8',
    )
    await writeFile(join(srcDir, 'notes.md'), 'keep me', 'utf8')
    const added = await device.skills.add({ kind: 'local', path: srcDir })
    device.settings.update({
      marketplace: { skills: [...device.settings.get().marketplace.skills, added] },
    })
    await device.settings.flush()
    return added
  }

  it.each(['alpha.zip', 'kit.ZIP/alpha'])(
    'keeps the peer version after a phone imports an offline folder (%s)',
    async (relative) => {
      const { a, b, settle, restartA } = await makePair()
      const path = join(a.dataDir, relative)
      const drive = join(a.dataDir, relative.split('/')[0]!)
      const main = '---\nname: alpha\ndescription: Alpha.\n---\nVersion 1.\n'
      await mkdir(path, { recursive: true })
      await writeFile(join(path, 'SKILL.md'), main)
      const phone = await a.skills.add({ kind: 'local', path })
      const marketplace = relative.includes('/')
        ? { skills: [phone] }
        : { skillsEdit: { put: [phone] } }
      a.settings.update({ marketplace })
      await a.settings.flush()
      await settle()
      await rename(drive, drive + '-away')
      await writeFile(drive, 'placeholder')
      const peer = b.skills.managedSkillDir(b.settings.get().marketplace.skills[0]!)
      await writeFile(join(peer, 'SKILL.md'), main.replace('Version 1.', 'Peer 2.'))
      await writeFile(join(peer, 'only.md'), 'New file')
      await b.manager.sync()
      await a.manager.sync()
      await a.skills.reloadSkill(phone.id, saveSkill(a))
      await a.settings.flush()
      await rm(drive)
      await rename(drive + '-away', drive)
      const next = await restartA()
      expect
        .soft(await next.skills.syncLocalSkills([{ id: phone.id }], saveSkill(next)))
        .toEqual([{ id: phone.id, status: 'same' }])
      const folder = next.skills.managedSkillDir(next.settings.get().marketplace.skills[0]!)
      expect.soft(await readFile(join(folder, 'SKILL.md'), 'utf8')).toContain('Peer 2.')
      expect(await readFile(join(folder, 'only.md'), 'utf8')).toBe('New file')
    },
  )

  it('keeps a local skill linked to its source across a pull and a restore', async () => {
    const { a, b, settle } = await makePair()
    const own = await seedCustomSkill(a)
    await settle()
    const peer = b.settings.get().marketplace.skills[0]!
    const notes = join(a.skills.managedSkillDir(own), 'notes.md')
    await writeFile(join(b.skills.managedSkillDir(peer), 'notes.md'), 'updated elsewhere')
    await b.manager.sync()
    const { backupCreated } = await a.manager.sync()
    const local = () => a.settings.get().marketplace.skills.find((entry) => entry.id === own.id)
    expect(await readFile(notes, 'utf8')).toBe('updated elsewhere')
    expect(local()?.origin).toBe(own.origin)
    await a.manager.rollback(backupCreated!.id)
    expect(await readFile(notes, 'utf8')).toBe('keep me')
    expect(local()?.origin).toBe(own.origin)
  })

  it.each(['edited', 'unchanged'])(
    'checks the managed skill after a slow source read (%s)',
    async (change) => {
      const { a, b, settle } = await makePair()
      const own = await seedCustomSkill(a)
      const folder = a.skills.managedSkillDir(own)
      // Portable paths are trimmed. Local binary attachments stay outside the comparison.
      if (change === 'unchanged') await writeFile(join(folder, ' guide.md'), 'local guide')
      await writeFile(join(folder, 'asset.bin'), 'local attachment')
      await settle()
      const peer = b.settings.get().marketplace.skills[0]!
      const peerNotes = join(b.skills.managedSkillDir(peer), 'notes.md')
      await writeFile(peerNotes, 'updated elsewhere')
      expect((await b.manager.sync()).status).toBe('ok')

      const main = join(folder, 'SKILL.md')
      const before = await readFile(main, 'utf8')
      const edited = before.replace('Initial body.', 'Changed here.')
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const service = a.skills as unknown as { readSource(skill: typeof own): Promise<unknown> }
      const read = service.readSource.bind(a.skills)
      service.readSource = async (skill) => {
        entered.resolve()
        await resume.promise
        return read(skill)
      }
      const pull = a.manager.sync()
      try {
        await Promise.race([
          entered.promise,
          pull.then(() => {
            throw new Error('No source read')
          }),
        ])
        if (change === 'edited') await writeFile(main, edited)
      } finally {
        resume.resolve()
      }
      const { conflicts } = await pull
      expect(await readFile(peerNotes, 'utf8')).toBe('updated elsewhere')
      expect(await readFile(join(folder, 'asset.bin'), 'utf8')).toBe('local attachment')
      if (change === 'unchanged') {
        expect(conflicts).toEqual([])
        expect(await readFile(join(folder, 'guide.md'), 'utf8')).toBe('local guide')
        expect(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('updated elsewhere')
        return
      }
      expect.soft(await readFile(main, 'utf8')).toBe(edited)
      expect.soft(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('keep me')
      expect(conflicts).toMatchObject([{ domain: 'skills', itemId: `custom:${own.id}` }])
      const [conflict] = await a.manager.listConflicts()
      expect(conflict?.localValue).toMatchObject({
        files: expect.arrayContaining([{ relativePath: 'SKILL.md', content: edited }]),
      })
      expect(conflict?.remoteValue).toMatchObject({
        files: expect.arrayContaining([{ relativePath: 'notes.md', content: 'updated elsewhere' }]),
      })
      await a.manager.sync()
      expect(await readFile(main, 'utf8')).toBe(edited)
      expect(await a.manager.listConflicts()).toMatchObject([{ id: conflict!.id }])
      await a.manager.resolveConflict(conflict!.id, 'local')
      await settle()
      expect(await readFile(join(b.skills.managedSkillDir(peer), 'SKILL.md'), 'utf8')).toBe(edited)
    },
  )

  async function incomingNotes() {
    const pair = await makePair()
    const { a, b, settle } = pair
    const own = await seedCustomSkill(a)
    await settle()
    const peer = b.settings.get().marketplace.skills[0]!
    const folder = a.skills.managedSkillDir(own)
    const peerFolder = b.skills.managedSkillDir(peer)
    await writeFile(join(peerFolder, 'notes.md'), 'updated elsewhere')
    expect((await b.manager.sync()).status).toBe('ok')
    return { ...pair, folder, peerFolder, own }
  }

  it('keeps a choice open when only an older remote version matches', async () => {
    const { a, b, folder, peerFolder } = await incomingNotes()
    const main = join(folder, 'SKILL.md')
    const initial = await readFile(main, 'utf8')
    await writeFile(main, initial.replace('Initial body.', 'Draft.'))
    await a.manager.sync()
    const [first] = await a.manager.listConflicts()
    await writeFile(main, initial)
    await writeFile(join(folder, 'notes.md'), 'updated elsewhere')
    await writeFile(join(peerFolder, 'notes.md'), 'a newer remote draft')
    await b.manager.sync()
    await a.manager.sync()
    const [latest] = await a.manager.listConflicts()
    expect.soft(latest?.id).toBe(first!.id)
    expect.soft(JSON.stringify(latest?.remoteValue ?? null)).toContain('a newer remote draft')
    expect(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('updated elsewhere')
  })

  it('keeps a new draft saved while the remote choice waits to read locally', async () => {
    const { a, folder } = await incomingNotes()
    const main = join(folder, 'SKILL.md')
    const initial = await readFile(main, 'utf8')
    await writeFile(main, initial.replace('Initial body.', 'First draft.'))
    await a.manager.sync()
    const [first] = await a.manager.listConflicts()
    const latest = initial.replace('Initial body.', 'Second draft.')
    const read = a.adapter.readLocalInput.bind(a.adapter)
    let changed = false
    a.adapter.readLocalInput = async (...args) => {
      if (!changed) {
        changed = true
        await writeFile(main, latest)
      }
      return read(...args)
    }
    const apply = vi.spyOn(a.adapter, 'applyRemoteChanges')
    const held = await a.manager.resolveConflict(first!.id, 'remote')
    expect(changed).toBe(true)
    expect.soft(apply).not.toHaveBeenCalled()
    expect.soft(held.resolved).toBe(false)
    expect.soft(held.localChecksum).not.toBe(first!.localChecksum)
    expect.soft(JSON.stringify(held.localValue)).toContain('Second draft.')
    expect(await readFile(main, 'utf8')).toBe(latest)
    expect((await a.manager.resolveConflict(held.id, 'remote')).resolved).toBe(true)
    expect(await readFile(main, 'utf8')).toBe(initial)
  })

  it.each(['pre-write check', 'read after a failed write'])(
    'reports a failed remote skill choice and allows a retry (%s)',
    async (failure) => {
      const { a, folder, own } = await incomingNotes()
      const itemId = `custom:${own.id}`
      const notes = join(folder, 'notes.md')
      await writeFile(notes, 'local draft')
      await a.manager.sync()
      const [conflict] = await a.manager.listConflicts()
      expect(conflict).toMatchObject({ itemId })

      const service = a.skills as unknown as {
        readCustomSkillFiles(dir: string): Promise<unknown>
        moveFolders(): Promise<void>
      }
      const apply = a.adapter.applyRemoteChanges.bind(a.adapter)
      let failedRead = false
      // Let the manager read the current version before failing the actual folder replacement.
      vi.spyOn(a.adapter, 'applyRemoteChanges').mockImplementationOnce(async (...args) => {
        const checking = failure === 'pre-write check'
        const reason = checking ? 'EPERM' : 'ENOSPC'
        if (checking) {
          vi.spyOn(service, 'readCustomSkillFiles').mockRejectedValueOnce(errnoError(reason))
        } else {
          vi.spyOn(service, 'moveFolders').mockRejectedValueOnce(errnoError(reason))
        }
        const result = await apply(...args)
        expect(result.upserts).toMatchObject([{ itemId, status: 'failed', reason }])
        if (!checking) {
          a.setSkillFsOps({
            readFile: async (path) => {
              if (path !== notes) return readFile(path)
              failedRead = true
              throw errnoError('EPERM')
            },
          })
        }
        return result
      })

      await expect(a.manager.resolveConflict(conflict!.id, 'remote')).rejects.toMatchObject({
        code: 'write_failed',
        message: expect.stringMatching(/\[sync_skill_save_failed\]$/),
      })
      expect(failedRead).toBe(failure === 'read after a failed write')
      expect(await a.manager.listConflicts()).toEqual([conflict])
      expect(await readFile(notes, 'utf8')).toBe('local draft')

      a.setSkillFsOps(undefined)
      expect((await a.manager.resolveConflict(conflict!.id, 'remote')).resolved).toBe(true)
      expect(await readFile(notes, 'utf8')).toBe('updated elsewhere')
      expect(await a.manager.listConflicts()).toEqual([])
    },
  )

  it('ignores a queued skill choice made before the latest save', async () => {
    const { a, restartA, settle, folder, own } = await incomingNotes()
    const main = join(folder, 'SKILL.md')
    const initial = await readFile(main, 'utf8')
    await writeFile(main, initial.replace('Initial body.', 'First draft.'))
    await a.manager.sync()
    const [first] = await a.manager.listConflicts()
    const service = a.skills as unknown as { readSource(skill: typeof own): Promise<unknown> }
    const read = service.readSource.bind(service)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let writes = 0
    service.readSource = async (skill) => {
      writes++
      entered.resolve()
      await resume.promise
      return read(skill)
    }
    const choice = a.manager.resolveConflict(first!.id, 'remote')
    await entered.promise
    const queued = a.manager.resolveConflict(first!.id, 'remote')
    const latest = initial.replace('Initial body.', 'Second draft.')
    try {
      await writeFile(main, latest)
    } finally {
      resume.resolve()
    }
    const [refreshed, stale] = await Promise.all([choice, queued])
    expect(refreshed.resolved).toBe(false)
    expect.soft(stale).toEqual(refreshed)
    expect.soft(writes).toBe(1)
    expect.soft(await readFile(main, 'utf8')).toBe(latest)
    const next = await restartA()
    await settle(next)
    expect(await next.manager.listConflicts()).toEqual([refreshed])
    expect((await next.manager.resolveConflict(first!.id, 'remote')).resolved).toBe(true)
    await settle(next)
    expect(await readFile(main, 'utf8')).toBe(initial)
    expect(await next.manager.listConflicts()).toEqual([])
  })

  it.each(['local', 'remote'] as const)(
    'keeps a new save after choosing the other computer until choosing %s again',
    async (choice) => {
      const { a, settle, restartA, folder, peerFolder, own } = await incomingNotes()
      const main = join(folder, 'SKILL.md')
      const initial = await readFile(main, 'utf8')
      const draft = initial.replace('Initial body.', 'First draft.')
      const latest = initial.replace('Initial body.', 'Second draft.')
      await writeFile(main, draft)
      await a.manager.sync()
      const [first] = await a.manager.listConflicts()
      expect(first).toMatchObject({ itemId: `custom:${own.id}` })
      const service = a.skills as unknown as { readSource(skill: typeof own): Promise<unknown> }
      const read = service.readSource.bind(service)
      service.readSource = async (skill) => {
        service.readSource = read
        await writeFile(main, latest)
        return read(skill)
      }

      const refreshed = await a.manager.resolveConflict(first!.id, 'remote')
      expect.soft(await readFile(main, 'utf8')).toBe(latest)
      expect.soft(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('keep me')
      expect(refreshed).toMatchObject({
        id: first!.id,
        resolved: false,
        localValue: {
          files: expect.arrayContaining([{ relativePath: 'SKILL.md', content: latest }]),
        },
        remoteValue: first!.remoteValue,
      })
      expect(refreshed.localChecksum).not.toBe(first!.localChecksum)
      const next = await restartA()
      await settle(next)
      expect(await next.manager.listConflicts()).toMatchObject([refreshed])
      expect((await next.manager.resolveConflict(first!.id, choice)).resolved).toBe(true)
      await settle(next)
      expect(await next.manager.listConflicts()).toEqual([])
      for (const dir of [folder, peerFolder]) {
        expect(await readFile(join(dir, 'SKILL.md'), 'utf8')).toBe(
          choice === 'local' ? latest : initial,
        )
        expect(await readFile(join(dir, 'notes.md'), 'utf8')).toBe(
          choice === 'local' ? 'keep me' : 'updated elsewhere',
        )
      }
    },
  )

  it.each(['unavailable', 'reverted', 'identical'])(
    'avoids a spurious skill conflict on the final read (%s)',
    async (change) => {
      const { a, folder, peerFolder, settle, own } = await incomingNotes()
      const notes = join(folder, 'notes.md')
      const service = a.skills as unknown as {
        readSource(skill: typeof own): Promise<unknown>
        readCustomSkillFiles(dir: string): Promise<unknown>
      }
      const source = service.readSource.bind(service)
      const read = service.readCustomSkillFiles.bind(service)
      let checked = false
      service.readSource = async (skill) => {
        service.readSource = source
        if (change === 'identical') await writeFile(notes, 'updated elsewhere')
        service.readCustomSkillFiles = async (dir) => {
          service.readCustomSkillFiles = read
          checked = true
          if (change === 'unavailable') {
            await rename(dir, dir + '-away')
            try {
              return await read(dir)
            } finally {
              await rename(dir + '-away', dir)
            }
          }
          if (change === 'reverted') {
            const file = join(dir, 'notes.md')
            await writeFile(file, 'Temporary draft')
            try {
              return await read(dir)
            } finally {
              await writeFile(file, 'keep me')
            }
          }
          return read(dir)
        }
        return source(skill)
      }

      const result = await a.manager.sync()
      expect(checked).toBe(true)
      expect.soft(result.conflicts).toEqual([])
      if (change === 'unavailable') {
        expect(await readFile(notes, 'utf8')).toBe('keep me')
        expect((await a.manager.sync()).status).toBe('ok')
      }
      expect(await readFile(notes, 'utf8')).toBe('updated elsewhere')
      await settle()
      expect(await a.manager.listConflicts()).toEqual([])
      expect(await readFile(notes, 'utf8')).toBe('updated elsewhere')
      expect(await readFile(join(peerFolder, 'notes.md'), 'utf8')).toBe('updated elsewhere')
    },
  )

  function saveSkill(device: SyncDevice): SaveSkill {
    return async (skill) => {
      device.settings.update({ marketplace: { skillsEdit: { put: [skill] } } }, { copies: true })
      await device.settings.flush()
    }
  }

  async function pullEditedSkill(offline = false) {
    const pair = await makePair()
    const { a, b, settle } = pair
    const own = await seedCustomSkill(a)
    await settle()
    const peer = b.settings.get().marketplace.skills[0]!
    const notes = join(a.skills.managedSkillDir(own), 'notes.md')
    const peerNotes = join(b.skills.managedSkillDir(peer), 'notes.md')
    await writeFile(peerNotes, 'updated elsewhere')
    expect((await b.manager.sync()).status).toBe('ok')
    if (offline) await rename(own.origin, own.origin + '-away')
    const { backupCreated } = await a.manager.sync()
    expect(await readFile(notes, 'utf8')).toBe('updated elsewhere')
    return { ...pair, own, notes, peerNotes, backupCreated }
  }

  it('keeps a pulled skill on both computers until the local source changes', async () => {
    const { a, b, vault, settle, own, notes, peerNotes } = await pullEditedSkill()
    const { id, origin } = own
    const local = () => a.settings.get().marketplace.skills[0]!
    const state = async () => (await a.skills.localSources()).sources[id]
    const update = () => a.skills.syncLocalSkills([{ id }], saveSkill(a))

    expect(local().origin).toBe(origin)
    expect(await state()).toEqual({ state: 'same' })
    const revision = vault.revision
    expect(await update()).toEqual([{ id, status: 'same' }])
    expect(local().copy).toBeUndefined()
    expect(await readFile(join(origin, 'notes.md'), 'utf8')).toBe('keep me')
    await settle()
    expect(vault.revision).toBe(revision)
    expect(await readFile(notes, 'utf8')).toBe('updated elsewhere')
    expect(await readFile(peerNotes, 'utf8')).toBe('updated elsewhere')

    // Send an edit while the source record is still beside the installed skill.
    await writeFile(notes, 'edit in the installed skill')
    const portable = exportPortableWorkspace(await a.adapter.readLocalInput())
    const files = [
      { relativePath: 'notes.md', content: 'edit in the installed skill' },
      { relativePath: 'SKILL.md', content: await readFile(join(origin, 'SKILL.md'), 'utf8') },
    ]
    expect(portable.skills[`custom:${id}`]).toMatchObject({ files })
    await settle()
    expect((await b.readHostSnapshot()).customSkills[0]!.files).toEqual(files)
    expect(await state()).toEqual({ state: 'same' })

    await writeFile(join(origin, 'notes.md'), 'new local edit')
    expect(await state()).toEqual({ state: 'changed' })
    expect(await update()).toEqual([{ id, status: 'synced' }])
    expect(await state()).toEqual({ state: 'same' })
    expect(await readFile(join(a.skills.managedSkillDir(local()), 'notes.md'), 'utf8')).toBe(
      'new local edit',
    )
    await settle()
    expect(await readFile(peerNotes, 'utf8')).toBe('new local edit')
  })

  it.each([
    ['before', 'check'],
    ['before', 'update'],
    ['after', 'check'],
    ['after', 'update'],
  ])(
    'keeps both computers on the pulled version after an offline reload (removed %s pull, %s first)',
    async (removed, first) => {
      const pair = await pullEditedSkill(removed === 'before')
      const { a, own, restartA, settle, peerNotes, vault } = pair
      const { id, origin } = own
      if (removed === 'after') await rename(origin, origin + '-away')
      expect(own.copy).toBeUndefined()
      await a.skills.reloadSkill(id, saveSkill(a))
      await rename(origin + '-away', origin)

      const next = await restartA()
      const local = () => next.settings.get().marketplace.skills[0]!
      const state = async () => (await next.skills.localSources()).sources[id]
      const update = () => next.skills.syncLocalSkills([{ id }], saveSkill(next))
      const notes = () => readFile(join(next.skills.managedSkillDir(local()), 'notes.md'), 'utf8')
      expect(local().origin).toBe(origin)
      expect(await readFile(join(origin, 'notes.md'), 'utf8')).toBe('keep me')
      if (first === 'check') expect(await state()).toEqual({ state: 'same' })
      expect(await update()).toEqual([{ id, status: 'same' }])
      expect(await state()).toEqual({ state: 'same' })
      expect(local().copy).toBeUndefined()
      const revision = vault.revision
      await settle(next)
      expect(vault.revision).toBe(revision)
      expect(await notes()).toBe('updated elsewhere')
      expect(await readFile(peerNotes, 'utf8')).toBe('updated elsewhere')

      await writeFile(join(origin, 'notes.md'), 'changed after reconnecting')
      expect(await state()).toEqual({ state: 'changed' })
      expect(await update()).toEqual([{ id, status: 'synced' }])
      expect(await state()).toEqual({ state: 'same' })
      await settle(next)
      expect(await notes()).toBe('changed after reconnecting')
      expect(await readFile(peerNotes, 'utf8')).toBe('changed after reconnecting')
    },
  )

  it('restores the original files and source comparison from the pre-pull snapshot', async () => {
    const { a, own, notes, backupCreated } = await pullEditedSkill()
    expect((await a.skills.localSources()).sources[own.id]).toEqual({ state: 'same' })
    await a.manager.rollback(backupCreated!.id)
    expect(await readFile(notes, 'utf8')).toBe('keep me')
    expect(a.settings.get().marketplace.skills[0]!.origin).toBe(own.origin)
    expect((await a.skills.localSources()).sources[own.id]).toEqual({ state: 'same' })
  })

  it('keeps skipped attachment counts local without changing ordinary sync', async () => {
    const { a, b, vault, settle } = await makePair()
    const skill = await seedCustomSkill(a)
    await settle()
    const before = exportPortableWorkspace(await a.adapter.readLocalInput())
    const revision = vault.revision
    const dir = a.skills.managedSkillDir(skill)
    await writeFile(join(dir, 'private.png'), Buffer.from([1, 0, 2]))
    await writeFile(join(dir, 'private.bin'), 'private bytes')
    const snapshot = (await a.readHostSnapshot()).customSkills[0]
    expect(snapshot).toMatchObject({ omittedFiles: 2 })
    expect(JSON.stringify(snapshot)).not.toContain('private')
    expect(exportPortableWorkspace(await a.adapter.readLocalInput())).toEqual(before)
    await settle()
    expect(vault.revision).toBe(revision)
    await writeFile(join(dir, 'notes.md'), 'changed locally')
    await settle()
    const peer = b.skills.managedSkillDir(b.settings.get().marketplace.skills[0]!)
    expect(await readFile(join(peer, 'notes.md'), 'utf8')).toBe('changed locally')
    expect(await readdir(peer)).not.toContain('private.png')
    expect(await a.manager.listConflicts()).toEqual([])
    expect(await b.manager.listConflicts()).toEqual([])
  })

  it('syncs ordinary ._ text files with the rest of a custom skill', async () => {
    const { a, b, vault, settle } = await makePair()
    const dir = a.skills.managedSkillDir(await seedCustomSkill(a))
    const text = 'Café notes'
    await writeFile(join(dir, '._notes.md'), text)
    await settle()
    const peer = b.skills.managedSkillDir(b.settings.get().marketplace.skills[0]!)
    expect(await readFile(join(peer, '._notes.md'), 'utf8')).toBe(text)
    const revision = vault.revision
    await settle()
    expect(vault.revision).toBe(revision)
    await writeFile(join(dir, 'notes.md'), 'edited')
    await settle()
    expect(await readFile(join(peer, 'notes.md'), 'utf8')).toBe('edited')
    for (const folder of [dir, peer]) {
      expect(await readFile(join(folder, '._notes.md'), 'utf8')).toBe(text)
    }
  })

  it('restores a skill with only system metadata beside its text', async () => {
    const { a } = await makePair()
    const skill = await seedCustomSkill(a)
    const dir = a.skills.managedSkillDir(skill)
    const store = new SyncBackupStore<ExportedSyncItems>(
      join(a.dataDir, 'sync/backups'),
      sealWith(a.keyStore),
    )
    const { id } = await store.createBackup({
      reason: 'pre-approval-apply',
      domains: ['skills'],
      itemCount: 1,
      state: exportPortableWorkspace(await a.adapter.readLocalInput()),
    })
    for (const name of ['.DS_Store', 'Thumbs.db', 'desktop.ini', '._notes.md']) {
      await writeFile(join(dir, name), Buffer.from([1, 0, 2]))
    }
    await writeFile(join(dir, 'notes.md'), 'edited')
    expect((await a.readHostSnapshot()).customSkills[0]?.omittedFiles ?? 0).toBe(0)
    await a.manager.rollback(id)
    expect(await readFile(join(dir, 'notes.md'), 'utf8')).toBe('keep me')
  })

  it('leaves a modified skill and an attachment in place on replacement', async () => {
    const { a } = await makePair()
    const skill = await seedCustomSkill(a)
    const dir = a.skills.managedSkillDir(skill)
    const store = new SyncBackupStore<ExportedSyncItems>(
      join(a.dataDir, 'sync/backups'),
      sealWith(a.keyStore),
    )
    const { id } = await store.createBackup({
      reason: 'pre-approval-apply',
      domains: ['skills'],
      itemCount: 1,
      state: exportPortableWorkspace(await a.adapter.readLocalInput()),
    })
    const bytes = Buffer.from([255, 252, 128])
    await writeFile(join(dir, 'notes.md'), 'edited')
    await writeFile(join(dir, 'opaque'), bytes)
    await expect(a.manager.rollback(id)).rejects.toMatchObject({
      failed: [{ operation: 'upsert', itemId: `custom:${skill.id}` }],
    })
    expect(await readFile(join(dir, 'opaque'))).toEqual(bytes)
    expect(await readFile(join(dir, 'notes.md'), 'utf8')).toBe('edited')
  })

  it.each(['image', 'binary', 'large', 'unreadable', 'link'])(
    'does not remove a custom skill with a local-only file (%s)',
    async (kind) => {
      if (kind === 'link' && process.platform === 'win32') return
      const { a } = await makePair()
      const store = new SyncBackupStore<ExportedSyncItems>(
        join(a.dataDir, 'sync/backups'),
        sealWith(a.keyStore),
      )
      const { id } = await store.createBackup({
        reason: 'pre-approval-apply',
        domains: ['skills'],
        itemCount: 0,
        state: exportPortableWorkspace(await a.adapter.readLocalInput()),
      })
      const skill = await seedCustomSkill(a)
      const dir = a.skills.managedSkillDir(skill)
      const extra = join(dir, kind === 'image' ? 'only.png' : 'extra')
      if (kind === 'link') await symlink('notes.md', extra)
      else if (kind === 'large') await writeFile(extra, 'x'.repeat(MAX_SKILL_FILE_BYTES + 1))
      else if (kind === 'unreadable') {
        await writeFile(extra, 'private')
        a.setSkillFsOps({
          readFile: async (file) => {
            if (file === extra) throw errnoError('EBUSY')
            return readFile(file)
          },
        })
      } else await writeFile(extra, Buffer.from([1, 0, 2]))
      await expect(a.manager.rollback(id)).rejects.toMatchObject({
        failed: [{ operation: 'delete', itemId: `custom:${skill.id}` }],
      })
      expect(await readdir(dir)).toContain(kind === 'image' ? 'only.png' : 'extra')
      expect(a.settings.get().marketplace.skills[0]?.id).toBe(skill.id)
    },
  )

  it('keeps oversized local notes out of both a pull and a snapshot replacement', async () => {
    const { a, b, settle } = await makePair()
    const skill = await seedCustomSkill(a)
    await settle()
    const original = exportPortableWorkspace(await a.adapter.readLocalInput())
    const notes = join(a.skills.managedSkillDir(skill), 'notes.md')
    const mine = 'x'.repeat(MAX_SKILL_FILE_BYTES + 1)
    await writeFile(notes, mine)
    const peer = b.settings.get().marketplace.skills[0]!
    await writeFile(join(b.skills.managedSkillDir(peer), 'notes.md'), 'peer')
    await b.manager.sync()
    await a.manager.sync()
    expect(await readFile(notes, 'utf8')).toBe(mine)
    const restore = a.adapter.restoreBackupState(original, { domains: ['skills'] })
    await expect(restore).rejects.toMatchObject({
      failed: [{ operation: 'upsert', domain: 'skills', itemId: `custom:${skill.id}` }],
    })
    expect(await readFile(notes, 'utf8')).toBe(mine)
  })

  it.skipIf(!CAN_TEST_CHMOD)(
    'marks one custom skill unreadable on EACCES (chmod 000) so peer notes.md is never deleted, while ENOENT deletion still syncs',
    async () => {
      const { a, b, settle } = await makePair()
      const skillA = await seedCustomSkill(a)
      await settle()

      const skillB = b.settings.get().marketplace.skills.find((s) => s.name === 'my-skill')!
      expect(skillB).toBeDefined()
      const notesPathA = join(a.skills.managedSkillDir(skillA), 'notes.md')
      const skillMdPathA = join(a.skills.managedSkillDir(skillA), 'SKILL.md')
      const notesPathB = join(b.skills.managedSkillDir(skillB), 'notes.md')
      const skillMdPathB = join(b.skills.managedSkillDir(skillB), 'SKILL.md')
      expect(await readFile(notesPathB, 'utf8')).toBe('keep me')

      // Update SKILL.md on A and make notes.md unreadable (chmod 000).
      await writeFile(
        skillMdPathA,
        '---\nname: my-skill\ndescription: Custom test skill\n---\nUpdated body.\n',
        'utf8',
      )
      await lockPath(notesPathA, 0o644)

      const snapWhileLocked = await a.readHostSnapshot()
      expect(snapWhileLocked.unavailableItems).toMatchObject([
        { domain: 'skills', itemId: `custom:${skillA.id}`, reason: 'read_failed' },
      ])
      const syncA = await a.manager.sync()
      expect(syncA).toMatchObject({ status: 'ok', deleted: 0 })
      const syncB = await b.manager.sync()
      expect(syncB).toMatchObject({ status: 'ok', deleted: 0 })

      // Peer's notes.md MUST remain intact.
      expect(await readFile(notesPathB, 'utf8')).toBe('keep me')

      // Restore permissions -> SKILL.md update reaches peer while notes.md stays intact.
      await unlockPath(notesPathA, 0o644)
      await settle()
      expect(await readFile(skillMdPathB, 'utf8')).toContain('Updated body.')
      expect(await readFile(notesPathB, 'utf8')).toBe('keep me')

      // Genuine ENOENT deletion of notes.md syncs cleanly to peer.
      await rm(notesPathA)
      await settle()
      expect(await fileExists(notesPathB)).toBe(false)
      expect(await readFile(skillMdPathB, 'utf8')).toContain('Updated body.')
    },
  )

  it.each(['peer first', 'local first', 'local EPERM'])(
    'clears a custom skill conflict only after both computers uninstall it (%s)',
    async (order) => {
      const { a, b, folder, peerFolder, own, vault } = await incomingNotes()
      const notes = join(folder, 'notes.md')
      const itemId = `custom:${own.id}`
      const uninstall = async (device: SyncDevice, dir: string) => {
        device.settings.update({ marketplace: { skills: [] } })
        await device.settings.flush()
        await rm(dir, { recursive: true, force: true })
        expect((await device.manager.sync()).status).toBe('ok')
      }

      if (order === 'local first') {
        // Uninstall before pulling the peer's edit so the conflict holds a local tombstone.
        await uninstall(a, folder)
      } else {
        await writeFile(notes, 'local draft')
        expect((await a.manager.sync()).status).toBe('ok')
      }
      const [conflict] = await a.manager.listConflicts()
      expect(conflict).toMatchObject({ itemId })
      if (order === 'local first') expect(conflict!.localChecksum).toBe('deleted')

      await uninstall(b, peerFolder)
      const removed = vaultEntry(vault, 'skills', itemId)
      expect(removed?.deleted).toBe(true)
      const notice = [...vault.store.values()].find((entry) =>
        isConflictNoticeGroup(entry.domain, entry.itemId),
      )
      expect(notice?.deleted).toBe(false)
      const revision = vault.revision
      if (order !== 'local first') {
        expect((await a.manager.sync()).status).toBe('ok')
        const held = await a.manager.listConflicts()
        expect(held).toMatchObject([{ id: conflict!.id, remoteChecksum: 'deleted' }])
        if (order === 'local EPERM') {
          a.setSkillFsOps({
            readFile: async (path) => {
              if (path === notes) throw errnoError('EPERM')
              return readFile(path)
            },
          })
          expect((await a.readHostSnapshot()).unavailableScopes).toContain('skills.custom')
          expect((await a.manager.sync()).status).toBe('ok')
          expect(await a.manager.listConflicts()).toEqual(held)
          expect(await readFile(notes, 'utf8')).toBe('local draft')
          return
        }
        await uninstall(a, folder)
      }

      for (let round = 0; round < 3; round++) {
        expect((await a.manager.sync()).status).toBe('ok')
        expect((await b.manager.sync()).status).toBe('ok')
        if (round === 0) continue
        for (const device of [a, b]) {
          expect(await device.manager.listConflicts()).toEqual([])
          expect(device.settings.get().marketplace.skills).toEqual([])
        }
        for (const dir of [folder, peerFolder]) {
          expect(await fileExists(join(dir, 'SKILL.md'))).toBe(false)
          expect(await fileExists(join(dir, 'notes.md'))).toBe(false)
        }
        // Only the peer notice is withdrawn. The deleted skill must stay untouched.
        expect(vaultEntry(vault, 'skills', itemId)).toEqual(removed)
        expect(vault.store.get(notice!.itemId)).toMatchObject({
          deleted: true,
          revision: revision + 1,
        })
        expect(vault.revision).toBe(revision + 1)
      }
    },
  )

  it('shields custom skills on EPERM without tombstones and still syncs genuine skill deletion', async () => {
    const { a, b, settle } = await makePair()
    const skillA = await seedCustomSkill(a)
    await settle()

    const skillB = b.settings.get().marketplace.skills.find((s) => s.name === 'my-skill')!
    const notesPathA = join(a.skills.managedSkillDir(skillA), 'notes.md')
    const notesPathB = join(b.skills.managedSkillDir(skillB), 'notes.md')
    expect(await readFile(notesPathB, 'utf8')).toBe('keep me')

    a.setSkillFsOps({
      readFile: async (filePath) => {
        if (filePath === notesPathA) throw errnoError('EPERM')
        return readFile(filePath)
      },
    })
    expect((await a.readHostSnapshot()).unavailableScopes).toContain('skills.custom')
    expect(await a.manager.sync()).toMatchObject({ status: 'ok', deleted: 0 })
    expect(await b.manager.sync()).toMatchObject({ status: 'ok', deleted: 0 })
    expect(await readFile(notesPathB, 'utf8')).toBe('keep me')

    // Clear EPERM and genuinely delete the custom skill on A -> deletion syncs to B.
    a.setSkillFsOps(undefined)
    a.settings.update({ marketplace: { skills: [] } })
    await a.settings.flush()
    await rm(a.skills.managedSkillDir(skillA), { recursive: true, force: true })
    await settle()
    expect(b.settings.get().marketplace.skills.find((s) => s.name === 'my-skill')).toBeUndefined()
    expect(await fileExists(notesPathB)).toBe(false)
  })
})

describe('commands-roles and workflows sync read error isolation (#12421)', () => {
  async function seedFiles(device: SyncDevice) {
    await mkdir(device.commandsDir, { recursive: true })
    await mkdir(device.rolesDir, { recursive: true })
    await mkdir(device.workflowsDir, { recursive: true })
    await writeFile(join(device.commandsDir, 'ship.md'), '# Ship v1\n', 'utf8')
    await writeFile(join(device.commandsDir, 'deploy.md'), '# Deploy v1\n', 'utf8')
    await writeFile(join(device.rolesDir, 'reviewer.md'), '# Reviewer v1\n', 'utf8')
    await writeFile(join(device.rolesDir, 'writer.md'), '# Writer v1\n', 'utf8')
    await writeFile(join(device.workflowsDir, 'ship.yaml'), 'name: ship\nsteps: []\n', 'utf8')
    await writeFile(join(device.workflowsDir, 'review.yaml'), 'name: review\nsteps: []\n', 'utf8')
  }

  async function firstCommands(existing = false) {
    const { a, b } = await makePair()
    await mkdir(a.commandsDir, { recursive: true })
    await writeFile(join(a.commandsDir, 'ship.md'), 'ship')
    await writeFile(join(a.commandsDir, 'deploy.md'), 'deploy')
    if (existing) await mkdir(b.commandsDir, { recursive: true })
    expect((await a.manager.sync()).status).toBe('ok')
    const { backupCreated } = await b.manager.sync()
    const ship = join(b.commandsDir, 'ship.md')
    const deploy = join(b.commandsDir, 'deploy.md')
    expect(await readFile(ship, 'utf8')).toBe('ship')
    expect(await readFile(deploy, 'utf8')).toBe('deploy')
    return { a, b, id: backupCreated!.id, ship, deploy }
  }

  const undoShip = {
    domain: 'commands-roles',
    itemId: 'command:ship',
    operation: 'delete',
  } as const

  async function interruptedCommandSync() {
    const gateway = new FakeSyncGateway()
    const a = await device()
    const b = await device()
    const writer = manager(a, gateway, 'dev-a')
    const reader = manager(b, gateway, 'dev-b')
    await reader.importRecoveryCode((await writer.initializeNewKey()).recoveryCode)
    await rm(b.commands, { recursive: true })
    await a.write('ship', 'ship')
    await a.write('deploy', 'deploy')
    await writer.sync()
    const apply = b.adapter.applyRemoteChanges.bind(b.adapter)
    vi.spyOn(b.adapter, 'applyRemoteChanges').mockImplementationOnce(async (batch) => {
      const result = await apply(batch)
      reader.abort()
      return result
    })
    expect((await reader.sync()).status).toBe('disabled')
    const restarted = manager(b, gateway, 'dev-b')
    const id = (await restarted.listBackups())[0]!.id
    await expect(restarted.rollback(id)).rejects.toMatchObject({
      failed: [expect.anything(), expect.anything()],
    })
    return { b, restarted, id }
  }

  it('omits a manually deleted command on retry after interrupted sync', async () => {
    const { b, restarted, id } = await interruptedCommandSync()
    await b.remove('ship')
    const deploy = { ...undoShip, itemId: 'command:deploy' }
    await expect(restarted.rollback(id, { retryItems: [undoShip, deploy] })).rejects.toMatchObject({
      failed: [{ ...deploy, reason: 'not_readable' }],
    })
    await expect(restarted.rollback(id, { retryItems: [undoShip] })).resolves.toMatchObject({ id })
    expect(await b.read('deploy')).toBe('deploy')
  })

  it('reports unconfirmed commands on restore and retry after interrupted sync', async () => {
    const { b, restarted, id } = await interruptedCommandSync()
    const encoded = { ...undoShip, itemId: encodeSyncItemId(undoShip.itemId) }
    await expect(restarted.rollback(id, { retryItems: [encoded] })).rejects.toMatchObject({
      failed: [{ ...undoShip, reason: 'not_readable' }],
    })
    expect(await b.read('ship')).toBe('ship')
    expect(await b.read('deploy')).toBe('deploy')
    await rename(b.commands, join(b.dir, 'offline'))
    await expect(restarted.rollback(id, { retryItems: [undoShip] })).rejects.toMatchObject({
      failed: [{ ...undoShip, reason: 'not_readable' }],
    })
  })

  it('keeps the moved command and any last write to its open file in this snapshot', async () => {
    const { b, id, ship } = await firstCommands()
    const handle = await open(ship, 'r+')
    try {
      await b.manager.rollback(id)
      await handle.writeFile('last save')
    } finally {
      await handle.close()
    }
    const folder = join(b.dataDir, 'sync', 'backups', id)
    const files = await readdir(folder)
    const saved = await Promise.all(files.map((name) => readFile(join(folder, name), 'utf8')))
    expect(saved.sort()).toEqual(['deploy', 'last save'])
    expect(await fileExists(ship)).toBe(false)
  })

  it('leaves commands in place if the snapshot cannot receive them', async () => {
    const { b, id, ship, deploy } = await firstCommands()
    await writeFile(join(b.dataDir, 'sync', 'backups', id), 'occupied')
    await expect(b.manager.rollback(id)).rejects.toMatchObject({
      failed: [expect.anything(), expect.anything()],
    })
    expect(await readFile(ship, 'utf8')).toBe('ship')
    expect(await readFile(deploy, 'utf8')).toBe('deploy')
  })

  it.each(['new', 'existing'] as const)(
    'undoes only commands brought by this sync (folder: %s)',
    async (kind) => {
      const { b, id, ship, deploy } = await firstCommands(kind === 'existing')
      const later = join(b.commandsDir, 'later.md')
      await writeFile(later, 'mine')
      await b.manager.rollback(id)
      expect(await fileExists(ship)).toBe(false)
      expect(await fileExists(deploy)).toBe(false)
      expect(await readFile(later, 'utf8')).toBe('mine')
    },
  )

  it('keeps a command whose file was there before the sync wrote it', async () => {
    const { a, b } = await makePair()
    await seedFiles(a)
    expect((await a.manager.sync()).status).toBe('ok')
    const ship = join(b.commandsDir, 'ship.md')
    const apply = b.adapter.applyRemoteChanges.bind(b.adapter)
    vi.spyOn(b.adapter, 'applyRemoteChanges').mockImplementationOnce(async (batch) => {
      // Saved after the sync read this computer, so neither it nor the snapshot knows the file.
      await mkdir(b.commandsDir, { recursive: true })
      await writeFile(ship, 'mine')
      return apply(batch)
    })
    const { backupCreated } = await b.manager.sync()
    expect(await readFile(ship, 'utf8')).toBe('# Ship v1\n')
    await expect(b.manager.rollback(backupCreated!.id)).rejects.toMatchObject({
      status: 'partial',
      failed: [{ ...undoShip, reason: 'not_readable' }],
    })
    expect(await readFile(ship, 'utf8')).toBe('# Ship v1\n')
    expect(await fileExists(join(b.commandsDir, 'deploy.md'))).toBe(false)
  })

  it.each(['first', 'second'] as const)(
    'undoes what the %s sync and those after it brought',
    async (from) => {
      const { a, b } = await makePair()
      await mkdir(a.commandsDir, { recursive: true })
      const ids: string[] = []
      for (const name of ['ship', 'deploy']) {
        await writeFile(join(a.commandsDir, `${name}.md`), name)
        expect((await a.manager.sync()).status).toBe('ok')
        ids.push((await b.manager.sync()).backupCreated!.id)
      }
      await b.manager.rollback(ids[from === 'first' ? 0 : 1]!)
      expect(await fileExists(join(b.commandsDir, 'ship.md'))).toBe(from === 'second')
      expect(await fileExists(join(b.commandsDir, 'deploy.md'))).toBe(false)
    },
  )

  it.each(['sync', 'user'] as const)(
    'undoes an added command that a later sync updated, unless edited here (%s)',
    async (by) => {
      const { a, b, id, ship, deploy } = await firstCommands()
      if (by === 'user') {
        await writeFile(ship, 'my edit')
        expect((await b.manager.sync()).status).toBe('ok')
        expect((await a.manager.sync()).status).toBe('ok')
      }
      await writeFile(join(a.commandsDir, 'ship.md'), 'ship v2')
      expect((await a.manager.sync()).status).toBe('ok')
      expect((await b.manager.sync()).status).toBe('ok')
      expect(await readFile(ship, 'utf8')).toBe('ship v2')
      if (by === 'sync') {
        await b.manager.rollback(id)
        expect(await fileExists(ship)).toBe(false)
      } else {
        await expect(b.manager.rollback(id)).rejects.toMatchObject({
          status: 'partial',
          failed: [{ ...undoShip, reason: 'local_change' }],
        })
        expect(await readFile(ship, 'utf8')).toBe('ship v2')
      }
      expect(await fileExists(deploy)).toBe(false)
    },
  )

  it.each(['offline', 'missing'] as const)(
    'reports both commands left during rollback (folder: %s)',
    async (kind) => {
      const { b, id, ship, deploy } = await firstCommands()
      b.setDirFsOps({
        readdir: async (dir) => {
          if (dir === b.commandsDir) throw errnoError(kind === 'offline' ? 'EACCES' : 'ENOENT')
          return readdir(dir)
        },
      })
      await expect(b.manager.rollback(id)).rejects.toMatchObject({
        status: 'failed',
        failed: expect.arrayContaining([
          expect.objectContaining({ ...undoShip, reason: 'not_readable' }),
          expect.objectContaining({ ...undoShip, itemId: 'command:deploy' }),
        ]),
        retryItems: [expect.anything(), expect.anything()],
      })
      expect(await readFile(ship, 'utf8')).toBe('ship')
      expect(await readFile(deploy, 'utf8')).toBe('deploy')
      b.setDirFsOps(undefined)
      await b.manager.rollback(id, { retryItems: [undoShip] })
      expect(await fileExists(ship)).toBe(false)
      expect(await fileExists(deploy)).toBe(true)
    },
  )

  it('reports an edited command and rolls back its unchanged sibling', async () => {
    const { b, id, ship, deploy } = await firstCommands()
    await writeFile(ship, 'my edit')
    await expect(b.manager.rollback(id)).rejects.toMatchObject({
      status: 'partial',
      appliedCount: 1,
      failed: [{ ...undoShip, reason: 'local_change' }],
    })
    expect(await readFile(ship, 'utf8')).toBe('my edit')
    expect(await fileExists(deploy)).toBe(false)
  })

  it('remembers the command after a restart and keeps a new file with identical text', async () => {
    const gateway = new FakeSyncGateway()
    const a = await device()
    const b = await device()
    const writer = manager(a, gateway, 'dev-a')
    const reader = manager(b, gateway, 'dev-b')
    const { recoveryCode } = await writer.initializeNewKey()
    await reader.importRecoveryCode(recoveryCode)
    await rm(b.commands, { recursive: true })
    await a.write('ship', 'ship')
    await a.write('deploy', 'deploy')
    await writer.sync()
    const { backupCreated } = await reader.sync()
    await reader.dispose()
    await rename(b.path('ship'), join(b.dir, 'previous'))
    await b.write('ship', 'ship')
    const restarted = manager(b, gateway, 'dev-b')
    await expect(restarted.rollback(backupCreated!.id)).rejects.toMatchObject({
      status: 'partial',
      appliedCount: 1,
      failed: [undoShip],
    })
    expect(await b.read('ship')).toBe('ship')
    expect(await b.read('deploy')).toBeNull()
  })

  it('checks the command again after the rollback read', async () => {
    const { b, id, ship, deploy } = await firstCommands()
    b.setDirFsOps({
      readFile: async (file, encoding) => {
        const text = await readFile(file, encoding)
        if (file === ship) await writeFile(ship, 'edited during restore')
        return text
      },
    })
    await expect(b.manager.rollback(id)).rejects.toMatchObject({
      status: 'partial',
      appliedCount: 1,
      failed: [undoShip],
    })
    expect(await readFile(ship, 'utf8')).toBe('edited during restore')
    expect(await fileExists(deploy)).toBe(false)
  })

  it.each(['commands', 'roles'] as const)(
    'keeps the missing %s folder when rolling back the other folder',
    async (missing) => {
      const { a, b, settle } = await makePair()
      await seedFiles(a)
      await settle()
      const commands = missing === 'commands'
      const folder = commands ? a.commandsDir : a.rolesDir
      const changed = (d: SyncDevice) =>
        commands ? join(d.rolesDir, 'reviewer.md') : join(d.commandsDir, 'ship.md')
      const original = await readFile(changed(a), 'utf8')
      const moved = join(a.dataDir, 'offline')
      await rename(folder, moved)
      await writeFile(changed(b), 'updated on B')
      expect((await b.manager.sync()).status).toBe('ok')
      const { backupCreated } = await a.manager.sync()
      expect(await readFile(changed(a), 'utf8')).toBe('updated on B')
      await rename(moved, folder)

      const store = new SyncBackupStore<ExportedSyncItems>(
        join(a.dataDir, 'sync', 'backups'),
        sealWith(a.keyStore),
      )
      const snapshot = (await store.readBackup(backupCreated!.id))!
      const scope = commands ? 'commandsRoles.commands' : 'commandsRoles.roles'
      expect(snapshot.state.unavailableScopes).toContain(scope)
      const expectRestored = async () => {
        expect(await readFile(changed(a), 'utf8')).toBe(original)
        const names = commands ? ['Ship', 'Deploy'] : ['Reviewer', 'Writer']
        for (const name of names) {
          expect(await readFile(join(folder, `${name.toLowerCase()}.md`), 'utf8')).toBe(
            `# ${name} v1\n`,
          )
        }
      }
      await a.manager.rollback(backupCreated!.id)
      await expectRestored()

      // Older snapshots only recorded that the directory was missing.
      await writeFile(changed(a), 'another change')
      await a.adapter.restoreBackupState(
        { ...snapshot.state, unavailableScopes: [], missingScopes: [scope] },
        { domains: ['commands-roles'] },
      )
      await expectRestored()
    },
  )

  it('restores readable siblings and retries a busy file only when readable', async () => {
    const { a } = await makePair()
    await seedFiles(a)
    const snapshot = exportPortableWorkspace(await a.adapter.readLocalInput())
    const command = join(a.commandsDir, 'ship.md')
    const role = join(a.rolesDir, 'writer.md')
    await writeFile(command, 'local command')
    await writeFile(role, 'local role')
    a.setDirFsOps({
      readFile: async (path, encoding) => {
        if (path === command) throw errnoError('EBUSY')
        return readFile(path, encoding)
      },
    })
    const domains = ['commands-roles'] as const
    const item = { operation: 'upsert', domain: 'commands-roles', itemId: 'command:ship' } as const
    const retryItems = [item]
    await expect(a.adapter.restoreBackupState(snapshot, { domains })).rejects.toMatchObject({
      failed: retryItems,
    })
    expect(await readFile(command, 'utf8')).toBe('local command')
    expect(await readFile(role, 'utf8')).toBe('# Writer v1\n')
    a.setDirFsOps(undefined)
    await writeFile(role, 'another edit')
    await a.adapter.restoreBackupState(snapshot, { domains, retryItems })
    expect(await readFile(command, 'utf8')).toBe('# Ship v1\n')
    expect(await readFile(role, 'utf8')).toBe('another edit')
  })

  it('keeps commands added by the user after a snapshot of an empty folder', async () => {
    const { a, b, settle } = await makePair()
    await seedFiles(a)
    await settle()
    await rm(join(a.commandsDir, 'ship.md'))
    await rm(join(a.commandsDir, 'deploy.md'))
    await writeFile(join(b.rolesDir, 'reviewer.md'), 'updated on B')
    await b.manager.sync()
    const { backupCreated } = await a.manager.sync()
    const later = join(a.commandsDir, 'later.md')
    await writeFile(later, 'new')
    await a.manager.rollback(backupCreated!.id)
    expect(await readFile(later, 'utf8')).toBe('new')
    expect(await readFile(join(a.rolesDir, 'reviewer.md'), 'utf8')).toBe('# Reviewer v1\n')
  })

  it('keeps a conflict open if the file became unreadable before choosing local', async () => {
    const { a, b } = await makePair()
    await seedFiles(a)
    await a.manager.sync()
    await mkdir(b.commandsDir, { recursive: true })
    const file = join(b.commandsDir, 'ship.md')
    await writeFile(file, 'from b')
    const { conflicts } = await b.manager.sync()
    const conflict = conflicts.find((item) => item.itemId === 'command:ship')!
    expect(conflict).toBeDefined()
    await writeFile(file, 'edited after the conflict')
    b.setDirFsOps({
      readFile: async (path, encoding) => {
        if (path === file) throw errnoError('EPERM')
        return readFile(path, encoding)
      },
    })
    await expect(b.manager.resolveConflict(conflict.id, 'local')).rejects.toThrow(/cannot be read/)
    expect(await readFile(file, 'utf8')).toBe('edited after the conflict')
    b.setDirFsOps(undefined)
    await b.manager.resolveConflict(conflict.id, 'local')
    await b.manager.sync()
    await a.manager.sync()
    expect(await readFile(join(a.commandsDir, 'ship.md'), 'utf8')).toBe('edited after the conflict')
  })

  it.skipIf(!CAN_TEST_CHMOD)(
    'emits zero delete tombstones for chmod 000 command, role, and workflow files while healthy siblings and ENOENT deletions sync cleanly',
    async () => {
      const { a, b, vault, settle } = await makePair()
      await seedFiles(a)
      await settle()

      const cmdShipA = join(a.commandsDir, 'ship.md')
      const cmdDeployA = join(a.commandsDir, 'deploy.md')
      const roleReviewerA = join(a.rolesDir, 'reviewer.md')
      const wfShipA = join(a.workflowsDir, 'ship.yaml')
      const wfReviewA = join(a.workflowsDir, 'review.yaml')

      const cmdShipB = join(b.commandsDir, 'ship.md')
      const cmdDeployB = join(b.commandsDir, 'deploy.md')
      const roleReviewerB = join(b.rolesDir, 'reviewer.md')
      const wfShipB = join(b.workflowsDir, 'ship.yaml')
      const wfReviewB = join(b.workflowsDir, 'review.yaml')

      expect(await readFile(cmdShipB, 'utf8')).toBe('# Ship v1\n')
      expect(await readFile(roleReviewerB, 'utf8')).toBe('# Reviewer v1\n')
      expect(await readFile(wfShipB, 'utf8')).toBe('name: ship\nsteps: []\n')

      // Lock ship.md, reviewer.md, and ship.yaml (chmod 000) while modifying/deleting healthy siblings.
      await lockPath(cmdShipA, 0o644)
      await lockPath(roleReviewerA, 0o644)
      await lockPath(wfShipA, 0o644)
      await writeFile(cmdDeployA, '# Deploy v2\n', 'utf8')
      await rm(wfReviewA)

      const inputA = await a.adapter.readLocalInput()
      expect(inputA.unavailableItems).toMatchObject([
        { domain: 'commands-roles', itemId: 'command:ship' },
        { domain: 'commands-roles', itemId: 'role:reviewer' },
        { domain: 'workflows', itemId: 'ship' },
      ])

      const resA = await a.manager.sync()
      expect(resA).toMatchObject({ status: 'ok', deleted: 1 }) // Only genuinely removed review.yaml!
      expect(vaultEntry(vault, 'commands-roles', 'command:ship')?.deleted).toBe(false)
      expect(vaultEntry(vault, 'commands-roles', 'role:reviewer')?.deleted).toBe(false)
      expect(vaultEntry(vault, 'workflows', 'ship')?.deleted).toBe(false)
      expect(vaultEntry(vault, 'workflows', 'review')?.deleted).toBe(true)

      await b.manager.sync()
      expect(await readFile(cmdShipB, 'utf8')).toBe('# Ship v1\n')
      expect(await readFile(roleReviewerB, 'utf8')).toBe('# Reviewer v1\n')
      expect(await readFile(wfShipB, 'utf8')).toBe('name: ship\nsteps: []\n')
      expect(await readFile(cmdDeployB, 'utf8')).toBe('# Deploy v2\n')
      expect(await fileExists(wfReviewB)).toBe(false)

      // Restore permissions, then genuinely delete (ENOENT) -> deletions propagate cleanly to B.
      await unlockPath(cmdShipA, 0o644)
      await unlockPath(roleReviewerA, 0o644)
      await unlockPath(wfShipA, 0o644)
      await rm(cmdShipA)
      await rm(roleReviewerA)
      await rm(wfShipA)
      await settle()

      expect(vaultEntry(vault, 'commands-roles', 'command:ship')?.deleted).toBe(true)
      expect(vaultEntry(vault, 'commands-roles', 'role:reviewer')?.deleted).toBe(true)
      expect(vaultEntry(vault, 'workflows', 'ship')?.deleted).toBe(true)
      expect(await fileExists(cmdShipB)).toBe(false)
      expect(await fileExists(roleReviewerB)).toBe(false)
      expect(await fileExists(wfShipB)).toBe(false)
    },
  )

  it('emits zero delete tombstones on EPERM/EBUSY file and directory errors and preserves pending remote updates until readable again', async () => {
    const { a, b, vault, settle } = await makePair()
    await seedFiles(a)
    await settle()

    const cmdShipB = join(b.commandsDir, 'ship.md')
    const roleWriterB = join(b.rolesDir, 'writer.md')
    const wfShipB = join(b.workflowsDir, 'ship.yaml')

    // 1. Single-file EPERM on ship.md and EBUSY on ship.yaml on A, while B edits both.
    a.setDirFsOps({
      readFile: async (filePath, encoding) => {
        if (filePath.endsWith('ship.md')) throw errnoError('EPERM')
        if (filePath.endsWith('ship.yaml')) throw errnoError('EBUSY')
        return readFile(filePath, encoding)
      },
    })
    await writeFile(cmdShipB, '# Ship v2 from B\n', 'utf8')
    await writeFile(wfShipB, 'name: ship\nsteps:\n  - id: run\n', 'utf8')
    expect(await b.manager.sync()).toMatchObject({ status: 'ok' })

    const resWhileUnreadable = await a.manager.sync()
    expect(resWhileUnreadable).toMatchObject({ status: 'ok', deleted: 0 })
    expect(vaultEntry(vault, 'commands-roles', 'command:ship')?.deleted).toBe(false)
    expect(vaultEntry(vault, 'workflows', 'ship')?.deleted).toBe(false)
    // Unreadable local files were not overwritten while unreadable.
    expect(await readFile(join(a.commandsDir, 'ship.md'), 'utf8')).toBe('# Ship v1\n')
    expect(await readFile(join(a.workflowsDir, 'ship.yaml'), 'utf8')).toBe(
      'name: ship\nsteps: []\n',
    )

    // Once readability recovers, cursor was held back so B's updates apply cleanly to A.
    a.setDirFsOps(undefined)
    await settle()
    expect(await readFile(join(a.commandsDir, 'ship.md'), 'utf8')).toBe('# Ship v2 from B\n')
    expect(await readFile(join(a.workflowsDir, 'ship.yaml'), 'utf8')).toBe(
      'name: ship\nsteps:\n  - id: run\n',
    )

    // 2. Directory-level readdir EACCES on commandsDir & workflowsDir marks scopes unavailable,
    //    shielding all commands/workflows while rolesDir continues syncing normally.
    a.setDirFsOps({
      readdir: async (dirPath) => {
        if (dirPath === a.commandsDir) throw errnoError('EACCES')
        if (dirPath === a.workflowsDir) throw errnoError('EPERM')
        return readdir(dirPath)
      },
    })
    await rm(join(a.rolesDir, 'writer.md'))

    const dirFailedInput = await a.adapter.readLocalInput()
    expect(dirFailedInput.unavailableScopes).toContain('commandsRoles.commands')
    expect(dirFailedInput.unavailableScopes).toContain('workflows')
    expect(dirFailedInput.unavailableScopes).not.toContain('commandsRoles.roles')

    const resDirUnreadable = await a.manager.sync()
    expect(resDirUnreadable).toMatchObject({ status: 'ok', deleted: 1 }) // Only genuinely deleted writer.md!
    expect(vaultEntry(vault, 'commands-roles', 'command:ship')?.deleted).toBe(false)
    expect(vaultEntry(vault, 'commands-roles', 'command:deploy')?.deleted).toBe(false)
    expect(vaultEntry(vault, 'workflows', 'ship')?.deleted).toBe(false)
    expect(vaultEntry(vault, 'commands-roles', 'role:writer')?.deleted).toBe(true)

    await b.manager.sync()
    expect(await fileExists(cmdShipB)).toBe(true)
    expect(await fileExists(wfShipB)).toBe(true)
    expect(await fileExists(roleWriterB)).toBe(false)

    // A missing folder might be offline. An empty one confirms deletion.
    a.setDirFsOps(undefined)
    await rm(a.commandsDir, { recursive: true, force: true })
    expect((await a.adapter.readLocalInput()).missingScopes).toContain('commandsRoles.commands')
    await a.manager.sync()
    expect(vaultEntry(vault, 'commands-roles', 'command:ship')?.deleted).toBe(false)
    await mkdir(a.commandsDir)
    await settle()
    expect(await fileExists(cmdShipB)).toBe(false)
    expect(await fileExists(join(b.commandsDir, 'deploy.md'))).toBe(false)
  })
})

function folders(d: TestDevice) {
  return {
    commandsDir: d.commands,
    rolesDir: join(d.dir, USER_ROLES_DIR),
    workflowsDir: join(d.dir, 'workflows'),
  }
}

describe('dot-prefixed commands, roles, and workflows', () => {
  it('ignores dot-prefixed filenames while keeping normal names', async () => {
    const d = await device()
    const { commandsDir: cmdDir, rolesDir: roleDir, workflowsDir: wfDir } = folders(d)
    await mkdir(cmdDir, { recursive: true })
    await mkdir(roleDir, { recursive: true })
    await mkdir(wfDir, { recursive: true })

    await writeFile(join(cmdDir, '.ship.md'), 'hidden cmd', 'utf8')
    await writeFile(join(cmdDir, '..double.md'), 'double dot cmd', 'utf8')
    await writeFile(join(cmdDir, '.md'), 'bare dot md', 'utf8')
    await writeFile(join(cmdDir, 'ship.v2.md'), 'normal cmd', 'utf8')
    await writeFile(join(roleDir, '.reviewer.md'), 'hidden role', 'utf8')
    await writeFile(join(roleDir, 'reviewer.md'), 'normal role', 'utf8')
    await writeFile(join(wfDir, '.deploy.yaml'), 'name: hidden\n', 'utf8')
    await writeFile(join(wfDir, '.deploy.yml'), 'name: hidden-yml\n', 'utf8')
    await writeFile(join(wfDir, '.deploy.md'), '# hidden md\n', 'utf8')
    await writeFile(join(wfDir, '.yaml'), 'name: bare\n', 'utf8')
    await writeFile(join(wfDir, 'deploy.v2.yaml'), 'name: deploy-v2\n', 'utf8')

    const cmds = await readMarkdownDir(cmdDir, 'command')
    expect(cmds).toEqual({
      entries: [{ id: 'ship.v2', kind: 'command', name: 'ship.v2', content: 'normal cmd' }],
      unreadable: [],
      state: 'ok',
    })

    const roles = await readMarkdownDir(roleDir, 'role')
    expect(roles).toEqual({
      entries: [{ id: 'reviewer', kind: 'role', name: 'reviewer', content: 'normal role' }],
      unreadable: [],
      state: 'ok',
    })

    const wfs = await readWorkflowsDir(wfDir, new Set())
    expect(wfs).toEqual({
      entries: [
        {
          id: 'deploy.v2',
          name: 'deploy.v2',
          content: 'name: deploy-v2\n',
          source: { kind: 'custom' },
        },
      ],
      unreadable: [],
      state: 'ok',
    })

    const input = await d.adapter.readLocalInput()
    expect(input.commandsRoles).toEqual([
      { id: 'ship.v2', kind: 'command', name: 'ship.v2', content: 'normal cmd' },
      { id: 'reviewer', kind: 'role', name: 'reviewer', content: 'normal role' },
    ])
    expect(input.workflows).toEqual([
      {
        id: 'deploy.v2',
        name: 'deploy.v2',
        content: 'name: deploy-v2\n',
        source: { kind: 'custom' },
      },
    ])
  })

  it('never exports, renames, or resurrects dot-prefixed files across devices', async () => {
    const gateway = new FakeSyncGateway()
    const make = async (id: string) => {
      const d = await device()
      return {
        ...folders(d),
        keys: d.keys,
        manager: manager(d, gateway, id, { enabledDomains: ['commands-roles', 'workflows'] }),
      }
    }
    const a = await make('a')
    const b = await make('b')
    await a.manager.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    const settle = async () => {
      for (const d of [a, b, a, b]) expect((await d.manager.sync()).status).toBe('ok')
    }
    const fileExists = (path: string) =>
      readFile(path).then(
        () => true,
        () => false,
      )

    await mkdir(a.commandsDir, { recursive: true })
    await mkdir(a.rolesDir, { recursive: true })
    await mkdir(a.workflowsDir, { recursive: true })
    await mkdir(b.commandsDir, { recursive: true })

    // Device A has only dot-prefixed files; syncing must not export or rename them on Device B.
    await writeFile(join(a.commandsDir, '.ship.md'), '# hidden ship\n', 'utf8')
    await writeFile(join(a.rolesDir, '.reviewer.md'), '# hidden role\n', 'utf8')
    await writeFile(join(a.workflowsDir, '.deploy.yaml'), 'name: hidden\n', 'utf8')
    await settle()

    expect(
      [...gateway.vault('acc').items.values()].filter(
        (entry) => entry.domain === 'commands-roles' || entry.domain === 'workflows',
      ),
    ).toEqual([])
    expect(await readdir(b.commandsDir)).toEqual([])
    expect(await fileExists(join(b.commandsDir, 'ship.md'))).toBe(false)
    expect(await fileExists(join(b.rolesDir, 'reviewer.md'))).toBe(false)
    expect(await fileExists(join(b.workflowsDir, 'deploy.yaml'))).toBe(false)

    // When both devices have local .ship.md and Device A removes it, Device B never pushes or resurrects it.
    await writeFile(join(b.commandsDir, '.ship.md'), '# hidden ship on b\n', 'utf8')
    await settle()
    await rm(join(a.commandsDir, '.ship.md'))
    const afterDeleteA = await a.manager.sync()
    const afterDeleteB = await b.manager.sync()
    expect(afterDeleteA).toMatchObject({ status: 'ok', pushed: 0, deleted: 0 })
    expect(afterDeleteB).toMatchObject({ status: 'ok', pushed: 0, deleted: 0 })
    expect(
      [...gateway.vault('acc').items.values()].filter(
        (entry) => entry.domain === 'commands-roles' || entry.domain === 'workflows',
      ),
    ).toEqual([])
  })
})

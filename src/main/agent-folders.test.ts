import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { isSharedAgyConfigLinked } from '@shared/antigravity-config-link'
import { AgentFolders } from './agent-folders'
import { HostAckRequests } from './host-ack-requests'
import { SettingsStore } from './settings'

let baseDir: string
let dataDir: string
let homeDir: string
let agentsRoot: string

beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'kettu-agent-folders-'))
  dataDir = join(baseDir, 'data')
  homeDir = join(baseDir, 'home')
  agentsRoot = join(homeDir, '.kettu', 'agents')
  await mkdir(dataDir, { recursive: true })
  await mkdir(homeDir, { recursive: true })
})

afterEach(async () => {
  await rm(baseDir, { recursive: true, force: true })
})

describe('AgentFolders.add', () => {
  it('skips retained folders even after a same-name agent was removed', async () => {
    const store = await SettingsStore.load(dataDir)
    const folders = new AgentFolders(store, agentsRoot, vi.fn(), () => {}, homeDir)
    const old = await folders.add('codex', 'Work', null)
    const marker = join(agentsRoot, old, 'marker.txt')
    await writeFile(marker, 'keep')
    await folders.remove(old, false)
    await mkdir(join(agentsRoot, 'codex~work-2'))

    const id = await folders.add('codex', 'Work', null)
    await store.flush()
    expect(id).toBe('codex~work-3')
    expect(store.get().addedAgents[0]?.configDir).toBe(join(agentsRoot, id))
    expect(await readdir(join(agentsRoot, id))).toEqual([])
    expect(await readFile(marker, 'utf8')).toBe('keep')
  })

  it('reuses the id after trashing the managed folder', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = (folder: string) => rm(folder, { recursive: true })
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)
    const old = await folders.add('codex', 'Work', null)
    await folders.remove(old, true)
    expect(await folders.add('codex', 'Work', null)).toBe(old)
    await store.flush()
  })

  it('honors an explicit choice of a retained folder', async () => {
    const store = await SettingsStore.load(dataDir)
    const folders = new AgentFolders(store, agentsRoot, vi.fn(), () => {}, homeDir)
    const old = await folders.add('codex', 'Work', null)
    const path = join(agentsRoot, old)
    await writeFile(join(path, 'marker.txt'), 'keep')
    await folders.remove(old, false)
    folders.remember(path)
    await folders.add('codex', 'Work', path)
    await store.flush()
    expect(store.get().addedAgents[0]).toMatchObject({ configDir: path, created: false })
    expect(await readFile(join(path, 'marker.txt'), 'utf8')).toBe('keep')
  })

  it('reserves distinct folders for concurrent additions', async () => {
    const store = await SettingsStore.load(dataDir)
    const folders = new AgentFolders(store, agentsRoot, vi.fn(), () => {}, homeDir)
    const add = () => folders.add('codex', 'Work', null)
    const ids = await Promise.all([add(), add()])
    await store.flush()
    expect(ids.sort()).toEqual(['codex~work', 'codex~work-2'])
    expect((await readdir(agentsRoot)).sort()).toEqual(ids)
  })
})

describe('AgentFolders.remove', () => {
  it.each(['read failed', 'new login', 'settings changed', 'confirmed'])(
    'checks a phone confirmation against the completed Codex read: %s',
    async (scenario) => {
      const store = await SettingsStore.load(dataDir)
      const trash = vi.fn()
      const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)
      const id = await folders.add('codex', 'Work', null)
      const current = { id, registered: true, account: { id: 'confirmed' } } as AgentStatus
      const read = Promise.withResolvers<AgentStatus[]>()
      const statuses = vi.fn((verifyLogin?: AgentId) =>
        verifyLogin === id ? read.promise : Promise.resolve([current]),
      )
      const result = folders.remove(id, false, undefined, 'confirmed', statuses)
      expect(statuses).toHaveBeenCalledWith(id)
      if (scenario === 'settings changed') folders.rename(id, 'Renamed')
      if (scenario === 'read failed') read.reject(new Error('unavailable'))
      else if (scenario === 'new login') read.resolve([{ ...current, signInPending: true }])
      else read.resolve([current])
      if (scenario === 'confirmed') await expect(result).resolves.toBeUndefined()
      else await expect(result).rejects.toThrow('confirm again')
      expect(store.get().addedAgents).toHaveLength(scenario === 'confirmed' ? 0 : 1)
      expect(await readdir(join(agentsRoot, id))).toEqual([])
      expect(trash).not.toHaveBeenCalled()
      await store.flush()
    },
  )

  it('keeps the agent registered and retryable when trashing its folder fails', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const id = await folders.add('claude-code', 'Work', null)
    await store.flush()
    const added = store.get().addedAgents.find((agent) => agent.id === id)
    expect(added).toBeDefined()
    const marker = join(added!.configDir, 'marker.txt')
    await writeFile(marker, 'keep')

    const onChange = vi.fn()
    store.onChange(onChange)

    trash.mockRejectedValueOnce(new Error('Folder is locked'))
    await expect(folders.remove(id, true)).rejects.toThrow('Folder is locked')

    // Registration, listeners, persisted settings, and managed folder must all remain intact.
    expect(store.get().addedAgents).toEqual([added])
    expect(onChange).not.toHaveBeenCalled()
    await store.flush()
    const reloaded = await SettingsStore.load(dataDir)
    expect(reloaded.get().addedAgents).toEqual([added])
    expect(await readFile(marker, 'utf8')).toBe('keep')

    // Retrying once the trash operation can succeed completes the removal.
    trash.mockImplementationOnce(async (folder) => {
      // Settings must still hold the agent while trashing is in progress.
      expect(store.get().addedAgents.some((agent) => agent.id === id)).toBe(true)
      await rm(folder, { recursive: true, force: true })
    })
    await folders.remove(id, true)

    expect(trash).toHaveBeenCalledTimes(2)
    expect(trash).toHaveBeenLastCalledWith(added!.configDir)
    expect(store.get().addedAgents).toEqual([])
    expect(onChange).toHaveBeenCalledTimes(1)
    await expect(lstat(added!.configDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('allows falling back to unregister without trashing after a failed trash attempt', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const id = await folders.add('codex', 'Alt', null)
    const configDir = store.get().addedAgents[0]!.configDir

    trash.mockRejectedValueOnce(new Error('Trash unavailable'))
    await expect(folders.remove(id, true)).rejects.toThrow('Trash unavailable')
    expect(store.get().addedAgents.some((agent) => agent.id === id)).toBe(true)

    await folders.remove(id, false)
    expect(store.get().addedAgents).toEqual([])
    expect(trash).toHaveBeenCalledTimes(1)
    expect((await lstat(configDir)).isDirectory()).toBe(true)
  })

  it('restores shared Antigravity config link when trashing fails and detaches again on retry', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const sharedSource = join(homeDir, '.gemini', 'config')
    await mkdir(sharedSource, { recursive: true })
    const sharedFile = join(sharedSource, 'prefs.json')
    await writeFile(sharedFile, '{"ok":true}')

    const id = await folders.add('antigravity', 'Work', null, { sharedConfig: true })
    const added = store.get().addedAgents.find((agent) => agent.id === id)!
    expect(await isSharedAgyConfigLinked(added.configDir, { homeDir })).toBe(true)

    trash.mockImplementationOnce(async (folder) => {
      // Symlink must be detached before trash runs so ~/.gemini/config is never touched.
      expect(await isSharedAgyConfigLinked(folder, { homeDir })).toBe(false)
      throw new Error('Permission denied')
    })

    await expect(folders.remove(id, true)).rejects.toThrow('Permission denied')

    expect(store.get().addedAgents).toEqual([added])
    expect(await isSharedAgyConfigLinked(added.configDir, { homeDir })).toBe(true)
    expect(await readFile(sharedFile, 'utf8')).toBe('{"ok":true}')

    trash.mockImplementationOnce(async (folder) => {
      expect(await isSharedAgyConfigLinked(folder, { homeDir })).toBe(false)
      await rm(folder, { recursive: true, force: true })
    })

    await folders.remove(id, true)
    expect(store.get().addedAgents).toEqual([])
    expect(await readFile(sharedFile, 'utf8')).toBe('{"ok":true}')
  })

  it('unregisters cleanly when a Kettu-created folder was already deleted on disk', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const id = await folders.add('claude-code', 'Gone', null)
    const configDir = store.get().addedAgents[0]!.configDir
    await rm(configDir, { recursive: true, force: true })

    await folders.remove(id, true)
    expect(trash).not.toHaveBeenCalled()
    expect(store.get().addedAgents).toEqual([])
  })

  it('never trashes user-picked folders or folders outside the managed root', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const pickedDir = join(baseDir, 'external-agent')
    await mkdir(pickedDir, { recursive: true })
    folders.remember(pickedDir)
    const pickedId = await folders.add('claude-code', 'Picked', pickedDir)

    await folders.remove(pickedId, true)
    expect(trash).not.toHaveBeenCalled()
    expect(store.get().addedAgents).toEqual([])
    expect((await lstat(pickedDir)).isDirectory()).toBe(true)

    // Even if a stored created agent points outside root, never pass it to trash.
    const outsideDir = join(baseDir, 'outside-managed')
    await mkdir(outsideDir, { recursive: true })
    store.addAgent({
      id: 'codex~outside',
      name: 'Outside',
      configDir: outsideDir,
      created: true,
    })
    await folders.remove('codex~outside', true)
    expect(trash).not.toHaveBeenCalled()
    expect(store.get().addedAgents).toEqual([])
    expect((await lstat(outsideDir)).isDirectory()).toBe(true)
  })

  it('finishes cleanly if the agent was already unregistered while trashing was in flight', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const id = await folders.add('claude-code', 'Racing', null)
    trash.mockImplementationOnce(async (folder) => {
      store.removeAgent(id)
      await rm(folder, { recursive: true, force: true })
    })

    await expect(folders.remove(id, true)).resolves.toBeUndefined()
    expect(store.get().addedAgents).toEqual([])
  })

  it('unregisters a default harness agent without calling trash', async () => {
    const store = await SettingsStore.load(dataDir)
    store.update({ agents: { 'claude-code': { enabled: true } } })
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    await folders.remove('claude-code', true)
    expect(trash).not.toHaveBeenCalled()
    expect(store.get().agents['claude-code']?.enabled).toBe(false)
  })

  it('stops active processes/refreshes before trashing and retries handle release on Windows (#12892)', async () => {
    const store = await SettingsStore.load(dataDir)
    const events: string[] = []
    const logs: string[] = []
    let attempts = 0
    const trash = vi.fn<(folder: string) => Promise<void>>(async (folder) => {
      attempts++
      events.push(`trash:${attempts}`)
      if (attempts < 3) {
        const busy = Object.assign(new Error('Failed to perform delete operation'), {
          code: 'EBUSY',
          errno: -4082,
          syscall: 'unlink',
        })
        throw busy
      }
      await rm(folder, { recursive: true, force: true })
    })
    const beforeRemove = vi.fn(async (agentId: string) => {
      events.push(`beforeRemove:${agentId}`)
    })
    const onRemoveFailed = vi.fn(async (agentId: string) => {
      events.push(`onRemoveFailed:${agentId}`)
    })
    const folders = new AgentFolders(store, agentsRoot, trash, (msg) => logs.push(msg), homeDir, {
      beforeRemove,
      onRemoveFailed,
      platform: 'win32',
      trashRetryDelaysMs: [0, 0, 0],
    })

    const id = await folders.add('codebuddy', 'Agent', null)
    await folders.remove(id, true)

    expect(events).toEqual([`beforeRemove:${id}`, 'trash:1', 'trash:2', 'trash:3'])
    expect(onRemoveFailed).not.toHaveBeenCalled()
    expect(store.get().addedAgents).toEqual([])
    expect(
      logs.some((line) => line.includes('Retrying folder removal') && line.includes('EBUSY')),
    ).toBe(true)
  })

  it('releases the removal hold and logs/surfaces underlying deletion error details on failure (#12892)', async () => {
    const store = await SettingsStore.load(dataDir)
    const logs: string[] = []
    const locked = Object.assign(new Error('Failed to perform delete operation'), {
      code: 'EPERM',
      syscall: 'rmdir',
    })
    const trash = vi.fn<(folder: string) => Promise<void>>().mockRejectedValue(locked)
    const beforeRemove = vi.fn(async () => {})
    const onRemoveFailed = vi.fn(async () => {})
    const folders = new AgentFolders(store, agentsRoot, trash, (msg) => logs.push(msg), homeDir, {
      beforeRemove,
      onRemoveFailed,
      platform: 'win32',
      trashRetryDelaysMs: [0, 0],
    })

    const id = await folders.add('codebuddy', 'Locked', null)
    const folder = store.get().addedAgents[0]!.configDir

    await expect(folders.remove(id, true)).rejects.toThrow(
      /Could not delete folder.*Failed to perform delete operation.*code=EPERM.*syscall=rmdir/,
    )
    expect(trash).toHaveBeenCalledTimes(3)
    expect(beforeRemove).toHaveBeenCalledWith(id)
    expect(onRemoveFailed).toHaveBeenCalledWith(id)
    expect(store.get().addedAgents.some((agent) => agent.id === id)).toBe(true)
    expect(
      logs.some(
        (line) =>
          line.includes(id) &&
          line.includes(folder) &&
          line.includes('Failed to perform delete operation') &&
          line.includes('code=EPERM'),
      ),
    ).toBe(true)
  })

  it('releases a timed-out removal hold when moving the folder across devices fails', async () => {
    const store = await SettingsStore.load(dataDir)
    const requests = new HostAckRequests()
    let removing = false
    let lateRequest = 0
    const trash = vi.fn(async () => {
      expect(removing).toBe(true)
      throw Object.assign(new Error('Cross-device move'), { code: 'EXDEV' })
    })
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir, {
      platform: 'linux',
      beforeRemove: (id) =>
        requests.sendPrepareAgentRemove(true, id, { timeoutMs: 0 }, (requestId) => {
          removing = true
          lateRequest = requestId
          return true
        }),
      onRemoveFailed: (id) =>
        requests.sendPrepareAgentRemove(true, id, { release: true }, (requestId, release) => {
          if (release) removing = false
          requests.answer(requestId, true)
          return true
        }),
    })
    const id = await folders.add('codebuddy', 'Delayed', null)
    const added = store.get().addedAgents[0]!
    await store.flush()
    await expect(folders.remove(id, true)).rejects.toThrow('EXDEV')
    requests.answer(lateRequest, true)
    expect(trash).toHaveBeenCalledTimes(1)
    expect(store.get().addedAgents).toEqual([added])
    expect((await lstat(added.configDir)).isDirectory()).toBe(true)
    expect(removing).toBe(false)
  })

  it('keeps the hold while a second removal is still using it', async () => {
    const store = await SettingsStore.load(dataDir)
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const retrying = Promise.withResolvers<void>()
    const trash = vi
      .fn<(folder: string) => Promise<void>>()
      .mockImplementationOnce(() => {
        started.resolve()
        return first.promise
      })
      .mockImplementationOnce(() => {
        retrying.resolve()
        return second.promise
      })
    const release = vi.fn(async () => {})
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir, {
      platform: 'linux',
      beforeRemove: async () => {},
      onRemoveFailed: release,
    })
    const id = await folders.add('codebuddy', 'Concurrent', null)
    await store.flush()
    const one = expect(folders.remove(id, true)).rejects.toThrow('busy')
    await started.promise
    const two = expect(folders.remove(id, true)).rejects.toThrow('busy')
    await retrying.promise
    first.reject(new Error('busy'))
    await one
    const early = release.mock.calls.length
    second.reject(new Error('busy'))
    await two
    expect(early).toBe(0)
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('permanently deletes the managed folder via fs.rm fallback after shell.trashItem fails (#13480)', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const beforeRemove = vi.fn(async () => {})
    const onRemoveFailed = vi.fn(async () => {})
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir, {
      beforeRemove,
      onRemoveFailed,
      platform: 'win32',
      trashRetryDelaysMs: [0, 0],
    })

    const id = await folders.add('codebuddy', 'Agent', null)
    const configDir = store.get().addedAgents[0]!.configDir
    await writeFile(join(configDir, 'state.json'), '{"ok":true}')

    trash.mockRejectedValue(new Error('Failed to perform delete operation'))
    await expect(folders.remove(id, true)).rejects.toThrow('Failed to perform delete operation')
    expect(store.get().addedAgents.some((agent) => agent.id === id)).toBe(true)
    expect(onRemoveFailed).toHaveBeenCalledTimes(1)

    // Explicit permanent-delete fallback bypasses shell.trashItem and removes the folder with fs.rm.
    await folders.remove(id, true, { permanent: true })
    expect(store.get().addedAgents).toEqual([])
    await expect(lstat(configDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(trash).toHaveBeenCalledTimes(3)
    expect(beforeRemove).toHaveBeenCalledTimes(2)
  })

  it('detaches shared Antigravity config before permanent delete and never permanently deletes picked folders (#13480)', async () => {
    const store = await SettingsStore.load(dataDir)
    const trash = vi.fn<(folder: string) => Promise<void>>()
    const folders = new AgentFolders(store, agentsRoot, trash, () => {}, homeDir)

    const sharedSource = join(homeDir, '.gemini', 'config')
    await mkdir(sharedSource, { recursive: true })
    const sharedFile = join(sharedSource, 'prefs.json')
    await writeFile(sharedFile, '{"keep":true}')

    const agyId = await folders.add('antigravity', 'Shared', null, { sharedConfig: true })
    const agyDir = store.get().addedAgents.find((agent) => agent.id === agyId)!.configDir
    expect(await isSharedAgyConfigLinked(agyDir, { homeDir })).toBe(true)

    await folders.remove(agyId, true, { permanent: true })
    expect(store.get().addedAgents).toEqual([])
    await expect(lstat(agyDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(sharedFile, 'utf8')).toBe('{"keep":true}')

    const pickedDir = join(baseDir, 'user-picked')
    await mkdir(pickedDir, { recursive: true })
    folders.remember(pickedDir)
    const pickedId = await folders.add('codebuddy', 'Picked', pickedDir)

    await folders.remove(pickedId, true, { permanent: true })
    expect(store.get().addedAgents).toEqual([])
    expect((await lstat(pickedDir)).isDirectory()).toBe(true)

    await expect(folders.remove('claude-code', true, { permanent: 'yes' })).rejects.toThrow(
      '"permanent" must be a boolean',
    )
  })
})

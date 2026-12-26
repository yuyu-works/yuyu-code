import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { deviceId } from '@shared/remote/device'
import { projectsFile } from '../../agent-host/storage'
import { HostStore } from '../../remote-host/hosts'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices } from './test-devices'
import { host, hostPair, inProject } from './test-hosts'

afterEach(removeDevices)
const log = (): void => {}

it('never sends a deletion for a damaged routine after rewriting or restarting', async () => {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a')
  const b = await host(gateway, 'dev-b', a)
  const ids: string[] = []
  for (const name of ['first', 'bad', 'last']) {
    const { id } = await a.routines().create({
      name,
      prompt: 'Check',
      agentId: 'claude-code',
      projectPath: null,
      options: [],
      trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
      scope: { level: 'read', web: false },
      timeLimitMinutes: 60,
      keptRunSessions: 100,
    })
    ids.push(id)
  }
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  const listed = async () => (await b.routines().list()).routines.map(({ id }) => id).sort()
  expect(await listed()).toEqual([...ids].sort())
  await a.routines().shutdown()
  const file = join(a.device.dir, 'state', 'routines.json')
  const raw = JSON.parse(await readFile(file, 'utf8')) as {
    routines: { id: string; prompt: string }[]
  }
  for (const item of raw.routines) if (item.id === ids[1]) item.prompt = ''
  await writeFile(file, JSON.stringify(raw))
  for (let pass = 0; pass < 2; pass++) {
    await a.restart()
    expect((await a.sync.sync()).status).toBe('ok')
    expect((await b.sync.sync()).status).toBe('ok')
    expect(await listed()).toEqual([...ids].sort())
    expect((await a.routines().list()).routines).toHaveLength(2)
    await a.routines().shutdown()
  }
})

it('keeps project metadata and memories on the other computer', async () => {
  const { a, b, appA, appB } = await hostPair(new FakeSyncGateway())
  await a.note(inProject(appA), 'Project note')
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  await mkdir(join(a.device.dir, 'state'), { recursive: true })
  const file = projectsFile(a.device.dir, log)
  const project = { ...appA, addedAt: 1, lastOpenedAt: 1 }
  await writeFile(
    file.file,
    JSON.stringify({
      version: 1,
      projects: [
        { ...project, name: null },
        { ...project, path: join(a.device.dir, 'other'), name: 'other' },
      ],
    }),
  )
  const remaining = (await file.load()).projects
  a.projects.splice(0, 1, ...remaining.map(({ path, name }) => ({ path, name, archivedAt: null })))
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  expect(await b.titles(inProject(appB))).toEqual(['Project note'])
  expect(b.projects).toContain(appB)
  expect(remaining.map(({ name }) => name)).toEqual(['other'])
})

it('excludes a lost host alias from sync after the hosts list has been rewritten', async () => {
  const gateway = new FakeSyncGateway()
  const key = Buffer.alloc(32, 3)
  const id = await deviceId(key)
  async function computer(deviceId: string, initial: string | null) {
    let name = initial
    const local = await device({
      hostAliases: {
        list: () => (name ? [{ hostId: id, displayName: name }] : []),
        apply: (alias) => {
          name = alias.displayName ?? null
        },
        remove: () => {
          name = null
        },
      },
    })
    return {
      ...local,
      sync: manager(local, gateway, deviceId, { enabledDomains: ['hosts-network'] }),
      name: () => name,
      reload: async () => {
        const store = await HostStore.load(local.dir, log)
        name = store.get(id)?.displayName ?? null
      },
    }
  }
  const a = await computer('dev-a', 'Server')
  const b = await computer('dev-b', null)
  await a.sync.initializeNewKey()
  const keys = await a.keys.loadKey('acc')
  if (!keys) throw new Error('Expected a sync key')
  await b.keys.saveKey('acc', keys.masterKey)
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  expect(b.name()).toBe('Server')
  await mkdir(join(a.dir, 'remote'), { recursive: true })
  await writeFile(
    join(a.dir, 'remote', 'hosts.json'),
    JSON.stringify({
      version: 1,
      hosts: [{ id, publicKey: key.toString('base64'), displayName: 'Server' }],
    }),
  )
  for (let pass = 0; pass < 2; pass++) {
    await a.reload()
    expect(a.name()).toBeNull()
    expect(await a.sync.sync()).toMatchObject({ status: 'ok', deleted: 0 })
    expect((await b.sync.sync()).status).toBe('ok')
    expect(b.name()).toBe('Server')
    expect(a.name()).toBeNull()
    expect((await a.adapter.readLocalInput()).unavailableScopes).toContain(
      'hostsNetwork.hostAliases',
    )
  }
})

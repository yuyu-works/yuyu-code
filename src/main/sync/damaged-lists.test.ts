import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { deviceId } from '@shared/remote/device'
import { corruptName, projectsFile } from '../../agent-host/storage'
import { HostStore } from '../../remote-host/hosts'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices } from './test-devices'
import { host, hostPair, inProject, type TestHost } from './test-hosts'

afterEach(removeDevices)
const log = (): void => {}

async function createRoutine(on: TestHost, name: string) {
  const { id } = await on.routines().create({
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
  return id
}

const names = async (on: TestHost) =>
  (await on.routines().list()).routines.map(({ name }) => name).sort()

it.each(['known', 'unknown', 'old copy'])(
  'syncs healthy routines across restarts with %s damage',
  async (how) => {
    const gateway = new FakeSyncGateway()
    const a = await host(gateway, 'dev-a')
    const b = await host(gateway, 'dev-b', a)
    const first = await createRoutine(a, 'first')
    const bad = await createRoutine(a, 'bad')
    const last = await createRoutine(a, 'last')
    expect((await a.sync.sync()).status).toBe('ok')
    expect((await b.sync.sync()).status).toBe('ok')
    expect(await names(b)).toEqual(['bad', 'first', 'last'])
    await a.routines().shutdown()
    const file = join(a.device.dir, 'state', 'routines.json')
    const raw = JSON.parse(await readFile(file, 'utf8')) as {
      routines: { id: string; prompt: string }[]
    }
    for (const item of raw.routines) {
      if (item.id !== bad) continue
      if (how === 'unknown') item.id = '???'
      else item.prompt = ''
    }
    await writeFile(
      how === 'old copy' ? corruptName(file, 1700000000000) : file,
      JSON.stringify(raw),
    )
    const added: string[] = []
    for (let pass = 1; pass <= 2; pass++) {
      await a.restart()
      await a.routines().update(first, { name: 'first' + pass })
      await a.routines().update(last, { name: 'last' + pass })
      if (pass === 2) await b.routines().update(bad, { name: 'bad2' })
      await createRoutine(b, 'new' + pass)
      added.push('new' + pass)
      expect((await b.sync.sync()).status).toBe('ok')
      expect(await a.sync.sync()).toMatchObject({ status: 'ok', deleted: 0 })
      expect((await b.sync.sync()).status).toBe('ok')
      const healthy = ['first' + pass, 'last' + pass, ...added]
      const all = [pass === 2 ? 'bad2' : 'bad', ...healthy]
      const issues = (await a.sync.getStatus()).issues.filter(({ domain }) => domain === 'optional')
      expect(issues.map(({ itemId }) => itemId)).toEqual(
        how === 'old copy' ? [] : ['routine:' + bad],
      )
      expect(await names(b)).toEqual(all)
      expect(await names(a)).toEqual(how === 'old copy' ? all : healthy)
      await a.routines().shutdown()
    }
    // A different record really is removed. Only an unidentified loss prevents its deletion.
    await a.restart()
    await a.routines().syncDeleteTemplate(first)
    expect((await a.sync.sync()).status).toBe('ok')
    expect((await b.sync.sync()).status).toBe('ok')
    expect((await names(b)).includes('first2')).toBe(how === 'unknown')
    expect(await names(b)).toContain('bad2')
    await a.routines().shutdown()
  },
)

it('holds a pending deletion after losing a whole routine file but still syncs new work', async () => {
  const gateway = new FakeSyncGateway()
  const a = await host(gateway, 'dev-a')
  const b = await host(gateway, 'dev-b', a)
  const id = await createRoutine(a, 'before')
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  await a.routines().syncDeleteTemplate(id)
  gateway.fault = ({ step }) => (step === 'delete' ? { status: 503 } : null)
  expect((await a.sync.sync()).status).toBe('error')
  gateway.fault = null
  gateway.requests.length = 0
  await a.routines().shutdown()
  await writeFile(join(a.device.dir, 'state', 'routines.json'), '{')
  await a.restart()
  await createRoutine(a, 'here')
  await createRoutine(b, 'there')
  expect((await b.sync.sync()).status).toBe('ok')
  expect(await a.sync.sync()).toMatchObject({ status: 'ok', deleted: 0 })
  expect(gateway.requests.some(({ step }) => step === 'delete')).toBe(false)
  expect((await b.sync.sync()).status).toBe('ok')
  expect(await names(b)).toEqual(['before', 'here', 'there'])
  expect(await names(a)).toEqual(['here', 'there'])
  await a.routines().shutdown()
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

async function aliasComputer(gateway: FakeSyncGateway, client: string) {
  let store: HostStore
  const local = await device({
    hostAliases: {
      list: () =>
        store
          .list()
          .flatMap(({ id, displayName }) => (displayName ? [{ hostId: id, displayName }] : [])),
      apply: ({ hostId, displayName }) => {
        store.update(hostId, { displayName: displayName ?? undefined })
      },
      remove: (id) => {
        store.update(id, { displayName: undefined })
      },
      flushWritten: () => store.flushWritten(),
    },
  })
  const file = join(local.dir, 'remote', 'hosts.json')
  await mkdir(join(local.dir, 'remote'), { recursive: true })
  const hosts = await Promise.all(
    [1, 2, 3, 4, 5].map(async (n) => {
      const key = Buffer.alloc(32, n)
      return {
        id: await deviceId(key),
        publicKey: key.toString('base64'),
        name: 'Computer ' + n,
        platform: 'linux' as const,
        addedAt: 1,
        version: '1',
        deviceName: 'Laptop',
        lastOnlineAt: null,
        addresses: [],
      }
    }),
  )
  await writeFile(file, JSON.stringify({ version: 1, hosts }))
  store = await HostStore.load(local.dir, log)
  return {
    ...local,
    file,
    hosts,
    add: (peer: (typeof hosts)[number]) => store.add(peer),
    sync: manager(local, gateway, client, { enabledDomains: ['hosts-network'] }),
    names: () =>
      store
        .list()
        .flatMap(({ displayName }) => (displayName ? [displayName] : []))
        .sort(),
    rename: (n: number, displayName: string | undefined) => {
      const peer = hosts[n - 1]
      if (!peer || !store.update(peer.id, { displayName }))
        throw new Error('Expected a paired computer')
    },
    restart: async () => {
      store = await HostStore.load(local.dir, log)
    },
  }
}

async function aliasPair() {
  const gateway = new FakeSyncGateway()
  const a = await aliasComputer(gateway, 'dev-a')
  const b = await aliasComputer(gateway, 'dev-b')
  await a.sync.initializeNewKey()
  const keys = await a.keys.loadKey('acc')
  if (!keys) throw new Error('Expected a sync key')
  await b.keys.saveKey('acc', keys.masterKey)
  a.rename(1, 'first')
  a.rename(2, 'bad')
  a.rename(3, 'last')
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  expect(b.names()).toEqual(['bad', 'first', 'last'])
  return { a, b, gateway }
}

it('skips host alias sync for a newer hosts file', async () => {
  const { a, b, gateway } = await aliasPair()
  const text = JSON.stringify({ version: 999, hosts: a.hosts })
  await writeFile(a.file, text)
  await a.restart()
  gateway.requests.length = 0
  expect(await a.sync.sync()).toMatchObject({ status: 'ok', deleted: 0 })
  expect(gateway.requests.some(({ step }) => step === 'delete')).toBe(false)
  expect((await a.adapter.readLocalInput()).unavailableScopes).toContain('hostsNetwork.hostAliases')
  expect((await b.sync.sync()).status).toBe('ok')
  expect(b.names()).toEqual(['bad', 'first', 'last'])
  expect(await readFile(a.file, 'utf8')).toBe(text)
})

it('syncs a cleared alias after pairing the same host again and keeps the original', async () => {
  const { a, b } = await aliasPair()
  const peer = a.hosts[1]
  if (!peer) throw new Error('Expected a second computer')
  const raw = JSON.parse(await readFile(a.file, 'utf8')) as {
    hosts: { id: string; name: string }[]
  }
  for (const host of raw.hosts) if (host.id === peer.id) host.name = ''
  const text = JSON.stringify(raw)
  await writeFile(a.file, text)
  await a.restart()
  const remote = join(a.dir, 'remote')
  const copy = (await readdir(remote)).find((name) => name.startsWith('hosts.json.corrupt-'))
  if (!copy) throw new Error('Expected an original')
  expect(await a.add(peer)).toMatchObject({ id: peer.id })
  a.rename(2, 'back')
  expect((await a.sync.sync()).status).toBe('ok')
  expect((await b.sync.sync()).status).toBe('ok')
  expect(b.names()).toContain('back')
  await a.restart()
  a.rename(2, undefined)
  expect(await a.sync.sync()).toMatchObject({ status: 'ok', deleted: 1 })
  expect((await b.sync.sync()).status).toBe('ok')
  expect(b.names()).not.toContain('back')
  expect(await readFile(join(remote, copy), 'utf8')).toBe(text)
})

it.each(['known', 'unknown', 'mismatch', 'lost ledger', 'old copy'])(
  'syncs healthy host aliases across restarts with %s damage',
  async (how) => {
    const { a, b, gateway } = await aliasPair()
    const raw = JSON.parse(await readFile(a.file, 'utf8')) as {
      hosts: { id: string; name: string; displayName: string }[]
    }
    for (const item of raw.hosts) {
      if (item.displayName !== 'bad') continue
      if (how === 'unknown') item.id = '???'
      else if (how === 'mismatch') item.id = '0'.repeat(32)
      else item.name = ''
    }
    await writeFile(
      how === 'old copy' ? corruptName(a.file, 1700000000000) : a.file,
      JSON.stringify(raw),
    )
    if (how === 'lost ledger') {
      await a.restart()
      await writeFile(join(a.dir, 'remote', 'damaged-hosts.json'), '{')
    }
    const added: string[] = []
    for (let pass = 1; pass <= 2; pass++) {
      await a.restart()
      a.rename(1, 'first' + pass)
      a.rename(3, 'last' + pass)
      if (pass === 2) b.rename(2, 'bad2')
      b.rename(3 + pass, 'new' + pass)
      added.push('new' + pass)
      expect((await b.sync.sync()).status).toBe('ok')
      gateway.requests.length = 0
      expect(await a.sync.sync()).toMatchObject({ status: 'ok', deleted: 0 })
      expect(gateway.requests.some(({ step }) => step === 'delete')).toBe(false)
      expect((await b.sync.sync()).status).toBe('ok')
      const healthy = ['first' + pass, 'last' + pass, ...added]
      const all = [pass === 2 ? 'bad2' : 'bad', ...healthy]
      const issues = (await a.sync.getStatus()).issues.filter(
        ({ domain }) => domain === 'hosts-network',
      )
      expect(issues.map(({ reason }) => reason)).toEqual(how === 'old copy' ? [] : ['read_failed'])
      expect(b.names()).toEqual(all)
      expect(a.names()).toEqual(how === 'old copy' ? all : healthy)
    }
    a.rename(1, undefined)
    expect((await a.sync.sync()).status).toBe('ok')
    expect((await b.sync.sync()).status).toBe('ok')
    expect(b.names().includes('first2')).toBe(
      how === 'unknown' || how === 'mismatch' || how === 'lost ledger',
    )
    expect(b.names()).toContain('bad2')
  },
)

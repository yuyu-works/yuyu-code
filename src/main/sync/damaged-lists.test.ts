import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { projectsFile } from '../../agent-host/storage'
import { FakeSyncGateway } from './fake-gateway'
import { removeDevices } from './test-devices'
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

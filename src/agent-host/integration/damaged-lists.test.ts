// Exercise the real startup readers, their first rewrite and a second start on the rewritten files.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DAMAGED_LISTS } from '@shared/agent-host'
import { startTestHost, type TestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

const hosts: TestHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

async function start(userDataPath: string) {
  const host = await startTestHost({ userDataPath })
  hosts.push(host)
  return host
}

const take = (host: TestHost) =>
  host.connect().request('host.takeDamagedRecords', { kinds: DAMAGED_LISTS })
const names = ['a', 'b', 'c']
const icon = { kind: 'image', value: 'abcdef0123456789.png' }
const projects = (dir: string) =>
  names.map((name) => ({
    path: join(dir, name),
    name: name === 'b' ? null : name,
    addedAt: 1,
    lastOpenedAt: 1,
    ...(name === 'c' ? {} : { icon }),
  }))

const lists = [
  {
    kind: 'projects',
    data: (dir: string) => ({ projects: projects(dir) }),
    read: (host: TestHost) => host.host.projects.known().map((project) => project.name),
  },
  {
    kind: 'routines',
    data: () => ({
      routines: names.map((name) => ({
        id: 'r-' + name.repeat(12),
        name,
        prompt: name === 'b' ? null : 'Read',
        projectPath: null,
        agentId: 'fake-agent',
        options: [],
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
        scope: { level: 'read', web: false },
        timeLimitMinutes: 15,
        enabled: false,
        createdAt: 1,
        updatedAt: 1,
        checkedThrough: 1,
      })),
    }),
    read: async (host: TestHost) =>
      (await host.connect().request('routines.list', undefined)).routines.map((item) => item.name),
  },
  {
    kind: 'returned',
    data: () => ({
      messages: names.map((text) => ({
        sessionId: null,
        content: [{ type: 'text', text }],
        at: text === 'b' ? null : 1,
      })),
    }),
    read: async (host: TestHost) => {
      const file = join(host.dir, 'state', 'returned.json')
      const saved = JSON.parse(await readFile(file, 'utf8')) as {
        messages: { content: { text: string }[] }[]
      }
      return saved.messages.map((message) => message.content[0]?.text)
    },
  },
]

it.each(lists)(
  'keeps the readable $kind and reports just one copy',
  async ({ kind, data, read }) => {
    const dir = await tempFolder('damaged-lists-')
    const state = join(dir, 'state')
    await mkdir(state)
    const text = JSON.stringify({ version: 1, ...data(dir) }, null, 3) + '\n'
    await writeFile(join(state, kind + '.json'), text)
    const first = await start(dir)
    expect((await read(first)).sort()).toEqual(['a', 'c'])
    const [copy] = (await readdir(state)).filter((name) => name.startsWith(kind + '.json.corrupt-'))
    expect(copy).toBeDefined()
    const backup = join(state, String(copy))
    expect(await readFile(backup, 'utf8')).toBe(text)
    expect(await take(first)).toEqual([{ kind, backup, count: 1 }])
    expect(await take(first)).toEqual([])
    await first.stop()

    const next = await start(dir)
    expect((await read(next)).sort()).toEqual(['a', 'c'])
    expect(await take(next)).toEqual([])
    expect((await readdir(state)).filter((name) => name.includes('.corrupt-'))).toEqual([copy])
  },
)

it('keeps the shared icon, session, worktree and folder choices of an unread project', async () => {
  const dir = await tempFolder('damaged-project-')
  const state = join(dir, 'state')
  for (const name of names) await mkdir(join(dir, name))
  const initial = await start(dir)
  const { id } = await initial.connect().request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: join(dir, 'b'),
  })
  await initial.stop()
  const file = join(state, 'sessions.json')
  const index = JSON.parse(await readFile(file, 'utf8')) as { sessions: { id: string }[] }
  const tree = join(dir, 'tree')
  await mkdir(tree)
  await writeFile(join(tree, 'work'), 'pending')
  const worktree = { path: tree, branch: 'fix', base: 'main', baseOid: 'a'.repeat(40) }
  await writeFile(
    file,
    JSON.stringify({
      ...index,
      sessions: index.sessions.map((item) => (item.id === id ? { ...item, worktree } : item)),
    }),
  )
  const folder = join(dir, 'b')
  const mcp = { version: 3, folders: { [folder]: { servers: { abc: false } } } }
  const hooks = { version: 2, folders: { [folder]: { codex: { decision: 'skip' } } } }
  await writeFile(join(state, 'project-mcp.json'), JSON.stringify(mcp))
  await writeFile(join(state, 'project-hooks.json'), JSON.stringify(hooks))
  await writeFile(
    join(state, 'projects.json'),
    JSON.stringify({ version: 1, projects: projects(dir) }),
  )
  await mkdir(join(state, 'project-icons'), { recursive: true })
  const image = join(state, 'project-icons', icon.value)
  await writeFile(image, 'shared')
  await (await start(dir)).stop()
  const next = await start(dir)
  expect(next.host.sessions.has(id)).toBe(true)
  expect(next.host.sessions.isSessionWorktree(tree)).toBe(true)
  await next.connect().request('projects.update', { path: join(dir, 'a'), icon: null })
  await next.stop()
  expect(await readFile(image, 'utf8')).toBe('shared')
  expect(await readFile(join(tree, 'work'), 'utf8')).toBe('pending')
  expect(JSON.parse(await readFile(join(state, 'project-mcp.json'), 'utf8'))).toEqual(mcp)
  expect(JSON.parse(await readFile(join(state, 'project-hooks.json'), 'utf8'))).toEqual(hooks)
})

it('reports a whole unreadable file only to a window that understands the list', async () => {
  const dir = await tempFolder('damaged-window-')
  const state = join(dir, 'state')
  await mkdir(state)
  await writeFile(join(state, 'projects.json'), '{')
  const host = await start(dir)
  expect(await host.connect().request('host.takeDamagedRecords', undefined)).toEqual([])
  const notices = await host.connect().request('host.takeDamagedRecords', { kinds: ['projects'] })
  expect(notices).toMatchObject([{ kind: 'projects', count: null }])
  expect(await readFile(String(notices[0]?.backup), 'utf8')).toBe('{')
  await host.stop()
  expect(await take(await start(dir))).toEqual([])
})

it('leaves newer lists alone without extra copies or notices', async () => {
  const dir = await tempFolder('newer-lists-')
  const state = join(dir, 'state')
  await mkdir(state)
  const text = JSON.stringify({ version: 999, extra: true })
  const files = ['projects', 'routines', 'returned', 'agent-inbox', 'workflow-suggestions']
  for (const kind of files) await writeFile(join(state, kind + '.json'), text)
  const host = await start(dir)
  expect(await take(host)).toEqual([])
  await host.stop()
  for (const kind of files) expect(await readFile(join(state, kind + '.json'), 'utf8')).toBe(text)
  expect((await readdir(state)).filter((name) => name.includes('.corrupt-'))).toEqual([])
})

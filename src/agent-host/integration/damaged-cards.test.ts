import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DAMAGED_LISTS } from '@shared/agent-host'
import { startTestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

const names = ['a', 'b', 'c']
const cards = (sessionId: string) => ({
  'agent-inbox': {
    items: names.map((id) => ({
      id,
      sessionId,
      kind: 'hand_off',
      renderKind: 'question',
      title: id === 'b' ? null : id,
      taskTitle: 'Review',
      createdAt: 1,
      updatedAt: 1,
      status: 'open',
      unread: true,
    })),
  },
  'workflow-suggestions': {
    drafts: {},
    suggestions: Object.fromEntries(
      names.map((id) => [
        'wfs-' + id.repeat(12),
        {
          sessionId,
          purpose: 'start',
          source: { kind: 'library', workflowId: 'review' },
          hash: id.repeat(64),
          task: id,
          title: id === 'b' ? 3 : id,
          agentId: 'fake-agent',
          tools: [],
          facts: { pastMs: null, runs: 0, worktree: null },
          answer: { kind: 'waiting' },
          added: null,
          createdAt: 1,
        },
      ]),
    ),
  },
})

it.each(['agent-inbox', 'workflow-suggestions'] as const)(
  'keeps a damaged %s card and all its files across restarts',
  async (kind) => {
    const userDataPath = await tempFolder('damaged-cards-')
    const state = join(userDataPath, 'state')
    const initial = await startTestHost({ userDataPath })
    const { id } = await initial.connect().request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: null,
    })
    await initial.stop()
    const file = join(state, kind + '.json')
    const text = JSON.stringify({ version: 1, ...cards(id)[kind] }, null, 3)
    await writeFile(file, text)
    const yaml = join(userDataPath, 'workflow-cards', 'b'.repeat(64) + '.yaml')
    if (kind === 'workflow-suggestions') {
      await mkdir(join(userDataPath, 'workflow-cards'), { recursive: true })
      await writeFile(yaml, 'kept')
    }
    for (const first of [true, false]) {
      const host = await startTestHost({ userDataPath })
      try {
        const copies = (await readdir(state)).filter((name) =>
          name.startsWith(kind + '.json.corrupt-'),
        )
        expect(copies).toHaveLength(1)
        const backup = join(state, String(copies[0]))
        expect(await readFile(backup, 'utf8')).toBe(text)
        const take = () =>
          host.connect().request('host.takeDamagedRecords', { kinds: DAMAGED_LISTS })
        expect(await take()).toEqual(first ? [{ kind, backup, count: 1 }] : [])
        expect(await take()).toEqual([])
        if (kind === 'workflow-suggestions') expect(await readFile(yaml, 'utf8')).toBe('kept')
      } finally {
        await host.stop()
      }
      const saved = JSON.parse(await readFile(file, 'utf8')) as {
        items: { id: string }[]
        suggestions: Record<string, { task: string }>
      }
      const kept =
        kind === 'agent-inbox'
          ? saved.items.map((item) => item.id)
          : Object.values(saved.suggestions).map((item) => item.task)
      expect(kept.sort()).toEqual(['a', 'c'])
    }
  },
)

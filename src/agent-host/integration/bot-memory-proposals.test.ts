import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ALREADY_ANSWERED } from '@shared/agent-host'
import { botDefaultChat } from '@shared/bots'
import { MemoryError } from '../memory/errors'
import { tempFolder } from '../testing/temp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryAction } from '@shared/memory'
import { startTestHost, TestPort, type TestHost } from '../testing/harness'

let running: TestHost
afterEach(async () => running?.stop())

const owner = { agentId: null, sessionId: null }
const draft = (body: string) => ({ title: 'Schedule', description: 'Delivery day', body })

async function setup(userDataPath?: string) {
  running = await startTestHost({ userDataPath })
  const { host } = running
  const window = running.connect()
  const phone = running.connect({ id: 'phone', name: 'Phone' })
  const { id: botId } = await window.request('bots.create', {
    name: 'Ops',
    handle: 'ops',
    agentId: 'fake-agent',
  })
  const { sessionId } = await window.request('bots.sendMain', { botId, text: 'Hello' })
  const scope = { layer: 'bot', botId } as const
  const list = () => phone.request('bots.memoryProposals', { botId })
  const propose = async (action: MemoryAction = 'remember', memoryId: string | null = null) => {
    const result = host.artifactService['deps'].memory!.proposed(sessionId, {
      layer: 'bot',
      action,
      memoryId,
      title: 'Schedule',
      draft: action === 'forget' ? null : draft('Friday'),
    })
    expect(result).toBe('added')
    const [proposal] = await list()
    return proposal
  }
  const answer = (entryId: string, digest?: string, decision: 'remember' | 'skip' = 'remember') =>
    phone.request('bots.answerMemoryProposal', { botId, sessionId, entryId, decision, digest })
  return { host, phone, window, botId, sessionId, scope, list, propose, answer }
}

it('takes role proposal answers only from a desktop window', async () => {
  const { host, window: socket, phone, botId } = await setup()
  await host.bots.roleTurns.begin('outside-child', 'outside')
  await writeFile(path.join(running.dir, 'bots', botId, 'ROLE.md'), 'proposed')
  await host.bots.roleTurns.finish('outside-child')
  const proposal = (await host.bots.get(botId)).roleProposal!
  const params = { botId, proposalId: proposal.id, accept: true }
  const panel = new TestPort()
  host.connect(panel, null, ['agent.status'], 2)
  for (const port of [socket, phone, panel]) {
    await expect(port.request('bots.answerRoleProposal', params)).rejects.toMatchObject({
      code: 'forbidden',
    })
  }
  const desktop = new TestPort()
  host.connect(desktop, null, null, 1)
  await desktop.request('bots.answerRoleProposal', params)
  expect((await host.bots.get(botId)).roleMarkdown).toBe('proposed')
  await expect(desktop.request('bots.answerRoleProposal', params)).rejects.toMatchObject({
    code: 'conflict',
  })
})

describe('reviewing Bot memories from a paired device', { timeout: 45000 }, () => {
  it.each([
    ['remember', 'remember', 'saved'],
    ['remember', 'remember', 'retry'],
    ['remember', 'skip', 'saved'],
    ['skip', 'remember', 'declined'],
    ['remember', 'skip', 'session'],
  ] as const)('takes the first answer for %s then %s (%s)', async (first, second, outcome) => {
    const { host, phone, window, scope, botId, sessionId, propose, answer, list } = await setup()
    const { entry } = await host.memory.save(scope, null, draft('Monday'), owner)
    const { entryId, digest } = await propose('update', entry.id)
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const save = host.memory.save.bind(host.memory)
    const writes = vi.spyOn(host.memory, 'save')
    if (first === 'skip') {
      const decide = host.sessions.answerMemory.bind(host.sessions)
      vi.spyOn(host.sessions, 'answerMemory').mockImplementationOnce(async (...args) => {
        started.resolve()
        await resume.promise
        return decide(...args)
      })
    } else {
      writes.mockImplementationOnce(async (...args) => {
        started.resolve()
        await resume.promise
        if (outcome === 'retry') throw new MemoryError('unavailable', 'Try again')
        return save(...args)
      })
    }

    const pending =
      outcome === 'session'
        ? phone.request('sessions.answerMemory', { sessionId, entryId, decision: first })
        : answer(entryId, first === 'remember' ? digest : undefined, first)
    await Promise.race([started.promise, pending])
    try {
      const duplicate = window.request('bots.answerMemoryProposal', {
        botId,
        sessionId,
        entryId,
        decision: second,
        digest: second === 'remember' ? digest : undefined,
      })
      await expect(duplicate).rejects.toMatchObject({
        code: 'not_found',
        data: { reason: ALREADY_ANSWERED, device: { id: 'phone' } },
      })
      expect(await list()).toMatchObject([{ entryId, digest }])
    } finally {
      resume.resolve()
      await Promise.allSettled([pending])
    }
    if (outcome === 'retry') {
      await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
      expect((await host.memory.get(scope, entry.id))?.body).toBe('Monday')
      expect(await list()).toMatchObject([{ entryId, digest }])
      await answer(entryId, digest)
    } else {
      await pending
    }
    expect(writes).toHaveBeenCalledTimes(outcome === 'retry' ? 2 : first === 'skip' ? 0 : 1)
    expect((await host.memory.get(scope, entry.id))?.body).toBe(
      first === 'skip' ? 'Monday' : 'Friday',
    )
    expect(await list()).toEqual([])
    expect(await window.request('bots.memoryProposals', { botId })).toEqual([])
  })

  it('requires a reviewed draft to save but not to skip', async () => {
    const { host, phone, scope, list, propose, answer } = await setup()
    const { entryId } = await propose()
    phone.events.length = 0
    await expect(answer(entryId)).rejects.toMatchObject({ code: 'invalid_params' })
    expect(await host.memory.list(scope)).toHaveLength(0)
    expect(phone.events.some((e) => e.type === 'bot.memoryProposals')).toBe(true)
    await answer(entryId, undefined, 'skip')
    expect(await list()).toEqual([])
  })

  it('keeps the original memory when a forget proposal has no reviewed draft', async () => {
    const { host, scope, propose, answer, phone, sessionId, list } = await setup()
    const { entry } = await host.memory.save(scope, null, draft('Monday'), owner)
    const proposal = await propose('forget', entry.id)
    await expect(answer(proposal.entryId)).rejects.toMatchObject({ code: 'invalid_params' })
    expect((await host.memory.get(scope, entry.id))?.body).toBe('Monday')
    expect(proposal).toMatchObject({ action: 'forget', targetTitle: 'Schedule' })
    await expect(answer(proposal.entryId, proposal.digest)).rejects.toMatchObject({
      code: 'invalid_params',
    })
    await phone.request('sessions.answerMemory', {
      sessionId,
      entryId: proposal.entryId,
      decision: 'remember',
    })
    expect(await host.memory.get(scope, entry.id)).toBeNull()
    expect(await list()).toEqual([])
  })

  it('refreshes the same entry when the session draft changes', async () => {
    const { host, scope, sessionId, list, propose, answer } = await setup()
    const { entryId, digest } = await propose()
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    const entry = host.sessions['live'].get(sessionId)!.thread.byId[entryId]
    if (entry.kind !== 'memory') throw new Error('Expected a proposed memory')
    entry.draft = draft('Tuesday')
    await expect(answer(entryId, digest)).rejects.toMatchObject({ code: 'invalid_params' })
    expect(await host.memory.list(scope)).toHaveLength(0)
    const [next] = await list()
    expect(next.body).toBe('Tuesday')
    expect(next.digest).not.toBe(digest)
    await answer(entryId, next.digest)
    expect((await host.memory.list(scope))[0].body).toBe('Tuesday')
  })

  it('keeps the owner edit when the reviewed update is stale', async () => {
    const { host, scope, propose, answer, list } = await setup()
    const { entry } = await host.memory.save(
      scope,
      null,
      { ...draft('Wednesday'), title: 'Original' },
      owner,
    )
    const old = await propose('update', entry.id)
    await host.memory.save(scope, entry.id, { ...draft('Saturday'), title: 'Original' }, owner)
    await expect(answer(old.entryId, old.digest)).rejects.toMatchObject({ code: 'invalid_params' })
    expect((await host.memory.get(scope, entry.id))?.body).toBe('Saturday')
    expect(old.targetTitle).toBe('Original')
    const [next] = await list()
    expect(next.targetTitle).toBe('Original')
    expect(next.digest).not.toBe(old.digest)
    await answer(next.entryId, next.digest)
    expect((await host.memory.get(scope, entry.id))?.body).toBe('Friday')
  })

  it('keeps a missing update target available to skip only', async () => {
    const { host, scope, propose, list, answer } = await setup()
    const { entry } = await host.memory.save(scope, null, draft('Monday'), owner)
    const old = await propose('update', entry.id)
    await host.memory.remove(scope, entry.id, owner)
    await expect(answer(old.entryId, old.digest)).rejects.toMatchObject({ code: 'invalid_params' })
    const [missing] = await list()
    expect(missing.targetTitle).toBeUndefined()
    expect(missing.digest).toBeUndefined()
    await answer(old.entryId, undefined, 'skip')
    expect(await list()).toEqual([])
  })

  it('keeps all proposals when the session list is incomplete', async () => {
    const dir = await tempFolder('bot-memory-')
    const { botId, propose, list } = await setup(dir)
    await propose()
    await propose()
    const pending = await list()
    expect(pending).toHaveLength(2)
    await running.stop()
    const file = path.join(dir, 'state', 'sessions.json')
    const index = JSON.parse(await readFile(file, 'utf8')) as { version: number }
    await writeFile(file, JSON.stringify({ ...index, version: index.version + 1 }))
    running = await startTestHost({ userDataPath: dir })
    expect(running.host.sessions.listIncomplete).toBe(true)
    expect(await running.connect().request('bots.memoryProposals', { botId })).toEqual(pending)
  })

  it.each(['gone', 'damaged', 'archived'])(
    'checks the source on restart when it is %s',
    async (state) => {
      const dir = await tempFolder('bot-memory-')
      const { sessionId, botId, propose } = await setup(dir)
      const { entryId } = await propose()
      await running.stop()
      const file = path.join(dir, 'state', 'sessions.json')
      const index = JSON.parse(await readFile(file, 'utf8')) as { sessions: { id: string }[] }
      expect(index.sessions.some((item) => item.id === sessionId)).toBe(true)
      const sessions = index.sessions.flatMap((item) => {
        if (item.id !== sessionId) return [item]
        if (state === 'gone') return []
        return [{ ...item, ...(state === 'damaged' ? { agentId: 7 } : { archivedAt: Date.now() }) }]
      })
      await writeFile(file, JSON.stringify({ ...index, sessions }))
      running = await startTestHost({ userDataPath: dir })
      const pending = await running.connect().request('bots.memoryProposals', { botId })
      expect(pending.map((item) => item.entryId)).toEqual(state === 'gone' ? [] : [entryId])
    },
  )

  it('clears the proposals when the session is removed outside the Bot panel', async () => {
    const { host, sessionId, propose, list } = await setup()
    await propose()
    await host.sessions.delete(sessionId)
    expect(await list()).toEqual([])
  })

  it('removes proposals and notifies other devices after deleting the source chat', async () => {
    const { window, phone, botId, propose, list } = await setup()
    await propose()
    phone.events.length = 0
    const bot = await window.request('bots.get', { botId })
    await window.request('bots.deleteChat', { botId, chatId: botDefaultChat(bot)!.id })
    expect(await list()).toEqual([])
    expect(
      phone.events.some(
        (e) => e.type === 'bot.memoryProposals' && e.botId === botId && !e.proposals.length,
      ),
    ).toBe(true)
  })
})

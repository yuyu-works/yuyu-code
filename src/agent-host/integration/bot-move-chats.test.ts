import { BOT_MOVE_VERIFIED_SINCE } from '@shared/bot-move'
// A Bot's chats are the user's own words. Moving the Bot to another computer leaves the ones with a
// message in the archive of the computer it left, to read and not to go on with, and clears only
// those without one. Two whole hosts stand in for the two computers.
import { mkdir, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotRemoteAnswer, BotRemoteCall } from '@shared/bots'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

const LAPTOP = { id: 'laptop', name: 'MacBook Pro' }
const DEVBOX = { id: 'devbox', name: 'DevBox' }
type Computer = typeof LAPTOP

let dirs: Map<string, string>
let running: Map<string, TestHost>

beforeEach(async () => {
  running = new Map()
  dirs = new Map([
    [LAPTOP.id, await tempFolder('yuyu-bot-move-a-')],
    [DEVBOX.id, await tempFolder('yuyu-bot-move-b-')],
  ])
})

afterEach(async () => {
  for (const host of running.values()) await host.stop()
})

/** Starts a computer paired with the other one, which answers its Bot calls while it runs. */
async function start(self: Computer, other: Computer): Promise<TestPort> {
  await running.get(self.id)?.stop()
  const host = await startTestHost({
    userDataPath: dirs.get(self.id)!,
    onBotRemoteCall: async (call: BotRemoteCall): Promise<BotRemoteAnswer> => {
      if (call.kind === 'list_targets') {
        const target = {
          hostId: other.id,
          name: other.name,
          version: BOT_MOVE_VERIFIED_SINCE,
          platform: process.platform,
          online: running.has(other.id),
          self: false,
          projects: [],
          agents: [],
          load: null,
        }
        return { ok: true, data: [target] }
      }
      if (call.kind === 'move_bot') {
        const device = running.get(other.id)!.connect(self)
        return { ok: true, data: await device.request('bots.moveIn', call.bundle) }
      }
      return { ok: false, code: 'failed', message: `No answer for ${call.kind}` }
    },
  })
  running.set(self.id, host)
  return host.connect()
}

const spaceOf = (botId: string) => path.join(dirs.get(LAPTOP.id)!, 'bots', botId, 'workspace')

/** A Bot on the laptop with a main chat and two beside it, each with a message of its own. */
async function botWithThreeChats(window: TestPort) {
  const bot = await window.request('bots.create', {
    name: 'Dev',
    handle: 'dev',
    agentId: 'fake-agent',
    grants: [],
  })
  const chats: { sessionId: string; text: string }[] = []
  const main = await window.request('bots.sendMain', { botId: bot.id, text: 'needle-main' })
  chats.push({ sessionId: main.sessionId, text: 'needle-main' })
  for (const text of ['needle-first', 'needle-second']) {
    const { chatId } = await window.request('bots.newChat', { botId: bot.id })
    const { sessionId } = await window.request('bots.sendChat', { botId: bot.id, chatId, text })
    chats.push({ sessionId, text })
  }
  for (const { sessionId } of chats) await window.untilStatus(sessionId, 'ready')
  return { bot, chats, ids: chats.map((chat) => chat.sessionId).sort() }
}

async function archivedOf(window: TestPort) {
  const { items } = await window.request('sessions.listArchived', {})
  return items.map((item) => item.summary).sort((a, b) => (a.id < b.id ? -1 : 1))
}

it('keeps every chat with a message in the archive of the computer the Bot left', async () => {
  await start(DEVBOX, LAPTOP)
  let window = await start(LAPTOP, DEVBOX)
  const { bot, chats, ids } = await botWithThreeChats(window)
  const space = spaceOf(bot.id)
  await mkdir(path.join(space, 'charts'), { recursive: true })
  await writeFile(path.join(space, 'charts', 'week.png'), PNG)
  await writeFile(path.join(space, 'charts', 'week.csv'), 'day,count\n')

  await window.request('bots.moveHome', { botId: bot.id, hostId: DEVBOX.id })
  expect((await window.request('bots.list', undefined)).bots).toEqual([])

  // As it stands now, and again as the next start reads it back.
  for (const again of [false, true]) {
    if (again) window = await start(LAPTOP, DEVBOX)
    const archived = await archivedOf(window)
    expect(archived.map((summary) => summary.id)).toEqual(ids)
    for (const summary of archived) {
      expect(summary.origin).toBe('bot_main')
      expect(summary.bot).toMatchObject({
        botId: bot.id,
        homeHostId: DEVBOX.id,
        homeHostName: DEVBOX.name,
      })
    }
    for (const { sessionId, text } of chats) {
      await window.open(sessionId)
      expect(JSON.stringify(window.entries(sessionId))).toContain(text)
      const { hits } = await window.request('sessions.search', {
        query: text,
        includeArchived: true,
      })
      expect(hits.map((hit) => hit.sessionId)).toContain(sessionId)
      const picture = { projectPath: space, path: 'charts/week.png', sessionId }
      expect((await window.request('media.open', picture)).kind).toBe('granted')
    }
  }
  // The rest of its folder went with the Bot.
  expect(await readdir(path.join(space, 'charts'))).toEqual(['week.png'])
})

it.each([
  { when: 'still open', restart: false },
  { when: 'read back after a restart', restart: true },
])('clears a main chat without a message, $when, and the folder with it', async ({ restart }) => {
  await start(DEVBOX, LAPTOP)
  let window = await start(LAPTOP, DEVBOX)
  const bot = await window.request('bots.create', {
    name: 'Dev',
    handle: 'dev',
    agentId: 'fake-agent',
    grants: [],
  })
  const sessionId = await running.get(LAPTOP.id)!.host['bots'].ensureMainSession(bot.id)
  await window.untilStatus(sessionId, 'ready')
  if (restart) window = await start(LAPTOP, DEVBOX)
  expect((await window.request('bots.get', { botId: bot.id })).mainSessionId).toBe(sessionId)

  await window.request('bots.moveHome', { botId: bot.id, hostId: DEVBOX.id })
  expect(await archivedOf(window)).toEqual([])
  await expect(window.request('sessions.summary', { sessionId })).resolves.toMatchObject({
    summary: null,
  })
  expect(await readdir(path.join(dirs.get(LAPTOP.id)!, 'bots'))).not.toContain(bot.id)
})

it.each([
  { linked: 'workspace', at: (space: string) => space },
  { linked: 'whole folder', at: (space: string) => path.dirname(space) },
])('leaves the user files behind a link in place of its $linked', async ({ at }) => {
  const devbox = await start(DEVBOX, LAPTOP)
  let window = await start(LAPTOP, DEVBOX)
  const { bot, chats, ids } = await botWithThreeChats(window)
  await running.get(LAPTOP.id)!.host['bots']['botWrites'].get(bot.id)
  const space = spaceOf(bot.id)
  const outside = path.join(await tempFolder('yuyu-bot-move-c-'), 'outside')
  await rename(at(space), outside)
  await symlink(outside, at(space), 'junction')
  const mine = path.join(outside, path.relative(at(space), space))
  await writeFile(path.join(mine, 'thesis.docx'), 'first draft')
  await writeFile(path.join(mine, 'a.png'), PNG)

  await window.request('bots.moveHome', { botId: bot.id, hostId: DEVBOX.id })
  for (const again of [false, true]) {
    if (again) window = await start(LAPTOP, DEVBOX)
    expect((await window.request('bots.list', undefined)).bots).toEqual([])
    expect(await readFile(path.join(mine, 'thesis.docx'), 'utf8')).toBe('first draft')
    // The chats it left still show their pictures through the link, and it opens no other folder.
    const picture = { projectPath: space, path: 'a.png', sessionId: chats[0]!.sessionId }
    expect((await window.request('media.open', picture)).kind).toBe('granted')
    const above = { projectPath: path.dirname(mine), path: `${path.basename(mine)}/a.png` }
    await expect(window.request('media.open', { ...picture, ...above })).rejects.toMatchObject({
      code: 'not_found',
    })
  }

  // The Bot comes back with the files it left with, which are older than the user's by now.
  await writeFile(path.join(mine, 'thesis.docx'), 'second draft')
  await devbox.request('bots.moveHome', { botId: bot.id, hostId: LAPTOP.id })
  expect(await readFile(path.join(space, 'thesis.docx'), 'utf8')).toBe('first draft')
  expect(await readFile(path.join(mine, 'thesis.docx'), 'utf8')).toBe('second draft')
  const home = await window.request('bots.get', { botId: bot.id })
  expect(home.mainSessionId).toBe(chats[0]!.sessionId)
  expect((home.chats ?? []).map((chat) => chat.sessionId).sort()).toEqual(ids)
  expect(await archivedOf(window)).toEqual([])
})

it('lets nobody go on with a chat the Bot left behind', async () => {
  await start(DEVBOX, LAPTOP)
  const window = await start(LAPTOP, DEVBOX)
  const { bot, chats, ids } = await botWithThreeChats(window)
  const { sessionId } = chats[0]!
  await window.open(sessionId)
  const first = window.entries(sessionId).find((entry) => entry.kind === 'user')!
  await window.request('bots.moveHome', { botId: bot.id, hostId: DEVBOX.id })

  const refused = {
    code: 'restricted',
    message: expect.stringContaining('moved to another computer') as string,
  }
  const again = { sessionId, content: [{ type: 'text' as const, text: 'And now?' }] }
  await expect(window.request('sessions.unarchive', { sessionId })).rejects.toMatchObject(refused)
  await expect(window.request('sessions.prompt', again)).rejects.toMatchObject(refused)
  await expect(window.request('sessions.retry', { sessionId })).rejects.toMatchObject(refused)
  await expect(
    window.request('sessions.fork', { sessionId, entryId: first.id }),
  ).rejects.toMatchObject(refused)
  expect((await archivedOf(window)).map((summary) => summary.id)).toEqual(ids)

  // Deleting them stays the user's to do, and the last one takes what is left of the folder.
  for (const id of ids) await window.request('sessions.delete', { sessionId: id })
  expect(await archivedOf(window)).toEqual([])
  const folders = () => readdir(path.join(dirs.get(LAPTOP.id)!, 'bots'))
  await expect.poll(folders, { timeout: 10_000 }).not.toContain(bot.id)
})

it('shows each chat once when the Bot comes back, restoring its main chat and open chats', async () => {
  const devbox = await start(DEVBOX, LAPTOP)
  let window = await start(LAPTOP, DEVBOX)
  const { bot, chats, ids } = await botWithThreeChats(window)
  await window.request('bots.moveHome', { botId: bot.id, hostId: DEVBOX.id })
  await devbox.request('bots.moveHome', { botId: bot.id, hostId: LAPTOP.id })

  for (const again of [false, true]) {
    if (again) window = await start(LAPTOP, DEVBOX)
    const home = await window.request('bots.get', { botId: bot.id })
    expect(home.mainSessionId).toBe(chats[0]!.sessionId)
    const openIds = (home.chats ?? [])
      .map((chat) => chat.sessionId)
      .filter((id): id is string => id !== null)
    expect(openIds).toHaveLength(ids.length)
    expect([...openIds].sort()).toEqual(ids)
    expect(await archivedOf(window)).toEqual([])
    // Its home is this computer again and every chat keeps its content.
    for (const { sessionId, text } of chats) {
      const { summary } = await window.request('sessions.summary', { sessionId })
      expect(summary?.bot?.homeHostId).toBeNull()
      await window.open(sessionId)
      expect(JSON.stringify(window.entries(sessionId))).toContain(text)
    }
  }

  // A second move leaves them as they were, beside a new chat the Bot had since.
  const { chatId } = await window.request('bots.newChat', { botId: bot.id })
  const next = await window.request('bots.sendChat', {
    botId: bot.id,
    chatId,
    text: 'needle-third',
  })
  await window.untilStatus(next.sessionId, 'ready')
  await window.request('bots.moveHome', { botId: bot.id, hostId: DEVBOX.id })
  const archived = await archivedOf(window)
  expect(archived.map((summary) => summary.id)).toEqual([...ids, next.sessionId].sort())
  for (const { sessionId, text } of [
    ...chats,
    { sessionId: next.sessionId, text: 'needle-third' },
  ]) {
    await window.open(sessionId)
    expect(JSON.stringify(window.entries(sessionId))).toContain(text)
  }
})

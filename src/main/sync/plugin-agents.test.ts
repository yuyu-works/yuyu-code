// Bots and routines that run with an agent that a plugin adds. Only the computer with the plugin has
// that agent, and what is synced names just its kind, `plugin`.

import { afterEach, expect, it } from 'vitest'
import type { AgentId } from '@shared/agents'
import type { HostSyncBotPersonaItem, HostSyncRoutineItem } from '@shared/config-sync-bridge'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { BotManager } from '../../agent-host/bots/manager'
import type { BotManagerDeps } from '../../agent-host/bots/manager-deps'
import type { RoutinesManager } from '../../agent-host/routines/manager'
import { FakeSyncGateway } from './fake-gateway'
import { device, removeDevices } from './test-devices'
import { host, type TestHost } from './test-hosts'

const HELPER: AgentId = 'plugin~p0123456789ab-helper'

const opened: BotManager[] = []
afterEach(async () => {
  for (const bots of opened.splice(0)) await bots.dispose()
  await removeDevices()
})

async function botStore(): Promise<BotManager> {
  const { dir } = await device()
  const bots = new BotManager({
    userDataPath: dir,
    platform: 'darwin',
    hostName: () => 'Test computer',
    settings: () => ({ ...DEFAULT_SETTINGS, disabledAgents: [] }),
    projects: () => [],
    agents: () => [],
    sessions: {},
    remote: async () => ({ ok: true, data: [] }),
    emit: () => {},
    log: () => {},
  } as unknown as BotManagerDeps)
  opened.push(bots)
  await bots.load()
  return bots
}

async function computers() {
  const gateway = new FakeSyncGateway()
  const [botsHere, botsThere] = [await botStore(), await botStore()]
  const here = await host(gateway, 'dev-a', undefined, ['optional'], null, {}, botsHere)
  const there = await host(gateway, 'dev-b', here, ['optional'], null, {}, botsThere)
  return { here, there, botsHere, botsThere }
}

async function syncOnce(...order: TestHost[]): Promise<number[]> {
  const pushed: number[] = []
  for (const { sync } of order) {
    const result = await sync.sync()
    expect(result).toMatchObject({ status: 'ok', conflicts: [] })
    pushed.push(result.pushed)
  }
  return pushed
}

it('stay with it when another computer renames the Bot', async () => {
  const { here, there, botsHere, botsThere } = await computers()
  const draft = { name: 'Reviewer', handle: 'reviewer', agentId: HELPER, syncMode: 'replica' }
  const { id } = await botsHere.create(draft as Parameters<BotManager['create']>[0])
  const botIn = async (bots: BotManager) => {
    const { name, agentId } = await bots.get(id)
    return { name, agentId }
  }
  await syncOnce(here, there)
  expect(await botIn(botsThere)).toEqual({ name: 'Reviewer', agentId: 'plugin' })

  await botsThere.update(id, { name: 'Renamed' })
  await syncOnce(there, here)
  expect(await botIn(botsHere)).toEqual({ name: 'Renamed', agentId: HELPER })
  expect(await syncOnce(here, there, here)).toEqual([0, 0, 0])
})

// Every version sends the kind alone, so an item that names one agent was made up.
const NAMED: AgentId[] = ['plugin~pffffffffffff-other', 'claude-code~work']

it.each(NAMED)('refuse a synced Bot that names %s', async (agentId) => {
  const bots = await botStore()
  const { id } = await bots.create({
    name: 'Reviewer',
    handle: 'reviewer',
    agentId: HELPER,
  } as Parameters<BotManager['create']>[0])
  const { bot, roleMarkdown } = (await bots.exportPersonasForSync()).find(
    (item) => item.bot.id === id,
  )!
  const item = { ...bot, kind: 'bot_persona', name: 'Renamed', roleMarkdown }
  const apply = (named: AgentId, botId = id) =>
    bots.syncUpsertPersona({ ...item, id: botId, agentId: named } as HostSyncBotPersonaItem)
  expect(await apply(agentId)).toMatchObject({ status: 'skipped' })
  expect(await apply(agentId, 'b-0123456789abcdef')).toMatchObject({ status: 'skipped' })
  expect(await bots.exportPersonasForSync()).toHaveLength(1)
  expect(await bots.get(id)).toMatchObject({ name: 'Reviewer', agentId: HELPER })
  expect(await apply('plugin')).toMatchObject({ status: 'updated' })
  expect(await bots.get(id)).toMatchObject({ name: 'Renamed', agentId: HELPER })
})

it.each(NAMED)('refuse a synced routine that names %s', async (agentId) => {
  const { here } = await computers()
  const draft: Parameters<RoutinesManager['create']>[0] = {
    name: 'Daily',
    prompt: 'Look around',
    agentId: HELPER,
    projectPath: null,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 60,
    keptRunSessions: 100,
  }
  const { id } = await here.routines().create(draft)
  const item = { ...draft, kind: 'routine', name: 'Renamed', projectName: null, enabled: false }
  const apply = (named: AgentId, routineId = id) =>
    here
      .routines()
      .syncUpsertTemplate({ ...item, id: routineId, agentId: named } as HostSyncRoutineItem)
  const routines = async () =>
    (await here.routines().list()).routines.map(({ name, agentId }) => ({ name, agentId }))
  expect(await apply(agentId)).toMatchObject({ status: 'skipped' })
  expect(await apply(agentId, `${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`)).toMatchObject({
    status: 'skipped',
  })
  expect(await routines()).toEqual([{ name: 'Daily', agentId: HELPER }])
  expect(await apply('plugin')).toMatchObject({ status: 'updated' })
  expect(await routines()).toEqual([{ name: 'Renamed', agentId: HELPER }])
})

it('stay with it when another computer renames the routine', async () => {
  const { here, there } = await computers()
  const { id } = await here.routines().create({
    name: 'Daily',
    prompt: 'Look around',
    agentId: HELPER,
    projectPath: null,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1], time: '09:00' } },
    scope: { level: 'read', web: false },
    timeLimitMinutes: 60,
    keptRunSessions: 100,
  })
  const routinesOf = async (of: TestHost) =>
    (await of.routines().list()).routines.map(({ name, agentId }) => ({ name, agentId }))
  await syncOnce(here, there)
  expect(await routinesOf(there)).toEqual([{ name: 'Daily', agentId: 'plugin' }])

  await there.routines().update(id, { name: 'Renamed' })
  await syncOnce(there, here)
  expect(await routinesOf(here)).toEqual([{ name: 'Renamed', agentId: HELPER }])
  expect(await syncOnce(here, there, here)).toEqual([0, 0, 0])
})

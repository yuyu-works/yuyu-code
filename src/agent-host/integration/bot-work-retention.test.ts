// The sessions of a Bot's jobs are the user's work: a host deletes archived ones on its own only
// after the days its settings name.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import type { BotRequest } from '@shared/bots'
import type { HostSettings } from '@shared/settings'
import { hostSettings, parseSettingsFile } from '../../main/settings-schema'
import { SessionManager } from '../sessions'
import { RETENTION_DAY_MS } from '../sessions/bot-work-retention'
import type { SessionsFile } from '../storage'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 30_000 })
const PATIENT = { timeout: 10_000 } // a second, the default, is short on a busy runner

interface Job {
  requestId: string
  sessionId: string
  title: string
  text: string
}

const hosts: TestHost[] = []
let passes: MockInstance<SessionManager['pruneArchivedBotWork']>

beforeEach(() => {
  passes = vi.spyOn(SessionManager.prototype, 'pruneArchivedBotWork')
})

afterEach(async () => {
  vi.useRealTimers()
  for (const host of hosts.splice(0)) await host.stop()
  passes.mockRestore()
})

/** What the host gets from a settings file with this `bots` section. */
function settingsWith(bots: unknown): HostSettings {
  return {
    ...hostSettings(parseSettingsFile({ version: 1, bots }).settings, 'en'),
    agents: { 'fake-agent': { enabled: true } },
    initialSetupDone: true,
    downloadService: false,
    marketplaceCatalog: false,
  }
}

/** A data folder whose host ran three jobs of a Bot 40 days ago and archived them that day. */
async function jobsArchived40DaysAgo(): Promise<{ dir: string; jobs: Job[] }> {
  const dir = await tempFolder('yuyu-bot-work-')
  vi.setSystemTime(Date.now() - 40 * RETENTION_DAY_MS)
  const host = await startTestHost({ userDataPath: dir })
  hosts.push(host)
  const window = host.connect()
  await window.request('projects.add', { path: host.project })
  const bot = await window.request('bots.create', {
    name: 'Keeper',
    handle: 'keeper',
    agentId: 'fake-agent',
    grants: [{ kind: 'computer', hostId: null, level: 'read' }],
  })
  const jobs: Job[] = []
  for (const name of ['alpha', 'beta', 'gamma']) {
    const title = `Check ${name}`
    const text = `needle-${name}`
    const { id } = await window.request('bots.dispatch', {
      botId: bot.id,
      targetHostId: null,
      projectPath: host.project,
      title,
      prompt: text,
    })
    const job = () =>
      window.events.findLast(
        (event): event is Extract<HostEvent, { type: 'bot.request' }> =>
          event.type === 'bot.request' && event.request.id === id,
      )?.request
    await window.until(() => job()?.status === 'delivered')
    const sessionId = job()!.sessionId!
    await window.request('sessions.archive', { sessionId })
    await window.until(() => job()?.archivedAt != null)
    jobs.push({ requestId: id, sessionId, title, text })
  }
  await host.stop()
  vi.useRealTimers()
  return { dir, jobs }
}

/** Starts the host again today, with the pass over archived jobs due every moment, not every day. */
async function startToday(dir: string, bots: unknown): Promise<TestPort> {
  const host = await startTestHost({
    userDataPath: dir,
    settings: settingsWith(bots),
    botWorkRetentionStartupDelayMs: 1,
    botWorkRetentionIntervalMs: 20,
  })
  hosts.push(host)
  return host.connect()
}

/** Waits for two whole passes with the Bots loaded, since a pass spares every job before that. */
async function twoPasses(window: TestPort): Promise<void> {
  const done = () => passes.mock.settledResults.filter((pass) => pass.type === 'fulfilled').length
  await window.request('bots.list', undefined)
  // One may be under way, so the third to end is the second that started after the Bots loaded.
  const before = done()
  await expect.poll(done, PATIENT).toBeGreaterThanOrEqual(before + 3)
}

const archived = async (window: TestPort) =>
  (await window.request('sessions.listArchived', {})).items.map((item) => item.summary.id).sort()

it.each([
  { file: 'says nothing about days', bots: undefined },
  { file: 'names no days', bots: { excludeArchivedWorkFromSearch: false } },
  { file: 'turns the cleanup off', bots: { archivedWorkRetentionDays: null } },
  { file: 'names days that are not valid', bots: { archivedWorkRetentionDays: 0 } },
])('keeps jobs archived 40 days ago when the settings file $file', async ({ bots }) => {
  const { dir, jobs } = await jobsArchived40DaysAgo()
  const window = await startToday(dir, bots)
  await twoPasses(window)

  expect(await archived(window)).toEqual(jobs.map((job) => job.sessionId).sort())
  for (const { sessionId, title, text } of jobs) {
    const { items } = await window.request('sessions.listArchived', { query: title })
    expect(items.map((item) => item.summary.id)).toEqual([sessionId])
    const { matches } = await window.request('sessions.find', { sessionId, query: text })
    expect(matches).not.toEqual([])
    await window.open(sessionId)
    expect(JSON.stringify(window.entries(sessionId))).toContain(text)
  }
})

it('removes them after the days the settings file names', async () => {
  const { dir, jobs } = await jobsArchived40DaysAgo()
  const window = await startToday(dir, { archivedWorkRetentionDays: 41 })
  await twoPasses(window)
  expect(await archived(window)).toEqual(jobs.map((job) => job.sessionId).sort())
  await hosts.at(-1)!.stop()

  const later = await startToday(dir, { archivedWorkRetentionDays: 30 })
  await expect.poll(() => archived(later), PATIENT).toEqual([])
})

it('keeps a job whose request did not read', async () => {
  const { dir, jobs } = await jobsArchived40DaysAgo()
  const beta = jobs[1]!
  const file = path.join(dir, 'state', 'bots-requests.json')
  const ledger = JSON.parse(await readFile(file, 'utf8')) as { requests: BotRequest[] }
  const requests = ledger.requests.map((request) =>
    request.id === beta.requestId ? { ...request, status: 7 } : request,
  )
  await writeFile(file, JSON.stringify({ ...ledger, requests }))

  const window = await startToday(dir, { archivedWorkRetentionDays: 30 })
  await expect.poll(() => archived(window), PATIENT).toEqual([beta.sessionId])
  await twoPasses(window)
  expect(await archived(window)).toEqual([beta.sessionId])
})

it('keeps jobs tied to a session that did not read', async () => {
  const { dir, jobs } = await jobsArchived40DaysAgo()
  const [alpha, beta, gamma] = jobs as [Job, Job, Job]
  const file = path.join(dir, 'state', 'sessions.json')
  const saved = JSON.parse(await readFile(file, 'utf8')) as SessionsFile
  const sessions = saved.sessions.map((session) => {
    if (session.id === alpha.sessionId) return { ...session, parentId: 'starter' }
    if (session.id === beta.sessionId) return { ...session, leftSubSessions: ['left'] }
    return session
  })
  const damaged = [
    { id: 'starter', parentId: null },
    { id: 'left', parentId: null },
    { id: 'under', parentId: gamma.sessionId },
  ]
  await writeFile(file, JSON.stringify({ ...saved, sessions: [...sessions, ...damaged] }))

  const window = await startToday(dir, { archivedWorkRetentionDays: 30 })
  await twoPasses(window)
  const kept = hosts.at(-1)!.host.sessions
  expect(jobs.filter((job) => !kept.has(job.sessionId))).toEqual([])
})

it('still deletes the jobs the user picks', async () => {
  const { dir, jobs } = await jobsArchived40DaysAgo()
  const [alpha, beta, gamma] = jobs as [Job, Job, Job]
  const window = await startToday(dir, undefined)
  await twoPasses(window)

  await window.request('sessions.delete', { sessionId: alpha.sessionId })
  expect(await archived(window)).toEqual([beta.sessionId, gamma.sessionId].sort())

  const picked = { requestIds: [beta.requestId, gamma.requestId] }
  const deleted = await window.request('bots.deleteRequests', picked)
  expect(deleted.deletedSessionIds.sort()).toEqual([beta.sessionId, gamma.sessionId].sort())
  expect(await archived(window)).toEqual([])
})

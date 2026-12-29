// A team task from the member's click to its delivery: this process's side, the real agent host and
// the real Linux sandbox. Only the agent inside it and the company's server are stand-ins.

import { readdir, readFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { onTestFinished, describe, expect, it, vi } from 'vitest'
import {
  generateUuidV4,
  type TeamTaskCommandInput,
  type TeamTaskDetail,
  type TeamTaskMethod,
  type TeamTaskRun,
  type TeamTasksApi,
} from '@shared/teams'
import type { AgentHost } from '../../agent-host/host'
import { probeLinuxSandbox } from '../../agent-host/team-isolation/linux-sandbox'
import { startTestHost } from '../../agent-host/testing/harness'
import {
  createTestGitRepo,
  execAsync,
  findHostPidsByMarker,
  SANDBOX_STUB_ADAPTER,
} from '../../agent-host/testing/team-isolation'
import { tempFolder } from '../../agent-host/testing/temp'
import type { Platform } from '@shared/platform'
import type { MainPort } from '../host-port'
import { TeamTaskDesk } from './index'
import { TaskWorld } from './testing'

// The stand-in for the company's model service is on this computer, which is never allowed.
vi.mock('./model-origins', () => ({
  allowedModelOrigins: (listed: Array<{ origin: string }>) =>
    listed.map(({ origin }) => ({ origin, cidrs: ['127.0.0.1/32'] })),
}))

vi.setConfig({ testTimeout: 60_000 })

const MODEL_KEY = 'the-members-own-model-key'
const GIT_TOKEN = 'the-members-own-git-token'
const SOON = { timeout: 20_000, interval: 50 }
const sandbox = await probeLinuxSandbox({ platform: process.platform as Platform })
const required = process.env.YUYU_REQUIRE_LINUX_SANDBOX_TESTS === '1'

/** A port to the agent host as Electron would give it, which copies what goes through. */
function portTo(host: AgentHost, events: readonly string[]): MainPort {
  const { port1, port2 } = new MessageChannel()
  host.connect(
    {
      send: (message) => port1.postMessage(message),
      onMessage: (listener) => void port1.on('message', listener),
      onClose: (listener) => void port1.on('close', listener),
      close: () => port1.close(),
    },
    null,
    events,
    -1,
  )
  return {
    postMessage: (message) => port2.postMessage(message),
    on: (event: string, listener: (event: { data: unknown }) => void) =>
      port2.on(event as 'message', (data: unknown) => listener({ data })),
    start: () => port2.start(),
    close: () => port2.close(),
  }
}

/** A project whose server, computer and people are all there, and a task for one of them. */
async function setup(calls: Array<{ id: string; toolName: string; input: object }>) {
  const world = await TaskWorld.create('ann')
  Object.defineProperty(world.clock, 'wall', { get: () => Date.now() })
  const polls: Array<(answer: Record<string, unknown>) => void> = []
  world.poll = () => new Promise((resolve) => polls.push(resolve))

  const asked: Array<string | undefined> = []
  const models = http.createServer((request, response) => {
    asked.push(request.headers.authorization)
    response.end('{}')
  })
  await new Promise<void>((resolve) => models.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => void models.close())
  const origin = `http://127.0.0.1:${(models.address() as AddressInfo).port}`
  world.modelOrigins.splice(0, 1, { origin })

  const folder = path.join(await tempFolder('yuyu-team-task-'), 'app')
  const baseCommit = await createTestGitRepo(folder)
  const canonicalUrl = 'https://git.shanque.example/mobile/app'
  const remote = `https://ann:${GIT_TOKEN}@git.shanque.example/mobile/app.git`
  // The member's own copy is `origin`, as is usual with forks.
  await execAsync('git', ['remote', 'add', 'team', remote], folder)
  const repoId = generateUuidV4()

  const userDataPath = await tempFolder('yuyu-team-host-')
  const opened: string[] = []
  const startHost = async () => {
    const started = await startTestHost({
      ...{ userDataPath, teamAdapter: SANDBOX_STUB_ADAPTER },
      revealPath: async (folder) => opened.push(folder) > 0,
    })
    onTestFinished(() => started.stop())
    return started
  }
  let host = await startHost()
  const { id } = await host.connect().request('providers.create', {
    name: 'Own models',
    endpoints: { chat: `${origin}/v1` },
    authKind: 'bearer',
    models: [{ id: 'coder', contextWindow: null, price: null, enabled: true, source: 'custom' }],
  })
  // The app keeps the key and gives it to the host.
  const none = undefined
  host.host.setMarketKeys({}, none, none, none, none, none, none, { [id]: MODEL_KEY })

  const { projectId, teamId } = world
  const desk = (name: string, dir: string) => {
    const shown: TeamTaskRun[] = []
    const { policyVersion, lists } = world
    const made = new TeamTaskDesk({
      enabled: true,
      userDataPath,
      teams: world.teams(name, dir, {
        online: true,
        project: {
          ...{ projectId, name: 'Mobile' },
          repo: { repoId, canonicalUrl, hostType: 'generic', version: 1 },
          localBinding: { projectId, repoId, localPath: folder },
        },
        content: () => ({
          ...{ policyVersion, table: 0, latest: { ...lists }, modelOrigins: world.modelOrigins },
          ...{ resources: [], withdrawn: new Map() },
        }),
      }),
      listAccounts: () => [world.account(name)],
      resolveTransport: async () => world.scope(name, dir).ctx,
      connectHost: (events) => portTo(host.host, events),
      tell: (channel, payload) => {
        if (channel === 'team-tasks:run-changed') shown.push(payload as TeamTaskRun)
      },
      log: console,
    })
    onTestFinished(() => made.quit())
    const ask = async <M extends TeamTaskMethod>(
      method: M,
      input: Parameters<TeamTasksApi[M]>[0],
    ) => {
      const answer = await made.call(method, input)
      if (!answer.ok) throw new Error(`${method}: ${answer.code} ${answer.message}`)
      return answer.data as Extract<Awaited<ReturnType<TeamTasksApi[M]>>, { ok: true }>['data']
    }
    const until = (phase: TeamTaskRun['phase'], timeout = SOON.timeout) =>
      vi.waitFor(
        () => {
          expect(shown.at(-1)).toMatchObject({ phase })
          return shown.at(-1)!
        },
        { ...SOON, timeout },
      )
    return { desk: made, ask, shown, until }
  }

  const annsDir = await tempFolder('yuyu-team-tasks-')
  const lead = desk('lead', await tempFolder('yuyu-team-tasks-'))
  const ann = desk('ann', annsDir)
  const { task } = await lead.ask('create', {
    ...{ requestId: generateUuidV4(), teamId, projectId },
    assigneeId: world.who('ann').accountId,
    content: {
      title: 'Fix the sign-in',
      description: JSON.stringify({ op: 'tool_sequence', askModel: true, calls }),
      acceptance: null,
      repositories: [{ repoId, branch: 'main', baseCommit }],
      permission: 'commands',
      resourcesVersion: null,
      relatedTaskId: null,
    },
  })
  const { taskId } = task
  const ref = { teamId, projectId, taskId }
  return {
    ...{ world, lead, ann, ref, repoId, folder, baseCommit, userDataPath, asked, opened },
    server: () => world.tasks.get(taskId)!,
    tellChanged: () => {
      for (const answer of polls.splice(0)) answer({ cursor: 1, changes: [{ projectId, taskId }] })
    },
    command: (now: TeamTaskDetail): TeamTaskCommandInput => ({
      ...{ ...ref, requestId: generateUuidV4(), revision: now.task.revision },
    }),
    workspaceOf: (runId: string) => host.host.teamIsolation.workspacePathOf(runId)!,
    /** Ann's app goes, and is started again with what it had written. */
    restart: async () => {
      await ann.desk.quit()
      await host.stop()
      host = await startHost()
      return desk('ann', annsDir)
    },
    /** Opens the task, looks at what the run would be, and starts it. */
    begin: async () => {
      await ann.ask('get', ref)
      const preview = await ann.ask('previewRun', ref)
      expect(preview.problems).toEqual([])
      const { previewId, revision } = preview
      return ann.ask('startRun', { ...ref, requestId: generateUuidV4(), previewId, revision })
    },
    /** Lets the next tool be used, once it asks. */
    allow: async (id: string) => {
      const { run, attemptId: runId } = await vi.waitFor(() => {
        const now = ann.shown.at(-1)!
        expect(now.run?.pendingConfirmations.map((c) => c.toolCallId)).toEqual([id])
        return now
      }, SOON)
      const confirmationId = run!.pendingConfirmations[0]!.requestId
      await ann.ask('answerConfirmation', { runId, confirmationId, decision: 'allow_once' })
    },
  }
}

const bash = (id: string, command: string) => ({ id, toolName: 'bash', input: { command } })

describe.runIf(sandbox.available || required)('a team task in the sandbox', () => {
  it('goes from the click to the delivery, with the own model and nothing own told', async () => {
    const t = await setup([bash('fix', 'echo fixed > fix.txt')])
    const { attemptId } = await t.begin()
    await t.ann.until('awaiting_confirmation')
    await vi.waitFor(() => expect(t.server().status).toBe('awaiting_approval'), SOON)
    await t.allow('fix')
    expect(await t.ann.until('finished')).toMatchObject({ run: { processesGone: true } })
    await vi.waitFor(() => expect(t.ann.shown.at(-1)!.stopConfirmed).toBe(true), SOON)
    expect(t.server()).toMatchObject({
      status: 'pending_publish',
      attempts: [{ id: attemptId, status: 'pending_publish' }],
    })
    // Its requests go out with the member's key, which the sandbox never had.
    expect(t.asked).toEqual([`Bearer ${MODEL_KEY}`])

    const looks = () => t.ann.ask('inspectWorktree', { runId: attemptId })
    const worktree = await looks()
    expect(worktree).toMatchObject({ aheadCommits: 0, headCommit: t.baseCommit })
    expect(worktree.dirtyFiles.join()).toContain('fix.txt')
    const myAccountId = t.world.account('ann').accountId
    const local = () => t.ann.ask('localResult', { ...t.ref, attemptId, myAccountId })
    expect(await local()).toMatchObject({ changedFiles: ['fix.txt'] })
    const workspace = t.workspaceOf(attemptId)
    const own = ['-c', `safe.directory=${workspace}`, '-c', 'user.name=A', '-c', 'user.email=a@b.c']
    const origin = await execAsync('git', [...own, 'remote', 'get-url', 'origin'], workspace)
    expect(origin.stdout).toBe('https://git.shanque.example/mobile/app.git\n')
    await execAsync('git', [...own, 'add', '.'], workspace)
    await execAsync('git', [...own, 'commit', '-m', 'Fix'], workspace)
    const { headCommit, ...committed } = await looks()
    expect(committed).toMatchObject({ aheadCommits: 1, dirtyFiles: [] })
    // The result describes the end of the run, even after the member commits.
    expect(await local()).toMatchObject({ changedFiles: ['fix.txt'] })
    expect(headCommit).not.toBe(t.baseCommit)

    const now = await t.ann.ask('get', t.ref)
    expect(now.allowed).toContain('deliver')
    const delivered = await t.ann.ask('deliver', {
      ...{ ...t.command(now), attemptId },
      draft: {
        summary: 'The second try works too',
        repositories: [
          { repoId: t.repoId, branch: 'fix', commit: headCommit!, pullRequestUrl: null },
        ],
      },
    })
    expect(delivered.task.status).toBe('pending_review')
    await t.ann.ask('removeWorktree', { runId: attemptId })
    expect(await t.ann.ask('runs', undefined as never)).toEqual([])

    const sent = t.world.bodies.join('\n')
    expect(sent).not.toBe('')
    for (const own of [MODEL_KEY, GIT_TOKEN, t.folder, t.userDataPath]) {
      expect(sent).not.toContain(own)
    }
  })

  it('is over with every process once a lead cancels it, and keeps the work', async () => {
    const marker = `yuyu-task-${generateUuidV4()}`
    const sleeper = `sh -c 'sleep 120; :' ${marker}`
    const t = await setup([
      bash('begin', `echo half > half.txt; setsid ${sleeper} </dev/null >/dev/null 2>&1 &`),
      bash('go-on', 'echo never > never.txt'),
    ])
    const { attemptId } = await t.begin()
    await t.allow('begin')
    const { run } = await vi.waitFor(async () => {
      expect(await findHostPidsByMarker(marker)).not.toEqual([])
      const now = await t.ann.until('awaiting_confirmation')
      expect(now.run!.pendingConfirmations[0]!.toolCallId).toBe('go-on')
      return now
    }, SOON)

    const seen = await t.lead.ask('get', t.ref)
    await t.lead.ask('cancel', { ...t.command(seen), reason: { code: 'canceled', note: null } })
    expect(t.server().status).toBe('stopping')
    t.tellChanged()
    // Her computer follows the team, so it hears of this long before it has to renew the lease.
    expect(await t.ann.until('stopped', 12_000)).toMatchObject({
      stopReason: 'lead_cancel',
      run: { processesGone: true, pendingConfirmations: [] },
    })
    expect(await findHostPidsByMarker(marker)).toEqual([])
    await vi.waitFor(() => expect(t.ann.shown.at(-1)!.stopConfirmed).toBe(true), SOON)
    expect(t.server()).toMatchObject({
      status: 'canceled',
      attempts: [{ status: 'stopped', hasUncommittedChanges: true }],
    })
    const confirmationId = run!.pendingConfirmations[0]!.requestId
    const late = { runId: attemptId, confirmationId, decision: 'allow_once' }
    expect(await t.ann.desk.call('answerConfirmation', late)).toMatchObject({
      code: 'attempt_ended',
    })
    const workspace = t.workspaceOf(attemptId)
    expect(await readFile(path.join(workspace, 'half.txt'), 'utf8')).toBe('half\n')
    await expect(readFile(path.join(workspace, 'never.txt'))).rejects.toThrow('ENOENT')
  })

  it('ends with the app, which still has the work when it is started again', async () => {
    const t = await setup([bash('begin', 'echo half > half.txt'), bash('go-on', 'true')])
    const { attemptId } = await t.begin()
    await t.allow('begin')
    await vi.waitFor(() => {
      expect(t.ann.shown.at(-1)!.run!.pendingConfirmations[0]?.toolCallId).toBe('go-on')
    }, SOON)
    const again = await t.restart()
    expect(t.ann.shown.at(-1)).toMatchObject({
      ...{ phase: 'stopped', stopReason: 'user_stop', stopConfirmed: true },
      run: { processesGone: true },
    })
    expect(t.server()).toMatchObject({ status: 'assigned', attempts: [{ status: 'stopped' }] })

    const runs = await again.ask('runs', undefined as never)
    expect(runs).toMatchObject([{ attemptId, runId: attemptId, phase: 'stopped', run: null }])
    const worktree = await again.ask('inspectWorktree', { runId: attemptId })
    expect(worktree).toMatchObject({ exists: true, aheadCommits: 0 })
    expect(worktree.dirtyFiles.join()).toContain('half.txt')
    const left = path.join(t.userDataPath, 'team-isolation', 'runs')
    await again.ask('openWorktree', { runId: attemptId })
    expect(t.opened).toEqual([path.join(left, attemptId, 'workspace')])
    await again.ask('removeWorktree', { runId: attemptId })
    expect(await again.ask('runs', undefined as never)).toEqual([])
    expect(await readdir(left)).toEqual([])
  })
})

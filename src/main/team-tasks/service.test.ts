import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  generateUuidV4,
  toBase64,
  type TeamTaskContent,
  type TeamTaskDetail,
  type TeamTaskFailure,
  type TeamTaskRef,
  type TeamTaskResult,
  type TeamTasksChange,
} from '@shared/teams'
import type { TeamProjectScope } from '../teams/manager'
import { failureOf } from './failures'
import { TeamTasks, type TeamTasksOptions } from './service'
import { refusal, TaskWorld } from './testing'

// Every step here is signed, receipted and checked for real.
vi.setConfig({ testTimeout: 30_000 })
/** Windows hear of what was read ahead after a while, and a busy machine takes its time. */
const LOADED = { timeout: 10_000 }

const content: TeamTaskContent = {
  title: 'Fix the sign-in',
  description: 'It fails on a second try.',
  acceptance: 'Both tries work.',
  repositories: [],
  permission: 'write',
  resourcesVersion: null,
  relatedTaskId: null,
}

let world: TaskWorld
let dirs: string[]
let running: TeamTasks[]

beforeEach(async () => {
  world = await TaskWorld.create('ann', 'bo')
  dirs = []
  running = []
})
afterEach(async () => {
  for (const tasks of running) tasks.stop()
  for (const dir of dirs) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

/** Somebody's computer. `dir` lets it be started again on the same files. */
function computer(
  name: string,
  dir = mkdtempSync(join(tmpdir(), 'yuyu-tasks-')),
  options: Partial<TeamTasksOptions> = {},
) {
  if (!dirs.includes(dir)) dirs.push(dir)
  const changes: TeamTasksChange[] = []
  const pulls: boolean[] = []
  const renewed: string[] = []
  const left = vi.fn()
  let known: TeamProjectScope | null = null
  /** Those that the server had when it was last asked for them. */
  let { receiptKeys } = world
  const state = {
    online: true,
    namesKeys: true,
    changes: {} as Partial<TeamProjectScope>,
    summary: {},
    beforePull: null as (() => Promise<void>) | null,
  }
  const tasks = new TeamTasks({
    enabled: true,
    teams: {
      openProject: async (_team, _project, pull = false, renewReceiptKeys = false) => {
        pulls.push(pull)
        if (pull && state.beforePull) await state.beforePull()
        if (renewReceiptKeys && state.namesKeys) receiptKeys = world.receiptKeys
        const now = { ...world.scope(name, dir, state.changes), receiptKeys }
        if (!state.online) return { ...now, ctx: null, chains: null, receiptKeys: [] }
        if (renewReceiptKeys && !state.namesKeys) {
          const failed = { ok: false, status: 0, errorCode: 'network', fromServer: false } as const
          return { ...now, chains: null, failed }
        }
        // As the manager does: without `pull` it only has what it read before.
        if (pull || !known) known = now
        return { ...known, ...state.changes }
      },
      act: (_team, run) => run(),
      syncTeam: async (_instance, team) => {
        renewed.push(team)
        return { ok: false, code: 'network' }
      },
      snapshot: () => {
        const { teamId, instanceId } = world
        const myAccountId = (state.changes.account ?? world.account(name)).accountId
        const projects = [{ projectId: world.projectId }]
        return {
          teams: [{ teamId, instanceId, myAccountId }],
          byTeamId: { [teamId]: { summary: state.summary, projects } },
        } as never
      },
    },
    listAccounts: () => [world.account(name)],
    // Nothing is followed in these tests.
    resolveTransport: () => new Promise(() => {}),
    changed: (change) => changes.push(change),
    left,
    standing: async () => ({ state: 'available', capability: 'isolated' }),
    log: { warn: () => {}, error: () => {} },
    now: () => world.now,
    wait: async () => {},
    ...options,
  })
  running.push(tasks)
  return { tasks, dir, state, changes, pulls, renewed, left }
}
type Computer = ReturnType<typeof computer>

const project = () => ({ teamId: world.teamId, projectId: world.projectId })
const ask = (detail: TeamTaskDetail) => ({
  ...project(),
  taskId: detail.task.taskId,
  requestId: generateUuidV4(),
  revision: detail.task.revision,
})
function done<T>(result: TeamTaskResult<T>): T {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  return result.data
}
function failed(result: TeamTaskResult<unknown>): TeamTaskFailure {
  if (result.ok) throw new Error('It worked')
  return result
}
const created = async ({ tasks }: Computer, more: object = {}) =>
  done(await tasks.create({ requestId: generateUuidV4(), ...project(), content, ...more }))
const writes = () => world.requests.filter((request) => !/^GET |\/query$|\/object$/.test(request))
const files = (dir: string, folder: string) =>
  readdirSync(join(dir, 'tasks', folder)).filter((name) => name !== 'list.json')

describe('off', () => {
  it('asks for nothing, reads nothing and starts nothing', async () => {
    const touched: string[] = []
    const refuse = (name: string) => () => {
      touched.push(name)
      throw new Error(name)
    }
    const { tasks } = computer('ann', undefined, {
      enabled: false,
      teams: {
        openProject: refuse('openProject'),
        act: refuse('act'),
        syncTeam: refuse('syncTeam'),
        snapshot: refuse('snapshot'),
      },
      listAccounts: refuse('listAccounts'),
      resolveTransport: refuse('resolveTransport'),
      wait: refuse('wait'),
      changed: refuse('changed'),
      left: refuse('left'),
      standing: refuse('standing'),
    })
    const ref = { ...project(), taskId: generateUuidV4() }
    const command = { ...ref, requestId: generateUuidV4(), revision: 1 }
    const attemptId = generateUuidV4()
    const draft = { summary: 'Done' }
    const answers = await Promise.all([
      tasks.list(project()),
      tasks.get(ref),
      tasks.recheck(ref),
      tasks.inbox(),
      tasks.presence(project()),
      tasks.create({ ...project(), requestId: command.requestId, content }),
      tasks.updateContent({ ...command, content }),
      tasks.assign({ ...command, assigneeId: null }),
      tasks.claim(command),
      tasks.reject(command),
      tasks.reconfirm(command),
      tasks.cancel(command),
      tasks.startManual(command),
      tasks.finishManual({ ...command, attemptId }),
      tasks.checkDelivery({ ...ref, draft }),
      tasks.deliver({ ...command, attemptId, draft }),
      tasks.review({ ...command, deliveryId: attemptId, verdict: 'accepted' }),
      tasks.stopElsewhere({ ...ref, attemptId }),
    ])
    for (const answer of answers) expect(answer).toEqual({ ok: false, code: 'unsupported' })
    expect(touched).toEqual([])
    expect(world.requests).toEqual([])
  })
})

describe('from a new task to its review', () => {
  it('signs every step of work done by hand, and others read it from the first one', async () => {
    const lead = computer('lead')
    const ann = computer('ann')
    const made = await created(lead)
    expect(made).toMatchObject({
      access: 'ready',
      connection: 'online',
      content,
      task: { shortNo: 1, title: content.title, status: 'unclaimed', priority: 3, read: 'ready' },
      steps: [{ seq: 1, action: 'create', by: { displayName: 'lead', isMe: true } }],
    })
    expect(made.allowed).toEqual(['update_content', 'assign', 'claim', 'reconfirm', 'cancel'])

    const ref = { ...project(), taskId: made.task.taskId }
    const seen = done(await ann.tasks.get(ref))
    expect(seen.allowed).toEqual(['claim'])
    const mine = done(await ann.tasks.claim(ask(seen)))
    expect(mine.task).toMatchObject({ status: 'assigned', assignee: { isMe: true } })
    expect(mine.allowed).toEqual(['reject', 'run', 'start_manual'])
    const working = done(await ann.tasks.startManual(ask(mine)))
    expect(working.task).toMatchObject({
      status: 'manual_active',
      attempt: { mode: 'manual', place: 'this_computer' },
    })
    const { attemptId } = working.task.attempt!
    const over = done(await ann.tasks.finishManual({ ...ask(working), attemptId }))
    expect(over.allowed).toEqual(['deliver'])
    const draft = { summary: 'Both tries work now.', tests: '14 passed' }
    const sent = done(await ann.tasks.deliver({ ...ask(over), attemptId, draft }))
    expect(sent.deliveries).toMatchObject([{ status: 'pending_review', manual: true }])

    const review = done(await lead.tasks.get(ref))
    expect(review.deliveries[0]).toMatchObject({ by: { displayName: 'ann' }, content: draft })
    const { deliveryId } = review.deliveries[0]!
    const other = { ...ask(review), deliveryId: attemptId, verdict: 'accepted' as const }
    expect(failed(await lead.tasks.review(other)).code).toBe('task_changed')
    const back = { ...ask(review), deliveryId, verdict: 'returned' as const, comment: 'And iOS?' }
    const returned = done(await lead.tasks.review(back))
    expect(returned.task.status).toBe('assigned')
    expect(returned.deliveries[0]!.review).toMatchObject({ comment: 'And iOS?' })

    // A computer that has never seen the task gets the same from the server alone.
    const bo = done(await computer('bo').tasks.get(ref))
    expect(bo.steps.map(({ action }) => action)).toEqual([
      'create',
      'claim',
      'start_manual',
      'finish_manual',
      'deliver',
      'return',
    ])
    expect(bo.deliveries).toMatchObject([{ content: draft, review: { comment: 'And iOS?' } }])
    expect(bo.attempts).toMatchObject([{ place: 'other_member' }])
    expect(bo.allowed).toEqual([])
  })

  it('keeps paths and credentials of this computer out of a delivery', async () => {
    const ann = computer('ann')
    const mine = done(await ann.tasks.claim(ask(await created(ann))))
    const working = done(await ann.tasks.startManual(ask(mine)))
    const { attemptId } = working.task.attempt!
    const before = world.requests.length
    const answer = await ann.tasks.deliver({
      ...ask(working),
      attemptId,
      draft: { summary: 'Logs are in /Users/ann/work/app/out.log' },
    })
    expect(failed(answer)).toMatchObject({
      code: 'private_text',
      deliveryProblems: [{ field: 'summary', kind: 'local_path', start: 12, end: 39 }],
    })
    expect(world.requests.slice(before).filter((r) => r.startsWith('POST'))).toEqual([])
  })

  it('delivers no commit of a repository that the task does not name', async () => {
    const ann = computer('ann')
    const repoId = generateUuidV4()
    const repositories = [{ repoId, branch: 'main', baseCommit: 'a'.repeat(40) }]
    const made = done(
      await ann.tasks.create({
        ...{ ...project(), requestId: generateUuidV4() },
        content: { ...content, repositories },
      }),
    )
    const mine = done(await ann.tasks.claim(ask(made)))
    const working = done(await ann.tasks.startManual(ask(mine)))
    const { attemptId } = working.task.attempt!
    const deliver = (repoId: string) => {
      const pushed = { branch: 'fix', commit: 'b'.repeat(40), pullRequestUrl: null }
      const draft = { summary: 'Done', repositories: [{ repoId, ...pushed }] }
      return ann.tasks.deliver({ ...ask(working), attemptId, draft })
    }
    expect(failed(await deliver(generateUuidV4())).code).toBe('invalid_input')
    expect(done(await deliver(repoId)).task.status).toBe('pending_review')
  })
})

describe('a delivery of somebody else', () => {
  it('has a link only when it is on the server of the project', async () => {
    const [repoId, there] = [generateUuidV4(), 'https://git.elsewhere.example']
    const registered = (origin: string) => {
      const repo = { repoId, canonicalUrl: `${origin}/mobile/app` }
      return { detail: { projects: [{ projectId: world.projectId, repo }] } as never }
    }
    const [ann, lead] = [computer('ann'), computer('lead')]
    // Whatever checks what Ann sends, it is not the lead's computer.
    ann.state.changes = registered(there)
    lead.state.changes = registered('https://git.shanque.example')
    const repositories = [{ repoId, branch: 'main', baseCommit: 'a'.repeat(40) }]
    const made = await created(ann, { content: { ...content, repositories } })
    const working = done(await ann.tasks.startManual(ask(done(await ann.tasks.claim(ask(made))))))
    const pullRequestUrl = `${there}/mobile/app/pulls/1`
    const pushed = { repoId, branch: 'fix', commit: 'b'.repeat(40), pullRequestUrl }
    const draft = { summary: 'Done', repositories: [pushed] }
    const { attemptId } = working.task.attempt!
    const sent = done(await ann.tasks.deliver({ ...ask(working), attemptId, draft }))
    const shown = (detail: TeamTaskDetail) => detail.deliveries[0]!.content!.repositories
    expect(shown(sent)).toEqual([pushed])

    const seen = async () => shown(done(await lead.tasks.get(ask(made))))
    expect(await seen()).toEqual([{ ...pushed, pullRequestUrl: null }])
    lead.state.changes = {}
    expect(await seen()).toEqual([{ ...pushed, pullRequestUrl: null }])
    lead.state.changes = registered(there)
    expect(await seen()).toEqual([pushed])
  })
})

describe('a server that changes its story', () => {
  async function watched() {
    const lead = computer('lead')
    const ann = computer('ann')
    const { task } = await created(lead)
    const ref = { ...project(), taskId: task.taskId }
    const seen = done(await ann.tasks.get(ref))
    done(await ann.tasks.claim(ask(seen)))
    return { lead, ann, ref, stored: world.tasks.get(task.taskId)! }
  }
  const locked = async ({ tasks }: Computer, ref: TeamTaskRef) => done(await tasks.get(ref))

  it('locks a task that has lost a step, and says so after a restart', async () => {
    const { ann, ref, stored } = await watched()
    const [, claim] = stored.steps
    stored.steps.length = 1
    const answer = await locked(ann, ref)
    expect(answer.task).toMatchObject({ read: 'locked', lock: { reason: 'rollback', seq: 2 } })
    expect(answer.task.title).toBe(content.title)
    expect(answer.steps).toHaveLength(2)
    expect(answer.allowed).toEqual([])
    expect(failed(await ann.tasks.reject(ask(answer)))).toMatchObject({
      code: 'task_locked',
      lock: { reason: 'rollback', seq: 2 },
    })

    const again = computer('ann', ann.dir)
    world.requests.length = 0
    expect((await locked(again, ref)).task.lock).toMatchObject({ reason: 'rollback', seq: 2 })
    expect(world.requests).toEqual([])
    expect(done(await again.tasks.recheck(ref)).task.lock).toMatchObject({ reason: 'rollback' })
    stored.steps.push(claim!)
    const right = done(await again.tasks.recheck(ref))
    expect(right.task).toMatchObject({ read: 'ready', lock: null })
    expect(right.allowed).toContain('reject')
  })

  it('has the server record a lock once, by its reason and the head of the project alone', async () => {
    const { ann, ref, stored } = await watched()
    const [seq, hash] = world.project.head!
    const alarm = { projectId: world.projectId, seq, hash: toBase64(hash) }
    const [, claim] = stored.steps
    stored.steps.length = 1
    expect((await locked(ann, ref)).task.read).toBe('locked')
    await vi.waitFor(() => expect(world.alarms).toHaveLength(1))
    expect(world.alarms).toEqual([{ reasonCode: 'chain_conflict', ...alarm }])
    await locked(ann, ref)
    done(await computer('ann', ann.dir).tasks.recheck(ref))
    done(await ann.tasks.recheck(ref))
    stored.steps.push({ ...claim!, receipt: toBase64(new Uint8Array(64).fill(1)) })
    const wrong = failed(await computer('bo').tasks.get(ref))
    expect(wrong.lock).toMatchObject({ reason: 'invalid', seq: 2 })
    await vi.waitFor(() => expect(world.alarms).toHaveLength(2))
    expect(world.alarms[1]).toEqual({ reasonCode: 'invalid_receipt', ...alarm })
  })

  it('has it recorded once for all tasks of a project, and again for another reason', async () => {
    const { lead, ann, ref, stored } = await watched()
    const { task } = await created(lead)
    const second = { ...ref, taskId: task.taskId }
    done(await ann.tasks.claim(ask(done(await ann.tasks.get(second)))))
    const other = world.tasks.get(task.taskId)!
    stored.steps.length = 1
    const claim = other.steps.pop()!
    expect((await locked(ann, ref)).task.lock).toMatchObject({ reason: 'rollback' })
    expect((await locked(ann, second)).task.lock).toMatchObject({ reason: 'rollback' })
    other.steps.push({ ...claim, receipt: toBase64(new Uint8Array(64).fill(1)) })
    const third = await created(lead)
    const last = { ...ref, taskId: third.task.taskId }
    const bad = world.tasks.get(last.taskId)!.steps[0]!
    bad.receipt = toBase64(new Uint8Array(64).fill(1))
    expect(failed(await ann.tasks.get(last)).lock).toMatchObject({ reason: 'invalid' })
    const reasons = () => world.alarms.map(({ reasonCode }) => reasonCode)
    await vi.waitFor(() => expect(reasons()).toContain('invalid_receipt'))
    expect(reasons()).toEqual(['chain_conflict', 'invalid_receipt'])
  })

  it.each([
    ['refuses to record it', () => refusal(403, 'forbidden')],
    ['cannot be reached for it', () => 'lost' as const],
  ])('locks a task just the same when the server %s', async (_, fate) => {
    const { ann, ref, stored } = await watched()
    const asked = () => world.requests.filter((r) => r.endsWith('/security-alarms')).length
    world.network = (request) => (request.endsWith('/security-alarms') ? fate() : 'ok')
    stored.steps.length = 1
    expect((await locked(ann, ref)).task.lock).toMatchObject({ reason: 'rollback' })
    await vi.waitFor(() => expect(asked()).toBe(1))
    expect((await locked(ann, ref)).task.lock).toMatchObject({ reason: 'rollback' })
    expect(asked()).toBe(1)
  })

  it('locks a task whose verified step was replaced by another valid one', async () => {
    const { ann, ref, stored } = await watched()
    const bo = computer('bo')
    // The server shows bo a task without the claim, and then everybody bo's claim instead.
    const claim = stored.steps.pop()!
    Object.assign(stored, { status: 'unclaimed', assigneeId: undefined, revision: 1 })
    stored.assignmentGen = 1
    done(await bo.tasks.claim(ask(done(await bo.tasks.get(ref)))))
    const answer = await locked(ann, ref)
    expect(answer.task.lock).toMatchObject({ reason: 'fork', seq: 2 })
    expect(answer.steps[1]!.by.displayName).toBe('ann')
    expect(claim.body).not.toBe(stored.steps[1]!.body)
  })

  it('locks a task over a step without a receipt of this server', async () => {
    const { lead, ann, ref, stored } = await watched()
    done(await lead.tasks.cancel(ask(done(await lead.tasks.get(ref)))))
    const step = stored.steps[2]!
    step.receipt = toBase64(new Uint8Array(64).fill(1))
    const answer = await locked(ann, ref)
    expect(answer.task.lock).toMatchObject({ reason: 'invalid', seq: 3 })
    // It stays as it was last verified, in a list too.
    expect(answer.task.status).toBe('assigned')
    expect(answer.steps).toHaveLength(2)
    const { tasks } = done(await ann.tasks.list(project()))
    expect(tasks).toMatchObject([{ read: 'locked', status: 'assigned' }])
  })

  it('learns of a new receipt key before it calls a receipt wrong', async () => {
    const { lead, ann, ref } = await watched()
    done(await ann.tasks.get(ref))
    // The step is also one of a team that ann's computer has not read on yet.
    await world.joinTeam('cy')
    world.renewReceiptKey()
    done(await lead.tasks.cancel(ask(done(await lead.tasks.recheck(ref)))))
    ann.state.namesKeys = false
    const task = { status: 'assigned', lock: null }
    expect(await locked(ann, ref)).toMatchObject({ connection: 'offline', task })
    ann.state.namesKeys = true
    expect((await locked(ann, ref)).task).toMatchObject({ status: 'canceled', lock: null })
  })

  it('checks a task from its first step again when it is told to', async () => {
    const { ann, ref } = await watched()
    // As an earlier version might have left it.
    const file = join(ann.dir, 'tasks', world.projectId, `${ref.taskId}.json`)
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { steps: Array<{ account: string }> }
    stored.steps[0]!.account = stored.steps[1]!.account
    writeFileSync(file, JSON.stringify(stored))
    const again = computer('ann', ann.dir)
    const creator = async (answer: Promise<TeamTaskResult<TeamTaskDetail>>) =>
      done(await answer).task.creator.displayName
    expect(await creator(again.tasks.get(ref))).toBe('ann')
    expect(await creator(again.tasks.recheck(ref))).toBe('lead')
  })

  it.each([
    ['content', 'version', 1],
    ['task', 'revision', -1],
  ] as const)('does not lock over a %s that is not of the same moment', async (part, field, by) => {
    const { lead, ann, ref } = await watched()
    let first = true
    world.tamper = (request, answer) => {
      if (!first || request !== `GET /tasks/${ref.taskId}`) return answer
      first = false
      const other = answer[part] as Record<string, number>
      return { ...answer, [part]: { ...other, [field]: other[field]! + by } }
    }
    const fresh = done(await computer('bo').tasks.get(ref))
    expect(fresh.task).toMatchObject({ read: 'ready', lock: null, revision: 2 })
    expect(first).toBe(false)
    expect(done(await lead.tasks.get(ref)).task.lock).toBeNull()
    expect(done(await ann.tasks.get(ref)).task.lock).toBeNull()
  })

  it('reads the chains on before it calls a step at their newest heads wrong', async () => {
    const { lead, ann, ref } = await watched()
    await world.joinTeam('cy')
    await world.setRole('cy', 'member')
    const now = done(await lead.tasks.get(ref))
    const to = world.who('cy').accountId
    done(await lead.tasks.assign({ ...ask(now), assigneeId: to }))
    ann.pulls.length = 0
    const answer = done(await ann.tasks.get(ref))
    expect(answer.task).toMatchObject({ assignee: { displayName: 'cy' }, lock: null })
    expect(ann.pulls).toEqual([false, true])
  })
})

describe('a command and the network', () => {
  it('keeps a queued claim with the member who asked for it', async () => {
    const input = ask(await created(computer('lead')))
    let member = 'ann'
    const ann = computer('ann', undefined, { listAccounts: () => [world.account(member)] })
    const bo = computer('bo')
    const waiting = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    world.before = async (request) => {
      if (request !== `GET /tasks/${input.taskId}`) return
      started.resolve()
      await waiting.promise
    }
    const reading = ann.tasks.get(input)
    await started.promise
    const claiming = ann.tasks.claim(input)
    member = 'bo'
    ann.state.changes = world.scope(member, bo.dir)
    waiting.resolve()
    await reading
    const result = await claiming
    expect(world.tasks.get(input.taskId)?.assigneeId).toBeUndefined()
    expect(result).toMatchObject({ ok: false, code: 'account_changed' })
    expect(world.requests.filter((r) => r.endsWith('/claim'))).toEqual([])
    expect(done(await bo.tasks.get(input)).allowed).toContain('claim')
  })

  it('does not share a finished command across accounts', async () => {
    let member = 'ann'
    const ann = computer('ann', undefined, { listAccounts: () => [world.account(member)] })
    const input = { requestId: generateUuidV4(), ...project(), content }
    done(await ann.tasks.create(input))
    member = 'bo'
    ann.state.changes = world.scope(member, computer(member).dir)
    expect(await ann.tasks.create(input)).toMatchObject({ ok: false, code: 'invalid_input' })
    expect(world.tasks.size).toBe(1)
  })

  it('checks a pending receipt only for its original member after a switch', async () => {
    const input = ask(await created(computer('lead')))
    let member = 'ann'
    const ann = computer('ann', undefined, { listAccounts: () => [world.account(member)] })
    const bo = computer('bo')
    world.network = (request) => (request.endsWith('/claim') ? 'answer lost' : 'ok')
    world.after = async (request) => {
      if (!request.endsWith('/claim')) return
      member = 'bo'
      ann.state.changes = world.scope(member, bo.dir)
    }
    expect(await ann.tasks.claim(input)).toMatchObject({ code: 'unconfirmed' })
    expect(world.requests.filter((r) => r.endsWith('/claim'))).toHaveLength(1)
    expect(files(ann.dir, 'outbox')).toHaveLength(1)
    world.requests.length = 0
    await ann.tasks['settleAll'](world.teamId)
    expect(world.requests).toEqual([])
    expect(files(ann.dir, 'outbox')).toHaveLength(1)
    member = 'ann'
    ann.state.changes = world.scope(member, ann.dir)
    await ann.tasks['settleAll'](world.teamId)
    expect(files(ann.dir, 'outbox')).toEqual([])
    expect(writes()).toEqual([])
  })

  it('does a thing once however often it is asked for', async () => {
    const ann = computer('ann')
    const input = { requestId: generateUuidV4(), ...project(), content }
    const [one, two] = await Promise.all([ann.tasks.create(input), ann.tasks.create(input)])
    expect(done(one).task.taskId).toBe(done(two).task.taskId)
    expect(done(await ann.tasks.create({ ...input })).task.taskId).toBe(done(one).task.taskId)
    expect(world.tasks.size).toBe(1)
    const other = { ...input, content: { ...content, title: 'Another' } }
    expect(failed(await ann.tasks.create(other)).code).toBe('invalid_input')
    expect(world.tasks.size).toBe(1)
  })

  it('finds out that a command without an answer was taken', async () => {
    const ann = computer('ann')
    const task = await created(ann)
    world.network = (request) => (request.startsWith('POST') ? 'answer lost' : 'ok')
    const input = ask(task)
    expect(failed(await ann.tasks.claim(input)).code).toBe('unconfirmed')
    world.network = () => 'ok'
    expect(files(ann.dir, 'outbox')).toHaveLength(1)

    // A restart in between: it is known from the file, and looked for among the steps.
    const again = computer('ann', ann.dir)
    world.requests.length = 0
    const now = done(await again.tasks.get(input))
    expect(now.task).toMatchObject({ status: 'assigned', submission: null })
    expect(files(ann.dir, 'outbox')).toEqual([])
    expect(writes()).toEqual([])
  })

  it('looks for what was sent before it sends it again', async () => {
    const ann = computer('ann')
    const input = ask(await created(ann))
    world.network = (request) => (request.startsWith('POST') ? 'answer lost' : 'ok')
    expect(failed(await ann.tasks.claim(input)).code).toBe('unconfirmed')
    world.network = () => 'ok'
    // A day later the server would only say that the task is not what it was.
    world.forgetAnswers()
    world.requests.length = 0
    expect(done(await ann.tasks.claim(input)).task.status).toBe('assigned')
    expect(writes()).toEqual([])
  })

  it('sends the same bytes again only when the member asks, and drops what never arrived', async () => {
    const ann = computer('ann')
    const task = await created(ann)
    world.network = (request) => (request.endsWith('/claim') ? 'lost' : 'ok')
    const input = ask(task)
    expect(failed(await ann.tasks.claim(input)).code).toBe('unconfirmed')
    world.requests.length = 0
    const waiting = done(await ann.tasks.get(input))
    expect(waiting.task.submission).toMatchObject({ command: 'claim', state: 'unconfirmed' })
    expect(writes()).toEqual([])
    world.network = () => 'ok'
    expect(done(await ann.tasks.claim(input)).task).toMatchObject({
      status: 'assigned',
      submission: null,
    })
    expect(world.tasks.get(input.taskId)!.steps).toHaveLength(2)

    const next = done(await ann.tasks.get(input))
    world.network = (request) => (request.endsWith('/reject') ? 'lost' : 'ok')
    expect(failed(await ann.tasks.reject(ask(next))).code).toBe('unconfirmed')
    world.network = () => 'ok'
    world.clock.wall += 9 * 60_000
    expect(done(await ann.tasks.get(input)).task.submission).not.toBeNull()
    world.clock.wall += 60_000
    expect(done(await ann.tasks.get(input)).task.submission).toBeNull()
    expect(world.tasks.get(input.taskId)!.steps).toHaveLength(2)
  })

  it('shows a new task whose answer was lost until the server has it', async () => {
    const ann = computer('ann')
    world.network = (request) => (request === 'POST /tasks' ? 'lost' : 'ok')
    const input = { requestId: generateUuidV4(), ...project(), content }
    expect(failed(await ann.tasks.create(input)).code).toBe('unconfirmed')
    const list = done(await ann.tasks.list(project()))
    expect(list).toMatchObject({ tasks: [], creating: [{ command: 'create' }] })
    world.network = () => 'ok'
    const made = done(await ann.tasks.create(input))
    expect(made.task.taskId).toBe(list.creating[0]!.taskId)
    expect(done(await ann.tasks.list(project()))).toMatchObject({
      tasks: [{ title: content.title }],
      creating: [],
    })
  })

  async function lostCreate() {
    let member = 'ann'
    const ann = computer('ann', undefined, { listAccounts: () => [world.account(member)] })
    const input = { requestId: generateUuidV4(), ...project(), content }
    world.network = (request) => (request === 'POST /tasks' ? 'answer lost' : 'ok')
    expect(failed(await ann.tasks.create(input)).code).toBe('unconfirmed')
    expect(world.tasks.size).toBe(1)
    const taskId = [...world.tasks.keys()][0]!
    expect(files(ann.dir, 'outbox')).toHaveLength(1)
    world.network = () => 'ok'
    const settle = async () => {
      await ann.tasks['settleAll'](world.teamId)
      expect(files(ann.dir, 'outbox')).toEqual([])
      world.requests.length = 0
    }
    const switchTo = (name: string, dir: string) => {
      member = name
      ann.state.changes = world.scope(name, dir)
    }
    return { ann, input, taskId, settle, switchTo }
  }

  it('returns the original task when a lost create receipt was settled before retry', async () => {
    const { ann, input, taskId, settle } = await lostCreate()
    await settle()
    const bo = computer('bo')
    const seen = done(await bo.tasks.get({ ...project(), taskId }))
    done(await bo.tasks.claim(ask(seen)))
    world.requests.length = 0
    const retry = done(await ann.tasks.create({ ...input, content: { ...content } }))
    expect(retry.task.taskId).toBe(taskId)
    expect(retry.task.status).toBe('assigned')
    expect(retry.task.submission).toBeNull()
    expect(world.tasks.size).toBe(1)
    expect(writes()).toEqual([])
  })

  it('requires a new request ID for an edit after a lost create receipt was settled', async () => {
    const { ann, input, taskId, settle } = await lostCreate()
    await settle()
    const edit = { ...input, content: { ...content, title: 'Another' } }
    expect(failed(await ann.tasks.create(edit)).code).toBe('invalid_input')
    expect(writes()).toEqual([])
    const other = done(await ann.tasks.create({ ...edit, requestId: generateUuidV4() }))
    expect(other.task.taskId).not.toBe(taskId)
    expect(other.task.title).toBe('Another')
    expect(world.tasks.size).toBe(2)
  })

  it('keeps a lost create receipt with its original member after settlement', async () => {
    const { ann, input, taskId, settle, switchTo } = await lostCreate()
    await settle()
    switchTo('bo', computer('bo').dir)
    expect(failed(await ann.tasks.create(input)).code).toBe('invalid_input')
    switchTo('ann', ann.dir)
    expect(done(await ann.tasks.create(input)).task.taskId).toBe(taskId)
    expect(world.tasks.size).toBe(1)
    expect(writes()).toEqual([])
  })

  it('notices a lost create receipt settled while the retry waits for the project', async () => {
    const { ann, input, taskId, settle } = await lostCreate()
    const started = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<void>()
    ann.state.beforePull = () => {
      started.resolve()
      return waiting.promise
    }
    const retry = ann.tasks.create(input)
    await started.promise
    try {
      await settle()
    } finally {
      waiting.resolve()
    }
    expect(done(await retry).task.taskId).toBe(taskId)
    expect(world.tasks.size).toBe(1)
    expect(writes()).toEqual([])
  })

  it('keeps the request ID when reading a settled lost create receipt fails', async () => {
    const { ann, input, taskId, settle } = await lostCreate()
    await settle()
    world.network = () => 'lost'
    expect(failed(await ann.tasks.create(input)).code).toBe('unconfirmed')
    world.network = () => 'ok'
    expect(done(await ann.tasks.create(input)).task.taskId).toBe(taskId)
    expect(world.tasks.size).toBe(1)
    expect(writes()).toEqual([])
  })

  it('keeps the request ID while a lost create receipt still cannot be checked', async () => {
    const { ann, input, taskId } = await lostCreate()
    world.requests.length = 0
    ann.state.online = false
    expect(failed(await ann.tasks.create(input)).code).toBe('unconfirmed')
    ann.state.online = true
    world.network = () => 'lost'
    expect(failed(await ann.tasks.create(input)).code).toBe('unconfirmed')
    expect(files(ann.dir, 'outbox')).toHaveLength(1)
    world.network = () => 'ok'
    expect(done(await ann.tasks.create(input)).task.taskId).toBe(taskId)
    expect(world.tasks.size).toBe(1)
    expect(writes()).toEqual([])
  })

  it('signs again when a chain has moved on, and not when the task has', async () => {
    const lead = computer('lead')
    const ann = computer('ann')
    const task = await created(lead)
    const seen = done(await ann.tasks.get(ask(task)))
    // Somebody joins after the chains were read and before the claim arrives.
    let joined = false
    world.before = async (request) => {
      if (joined || !request.endsWith('/claim')) return
      joined = true
      await world.joinTeam('cy')
    }
    expect(done(await ann.tasks.claim(ask(seen))).task.status).toBe('assigned')
    expect(world.requests.filter((request) => request.endsWith('/claim'))).toHaveLength(2)

    const stale = ask(task)
    world.requests.length = 0
    expect(failed(await lead.tasks.cancel(stale))).toMatchObject({
      code: 'task_changed',
      current: { status: 'assigned', revision: 2 },
    })
    expect(writes()).toEqual([])
  })

  it('signs with the chains that the second read brought', async () => {
    const lead = computer('lead')
    const ann = computer('ann')
    const task = await created(lead)
    world.renewReceiptKey()
    const again = computer('lead')
    const changed = done(
      await again.tasks.updateContent({ ...ask(task), content: { ...content, title: 'Again' } }),
    )
    let joined = false
    world.before = async (request) => {
      if (joined || request !== `GET /tasks/${task.task.taskId}`) return
      joined = true
      await world.joinTeam('cy')
    }
    world.requests.length = 0
    expect(done(await ann.tasks.claim(ask(changed))).task.status).toBe('assigned')
    expect(joined).toBe(true)
    expect(world.requests.filter((request) => request.endsWith('/claim'))).toHaveLength(1)
  })

  it.each([
    ['between two signings', '/claim', 1],
    ['while the task is read', '', 0],
  ])('stops when another account is signed in %s', async (_, step, claims) => {
    const lead = computer('lead')
    const ann = computer('ann')
    const task = await created(lead)
    const seen = done(await ann.tasks.get(ask(task)))
    if (!step) {
      // A new receipt key makes the read look wrong, so everything is opened again.
      world.renewReceiptKey()
      done(await computer('lead').tasks.updateContent({ ...ask(seen), content }))
    }
    const bo = computer('bo')
    let switched = false
    world.before = async (request) => {
      if (switched || !request.endsWith(`/tasks/${task.task.taskId}${step}`)) return
      switched = true
      if (step) await world.joinTeam('cy')
      ann.state.changes = world.scope('bo', bo.dir)
    }
    world.requests.length = 0
    expect(failed(await ann.tasks.claim(ask(seen)))).toMatchObject({ code: 'account_changed' })
    expect(switched).toBe(true)
    expect(world.requests.filter((request) => request.endsWith('/claim'))).toHaveLength(claims)
    expect(world.tasks.get(task.task.taskId)).toMatchObject({ status: 'unclaimed' })
  })

  it('keeps the checked board and task when the team requires an update', async () => {
    const ann = computer('ann')
    const task = await created(ann)
    const list = done(await ann.tasks.list(project()))
    world.network = () => refusal(426, 'client_upgrade_required')
    expect(done(await ann.tasks.list(project()))).toMatchObject({
      connection: 'offline',
      syncedAt: list.syncedAt,
      tasks: [{ title: content.title, read: 'ready' }],
    })
    expect(done(await ann.tasks.get(ask(task)))).toMatchObject({
      connection: 'offline',
      content,
      allowed: [],
    })
  })

  it('answers from this computer without the server, and lets nothing be changed', async () => {
    const ann = computer('ann')
    const task = await created(ann)
    const list = done(await ann.tasks.list(project()))
    ann.state.online = false
    const offline = computer('ann', ann.dir)
    offline.state.online = false
    world.requests.length = 0
    for (const { tasks } of [ann, offline]) {
      expect(done(await tasks.list(project()))).toMatchObject({
        connection: 'offline',
        syncedAt: list.syncedAt,
        tasks: [{ title: content.title, read: 'ready' }],
      })
      const detail = done(await tasks.get(ask(task)))
      expect(detail).toMatchObject({ connection: 'offline', content, allowed: [] })
      expect(failed(await tasks.claim(ask(task))).code).toBe('offline')
    }
    expect(world.requests).toEqual([])
    expect(files(ann.dir, 'outbox')).toEqual([])

    // The server goes away only after the project was opened.
    ann.state.online = true
    world.network = () => 'lost'
    const shown = done(await ann.tasks.get(ask(task)))
    expect(shown).toMatchObject({ connection: 'offline', content, allowed: [] })
  })
})

describe('who may do what', () => {
  it('takes no word of the server for whose task it is', async () => {
    const lead = computer('lead')
    const ann = computer('ann')
    const input = ask(await created(lead))
    // Nobody signed that ann or bo shall do it.
    const stored = world.tasks.get(input.taskId)!
    Object.assign(stored, { status: 'assigned', assigneeId: world.who('ann').accountId })
    expect(done(await ann.tasks.get(input)).allowed).toEqual([])
    world.requests.length = 0
    expect(failed(await ann.tasks.startManual(input)).code).toBe('not_allowed')
    stored.assigneeId = world.who('bo').accountId
    expect(failed(await lead.tasks.reconfirm(input)).code).toBe('service')
    expect(writes()).toEqual([])
  })

  it('leaves work alone that goes on at another computer of the member', async () => {
    const ann = computer('ann')
    const mine = done(await ann.tasks.claim(ask(await created(ann))))
    const working = done(await ann.tasks.startManual(ask(mine)))
    world.tasks.get(mine.task.taskId)!.attempts[0]!.deviceId = generateUuidV4()
    const seen = done(await ann.tasks.get(ask(working)))
    expect(seen.task.attempt!.place).toBe('my_other_computer')
    expect(seen.allowed).toEqual(['reject'])
  })

  it('stops a task from being worked on once whoever gave it out has lost the right', async () => {
    const lead = computer('lead')
    await world.setRole('bo', 'lead')
    const bo = computer('bo')
    const ann = computer('ann')
    const made = await created(bo, { assigneeId: world.who('ann').accountId })
    const seen = done(await ann.tasks.get(ask(made)))
    expect(seen.allowed).toContain('run')
    await world.setRole('bo', 'member')
    const now = await ann.tasks.recheck(ask(made))
    expect(done(now)).toMatchObject({
      lostSources: [{ seq: 1, action: 'create', by: { displayName: 'bo' } }],
      allowed: ['reject'],
    })
    expect(failed(await ann.tasks.startManual(ask(seen))).code).toBe('needs_reconfirm')
    done(await lead.tasks.reconfirm(ask(done(await lead.tasks.get(ask(made))))))
    const again = done(await ann.tasks.get(ask(made)))
    expect(again).toMatchObject({ lostSources: [], task: { status: 'assigned' } })
    expect(again.allowed).toContain('run')
  })

  it.each([
    ['waiting_key', 'waiting_key'],
    ['no_access', 'no_access'],
    ['locked', 'scope_locked'],
    ['rekey_pending', 'rekey_pending'],
    ['writes_paused', 'writes_paused'],
  ] as const)('sends nothing while the project is %s', async (access, code) => {
    const ann = computer('ann')
    const task = await created(ann)
    ann.state.changes = { access }
    world.requests.length = 0
    expect(failed(await ann.tasks.claim(ask(task))).code).toBe(code)
    expect(writes()).toEqual([])
    const list = done(await ann.tasks.list(project()))
    expect(list.access).toBe(access)
    const hidden = ['waiting_key', 'no_access', 'locked'].includes(access)
    expect(list.tasks).toHaveLength(hidden ? 0 : 1)
  })

  it.each(['project', 'project whose record they cannot read', 'team'])(
    'keeps nothing of a %s that the member has left',
    async (what) => {
      const ann = computer('ann')
      const task = await created(ann)
      const folder = join(ann.dir, 'tasks', world.projectId)
      expect(existsSync(folder)).toBe(true)
      await computer('bo').tasks.claim(ask(task))
      // The answer to a read is still on its way when they are taken out.
      let arrive = () => {}
      const served = new Promise<void>((resolve) => {
        world.after = () => {
          resolve()
          return new Promise((answered) => (arrive = answered))
        }
      })
      const reading = ann.tasks.get(ask(task))
      await served
      world.after = async () => {}
      if (what === 'project') {
        await world.leaveProject('ann')
        ann.state.changes = { access: 'no_access' }
        await ann.tasks.recheck(ask(task))
        expect(ann.left).toHaveBeenCalledWith(ann.dir, world.projectId)
      } else if (what === 'team') {
        rmSync(join(ann.dir, 'tasks'), { recursive: true })
        ann.tasks.leftTeam(world.teamId, ann.dir)
      } else {
        ann.tasks.leftProject(world.teamId, world.projectId, ann.dir)
        await vi.waitFor(() => expect(existsSync(folder)).toBe(false))
      }
      expect(existsSync(folder)).toBe(false)
      arrive()
      expect(done(await reading).task.status).toBe('assigned')
      await vi.waitFor(() => expect(existsSync(folder)).toBe(false))
    },
  )
})

describe('lists', () => {
  const online = (name: string) => ({
    resolveTransport: async () => world.scope(name, '').ctx,
  })
  const titles = (list: { tasks: Array<{ title: string | null }> }) =>
    list.tasks.map(({ title }) => title)

  it('answers at once, reads what it does not know behind it and then says so', async () => {
    const lead = computer('lead')
    for (const title of ['One', 'Two', 'Three']) {
      const priority = title === 'Three' ? 1 : 3
      await created(lead, { content: { ...content, title }, priority })
    }
    const ann = computer('ann')
    const first = done(await ann.tasks.list(project()))
    expect(first.tasks.map(({ read, title }) => [read, title])).toEqual([
      ['unread', null],
      ['unread', null],
      ['unread', null],
    ])
    await vi.waitFor(() => expect(ann.changes).not.toEqual([]), LOADED)
    expect(ann.changes).toEqual([{ ...project(), taskIds: expect.any(Array) }])
    expect(new Set(ann.changes[0]!.taskIds)).toEqual(new Set(world.tasks.keys()))
    world.requests.length = 0
    expect(titles(done(await ann.tasks.list(project())))).toEqual(['Three', 'One', 'Two'])
    expect(world.requests).toEqual(['POST /tasks/query'])

    ann.state.online = false
    expect(titles(done(await ann.tasks.list(project())))).toEqual(['Three', 'One', 'Two'])
    const urgent = { ...project(), priority: 1 as const }
    expect(titles(done(await ann.tasks.list(urgent)))).toEqual(['Three'])
    expect(titles(done(await ann.tasks.list({ ...project(), statuses: ['running'] })))).toEqual([])
  })

  const reads = () => world.requests.filter((request) => request.startsWith('GET /tasks/'))
  /** Time that does not pass until it is let. */
  const held = () => {
    const waits: number[] = []
    let passed = () => {}
    const time = new Promise<void>((resolve) => (passed = resolve))
    const wait = (ms: number) => {
      waits.push(ms)
      return time
    }
    return { waits, wait, passed }
  }

  const batch = () => `POST /api/v1/teams/${world.teamId}/tasks/read`
  const batches = () => world.requests.filter((request) => request === batch())

  it('keeps the new account queued when the old account gets a late 429', async () => {
    await created(computer('lead'))
    const ann = computer('ann', undefined, { wait: async (ms) => world.clock.sleep(ms) })
    const bo = computer('bo')
    const old = world.scope('ann', ann.dir).ctx!
    const { wait, waits, passed } = held()
    ann.state.changes = {
      ctx: {
        ...old,
        fetcher: async (url, init) => {
          if (!url.endsWith('/tasks/read')) return old.fetcher(url, init)
          await wait(0)
          return refusal(429, 'rate_limited', { retryAfter: 7 })
        },
      },
    }
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    ann.state.changes = world.scope('bo', bo.dir)
    expect(titles(done(await ann.tasks.list(project())))).toEqual([null])
    passed()
    await vi.waitFor(() => expect(ann.tasks['loading']).toBe(false), LOADED)
    expect(waits).toHaveLength(1)
    expect(batches()).toHaveLength(1)
    ann.state.online = false
    expect(titles(done(await ann.tasks.list(project())))).toEqual([content.title])
  })

  it.each([false, true])(
    'shares a pending list read with the inbox and fetches only newer titles (changed: %s)',
    async (changed) => {
      const lead = computer('lead')
      const assigneeId = world.who('ann').accountId
      const first = await created(lead, { assigneeId })
      const second = await created(lead, { assigneeId })
      const ann = computer('ann', undefined, online('ann'))
      const { wait, waits, passed } = held()
      world.after = async (request) => {
        if (request === batch()) await wait(0)
      }
      done(await ann.tasks.list(project()))
      await vi.waitFor(() => expect(waits).toHaveLength(1))
      if (changed) {
        const next = { ...content, title: 'New' }
        done(await lead.tasks.updateContent({ ...ask(second), content: next }))
      }
      expect(done(await ann.tasks.inbox()).items.map((item) => item.title)).toEqual([null, null])
      passed()
      await vi.waitFor(() => expect(ann.tasks['loading']).toBe(false), LOADED)
      const sent = world.bodies.flatMap((body) => {
        const { tasks } = JSON.parse(body || '{}') as { tasks?: TeamTaskRef[] }
        return tasks ? [tasks.map((task) => task.taskId)] : []
      })
      const both = [first.task.taskId, second.task.taskId]
      expect(sent).toEqual(changed ? [both, [second.task.taskId]] : [both])
      expect(ann.tasks['batches']).toHaveLength(sent.length)
      ann.state.online = false
      expect(titles(done(await ann.tasks.list(project())))).toEqual([
        content.title,
        changed ? 'New' : content.title,
      ])
    },
  )

  it('keeps readable titles when a batch omits a task or returns a bad item', async () => {
    const lead = computer('lead')
    for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) {
      await created(lead, { content: { ...content, title } })
    }
    world.tamper = (request, answer) => {
      if (request !== batch()) return answer
      const [first, , third, fourth, last] = answer.tasks as object[]
      return {
        tasks: [
          first,
          { ...third, content: null },
          { ...fourth, projectId: generateUuidV4() },
          last,
        ],
      }
    }
    const ann = computer('ann')
    world.requests.length = 0
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(ann.changes).not.toEqual([]), LOADED)
    expect(batches()).toHaveLength(1)
    expect(reads()).toEqual([])
    ann.state.online = false
    expect(titles(done(await ann.tasks.list(project())))).toEqual(['One', null, null, null, 'Five'])
  })

  it('waits for Retry-After before trying a whole batch again', async () => {
    const lead = computer('lead')
    for (const title of ['One', 'Two']) await created(lead, { content: { ...content, title } })
    const wait = vi.fn(world.clock.wait)
    const ann = computer('ann', undefined, { wait })
    world.requests.length = 0
    world.network = (request) =>
      request === batch()
        ? Response.json(
            { error: 'rate_limited' },
            { status: 429, headers: { 'Retry-After': '75' } },
          )
        : 'ok'
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(wait).toHaveBeenCalled())
    world.network = () => 'ok'
    await world.clock.pass(74_999)
    expect(batches()).toHaveLength(1)
    expect(reads()).toEqual([])
    await world.clock.pass(1)
    await vi.waitFor(() => expect(ann.changes).not.toEqual([]), LOADED)
    expect(batches()).toHaveLength(2)
    expect(titles(done(await ann.tasks.list(project())))).toEqual(['One', 'Two'])
  })

  it('splits a batch that exceeds the instance response limit', async () => {
    const lead = computer('lead')
    for (const title of ['One', 'Two']) await created(lead, { content: { ...content, title } })
    const ann = computer('ann')
    world.requests.length = 0
    world.before = async (request) => {
      if (request === batch() && batches().length === 1) {
        throw new Error('Instance response exceeded size limit')
      }
    }
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(ann.changes).not.toEqual([]), LOADED)
    expect(batches()).toHaveLength(3)
    expect(reads()).toEqual([])
    expect(titles(done(await ann.tasks.list(project())))).toEqual(['One', 'Two'])
  })

  it('reads inbox titles together without fetching tasks outside the inbox', async () => {
    const lead = computer('lead')
    await created(lead)
    for (const title of ['One', 'Two']) {
      await created(lead, {
        content: { ...content, title },
        assigneeId: world.who('ann').accountId,
      })
    }
    const ann = computer('ann', undefined, online('ann'))
    world.requests.length = 0
    const { items } = done(await ann.tasks.inbox())
    expect(items.map((item) => item.title)).toEqual([null, null])
    await vi.waitFor(() => expect(ann.changes).not.toEqual([]), LOADED)
    expect(batches()).toHaveLength(1)
    expect(reads()).toEqual([])
    expect(new Set(ann.changes.flatMap((change) => change.taskIds))).toEqual(
      new Set(items.map((item) => item.taskId)),
    )
    expect(
      done(await ann.tasks.inbox())
        .items.map((item) => item.title)
        .sort(),
    ).toEqual(['One', 'Two'])
  })

  const many = (count: number) => {
    const ids = Array.from({ length: count }, () => generateUuidV4())
    world.tamper = (request, answer) => {
      if (request !== 'POST /tasks/query') return answer
      const [task] = answer.tasks as object[]
      return { tasks: ids.map((id) => ({ ...task, id })) }
    }
    world.requests.length = 0
    world.bodies.length = 0
    return ids
  }

  it('reads at most twenty titles at a time in serial batches', async () => {
    await created(computer('lead'))
    const ids = many(70)
    const ann = computer('ann')
    const { wait, passed } = held()
    world.after = async (request) => {
      if (request === batch()) await wait(0)
    }
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(batches()).toHaveLength(1))
    const sent = () =>
      world.bodies.slice(1).map((body) => (JSON.parse(body) as { tasks: object[] }).tasks)
    expect(sent().map((refs) => refs.length)).toEqual([20])
    passed()
    await vi.waitFor(() => expect(sent()).toHaveLength(4))
    expect(sent().map((refs) => refs.length)).toEqual([20, 20, 20, 10])
    expect(sent().flat()).toEqual(ids.map((taskId) => ({ projectId: world.projectId, taskId })))
    expect(reads()).toEqual([])
  })

  it('reads titles individually on an older server and honors its rate limit', async () => {
    const lead = computer('lead')
    for (const title of ['One', 'Two']) await created(lead, { content: { ...content, title } })
    const { waits, wait, passed } = held()
    const ann = computer('ann', undefined, { wait })
    let left = 1
    world.requests.length = 0
    world.network = (request) => {
      if (request === batch()) return new Response('Not Found', { status: 404 })
      return request.startsWith('GET /tasks/') && left-- <= 0
        ? refusal(429, 'rate_limited', { retryAfter: 7 })
        : 'ok'
    }
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(ann.changes).toHaveLength(1), LOADED)
    expect(batches()).toHaveLength(1)
    expect(waits).toEqual([7_000])
    expect(reads()).toHaveLength(2)
    world.network = () => 'ok'
    world.clock.sleep(7_000)
    passed()
    const known = () => new Set(ann.changes.flatMap(({ taskIds }) => taskIds))
    await vi.waitFor(() => expect(known()).toEqual(new Set(world.tasks.keys())), LOADED)
    expect(titles(done(await ann.tasks.list(project())))).toEqual(['One', 'Two'])
    expect(batches()).toHaveLength(1)
  })

  it('leaves requests to its member while it reads many titles on an older server', async () => {
    await created(computer('lead'))
    many(70)
    world.network = (request) => (request === batch() ? new Response(null, { status: 404 }) : 'ok')
    const { waits, wait, passed } = held()
    const ann = computer('ann', undefined, { wait })
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(waits).not.toEqual([]), LOADED)
    expect(reads()).toHaveLength(60)
    expect(waits).toEqual([60_000])
    world.clock.sleep(60_000)
    passed()
    await vi.waitFor(() => expect(reads()).toHaveLength(70), LOADED)
    expect(batches()).toHaveLength(1)
  })

  it('does not take a filtered list for all there is', async () => {
    const ann = computer('ann')
    await created(ann)
    await created(ann, { content: { ...content, title: 'Urgent' }, priority: 1 })
    done(await ann.tasks.list(project()))
    done(await ann.tasks.list({ ...project(), priority: 1 }))
    ann.state.online = false
    expect(done(await ann.tasks.list(project())).tasks).toHaveLength(2)
  })

  it('tells a server without team tasks from one that has none of them', async () => {
    const ann = computer('ann')
    ann.state.changes = {
      ctx: {
        ...world.scope('ann', '').ctx!,
        fetcher: async () => new Response('404 page not found', { status: 404 }),
      },
    }
    expect(done(await ann.tasks.list(project()))).toMatchObject({ access: 'unsupported' })
  })

  it('follows a team once a window has asked about it, and finds out what became of a command', async () => {
    const asked: number[] = []
    const answers: Array<(answer: object) => void> = []
    world.poll = (cursor) => {
      asked.push(cursor)
      return new Promise((resolve) => answers.push(resolve as (answer: object) => void))
    }
    const ann = computer('ann', undefined, online('ann'))
    expect(world.requests).toEqual([])
    const task = await created(ann)
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(asked).toEqual([0]))
    await vi.waitFor(() => expect(ann.changes).not.toEqual([]))
    ann.changes.length = 0
    answers[0]!({ cursor: 7, reset: true, changes: [] })
    await vi.waitFor(() => expect(ann.changes).toEqual([{ ...project(), taskIds: null }]))
    ann.changes.length = 0

    world.network = (request) => (request.endsWith('/claim') ? 'answer lost' : 'ok')
    expect(failed(await ann.tasks.claim(ask(task))).code).toBe('unconfirmed')
    const change = { ...project(), taskId: task.task.taskId }
    answers[1]!({ cursor: 9, changes: [change] })
    await vi.waitFor(() => expect(files(ann.dir, 'outbox')).toEqual([]))
    await vi.waitFor(() => expect(asked).toEqual([0, 7, 9]))
    await vi.waitFor(() => expect(ann.changes).toMatchObject([{ taskIds: [change.taskId] }]))
    expect(world.tasks.get(change.taskId)!.steps).toHaveLength(2)
  })

  it.each([
    ['its changes are not for the member any more', 404, 'not_found'],
    ['it has shut this computer out', 403, 'device_not_allowed'],
  ])('reads a team again, and follows it no longer, once %s', async (_, status, error) => {
    world.poll = async () => refusal(status, error)
    const waited = vi.fn(() => new Promise<void>(() => {}))
    const ann = computer('ann', undefined, { ...online('ann'), wait: waited })
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(ann.renewed).toEqual([world.teamId]))
    expect(waited).not.toHaveBeenCalled()
  })

  it('follows a team no longer once it was taken off this computer', async () => {
    world.poll = () => new Promise(() => {})
    const signals: AbortSignal[] = []
    const { resolveTransport } = online('ann')
    const ann = computer('ann', undefined, {
      resolveTransport: async () => {
        const ctx = (await resolveTransport())!
        const fetcher: typeof ctx.fetcher = (url, init) => {
          if (url.endsWith('/poll')) signals.push(init!.signal!)
          return ctx.fetcher(url, init)
        }
        return { ...ctx, fetcher }
      },
    })
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    ann.tasks.leftTeam(world.teamId, ann.dir)
    expect(signals[0]!.aborted).toBe(true)
  })

  it('does not follow a team of which only the notice of a removal is left', async () => {
    const ann = computer('ann', undefined, online('ann'))
    ann.state.summary = { myDeviceStatus: 'removed' }
    done(await ann.tasks.inbox())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(world.requests.filter((request) => request.endsWith('/poll'))).toEqual([])
    ann.state.summary = { myDeviceStatus: 'approved' }
    done(await ann.tasks.inbox())
    await vi.waitFor(() =>
      expect(world.requests.filter((request) => request.endsWith('/poll'))).toHaveLength(1),
    )
  })

  it('does not ask at once for what the server tells everybody', async () => {
    const answers: Array<(answer: object) => void> = []
    world.poll = () => new Promise((resolve) => answers.push(resolve as (answer: object) => void))
    const { waits, wait, passed } = held()
    const ann = computer('ann', undefined, { ...online('ann'), wait })
    done(await ann.tasks.list(project()))
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    answers[0]!({ cursor: 1, changes: [{ ...project(), taskId: generateUuidV4() }] })
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    expect(waits[0]).toBeLessThanOrEqual(2_000)
    expect(answers).toHaveLength(1)
    passed()
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    await vi.waitFor(() => expect(ann.changes).toHaveLength(1))
  })

  it('names the limit that was reached, if it knows it', () => {
    const refused = (body: object) =>
      failureOf({
        ...{ ok: false, status: 429, errorCode: 'quota_exceeded', fromServer: true },
        body: { error: 'quota_exceeded', ...body },
      })
    const perPerson = { quota: 'open_tasks_per_person', limit: 100 }
    expect(refused(perPerson).quota).toEqual({ name: 'open_tasks_per_person', limit: 100 })
    for (const body of [{}, { ...perPerson, quota: 'moons' }, { ...perPerson, limit: '100' }]) {
      expect(refused(body)).toEqual({
        ok: false,
        code: 'quota_exceeded',
        message: '429 quota_exceeded',
      })
    }
  })

  it('tells the windows once a project that they have shown opens to this computer', async () => {
    const ann = computer('ann')
    ann.state.changes = { access: 'waiting_key' }
    expect(done(await ann.tasks.list(project())).access).toBe('waiting_key')
    ann.tasks.teamsChanged()
    await vi.waitFor(() => expect(ann.pulls).toHaveLength(3))
    ann.state.changes = { access: 'ready' }
    ann.tasks.teamsChanged()
    await vi.waitFor(() => expect(ann.changes).toEqual([{ ...project(), taskIds: null }]))
    ann.tasks.teamsChanged()
    expect(ann.pulls).toHaveLength(4)
    expect(done(await ann.tasks.list(project())).access).toBe('ready')
  })

  it('waits longer each time a server does not answer a poll', async () => {
    const waits: number[] = []
    const waited: Array<() => void> = []
    const ann = computer('ann', undefined, {
      ...online('ann'),
      wait: (ms) => {
        waits.push(ms)
        return new Promise((resolve) => waited.push(resolve))
      },
    })
    world.network = (request) => (request.endsWith('/poll') ? 'lost' : 'ok')
    done(await ann.tasks.list(project()))
    for (let i = 0; i < 9; i++) {
      await vi.waitFor(() => expect(waited).toHaveLength(i + 1))
      waited[i]!()
    }
    await vi.waitFor(() => expect(waits).toHaveLength(10))
    for (const [i, ms] of waits.entries()) {
      const most = Math.min(1_000 * 2 ** i, 60_000)
      expect(ms).toBeGreaterThanOrEqual(most / 2)
      expect(ms).toBeLessThanOrEqual(most)
    }
  })

  it('asks for the inbox again after signing back in', async () => {
    let signedIn = true
    const ann = computer('ann', undefined, {
      ...online('ann'),
      listAccounts: () => (signedIn ? [world.account('ann')] : []),
    })
    world.network = (path) =>
      path.endsWith('/inbox') ? refusal(426, 'client_upgrade_required') : 'ok'
    expect(done(await ann.tasks.inbox()).servers[0]?.updateRequired).toBe(true)
    signedIn = false
    ann.tasks.teamsChanged()
    signedIn = true
    world.network = () => 'ok'
    expect(done(await ann.tasks.inbox()).servers[0]?.connection).toBe('online')
  })

  it('does not retry the inbox after a server update request', async () => {
    const ann = computer('ann', undefined, online('ann'))
    let asks = 0
    world.network = (path) => {
      if (!path.endsWith('/inbox')) return 'ok'
      asks++
      return refusal(426, 'client_upgrade_required')
    }
    for (let i = 0; i < 2; i++) {
      expect(done(await ann.tasks.inbox()).servers).toMatchObject([{ updateRequired: true }])
    }
    expect(asks).toBe(1)
  })

  it('gathers what waits for the member, and keeps it while the server is away', async () => {
    const lead = computer('lead')
    const made = await created(lead, { assigneeId: world.who('ann').accountId })
    const ann = computer('ann', undefined, online('ann'))
    done(await ann.tasks.get(ask(made)))
    const inbox = done(await ann.tasks.inbox())
    expect(inbox).toMatchObject({
      items: [
        {
          ...{ ...project(), taskId: made.task.taskId, title: content.title },
          ...{ kind: 'assigned_to_me', instanceId: world.instanceId, projectCode: 'MOB' },
        },
      ],
      servers: [{ connection: 'online', syncedAt: world.now }],
    })
    world.network = () => 'lost'
    const later = done(await ann.tasks.inbox())
    expect(later.items).toEqual(inbox.items)
    expect(later.servers).toMatchObject([{ connection: 'offline', syncedAt: world.now }])

    world.network = () => refusal(403, 'device_not_allowed')
    expect(done(await ann.tasks.inbox())).toMatchObject({
      ...{ items: [], servers: [{ connection: 'online' }] },
    })
  })
})

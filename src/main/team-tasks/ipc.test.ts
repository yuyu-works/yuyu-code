import { describe, expect, it } from 'vitest'
import {
  generateUuidV4,
  TEAM_TASK_CHANNELS,
  TEAM_TASK_LIMITS,
  type TeamTaskContent,
  type TeamTaskDeliveryDraft,
  type TeamTaskMethod,
  type TeamTasksApi,
} from '@shared/teams'
import { TEAM_INSTANCES, TEAM_TASKS } from '@shared/yuyu/features'
import { TeamTaskDesk } from './index'
import { callTeamTasks, type TeamTaskCalls } from './ipc'

const id = () => generateUuidV4()
const project = { teamId: id(), projectId: id() }
const ref = { ...project, taskId: id() }
const command = { ...ref, requestId: id(), revision: 3 }
const content: TeamTaskContent = {
  title: 'Pay with a card',
  description: '',
  acceptance: null,
  repositories: [],
  permission: 'read',
  resourcesVersion: null,
  relatedTaskId: null,
}
const fullContent: TeamTaskContent = {
  title: 'x'.repeat(TEAM_TASK_LIMITS.title),
  description: 'Add a page.',
  acceptance: 'It works.',
  repositories: [{ repoId: id(), branch: 'main', baseCommit: 'a'.repeat(40) }],
  permission: 'commands',
  resourcesVersion: 4,
  relatedTaskId: id(),
}
const reason = { code: 'busy', note: 'Next week' } as const
const draft: TeamTaskDeliveryDraft = {
  summary: 'Done',
  tests: 'All of them',
  unfinished: 'Nothing',
  repositories: [
    {
      repoId: id(),
      branch: 'pay',
      commit: 'b'.repeat(64),
      pullRequestUrl: 'https://git.example/1',
    },
  ],
}

type Input<M extends TeamTaskMethod> = Parameters<TeamTasksApi[M]>[0]
/** The least that each method takes, and the most. */
const inputs: { [M in TeamTaskMethod]: [least: Input<M>, most: Input<M>] } = {
  list: [
    project,
    {
      ...{ ...project, statuses: ['unclaimed', 'assigned'], assigneeId: id(), reviewerId: id() },
      ...{ priority: 1, cursor: 'eyJ', limit: 100 },
    },
  ],
  get: [ref, ref],
  inbox: [undefined, undefined],
  presence: [project, project],
  create: [
    { ...project, requestId: id(), content },
    {
      ...{ ...project, requestId: id(), myAccountId: id(), content: fullContent },
      ...{ priority: 4, assigneeId: id(), reviewerId: id() },
    },
  ],
  updateContent: [
    { ...command, content },
    { ...command, content: fullContent, priority: 2 },
  ],
  assign: [
    { ...command, assigneeId: null },
    { ...command, assigneeId: id(), reviewerId: id(), reason, confirmDuplicateRisk: true },
  ],
  claim: [command, { ...command, myAccountId: id() }],
  reject: [command, { ...command, reason }],
  reconfirm: [command, { ...command, reviewerId: id() }],
  cancel: [command, { ...command, reason }],
  startManual: [command, command],
  finishManual: [
    { ...command, attemptId: id() },
    { ...command, attemptId: id() },
  ],
  checkDelivery: [
    { ...ref, draft: { summary: '' } },
    { ...ref, draft },
  ],
  deliver: [
    { ...command, attemptId: id(), draft: { summary: 'Done' } },
    { ...command, attemptId: id(), draft },
  ],
  review: [
    { ...command, deliveryId: id(), verdict: 'accepted' },
    { ...command, deliveryId: id(), verdict: 'returned', comment: 'The tests are missing' },
  ],
  recheck: [ref, ref],
  previewRun: [
    ref,
    { ...ref, permission: 'read', model: { providerId: 'own-models', modelId: 'coder' } },
  ],
  startRun: [
    { ...command, previewId: id() },
    { ...command, previewId: id() },
  ],
  runs: [undefined, undefined],
  runsForLeave: [
    { teamId: id(), projectId: null, instanceId: 'official', myAccountId: id() },
    { ...project, instanceId: id(), myAccountId: id() },
  ],
  previewRemoval: [
    { of: 'server', instanceId: id(), myAccountId: null },
    {
      of: 'membership',
      ...project,
      instanceId: id(),
      myAccountId: id(),
      confirmedEmptyProjects: [id()],
    },
  ],
  finishRemoval: [
    { previewId: id(), deletes: false, acceptsLoss: false },
    { previewId: id(), deletes: true, acceptsLoss: true },
  ],
  removalResults: [undefined, undefined],
  ackRemoval: [{ previewId: id() }, { previewId: id() }],
  answerConfirmation: [
    { runId: id(), confirmationId: 'tool-1', decision: 'allow_once' },
    { runId: id(), confirmationId: 'tool-1', decision: 'reject_once' },
  ],
  stop: [
    { ...ref, attemptId: id() },
    { ...ref, attemptId: id() },
  ],
  copyChanges: [
    { ...ref, attemptId: id(), myAccountId: id() },
    { ...ref, attemptId: id(), myAccountId: id() },
  ],
  localResult: [
    { ...ref, attemptId: id(), myAccountId: id() },
    { ...ref, attemptId: id(), myAccountId: id(), retrySave: true },
  ],
  modelPolicy: [
    { teamId: id(), myAccountId: id() },
    {
      teamId: id(),
      myAccountId: id(),
      replace: {
        policyVersion: 1,
        modelOrigins: [{ origin: 'https://models.example', cidrs: ['10.1.0.0/16'] }],
      },
    },
  ],
  inspectOrigin: [
    { teamId: id(), myAccountId: id(), origin: 'https://models.example' },
    { teamId: id(), myAccountId: id(), origin: 'https://models.example' },
  ],
  recoveryCopies: [
    { ...project, myAccountId: id() },
    { ...project, myAccountId: id() },
  ],
  inspectWorktree: [{ runId: id() }, { runId: id() }],
  openWorktree: [{ runId: id() }, { runId: id() }],
  removeWorktree: [{ runId: id() }, { runId: id(), expectedDigest: 'a'.repeat(64) }],
}
const methods = Object.keys(TEAM_TASK_CHANNELS) as TeamTaskMethod[]
const withInput = methods.filter((method) => inputs[method][1] !== undefined)

/** Takes every call, and remembers with what. */
function recorder() {
  const taken: unknown[] = []
  const calls = Object.fromEntries(
    methods.map((method) => [
      method,
      async (input: unknown) => {
        taken.push(input)
        return { ok: true, data: undefined }
      },
    ]),
  ) as unknown as TeamTaskCalls
  return { taken, ask: (method: TeamTaskMethod, raw: unknown) => callTeamTasks(calls, method, raw) }
}

type Path = Array<string | number>
/** Every value in it, and where it is. */
function* placesIn(value: unknown, path: Path = []): Generator<{ path: Path; at: unknown }> {
  if (path.length) yield { path, at: value }
  if (typeof value !== 'object' || value === null) return
  for (const key of Object.keys(value)) yield* placesIn((value as never)[key], [...path, key])
}
function changed(input: unknown, path: Path, change: (holder: never, key: never) => void) {
  const copy = structuredClone(input)
  const holder = path.slice(0, -1).reduce<unknown>((at, key) => at![key as never], copy)
  change(holder as never, path.at(-1) as never)
  return copy
}

describe('what a window asks of team tasks', () => {
  it.each(methods)('%s gets the fields it takes and no others', async (method) => {
    const { taken, ask } = recorder()
    for (const input of inputs[method]) {
      const extra = { role: 'lead', accountId: id() }
      const more = structuredClone(input)
      for (const { at } of placesIn(more)) {
        if (typeof at === 'object' && at && !Array.isArray(at)) Object.assign(at, extra)
      }
      if (more) Object.assign(more, extra)
      expect(await ask(method, more)).toMatchObject({ ok: true })
      expect(taken.pop()).toEqual(input)
    }
  })

  it.each(withInput)('%s is not asked with a value of another kind', async (method) => {
    const { taken, ask } = recorder()
    const [least, most] = inputs[method] as [object, object]
    const wrong: unknown[] = [null, 'x', 7, [], [most]]
    for (const { path, at } of placesIn(most)) {
      const others = [-1, 1.5, Number.NaN, {}, ['x'], { length: 1 }, '\u{1f600}'.repeat(9_000)]
      if (Array.isArray(at)) others.push(Array(1_000).fill(at[0]))
      for (const value of others) {
        wrong.push(changed(most, path, (holder: never, key) => (holder[key] = value as never)))
      }
    }
    for (const { path } of placesIn(least)) {
      wrong.push(changed(least, path, (holder: never, key) => delete holder[key]))
    }
    for (const input of wrong) {
      expect(await ask(method, input), JSON.stringify(input)?.slice(0, 400)).toMatchObject({
        ok: false,
        code: 'invalid_input',
      })
    }
    expect(taken).toEqual([])
  })

  it('never treats a membership inquiry as permission to delete copies', async () => {
    const { taken, ask } = recorder()
    const input = { ...inputs.previewRemoval[1], confirmedEmptyProjects: null }
    expect(await ask('previewRemoval', input)).toMatchObject({ ok: false, code: 'invalid_input' })
    const team = { of: 'team', teamId: id(), instanceId: id(), myAccountId: id() }
    expect(await ask('previewRemoval', { ...team, projectId: id() })).toMatchObject({ ok: true })
    expect(taken).toEqual([team])
  })

  it('counts a text in bytes, and takes IDs only in the way they are written', async () => {
    const { taken, ask } = recorder()
    const [create] = inputs.create
    const euros = (count: number) => ({
      ...create,
      content: { ...content, title: '€'.repeat(count) },
    })
    expect(await ask('create', euros(66))).toMatchObject({ ok: true })
    expect(await ask('create', euros(67))).toMatchObject({ code: 'invalid_input' })
    taken.length = 0
    for (const teamId of [
      ref.teamId.toUpperCase(),
      ` ${ref.teamId}`,
      `${ref.teamId}\n`,
      `${ref.teamId}/projects`,
      '../..',
    ]) {
      expect(await ask('get', { ...ref, teamId })).toMatchObject({ code: 'invalid_input' })
    }
    // The server takes no other version of a UUID for something that a client makes.
    const requestId = '018f4a52-7f6c-7cc0-8000-0123456789ab'
    expect(await ask('claim', { ...command, requestId })).toMatchObject({ code: 'invalid_input' })
    expect(taken).toEqual([])
  })
})

describe('team tasks while their flag is off', () => {
  it('answer every call without asking the server, the agent host or the disk for anything', async () => {
    expect(TEAM_INSTANCES && TEAM_TASKS).toBe(false)
    const asked: string[] = []
    const spy = (name: string) => (): never => {
      asked.push(name)
      throw new Error(name)
    }
    const desk = new TeamTaskDesk({
      enabled: TEAM_TASKS,
      teams: new Proxy({} as never, { get: (_, key) => spy(`teams.${String(key)}`) }),
      listAccounts: spy('listAccounts'),
      resolveTransport: spy('resolveTransport'),
      connectHost: spy('connectHost'),
      tell: spy('tell'),
      log: { warn: spy('warn'), error: spy('error') },
    })
    for (const method of methods) {
      for (const input of inputs[method]) {
        expect(await desk.call(method, input), method).toEqual({ ok: false, code: 'unsupported' })
      }
    }
    desk.resumed()
    await desk.quit()
    expect(asked).toEqual([])
  })
})

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  generateUuidV4,
  type TeamTaskContent,
  type TeamTaskFailure,
  type TeamTaskResult,
  type TeamTaskRun,
  type TeamTaskRunPreview,
} from '@shared/teams'
import type { TeamRunContent, TeamRunResource } from '../teams/manager'
import { TeamTaskRunner, type TeamTaskRunnerOptions } from './runner'
import { TeamTasks } from './service'
import { TaskWorld, type FakeTask } from './testing'
import { FakeHost, testProvider } from './testing-host'

vi.setConfig({ testTimeout: 30_000 })

const SECOND = 1_000
const repoId = generateUuidV4()
const canonicalUrl = 'https://git.shanque.example/mobile/app'
let folder: string
let baseCommit: string
/** The same with a submodule. */
let nestedCommit: string

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'yuyu-repo-')))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=ann@example.invalid', ...args], {
      cwd: folder,
      encoding: 'utf8',
    }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(folder, 'README.md'), 'App\n')
  git('add', 'README.md')
  git('commit', '-q', '-m', 'Begin')
  git('remote', 'add', 'origin', `${canonicalUrl}.git`)
  baseCommit = git('rev-parse', 'HEAD')
  git('update-index', '--add', '--cacheinfo', `160000,${baseCommit},vendor/lib`)
  git('commit', '-q', '-m', 'Add a library')
  nestedCommit = git('rev-parse', 'HEAD')
  git('reset', '-q', '--hard', baseCommit)
})
afterAll(() => rmSync(folder, { recursive: true, force: true }))

let world: TaskWorld
let dirs: string[]
let desks: Array<{ tasks: TeamTasks; runner: TeamTaskRunner }>
/** The accounts that have a run on this computer, in whichever copy of the app. */
let turns: Set<string>

beforeEach(async () => {
  world = await TaskWorld.create('ann', 'bo')
  dirs = []
  desks = []
  turns = new Set()
})
afterEach(async () => {
  for (const { runner, tasks } of desks) {
    // What a run still writes would come back into a folder that is being deleted.
    await world.clock.during(runner.quit())
    tasks.stop()
  }
  for (const dir of dirs) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

/** Somebody's desktop with a folder for the project. `dir` lets it be started again. */
function desk(
  name = 'ann',
  dir = mkdtempSync(join(tmpdir(), 'yuyu-runs-')),
  options: Partial<TeamTaskRunnerOptions> = {},
) {
  if (!dirs.includes(dir)) dirs.push(dir)
  const host = new FakeHost()
  const shown: TeamTaskRun[] = []
  const state = {
    online: true,
    signedIn: true,
    /** What the project's lists say, or null while they cannot be read. */
    content: (): TeamRunContent | null => contentOf([]),
    project: {
      projectId: world.projectId,
      name: 'Mobile',
      repo: { repoId, canonicalUrl, hostType: 'generic', version: 1 },
      localBinding: { projectId: world.projectId, repoId, localPath: folder },
    } as Record<string, unknown>,
    /** One for each team. */
    folders: [dir],
  }
  const ctx = () => (state.signedIn ? world.scope(name, dir).ctx : null)
  const teams = { ...world.teams(name, dir, state), teamDirs: () => state.folders }
  const log = { warn: () => {}, error: () => {} }
  const shared = { resolveTransport: async () => ctx(), log, now: () => world.now }
  const tasks = new TeamTasks({
    ...{ ...shared, teams, enabled: true, wait: world.clock.wait },
    listAccounts: () => [world.account(name)],
    changed: (change) => runner.taskChanged(change),
    left: (teamDir, project) => void runner.left(teamDir, project),
    standing: (account) => runner.standing(account),
  })
  const runner: TeamTaskRunner = new TeamTaskRunner({
    userDataPath: dir,
    listAccounts: () => [world.account(name)],
    ...{ ...shared, enabled: true, tasks, teams, connect: host.connect },
    ...{ clock: world.clock, wait: world.clock.wait, changed: (run) => shown.push(run) },
    takeTurn: async (turn) => {
      if (turns.has(turn)) return null
      turns.add(turn)
      return () => turns.delete(turn)
    },
    ...options,
  })
  const made = { name, dir, host, tasks, runner, state, shown, teams }
  desks.push(made)
  return made
}
type Desk = ReturnType<typeof desk>

function contentOf(
  resources: TeamRunResource[],
  withdrawn: TeamRunContent['withdrawn'] = new Map(),
) {
  const { policyVersion, lists, modelOrigins } = world
  return {
    ...{ policyVersion, modelOrigins, table: lists.activations, latest: { ...lists } },
    ...{ resources, withdrawn },
  }
}
function skill(changes: Partial<TeamRunResource> = {}): TeamRunResource {
  const entry = { resourceId: 'skill-1', scope: 'team' as const, version: 2, digestHex: 'ab' }
  const resource = { ...entry, kind: 'skill', name: 'Review', body: 'Look twice.' }
  return { entry, resource: resource as never, withdrawn: null, newerVersion: null, ...changes }
}

function done<T>(result: TeamTaskResult<T>): T {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
  return result.data
}
function failed(result: TeamTaskResult<unknown>): TeamTaskFailure {
  if (result.ok) throw new Error('It worked')
  return result
}

/** A task that `name` has, ready to be run. */
async function given(name = 'ann', changes: Partial<TeamTaskContent> = {}): Promise<FakeTask> {
  const lead = desk('lead')
  const content: TeamTaskContent = {
    title: 'Fix the sign-in',
    description: 'It fails on a second try.',
    acceptance: 'Both tries work.',
    repositories: [{ repoId, branch: 'main', baseCommit }],
    permission: 'commands',
    resourcesVersion: null,
    relatedTaskId: null,
    ...changes,
  }
  const { teamId, projectId } = world
  const to = { teamId, projectId, assigneeId: world.who(name).accountId }
  const made = await lead.tasks.create({ requestId: generateUuidV4(), content, ...to })
  return world.tasks.get(done(made).task.taskId)!
}
const refTo = ({ id }: FakeTask) => ({
  teamId: world.teamId,
  projectId: world.projectId,
  taskId: id,
})
const looked = async ({ runner }: Desk, task: FakeTask, input = {}) =>
  done(await runner.preview({ ...refTo(task), ...input }))
const starting = ({ runner }: Desk, task: FakeTask, preview: TeamTaskRunPreview) =>
  runner.start({
    ...{ ...refTo(task), requestId: generateUuidV4() },
    ...{ previewId: preview.previewId, revision: preview.revision },
  })
/** Looks at what a run would be and starts it. */
async function begun(ann: Desk, task: FakeTask): Promise<TeamTaskRun> {
  const run = done(await starting(ann, task, await looked(ann, task)))
  await world.clock.until(() => ann.host.runs.has(run.attemptId))
  await world.clock.until(() => last(ann).phase === 'running')
  return run
}
/** Another team with one run, as a later version of the app would write it. Returns its ID. */
function unreadable({ state }: Desk): string {
  const [dir, runId] = [mkdtempSync(join(tmpdir(), 'yuyu-runs-')), generateUuidV4()]
  dirs.push(dir)
  mkdirSync(join(dir, 'task-runs'))
  writeFileSync(join(dir, 'task-runs', `${runId}.json`), '{"version":2}')
  state.folders.push(dir)
  return runId
}
const last = ({ shown }: Desk) => shown.at(-1)!
const attempt = (task: FakeTask) => task.attempts.at(-1)!
const journal = ({ dir }: Desk) => {
  try {
    return readdirSync(join(dir, 'task-runs'))
  } catch {
    return []
  }
}
const asks = (part: string) => world.requests.filter((r) => r.endsWith(`/${part}`)).length

describe('a preview', () => {
  it('records the resource table in force when a task is created', async () => {
    const lead = desk('lead')
    const { teamId, projectId } = world
    const content: TeamTaskContent = {
      title: 'Review the copy',
      description: '',
      acceptance: '',
      repositories: [],
      permission: 'commands',
      resourcesVersion: null,
      relatedTaskId: null,
    }
    const create = () =>
      lead.tasks.create({ teamId, projectId, requestId: generateUuidV4(), content })
    const current = contentOf([])
    // The project just checked has an older table in force. Do not sync it all over again.
    const sync = vi.spyOn(lead.teams, 'runContent')
    const opened = vi.spyOn(lead.teams, 'openProject')
    const scope = world.scope('lead', lead.dir)
    opened.mockResolvedValue({ ...scope, resourcesVersion: 2 })
    lead.state.content = () => ({ ...current, table: 4 })
    expect(done(await create()).content?.resourcesVersion).toBe(2)
    expect(content.resourcesVersion).toBeNull()
    opened.mockResolvedValue({ ...scope, resourcesVersion: null })
    lead.state.content = () => ({ ...current, table: 0 })
    expect(done(await create()).content?.resourcesVersion).toBeNull()
    opened.mockResolvedValue(scope)
    lead.state.content = () => null
    expect(done(await create()).content?.resourcesVersion).toBeNull()
    expect(sync).not.toHaveBeenCalled()
  })

  it('shows what a run would be, and neither starts it nor tells the server', async () => {
    const task = await given()
    const ann = desk()
    ann.state.content = () => contentOf([skill({ newerVersion: 3 })])
    world.requests.length = 0
    const preview = await looked(ann, task)
    expect(preview).toMatchObject({
      revision: 1,
      problems: [],
      support: { supported: true },
      manifest: {
        repository: { boundRepoId: repoId, baseCommit },
        skills: [{ name: 'Review', version: '2' }],
      },
      repository: { baseCommit, binding: { status: 'bound', localPath: folder } },
      resources: [{ name: 'Review', version: 2, newerVersion: 3 }],
      models: [{ name: 'Own models', modelIds: ['coder'], unavailable: null }],
      model: { providerId: 'own-models', modelId: 'coder' },
      permission: { requested: 'commands', chosen: 'commands', effective: 'commands' },
    })
    expect(world.requests.filter((r) => !r.startsWith('GET '))).toEqual([])
    expect([ann.host.did('startRun'), turns.size, journal(ann)]).toEqual([[], 0, []])
  })

  it('names what keeps the task from running here', async () => {
    const task = await given()
    const other = await given('bo')
    const ann = desk()
    const problems = async (of = task, input = {}) => (await looked(ann, of, input)).problems
    const { project } = ann.state

    expect(await problems(other)).toEqual(['not_startable'])
    ann.host.platform = 'darwin'
    expect(await problems()).toEqual(['manual_only'])
    ann.host.platform = 'linux'
    expect(await problems(await given('ann', { repositories: [] }))).toEqual(['repository_count'])
    const elsewhere = [{ repoId: generateUuidV4(), branch: 'main', baseCommit }]
    const fork = await given('ann', { repositories: elsewhere })
    expect(await problems(fork)).toEqual(['repository_mismatch'])
    const later = [{ repoId, branch: 'main', baseCommit: 'c'.repeat(40) }]
    const ahead = await given('ann', { repositories: later })
    expect(await problems(ahead)).toEqual(['base_commit_missing'])
    const nested = [{ repoId, branch: 'main', baseCommit: nestedCommit }]
    const withLibrary = await given('ann', { repositories: nested })
    expect(await problems(withLibrary)).toEqual(['repository_submodules'])
    ann.state.project = { ...project, localBinding: null }
    expect(await problems()).toEqual(['repository_unbound'])
    const foreign = { repoId, canonicalUrl: 'https://git.shanque.example/other/app', version: 1 }
    ann.state.project = { ...project, repo: foreign }
    expect(await problems()).toEqual(['repository_mismatch'])
    ann.state.project = project

    ann.state.content = () => null
    expect(await problems()).toEqual(['resources_unverified'])
    ann.state.content = () => contentOf([skill({ resource: null })])
    expect(await problems()).toEqual(['resources_unverified'])
    const block = { reason: 'old', mode: 'block-new', fromScope: 'team' } as const
    ann.state.content = () => contentOf([skill({ withdrawn: block as never })])
    expect(await problems()).toEqual(['resource_withdrawn'])
    ann.state.content = () => contentOf([])

    ann.host.providers = []
    expect(await problems()).toEqual(['model_missing'])
    ann.host.providers = [testProvider({ key: { set: false, last4: null } })]
    expect(await problems()).toEqual(['model_missing'])
    const abroad = { chat: 'https://models.example.org/v1' }
    ann.host.providers = [testProvider({ endpoints: abroad })]
    expect(await problems()).toEqual(['model_not_allowed'])
    ann.host.providers = [testProvider()]
    ann.state.content = () => ({ ...contentOf([]), modelOrigins: null })
    expect(await problems()).toEqual(['resources_unverified'])
    ann.state.content = () => contentOf([])
    const unknown = { model: { providerId: 'own-models', modelId: 'gone' } }
    expect(await problems(task, unknown)).toEqual(['model_missing'])

    await world.setRole('bo', 'lead')
    const byBo = done(
      await desk('bo').tasks.assign({
        ...{ ...refTo(task), requestId: generateUuidV4(), revision: task.revision },
        assigneeId: world.who('ann').accountId,
      }),
    )
    expect(byBo.task.status).toBe('assigned')
    await world.leaveProject('bo')
    expect(await problems()).toEqual(['needs_reconfirm'])
  })

  it('uses only services that the team allows, and tells the host the ranges of the one it uses', async () => {
    const task = await given()
    const ann = desk()
    const own = 'https://models.shanque.example'
    const at = (id: string, chat: string) => testProvider({ id, endpoints: { chat } })
    ann.host.providers = [
      at('own', `${own}/v1`),
      at('intranet', 'https://10.1.2.3/v1'),
      at('plain', 'http://plain.shanque.example/v1'),
      at('here', 'https://127.0.0.1/v1'),
      at('unlisted', 'https://models.example.org/v1'),
    ]
    world.modelOrigins.splice(
      0,
      1,
      { origin: own },
      { origin: 'https://10.1.2.3', cidrs: ['10.1.2.0/24'] },
      { origin: 'http://plain.shanque.example' },
      { origin: 'https://127.0.0.1' },
      { origin: 'https://nobody-has-it.example' },
    )
    const policy = async (providerId: string) => {
      const shown = await looked(ann, task, { model: { providerId, modelId: 'coder' } })
      expect(shown.problems).toEqual([])
      const asked = ann.host.did('previewManifest').at(-1) as { teamPolicy: object }
      return asked.teamPolicy
    }
    const { models } = await looked(ann, task)
    expect(models.map(({ providerId, unavailable }) => [providerId, unavailable])).toEqual([
      ['own', null],
      ['intranet', null],
      ['plain', 'not_allowed'],
      ['here', 'not_allowed'],
      ['unlisted', 'not_allowed'],
    ])
    expect(await policy('own')).not.toHaveProperty('allowedApiCidrs')
    expect(await policy('intranet')).toMatchObject({ allowedApiCidrs: ['10.1.2.0/24'] })
    // What the company has set on the computer still narrows the list.
    world.allowedModelEndpoints = ['10.1.2.3']
    const narrowed = (await looked(ann, task)).models
    expect(narrowed.flatMap((m) => (m.unavailable ? [] : m.providerId))).toEqual(['intranet'])
  })

  it('runs nothing where the company settings leave no model service or no code server', async () => {
    const task = await given()
    const ann = desk()
    expect((await looked(ann, task)).problems).toEqual([])
    world.allowedModelEndpoints = []
    expect((await looked(ann, task)).problems).toEqual(['model_not_allowed'])
    world.allowedModelEndpoints = undefined
    world.allowedGitHosts = []
    expect((await looked(ann, task)).problems).toEqual(['repository_mismatch'])
    world.allowedGitHosts = undefined
    expect((await looked(ann, task)).problems).toEqual([])
  })

  it('takes less than the task allows, never more', async () => {
    const task = await given('ann', { permission: 'write' })
    const ann = desk()
    const { permission } = await looked(ann, task, { permission: 'read' })
    expect(permission).toEqual({ requested: 'write', chosen: 'read', effective: 'read' })
    const more = await ann.runner.preview({ ...refTo(task), permission: 'commands' })
    expect(failed(more).code).toBe('invalid_input')
  })
})

describe('a start', () => {
  it('begins what was shown, once the server has given the task to this computer', async () => {
    const task = await given()
    const ann = desk()
    ann.state.content = () => contentOf([skill()])
    const preview = await looked(ann, task)
    const order: string[] = []
    world.before = async (request) => {
      if (request.endsWith('/attempts')) order.push(`asked, ${journal(ann).length} noted`)
    }
    ann.host.before = async (method) => {
      if (method === 'teamIsolation.startRun') order.push(`begun, task ${task.status}`)
    }
    const run = done(await starting(ann, task, preview))
    expect(run).toMatchObject({ attemptNo: 1, phase: 'starting', runId: null, endedAt: null })
    await world.clock.until(() => last(ann).phase === 'running')
    expect(order).toEqual(['asked, 1 noted', 'begun, task running'])
    expect(last(ann)).toMatchObject({ runId: run.attemptId, lease: { state: 'active' } })
    expect(attempt(task)).toMatchObject({ id: run.attemptId, status: 'running' })

    const [params] = ann.host.did('startRun') as [Record<string, unknown>]
    expect(params).toMatchObject({
      ...{ runId: run.attemptId, endWhenDone: true, userChoice: 'commands' },
      ...{ sourceRepoPath: folder, baseCommit, boundRepoId: repoId },
      scope: { teamId: world.teamId, taskId: task.id, attempt: 1 },
      skills: [{ id: 'skill-1', content: 'Look twice.' }],
      modelDestination: {
        localProviderId: 'own-models',
        credentialSource: 'member_local_intranet_api',
      },
    })
    expect(JSON.stringify(params)).not.toContain('localApiKey')
    expect(ann.host.run.manifest).toEqual(preview.manifest)
  })

  it('keeps the run with the account that confirmed its preview', async () => {
    const task = await given()
    let member = 'ann'
    const release = vi.fn()
    const ann = desk('ann', undefined, {
      listAccounts: () => [world.account(member)],
      takeTurn: async () => {
        member = 'bo'
        return release
      },
    })
    const preview = await looked(ann, task)
    expect(await starting(ann, task, preview)).toMatchObject({ code: 'account_changed' })
    expect(release).toHaveBeenCalledOnce()
    expect(task.attempts).toEqual([])
    expect(ann.host.did('startRun')).toEqual([])
  })

  it('begins nothing that differs from what was shown', async () => {
    const task = await given()
    const other = await given()
    const ann = desk()
    const refused = async (preview: TeamTaskRunPreview, of = task) =>
      failed(await starting(ann, of, preview))

    let preview = await looked(ann, task)
    expect(await refused(preview, other)).toMatchObject({ code: 'preview_outdated' })
    expect(await refused({ ...preview, revision: 2 })).toMatchObject({ code: 'preview_outdated' })
    expect(await refused({ ...preview, previewId: generateUuidV4() })).toMatchObject({
      code: 'preview_outdated',
    })
    ann.state.content = () => contentOf([skill()])
    expect(await refused(preview)).toMatchObject({ code: 'preview_outdated' })
    preview = await looked(ann, task)
    ann.host.providers = [
      testProvider({ endpoints: { chat: 'https://models.shanque.example/v2' } }),
    ]
    expect(await refused(preview)).toMatchObject({ code: 'preview_outdated' })
    ann.host.providers = [testProvider()]
    ann.host.platform = 'win32'
    expect(await refused(preview)).toMatchObject({
      code: 'run_blocked',
      problems: ['manual_only'],
    })
    ann.host.platform = 'linux'
    world.clock.wall += 11 * 60 * SECOND
    expect(await refused(preview)).toMatchObject({ code: 'preview_outdated' })

    preview = await looked(ann, task)
    const reviewerId = world.who('bo').accountId
    const assigneeId = world.who('ann').accountId
    const command = { ...refTo(task), requestId: generateUuidV4(), revision: 1 }
    done(await desk('lead').tasks.assign({ ...command, assigneeId, reviewerId }))
    expect(await refused(preview)).toMatchObject({
      code: 'task_changed',
      current: { status: 'assigned', revision: 2 },
    })
    expect([asks('attempts'), ann.host.did('startRun'), turns.size]).toEqual([0, [], 0])
  })

  it('happens once for a double click', async () => {
    const task = await given()
    const ann = desk()
    const { previewId, revision } = await looked(ann, task)
    const input = { ...refTo(task), requestId: generateUuidV4(), previewId, revision }
    const [one, two] = await Promise.all([ann.runner.start(input), ann.runner.start(input)])
    expect(done(one).attemptId).toBe(done(two).attemptId)
    expect(task.attempts).toHaveLength(1)
    const another = { ...input, previewId: generateUuidV4() }
    expect(failed(await ann.runner.start(another)).code).toBe('invalid_input')
  })

  it('waits while another task runs here, in this copy of the app or another', async () => {
    const [first, second] = [await given(), await given()]
    const ann = desk()
    const both = [await looked(ann, first), await looked(ann, second)] as const
    const answers = await Promise.all([
      starting(ann, first, both[0]),
      starting(ann, second, both[1]),
    ])
    expect(answers.filter((a) => a.ok)).toHaveLength(1)
    expect(failed(answers.find((a) => !a.ok)!).code).toBe('computer_busy')
    const waiting = first.status === 'assigned' ? first : second
    expect((await looked(ann, waiting)).problems).toEqual(['computer_busy'])
    const copy = desk()
    const elsewhere = await looked(copy, waiting)
    expect(failed(await starting(copy, waiting, elsewhere)).code).toBe('computer_busy')
    expect(asks('attempts')).toBe(1)
  })

  it('says why the server does not give the task to this computer', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    let meanwhile = async () => {
      world.lists.activations = 4
    }
    world.before = (request) => (request.endsWith('/attempts') ? meanwhile() : Promise.resolve())
    expect(failed(await starting(ann, task, preview)).code).toBe('preview_outdated')
    world.lists.activations = 0
    meanwhile = async () => {
      task.status = 'canceled'
      task.revision++
    }
    expect(failed(await starting(ann, task, preview))).toMatchObject({
      code: 'task_changed',
      current: { status: 'canceled', revision: 2 },
    })
    expect([ann.host.did('startRun'), turns.size, journal(ann)]).toEqual([[], 0, []])
  })

  it('asks again for what got no answer, and counts the lease from the first time', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    const fates = ['answer lost', 'lost', 'ok'] as const
    let tries = 0
    world.network = (request) => (request.endsWith('/attempts') ? fates[tries++]! : 'ok')
    const at = world.now
    const run = done(await world.clock.during(starting(ann, task, preview)))
    expect([tries, task.attempts.length]).toEqual([3, 1])
    expect(run.lease.stopsAt).toBe(at + 80 * SECOND)
  })

  it('gives back a task that it may have got without an answer', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    world.network = (request) => (request.endsWith('/attempts') ? 'answer lost' : 'ok')
    const answer = await world.clock.during(starting(ann, task, preview))
    expect(failed(answer).code).toBe('unconfirmed')
    await world.clock.until(() => turns.size === 0)
    expect(attempt(task)).toMatchObject({ status: 'stopped', stopReason: 'user_stop' })
    expect([task.status, ann.host.did('startRun'), journal(ann)]).toEqual(['assigned', [], []])
    expect(done(await ann.runner.runs())).toEqual([])
    world.network = () => 'ok'
    await begun(ann, task)
  })

  it('waits for a request that may still arrive before it lets go of the computer', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    world.network = (request) => (request.endsWith('/attempts') ? 'lost' : 'ok')
    const at = world.now
    const answer = await world.clock.during(starting(ann, task, preview))
    expect(failed(answer).code).toBe('unconfirmed')
    expect((await looked(ann, task)).problems).toEqual(['computer_busy'])
    await world.clock.until(() => turns.size === 0)
    expect(world.now - at).toBeGreaterThan(60 * SECOND)
    expect([task.attempts.length, journal(ann)]).toEqual([0, []])
  })
})

describe('a run that goes on', () => {
  it('keeps its lease for as long as it takes', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    await world.clock.pass(300 * SECOND)
    expect(asks('lease')).toBeGreaterThanOrEqual(13)
    expect(attempt(task).leaseExpiresAt - world.now).toBeGreaterThan(60 * SECOND)
    expect(ann.host.holds).toEqual([])
    expect(last(ann).phase).toBe('running')
  })

  it('waits from the first lease that is not renewed, and goes on with the next', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    world.network = () => 'lost'
    await world.clock.pass(23 * SECOND)
    expect(ann.host.holds).toEqual(['all'])
    expect(last(ann)).toMatchObject({ phase: 'holding', lease: { state: 'retrying' } })
    world.network = () => 'ok'
    await world.clock.pass(7 * SECOND)
    expect(ann.host.holds).toEqual(['all', 'none'])
    expect(last(ann)).toMatchObject({ phase: 'running', lease: { state: 'active' } })
  })

  it('asks again with the new sign-in when the last one was renewed on the way', async () => {
    const ann = desk()
    await begun(ann, await given())
    world.before = async (request) => {
      if (!request.endsWith('/lease')) return
      world.before = async () => {}
      world.renewSignIn('ann')
    }
    await world.clock.pass(23 * SECOND)
    expect([asks('lease'), ann.host.holds]).toEqual([2, []])
    expect(last(ann).phase).toBe('running')
  })

  it('waits after a sleep until the server says that it may go on', async () => {
    const ann = desk()
    await begun(ann, await given())
    ann.runner.resumed()
    expect(last(ann).phase).toBe('holding')
    await world.clock.pass(2 * SECOND)
    expect([asks('lease'), ann.host.holds]).toEqual([1, ['all', 'none']])
    expect(last(ann).phase).toBe('running')
  })

  it('ends before its lease does when the server stays away', async () => {
    const task = await given()
    const ann = desk()
    const { startedAt } = await begun(ann, task)
    world.network = () => 'lost'
    await world.clock.pass(79 * SECOND)
    expect(ann.host.did('revoke')).toEqual([])
    await world.clock.pass(2 * SECOND)
    expect(ann.host.did('revoke')).toHaveLength(1)
    expect(world.now).toBeLessThan(startedAt + 90 * SECOND)
    await world.clock.until(() => turns.size === 0)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'lease_expired' })
    await world.clock.pass(60 * SECOND)
    world.network = () => 'ok'
    await world.clock.pass(60 * SECOND)
    // The lease is over, so the server has to go by its own clock.
    expect(done(await ann.runner.runs())).toMatchObject([{ stopConfirmed: false }])
    expect(attempt(task).status).toBe('running')
  })

  it.each(['ignoredFiles', 'otherCommits', 'stashCount'] as const)(
    'includes %s alone in the stopped task summary',
    async (field) => {
      const task = await given()
      const ann = desk()
      const { attemptId } = await begun(ann, task)
      ann.host.counts[field] = 1
      done(await ann.runner.stop({ ...refTo(task), attemptId }))
      await world.clock.until(() => last(ann).stopConfirmed)
      expect(attempt(task)).toMatchObject({ hasUncommittedChanges: true })
    },
  )

  it('stops locally after sign-in expires and reports only when the owner returns', async () => {
    const task = await given()
    let account = world.account('ann')
    const ann = desk('ann', undefined, { listAccounts: () => [account] })
    const { attemptId } = await begun(ann, task)
    const input = { ...refTo(task), attemptId }
    const copy = { runId: attemptId }
    account.access = 'signed-out'
    ann.state.signedIn = false
    world.renewSignIn('ann')
    const stops = await Promise.all([ann.runner.stop(input), ann.runner.stop(input)])
    expect(stops).toEqual([
      { ok: true, data: undefined },
      { ok: true, data: undefined },
    ])
    expect(ann.host.did('revoke')).toHaveLength(1)
    expect(ann.host.run.processesGone).toBe(true)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopConfirmed: false })
    expect(failed(await ann.runner.removeWorktree(copy)).code).toBe('not_found')
    expect(ann.host.did('cleanupWorktree')).toEqual([])
    await world.clock.pass(5 * SECOND)
    account = world.account('bo')
    ann.state.signedIn = true
    await world.clock.pass(10 * SECOND)
    expect([asks('stop'), asks('stop-ack')]).toEqual([0, 0])
    expect(task.status).toBe('running')
    account = world.account('ann')
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([asks('stop'), asks('stop-ack')]).toEqual([1, 1])
    expect(attempt(task)).toMatchObject({ status: 'stopped', stopReason: 'user_stop' })
  })

  it('keeps only the local stop available to the same member after expiry', async () => {
    const task = await given()
    let account = world.account('ann')
    const ann = desk('ann', undefined, { listAccounts: () => [account] })
    const { attemptId } = await begun(ann, task)
    const input = { ...refTo(task), attemptId }
    account.access = 'signed-out'
    const runs = done(await ann.runner.runs())
    expect(runs).toMatchObject([{ attemptId, endedAt: null, run: null }])
    const copy = { runId: attemptId }
    const approve = { ...copy, confirmationId: 'one', decision: 'allow_once' as const }
    expect(failed(await ann.runner.answerConfirmation(approve)).code).toBe('not_found')
    expect(failed(await ann.runner.inspectWorktree(copy)).code).toBe('not_found')
    expect(failed(await ann.runner.openWorktree(copy)).code).toBe('not_found')
    for (const key of ['teamId', 'projectId', 'taskId']) {
      expect(failed(await ann.runner.stop({ ...input, [key]: generateUuidV4() })).code).toBe(
        'not_found',
      )
    }
    ann.state.folders = []
    expect(failed(await ann.runner.stop(input)).code).toBe('not_found')
    ann.state.folders = [ann.dir]
    account = world.account('bo')
    expect(failed(await ann.runner.stop(input)).code).toBe('not_found')
    expect(ann.host.did('revoke')).toEqual([])
    account = world.account('ann')
  })

  it('keeps a local stop pending when the server notices expiry first', async () => {
    const task = await given()
    let login = world.scope('ann', '').ctx
    const ann = desk('ann', undefined, { resolveTransport: async () => login })
    const { attemptId } = await begun(ann, task)
    // The server has moved on while the desktop still returns the expired sign-in.
    world.renewSignIn('ann')
    done(await ann.runner.stop({ ...refTo(task), attemptId }))
    await world.clock.until(() => asks('stop') === 1)
    await world.clock.pass(10 * SECOND)
    expect([asks('stop'), asks('stop-ack')]).toEqual([1, 0])
    expect(last(ann).stopConfirmed).toBe(false)
    login = world.scope('ann', ann.dir).ctx
    await world.clock.pass(20 * SECOND)
    expect([asks('stop'), asks('stop-ack')]).toEqual([2, 1])
    expect(last(ann).stopConfirmed).toBe(true)
  })

  it('waits for sign-in again if it expires between stop and acknowledgement', async () => {
    const task = await given()
    const account = world.account('ann')
    const ann = desk('ann', undefined, { listAccounts: () => [account] })
    const { attemptId } = await begun(ann, task)
    world.after = async (request) => {
      if (!request.endsWith('/stop')) return
      account.access = 'signed-out'
      ann.state.signedIn = false
      world.renewSignIn('ann')
    }
    done(await ann.runner.stop({ ...refTo(task), attemptId }))
    await world.clock.until(() => account.access === 'signed-out')
    await world.clock.pass(5 * SECOND)
    expect([asks('stop'), asks('stop-ack')]).toEqual([1, 0])
    account.access = 'open'
    ann.state.signedIn = true
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([asks('stop'), asks('stop-ack')]).toEqual([1, 1])
  })

  it('tells the server of a stop as soon as it is there again', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    world.network = () => 'lost'
    done(await ann.runner.stop({ ...refTo(task), attemptId }))
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'user_stop' })
    await world.clock.pass(20 * SECOND)
    expect(last(ann).stopConfirmed).toBe(false)
    world.network = () => 'ok'
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([task.status, attempt(task).status]).toEqual(['assigned', 'stopped'])
  })

  it.each([
    ['lead_cancel', 'canceled'],
    ['reassigned', 'assigned'],
  ] as const)('ends when the server says so: %s', async (reason, next) => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    const lead = desk('lead')
    const { revision } = done(await lead.tasks.get(refTo(task))).task
    const command = { ...refTo(task), requestId: generateUuidV4(), revision }
    const bo = world.who('bo').accountId
    done(
      reason === 'reassigned'
        ? await lead.tasks.assign({ ...command, assigneeId: bo })
        : await lead.tasks.cancel(command),
    )
    expect(task.status).toBe('stopping')
    ann.host.dirtyFiles = ['README.md']
    await world.clock.pass(23 * SECOND)
    await world.clock.until(() => last(ann).stopConfirmed)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: reason })
    expect(ann.host.run).toMatchObject({ status: 'revoked', processesGone: true })
    expect(attempt(task)).toMatchObject({ status: 'stopped', hasUncommittedChanges: true })
    expect([task.status, turns.size]).toEqual([next, 0])
  })

  it.each([
    ['member_revoked', () => world.leaveProject('ann')],
    ['device_revoked', () => world.revokeDevice('ann')],
  ] as const)('ends when its member may not run it any more: %s', async (reason, take) => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    await take()
    await world.clock.pass(23 * SECOND)
    await world.clock.until(() => turns.size === 0)
    expect(ann.host.did('revoke')).toHaveLength(1)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: reason })
  })

  it('ends when the member has signed out', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    ann.state.signedIn = false
    // The last sign-in is tried, and the server knows that it was given up.
    const { ctx } = world.scope('ann', ann.dir)
    expect(ctx!.bearer).toBe('token-ann')
    world.signOut('ann')
    await world.clock.pass(23 * SECOND)
    await world.clock.until(() => turns.size === 0)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'reauth_expired' })
  })

  it('never calls a run stopped of which something is left', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    ann.host.dies = false
    const answer = await ann.runner.stop({ ...refTo(task), attemptId })
    expect(failed(answer).code).toBe('service')
    await world.clock.pass(120 * SECOND)
    expect([asks('stop'), asks('stop-ack')]).toEqual([0, 0])
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopConfirmed: false })
    expect((await looked(ann, await given())).problems).toContain('computer_busy')
  })

  it('does not know what became of a run whose host is gone', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    ann.host.crash()
    const answer = await ann.runner.stop({ ...refTo(task), attemptId })
    expect(failed(answer).code).toBe('service')
    await world.clock.pass(120 * SECOND)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopConfirmed: false })
    expect(last(ann).stopReason).toBe('adapter_error')
    expect([asks('stop'), asks('stop-ack'), turns.size]).toEqual([0, 0, 1])
  })

  it('keeps a failed stop visible if the host disappeared before its first snapshot', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    const open = Promise.withResolvers<void>()
    ann.host.before = (method) =>
      method === 'teamIsolation.startRun' ? open.promise : Promise.resolve()
    const { attemptId } = done(await starting(ann, task, preview))
    await world.clock.until(() => ann.host.did('startRun').length === 1)
    ann.host.crash()
    try {
      const { instanceId, teamId, projectId } = world
      const scope = { instanceId, teamId, projectId, myAccountId: world.account('ann').accountId }
      expect(failed(await ann.runner.stop({ ...refTo(task), attemptId })).code).toBe('service')
      expect(done(await ann.runner.runs(scope))).toMatchObject([
        { run: null, processesMayRemain: true },
      ])
      expect(failed(await ann.runner.removeWorktree({ runId: attemptId })).code).toBe('not_allowed')
      expect(ann.host.did('cleanupWorktree')).toEqual([])
    } finally {
      open.resolve()
    }
  })

  it('may be stopped before it has begun, and then never begins', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    const open = Promise.withResolvers<void>()
    ann.host.before = (method) =>
      method === 'teamIsolation.startRun' ? open.promise : Promise.resolve()
    const { attemptId } = done(await starting(ann, task, preview))
    await world.clock.until(() => ann.host.did('startRun').length === 1)
    // The host does not know it yet, and would take it for one of which only files are left.
    const early = await ann.runner.removeWorktree({ runId: attemptId })
    expect(failed(early).code).toBe('not_allowed')
    done(await ann.runner.stop({ ...refTo(task), attemptId }))
    open.resolve()
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([ann.host.runs.size, task.status, turns.size]).toEqual([0, 'assigned', 0])
  })

  it('ends with the app', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    await ann.runner.quit()
    expect(ann.host.run.processesGone).toBe(true)
    expect([task.status, attempt(task).status]).toEqual(['assigned', 'stopped'])
    expect(failed(await starting(ann, task, await looked(ann, task))).code).toBe('computer_busy')
    expect(asks('attempts')).toBe(1)
  })

  it('does not keep the app from ending while the server stays away', async () => {
    const ann = desk()
    await begun(ann, await given())
    world.network = () => 'lost'
    const at = world.now
    await world.clock.during(ann.runner.quit())
    expect(ann.host.run.processesGone).toBe(true)
    expect(world.now - at).toBeLessThanOrEqual(3 * SECOND)
  })
})

describe('what a run asks of its member', () => {
  it('remembers the description of a settled step for a reopened window', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    ann.host.want('tool-1')
    await world.clock.until(() => task.status === 'awaiting_approval')
    done(
      await ann.runner.answerConfirmation({
        runId: attemptId,
        confirmationId: 'tool-1',
        decision: 'allow_once',
      }),
    )
    await world.clock.until(() => task.status === 'running')
    const input = { ...refTo(task), attemptId, myAccountId: world.account('ann').accountId }
    expect(done(await ann.runner.localResult(input))).toMatchObject({
      steps: [
        {
          requestId: 'tool-1',
          description: 'pnpm test',
          at: 12,
          action: 'tool_confirmation_allowed',
        },
      ],
    })
    expect(JSON.stringify(last(ann))).not.toContain('pnpm test')
  })

  it('is shown to the others as waiting, and answered here', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId: runId } = await begun(ann, task)
    ann.host.want('tool-1')
    await world.clock.until(() => task.status === 'awaiting_approval')
    expect(last(ann)).toMatchObject({
      phase: 'awaiting_confirmation',
      run: { pendingConfirmations: [{ requestId: 'tool-1' }] },
    })
    const answer = { runId, confirmationId: 'tool-1', decision: 'allow_once' as const }
    done(await ann.runner.answerConfirmation(answer))
    await world.clock.until(() => task.status === 'running')
    expect(last(ann).phase).toBe('running')
    expect(failed(await ann.runner.answerConfirmation(answer)).code).toBe('not_found')
  })

  it('cannot be allowed while nobody knows whether the run may go on', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId: runId } = await begun(ann, task)
    ann.host.want('tool-1')
    await world.clock.until(() => task.status === 'awaiting_approval')
    world.network = () => 'lost'
    await world.clock.pass(23 * SECOND)
    const answer = { runId, confirmationId: 'tool-1' }
    const allowed = await ann.runner.answerConfirmation({ ...answer, decision: 'allow_once' })
    expect(failed(allowed).code).toBe('offline')
    done(await ann.runner.answerConfirmation({ ...answer, decision: 'reject_once' }))
    world.network = () => 'ok'
    await world.clock.pass(30 * SECOND)
    expect(task.status).toBe('running')
  })

  it('cannot be allowed until the member has signed in again, and ends with the time for it', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId: runId } = await begun(ann, task)
    ann.host.want('tool-1')
    await world.clock.until(() => task.status === 'awaiting_approval')
    world.graceEndsAt = world.now + 200 * SECOND
    await world.clock.pass(23 * SECOND)
    expect(last(ann).lease).toMatchObject({
      state: 'wrapping_up',
      graceEndsAt: world.graceEndsAt,
    })
    const answer = { runId, confirmationId: 'tool-1', decision: 'allow_once' as const }
    expect(failed(await ann.runner.answerConfirmation(answer)).code).toBe('reauth_required')
    expect(ann.host.holds).toEqual(['confirmations'])
    await world.clock.pass(150 * SECOND)
    expect(ann.host.did('revoke')).toEqual([])
    await world.clock.pass(20 * SECOND)
    expect(ann.host.did('revoke')).toHaveLength(1)
  })
})

describe('something that was withdrawn', () => {
  const withdraw = (mode: 'block-new' | 'security-stop') => {
    const info = { reason: 'security', mode, fromScope: 'team' } as never
    return () => contentOf([skill()], new Map([['team:skill-1:2', info]]))
  }

  it('ends a run that loads it, as soon as the lists are read', async () => {
    const task = await given()
    const ann = desk()
    ann.state.content = () => contentOf([skill()])
    await begun(ann, task)
    ann.state.content = () => null
    world.lists.teamWithdrawals = 1
    await world.clock.pass(23 * SECOND)
    expect([ann.host.holds, last(ann).phase]).toEqual([['all'], 'holding'])
    await world.clock.pass(40 * SECOND)
    expect(ann.host.holds).toEqual(['all'])
    expect(last(ann).phase).toBe('holding')
    ann.state.content = withdraw('security-stop')
    await world.clock.pass(6 * SECOND)
    await world.clock.until(() => last(ann).stopConfirmed)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'security_withdrawal' })
    expect(ann.host.holds).toEqual(['all'])
  })

  it('lets a run go on that may still use it, or does not', async () => {
    const task = await given()
    const ann = desk()
    ann.state.content = () => contentOf([skill()])
    await begun(ann, task)
    ann.state.content = withdraw('block-new')
    world.lists.teamWithdrawals = 1
    await world.clock.pass(30 * SECOND)
    expect(ann.host.holds).toEqual(['all', 'none'])
    expect(last(ann).phase).toBe('running')
    await world.clock.pass(30 * SECOND)
    expect(ann.host.holds).toEqual(['all', 'none'])
  })
})

describe('after a run', () => {
  it('offers to save only while the host still holds the original answer', async () => {
    const ann = desk()
    const task = await given()
    const { attemptId } = await begun(ann, task)
    Object.assign(ann.host.run, { resultSaveFailed: true })
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const input = { ...refTo(task), attemptId, myAccountId: world.account('ann').accountId }
    const read = async (owner: Desk) => done(await owner.runner.localResult(input))
    const held = await read(ann)
    ann.host.crash()
    expect(last(ann).run?.resultSaveFailed).toBeUndefined()
    expect(await read(ann)).toMatchObject({ saveFailed: true, canRetrySave: false })
    expect(held).toMatchObject({ saveFailed: true, canRetrySave: true })
    const restarted = desk('ann', ann.dir)
    expect(await read(restarted)).toMatchObject({ saveFailed: true, canRetrySave: false })
    expect(restarted.host.did('getRun')).toEqual([{ runId: attemptId }])
    restarted.host.before = async () => {
      throw new Error('Host unavailable')
    }
    const unknown = await read(restarted)
    expect(unknown?.saveFailed).toBe(true)
    expect(unknown?.canRetrySave).toBeUndefined()
  })

  it('distinguishes an unsaved result from an older run and only retries for its member', async () => {
    const ann = desk()
    const task = await given()
    const { attemptId } = await begun(ann, task)
    Object.assign(ann.host.run, { resultSaveFailed: true })
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const input = { ...refTo(task), attemptId, myAccountId: world.account('ann').accountId }
    const folder = join(ann.dir, 'team-isolation', 'runs', attemptId)
    mkdirSync(folder, { recursive: true })
    expect(done(await ann.runner.localResult(input))).toMatchObject({ saveFailed: true })
    expect(done(await desk('ann', ann.dir).runner.localResult(input))).toMatchObject({
      saveFailed: true,
    })
    const retry = { ...input, retrySave: true }
    const other = { ...retry, myAccountId: world.account('bo').accountId }
    expect(failed(await ann.runner.localResult(other)).code).toBe('account_changed')
    expect(ann.host.did('getRun')).toEqual([])
    const saved = { reply: 'Private answer', changedFiles: [] }
    ann.host.before = async (method) => {
      if (method !== 'teamIsolation.getRun') return
      const data = { version: 1, ...refTo(task), runId: attemptId, ...saved }
      writeFileSync(join(folder, 'result.json'), JSON.stringify(data))
    }
    expect(done(await ann.runner.localResult(retry))).toEqual(saved)
    expect(ann.host.did('getRun')).toEqual([{ runId: attemptId, retryResultSave: true }])
    expect(JSON.stringify(ann.shown)).not.toContain(saved.reply)
  })

  it('reads a saved reply only for the member and attempt that ran here', async () => {
    const ann = desk()
    const task = await given()
    const { attemptId } = await begun(ann, task)
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const input = { ...refTo(task), attemptId, myAccountId: world.account('ann').accountId }
    const folder = join(ann.dir, 'team-isolation', 'runs', attemptId)
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'result.json')
    const result = { reply: 'One local answer', changedFiles: ['notes.txt'] }
    const saved = { version: 1, ...refTo(task), runId: attemptId, ...result }
    const again = desk('ann', ann.dir)
    world.requests.length = 0
    expect(done(await again.runner.localResult(input))).toBeNull()
    writeFileSync(file, JSON.stringify(saved))
    expect(done(await again.runner.localResult(input))).toEqual(result)
    const steps = [
      { requestId: 't', description: 'check', at: 12, action: 'tool_confirmation_allowed' },
    ]
    const tests = [{ command: 'pnpm test', passed: false }]
    writeFileSync(
      file,
      JSON.stringify({ ...saved, steps, tests: [{ ...tests[0], output: 'private' }] }),
    )
    expect(done(await again.runner.localResult(input))).toEqual({ ...result, steps, tests })
    writeFileSync(
      file,
      JSON.stringify({ ...saved, steps, tests: [{ command: 'x', passed: 'false' }] }),
    )
    expect(await again.runner.localResult(input)).toEqual({ ok: false, code: 'service' })
    expect(await again.runner.localResult({ ...input, taskId: generateUuidV4() })).toMatchObject({
      code: 'not_found',
    })
    expect(
      await again.runner.localResult({ ...input, myAccountId: world.account('bo').accountId }),
    ).toMatchObject({ code: 'account_changed' })
    again.state.folders = [desk('bo').dir]
    expect(await again.runner.localResult(input)).toMatchObject({ code: 'not_found' })
    again.state.folders = [ann.dir]
    writeFileSync(file, JSON.stringify({ ...saved, runId: generateUuidV4() }))
    expect(await again.runner.localResult(input)).toEqual({ ok: false, code: 'service' })
    writeFileSync(file, '{"reply":"private')
    expect(await again.runner.localResult(input)).toEqual({ ok: false, code: 'service' })
    expect(readFileSync(file, 'utf8')).toBe('{"reply":"private')
    expect(world.requests).toEqual([])
    expect(JSON.stringify(ann.shown)).not.toContain(result.reply)
  })

  it('does not recreate the run record if locking finishes after deletion', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const lock = Promise.withResolvers<void>()
    ann.host.before = async (method) => {
      if (method === 'teamIsolation.lockWorktree') await lock.promise
    }
    const leaving = ann.runner.left(ann.dir)
    await world.clock.until(() => ann.host.did('lockWorktree').length === 1)
    done(await ann.runner.removeWorktree({ runId: attemptId }))
    lock.resolve()
    await world.clock.during(leaving)
    expect(journal(ann)).toEqual([])
  })

  it('distinguishes a removed worktree from its remaining run record', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const record = join(ann.dir, 'task-runs', attemptId + '.json')
    rmSync(record)
    mkdirSync(record)
    const result = await ann.runner.removeWorktree({ runId: attemptId })
    expect(ann.host.did('cleanupWorktree')).toHaveLength(1)
    expect(result).toEqual({ ok: true, data: { recordPending: true } })
  })

  it('can retry moving an unchanged copy to the trash after a failed move', async () => {
    const ann = desk()
    const { attemptId: runId } = await begun(ann, await given())
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const input = { runId, expectedDigest: 'a'.repeat(64) }
    ann.host.trashFailed = true
    expect(failed(await ann.runner.removeWorktree(input)).code).toBe('trash_failed')
    expect(done(await ann.runner.runs())).toHaveLength(1)
    ann.host.trashFailed = false
    done(await ann.runner.removeWorktree(input))
    expect(done(await ann.runner.runs())).toEqual([])
  })

  it('has its result sent by the member, and its worktree removed', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    const early = await ann.runner.removeWorktree({ runId: attemptId })
    expect(failed(early).code).toBe('not_allowed')
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([last(ann).phase, task.status, turns.size]).toEqual(['finished', 'pending_publish', 0])
    const { revision } = done(await ann.tasks.get(refTo(task))).task
    const command = { ...refTo(task), requestId: generateUuidV4(), revision }
    done(await ann.tasks.deliver({ ...command, attemptId, draft: { summary: 'Both work' } }))
    expect(task.status).toBe('pending_review')

    ann.host.dirtyFiles = ['README.md']
    const inspected = done(await ann.runner.inspectWorktree({ runId: attemptId }))
    expect(inspected).toMatchObject({ baseCommit, dirtyFiles: ['README.md'] })
    done(await ann.runner.openWorktree({ runId: attemptId }))
    expect(ann.host.did('openWorktree')).toEqual([{ runId: attemptId }])
    const expectedDigest = 'a'.repeat(64)
    done(await ann.runner.removeWorktree({ runId: attemptId, expectedDigest }))
    expect(ann.host.did('cleanupWorktree')).toEqual([
      { runId: attemptId, confirmed: true, expectedDigest },
    ])
    expect(failed(await ann.runner.openWorktree({ runId: attemptId })).code).toBe('not_found')
    expect([done(await ann.runner.runs()), journal(ann)]).toEqual([[], []])
    await begun(ann, await given())
  })

  it('says that it failed', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    ann.host.end('failed')
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([last(ann).phase, task.status]).toEqual(['failed', 'failed'])
  })

  it('is told to the server although it cannot be written down', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    rmSync(join(ann.dir, 'task-runs'), { recursive: true })
    writeFileSync(join(ann.dir, 'task-runs'), 'in the way')
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([task.status, turns.size]).toEqual(['pending_publish', 0])
  })

  it('sends the same report until it is answered', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    let tries = 0
    world.network = (request) => {
      if (!request.endsWith('/status')) return 'ok'
      return ++tries < 3 ? 'answer lost' : 'ok'
    }
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    expect([tries, attempt(task).reportSeq, task.status]).toEqual([3, 1, 'pending_publish'])
  })

  it('is stopped for the server when somebody stopped it just before it was done', async () => {
    const task = await given()
    const ann = desk()
    await begun(ann, task)
    world.askToStop(task, 'lead_cancel', 'canceled')
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'lead_cancel' })
    expect(task.status).toBe('canceled')
  })
})

describe('local copies after a server rollback', () => {
  async function rolledBack() {
    const ann = desk()
    const task = await given()
    const ref = refTo(task)
    const { attemptId, attemptNo } = await begun(ann, task)
    ann.host.end('completed')
    await world.clock.until(() => last(ann).stopConfirmed)
    const { revision } = done(await ann.tasks.get(ref)).task
    const command = { ...ref, requestId: generateUuidV4(), revision }
    done(await ann.tasks.deliver({ ...command, attemptId, draft: { summary: 'Both work' } }))
    const lead = desk('lead')
    const review = done(await lead.tasks.get(ref))
    const { deliveryId } = review.deliveries[0]!
    done(
      await lead.tasks.review({
        ...ref,
        requestId: generateUuidV4(),
        revision: review.task.revision,
        deliveryId,
        verdict: 'returned',
        comment: 'Check once more.',
      }),
    )
    // Starting and ending the run advanced the revision without adding signed steps.
    const seen = done(await ann.tasks.get(ref))
    expect(seen.steps).toHaveLength(3)
    expect(seen.task.revision).toBeGreaterThan(seen.steps.length)
    task.steps.length = 1
    const locked = done(await ann.tasks.get(ref))
    expect(locked.task.lock).toMatchObject({ reason: 'rollback', seq: 2 })
    await world.clock.until(() => world.alarms.length === 1)
    await ann.runner.quit()
    ann.tasks.stop()
    const { dir } = ann
    const { teamId, projectId, taskId } = ref
    const input = { teamId, projectId, myAccountId: world.account('ann').accountId }
    const recordPath = join(dir, 'tasks', projectId, taskId + '.json')
    const path = join(dir, 'team-isolation', 'runs', attemptId, 'workspace')
    mkdirSync(path, { recursive: true })
    world.requests.length = 0
    const copy = { attemptId, attemptNo, path }
    return { dir, ref, input, recordPath, copy, lock: locked.task.lock! }
  }

  it('keeps the local journal if a copy disappears while the recovery card is reading it', async () => {
    const { dir, ref, input, copy } = await rolledBack()
    const after = desk('ann', dir)
    const runId = copy.attemptId
    after.host.missingWorktrees.add(runId)
    const recovery = { ...input, taskId: ref.taskId }
    const wrong = { ...recovery, myAccountId: world.account('bo').accountId }
    expect(failed(await after.runner.inspectWorktree({ runId, recovery: wrong })).code).toBe(
      'account_changed',
    )
    expect(after.host.did('inspectWorktree')).toEqual([])
    expect(done(await after.runner.inspectWorktree({ runId, recovery })).exists).toBe(false)
    expect(journal(after)).toEqual([runId + '.json'])
    expect(world.requests).toEqual([])
  })

  it('shows copies only to their owner after restart and keeps the task locked', async () => {
    const { dir, ref, input, recordPath, copy, lock } = await rolledBack()
    let member = 'ann'
    const after = desk('ann', dir, { listAccounts: () => [world.account(member)] })
    const { runner } = after
    const other = { ...input, myAccountId: world.account('bo').accountId }
    expect(failed(await runner.recoveryCopies(other)).code).toBe('account_changed')
    expect(done(await desk('bo').runner.recoveryCopies(other))).toEqual({ rows: [], unreadable: 0 })
    const reading = runner.recoveryCopies(input)
    member = 'bo'
    expect(failed(await reading).code).toBe('account_changed')
    member = 'ann'
    const record = readFileSync(recordPath, 'utf8')
    const row = {
      taskId: ref.taskId,
      recordPath,
      localSteps: 3,
      serverSteps: 1,
      missingSteps: 2,
      detectedAt: lock.detectedAt,
    }
    world.clock.sleep(SECOND)
    expect(done(await runner.recoveryCopies(input))).toEqual({
      rows: [{ ...row, copies: [copy] }],
      unreadable: 0,
    })
    rmSync(copy.path, { recursive: true })
    expect(
      done(await runner.recoveryCopies({ ...input, includeMissing: true })).rows[0]?.missingCopies,
    ).toEqual([{ attemptId: copy.attemptId, attemptNo: copy.attemptNo }])
    expect(done(await runner.recoveryCopies(input))).toEqual({
      rows: [{ ...row, copies: [] }],
      unreadable: 0,
    })
    expect(readFileSync(recordPath, 'utf8')).toBe(record)
    expect(journal(after)).toEqual([copy.attemptId + '.json'])
    expect(failed(await runner.preview(ref))).toMatchObject({ code: 'task_locked', lock })
    expect([world.requests, after.host.asked]).toEqual([[], []])
  })

  it('does not settle unfinished runs, remove records or quarantine damaged files', async () => {
    const { dir, input, recordPath, copy } = await rolledBack()
    const after = desk('ann', dir)
    const read = () => after.runner.recoveryCopies(input)
    const file = join(dir, 'task-runs', copy.attemptId + '.json')
    const run = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const unfinished = JSON.stringify({
      ...run,
      phase: 'running',
      endedAt: null,
      stopConfirmed: false,
    })
    writeFileSync(file, unfinished)
    const attemptId = generateUuidV4()
    const pendingFile = join(dir, 'task-runs', attemptId + '.json')
    const pending = JSON.stringify({
      ...run,
      attemptId,
      phase: 'starting',
      launched: false,
      endedAt: null,
      stopConfirmed: false,
    })
    writeFileSync(pendingFile, pending)
    expect(done(await read())).toMatchObject({ rows: [{ copies: [copy] }], unreadable: 0 })
    expect(readFileSync(file, 'utf8')).toBe(unfinished)
    expect(readFileSync(pendingFile, 'utf8')).toBe(pending)
    // Damage to one record must not hide the other verifiable tasks or rewrite their locks.
    const badTask = join(dir, 'tasks', input.projectId, generateUuidV4() + '.json')
    const badRun = join(dir, 'task-runs', generateUuidV4() + '.json')
    const intact = readFileSync(recordPath, 'utf8')
    for (const damaged of [badTask, badRun]) writeFileSync(damaged, '{"version":')
    expect(done(await read())).toMatchObject({ rows: [{ copies: [copy] }], unreadable: 2 })
    expect(readFileSync(recordPath, 'utf8')).toBe(intact)
    for (const damaged of [badTask, badRun]) {
      expect(readFileSync(damaged, 'utf8')).toBe('{"version":')
      rmSync(damaged)
    }
    for (const damaged of [file, recordPath]) {
      const saved = readFileSync(damaged, 'utf8')
      writeFileSync(damaged, '{"version":')
      expect(done(await read())).toMatchObject({
        rows: damaged === file ? [{ copies: [] }] : [],
        unreadable: 1,
      })
      expect(readFileSync(damaged, 'utf8')).toBe('{"version":')
      writeFileSync(damaged, saved)
    }
    expect([world.requests, after.host.asked, after.shown]).toEqual([[], [], []])
  })

  it('reports a directory that cannot be listed instead of returning an empty recovery', async () => {
    const { dir, input } = await rolledBack()
    const after = desk('ann', dir)
    const runs = join(dir, 'task-runs')
    rmSync(runs, { recursive: true })
    writeFileSync(runs, 'unreadable directory')
    expect(failed(await after.runner.recoveryCopies(input)).code).toBe('service')
    expect(readFileSync(runs, 'utf8')).toBe('unreadable directory')
  })
})

describe('after the app was gone', () => {
  it('forgets a trashed copy only when its absence is confirmed after restart', async () => {
    const before = desk()
    const { attemptId: runId } = await begun(before, await given())
    await before.runner.quit()
    const after = desk('ann', before.dir)
    expect(failed(await after.runner.inspectWorktree({ runId })).code).toBe('not_found')
    expect(journal(after)).toEqual([runId + '.json'])
    after.host.missingWorktrees.add(runId)
    expect(done(await after.runner.inspectWorktree({ runId })).exists).toBe(false)
    expect(journal(after)).toEqual([])
    expect(done(await after.runner.runs())).toEqual([])
    expect(done(await desk('ann', after.dir).runner.runs())).toEqual([])
    expect(after.host.did('cleanupWorktree')).toEqual([])
  })

  it('does not turn a missing copy into an unknown one when record removal fails', async () => {
    const before = desk()
    const { attemptId: runId } = await begun(before, await given())
    await before.runner.quit()
    const after = desk('ann', before.dir)
    expect(done(await after.runner.runs())).toMatchObject([{ runId }])
    const record = join(after.dir, 'task-runs', runId + '.json')
    rmSync(record)
    mkdirSync(record)
    after.host.missingWorktrees.add(runId)
    expect(done(await after.runner.inspectWorktree({ runId })).exists).toBe(false)
    expect(done(await after.runner.runs())).toEqual([])
    expect(after.host.did('cleanupWorktree')).toEqual([])
  })

  it('retains a missing copy during preparation and until every process has stopped', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    const open = Promise.withResolvers<void>()
    ann.host.before = (method) =>
      method === 'teamIsolation.startRun' ? open.promise : Promise.resolve()
    const { attemptId } = done(await starting(ann, task, preview))
    const input = { runId: attemptId }
    try {
      await world.clock.until(() => ann.host.did('startRun').length === 1)
      ann.host.missingWorktrees.add(attemptId)
      expect(done(await ann.runner.inspectWorktree(input)).exists).toBe(false)
      expect(journal(ann)).toEqual([attemptId + '.json'])
      expect(done(await ann.runner.runs())).toMatchObject([{ attemptId, endedAt: null }])
      done(await ann.runner.stop({ ...refTo(task), attemptId }))
      // Without a first snapshot there is no run ID on the page to inspect later.
      expect(journal(ann)).toEqual([])
      expect(done(await ann.runner.runs())).toEqual([])
    } finally {
      open.resolve()
    }
  })

  it('keeps the record of a failed stop even when there is no copy', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    ann.host.dies = false
    expect(failed(await ann.runner.stop({ ...refTo(task), attemptId })).code).toBe('service')
    ann.host.missingWorktrees.add(attemptId)
    expect(done(await ann.runner.inspectWorktree({ runId: attemptId })).exists).toBe(false)
    expect(done(await ann.runner.runs())).toMatchObject([{ attemptId, processesMayRemain: true }])
    expect(journal(ann)).toEqual([attemptId + '.json'])
  })

  it('shows a run that nobody saw end, and does not say that it stopped', async () => {
    const task = await given()
    const before = desk()
    const { attemptId } = await begun(before, task)
    turns.clear()
    const after = desk('ann', before.dir)
    world.requests.length = 0
    expect(done(await after.runner.runs())).toMatchObject([
      {
        ...{ attemptId, runId: attemptId, phase: 'stopped', stopReason: 'adapter_error' },
        ...{ stopConfirmed: false, run: null, lease: { state: 'ended' } },
      },
    ])
    expect(world.requests).toEqual([])
    expect(done(await desk('ann', before.dir).runner.runs())).toMatchObject([
      { attemptId, endedAt: world.now },
    ])
  })

  it('shows what the others left when the runs of one team cannot be read', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    const unread = unreadable(ann)
    expect(done(await ann.runner.runs())).toMatchObject([{ attemptId }])
    done(await ann.runner.openWorktree({ runId: attemptId }))
    // It is not known that there is none.
    expect(failed(await ann.runner.openWorktree({ runId: unread })).code).toBe('service')
  })

  it('keeps copies and notifications with their member across account changes', async () => {
    let member = 'ann'
    const ann = desk('ann', undefined, { listAccounts: () => [world.account(member)] })
    const { runner, host, state, shown } = ann
    const { attemptId: runId } = await begun(ann, await given())
    const other = desk('bo').dir
    const count = shown.length
    const reading = runner.runs()
    member = 'bo'
    // Even before the team list catches up, a notification belongs to the original member.
    host.want('other')
    expect(shown).toHaveLength(count)
    expect(done(await reading)).toEqual([])
    state.folders = [other]
    expect(done(await runner.runs())).toEqual([])
    expect(failed(await runner.inspectWorktree({ runId })).code).toBe('not_found')
    expect(failed(await runner.openWorktree({ runId })).code).toBe('not_found')
    expect(host.did('inspectWorktree')).toEqual([])
    expect(host.did('openWorktree')).toEqual([])

    member = 'ann'
    state.folders = [ann.dir]
    expect(done(await runner.runs())).toMatchObject([
      { attemptId: runId, run: { pendingConfirmations: [{ requestId: 'other' }] } },
    ])
    done(await runner.openWorktree({ runId }))
    expect(host.did('openWorktree')).toEqual([{ runId }])
  })

  it('rechecks the member after loading a copy and after inspecting it', async () => {
    const ann = desk()
    const { runner, host, state } = ann
    const { attemptId: runId } = await begun(ann, await given())
    const other = desk('bo').dir
    const opening = runner.openWorktree({ runId })
    state.folders = [other]
    expect(failed(await opening).code).toBe('not_found')
    expect(host.did('openWorktree')).toEqual([])

    state.folders = [ann.dir]
    host.before = async (method) => {
      if (method === 'teamIsolation.inspectWorktree') state.folders = [other]
    }
    expect(failed(await runner.inspectWorktree({ runId })).code).toBe('not_found')
    state.folders = [ann.dir]
    expect(done(await runner.runs())).toMatchObject([{ attemptId: runId }])
  })

  it('lists only runs of the departing project and account, and reports an unreadable folder', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    const { teamId, projectId, instanceId } = world
    const scope = { teamId, projectId, instanceId, myAccountId: world.account('ann').accountId }
    expect(done(await ann.runner.runs(scope))).toMatchObject([{ attemptId }])
    expect(done(await ann.runner.runs({ ...scope, projectId: null }))).toMatchObject([
      { attemptId },
    ])
    expect(done(await ann.runner.runs({ ...scope, projectId: generateUuidV4() }))).toEqual([])
    expect(done(await ann.runner.runs({ ...scope, teamId: generateUuidV4() }))).toEqual([])
    ann.state.folders = [desk('ann').dir]
    expect(done(await ann.runner.runs(scope))).toEqual([])
    unreadable(ann)
    expect(failed(await ann.runner.runs(scope)).code).toBe('service')
  })

  it('gives back what it had asked for and never began', async () => {
    const task = await given()
    const before = desk()
    const preview = await looked(before, task)
    world.network = (request) => (/\/(attempts|stop)$/.test(request) ? 'answer lost' : 'ok')
    // The app goes while it still waits for an answer.
    void starting(before, task, preview)
    await world.clock.until(() => task.status === 'running')
    void before.runner.quit()
    await world.clock.pass(5 * SECOND)
    expect(journal(before)).toHaveLength(1)
    world.network = () => 'ok'
    const after = desk('ann', before.dir)
    expect(done(await after.runner.runs())).toEqual([])
    await world.clock.until(() => !journal(after).length)
    expect([task.status, attempt(task).status]).toEqual(['assigned', 'stopped'])
    expect(before.host.did('startRun')).toEqual([])
  })
})

describe('somebody who was taken out', () => {
  it('has their run ended at once, and what it left locked for good', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    const { projectId, clock } = world
    // Until then its worktree cannot be locked.
    ann.host.before = async (method) => {
      if (method === 'teamIsolation.revoke') await clock.wait(SECOND)
    }
    await clock.during(ann.runner.left(ann.dir, generateUuidV4()))
    expect(last(ann).phase).toBe('running')
    await clock.during(ann.runner.left(ann.dir, projectId))
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'member_revoked' })
    expect(ann.host.did('lockWorktree')).toEqual([{ runId: attemptId }])
    await clock.during(ann.runner.left(ann.dir))
    const later = desk('ann', ann.dir)
    await clock.during(later.runner.left(ann.dir))
    expect([...ann.host.did('lockWorktree'), ...later.host.did('lockWorktree')]).toHaveLength(1)
  })

  it('has their run ended although what another team left cannot be read', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    unreadable(ann)
    const leaving = ann.runner.left(ann.dir)
    // By now no file was read.
    await Promise.resolve().then(() => {})
    expect(last(ann).phase).toBe('stopping')
    await world.clock.during(leaving)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'member_revoked' })
    expect(ann.host.did('lockWorktree')).toEqual([{ runId: attemptId }])
  })

  it('has nothing ended or locked of another account that is still in the team', async () => {
    const ann = desk()
    await begun(ann, await given())
    await world.clock.during(ann.runner.left(join(tmpdir(), 'somebody-else', world.teamId)))
    expect(last(ann).phase).toBe('running')
    expect(ann.host.did('lockWorktree')).toEqual([])
  })

  it('never begins a run that the server was still being asked for', async () => {
    const task = await given()
    const ann = desk()
    const preview = await looked(ann, task)
    // The server has said yes, and its answer is on the way.
    world.after = async (request) => {
      if (request.endsWith('/attempts')) await ann.runner.left(ann.dir, world.projectId)
    }
    expect(failed(await starting(ann, task, preview)).code).toBe('no_access')
    await world.clock.until(() => turns.size === 0)
    expect([ann.host.did('startRun'), journal(ann)]).toEqual([[], []])
    expect(attempt(task).status).toBe('stopped')
  })

  it('has their run ended too when the team was taken off this computer', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    rmSync(ann.dir, { recursive: true })
    await world.clock.during(ann.runner.left(ann.dir))
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'member_revoked' })
    expect(ann.host.did('lockWorktree')).toEqual([{ runId: attemptId }])
    expect(existsSync(ann.dir)).toBe(false)
  })

  it('has what earlier runs left locked once the agent host is there', async () => {
    const ann = desk()
    const { attemptId } = await begun(ann, await given())
    done(await ann.runner.stop({ ...refTo(world.tasks.values().next().value!), attemptId }))
    const later = desk('ann', ann.dir)
    let starting = true
    later.host.before = async () => {
      if (starting) throw { code: 'host_restarted', message: 'Not yet' }
    }
    const leaving = later.runner.left(ann.dir)
    await world.clock.until(() => later.host.did('lockWorktree').length > 0)
    starting = false
    await world.clock.during(leaving)
    expect(later.host.did('lockWorktree')).toEqual([{ runId: attemptId }, { runId: attemptId }])
  })

  it('has what earlier runs left locked once it can be read', async () => {
    const ann = desk()
    const task = await given()
    const { attemptId } = await begun(ann, task)
    done(await ann.runner.stop({ ...refTo(task), attemptId }))
    const newer = join(ann.dir, 'task-runs', `${generateUuidV4()}.json`)
    writeFileSync(newer, '{"version":2}')
    const warn = vi.fn()
    const later = desk('ann', ann.dir, { log: { warn, error: () => {} } })
    const leaving = later.runner.left(ann.dir)
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    rmSync(newer)
    await world.clock.during(leaving)
    expect(later.host.did('lockWorktree')).toEqual([{ runId: attemptId }])
  })
})

describe('the others', () => {
  it('stop a run on another computer of the same member through the server', async () => {
    const task = await given()
    const ann = desk()
    const { attemptId } = await begun(ann, task)
    const laptop = desk()
    done(await laptop.runner.stop({ ...refTo(task), attemptId }))
    expect(task.status).toBe('stopping')
    await world.clock.pass(23 * SECOND)
    await world.clock.until(() => last(ann).stopConfirmed)
    expect(last(ann)).toMatchObject({ phase: 'stopped', stopReason: 'user_stop' })
  })

  it('see whether this computer can run a task, and hears of a change sooner', async () => {
    const task = await given()
    const ann = desk()
    let next = Promise.withResolvers<{ cursor: number; changes: object[] }>()
    world.poll = () => next.promise
    done(await ann.tasks.list({ teamId: world.teamId, projectId: world.projectId }))
    const { deviceId } = world.who('ann')
    await world.clock.until(() => world.standing.has(deviceId))
    expect(world.standing.get(deviceId)).toEqual({ state: 'available', capability: 'isolated' })
    await begun(ann, task)
    await world.clock.pass(3 * SECOND)
    world.askToStop(task, 'lead_cancel', 'canceled')
    const told = next
    next = Promise.withResolvers()
    told.resolve({ cursor: 1, changes: [{ projectId: world.projectId, taskId: task.id }] })
    await vi.waitFor(async () => {
      await world.clock.pass(SECOND)
      expect(ann.host.did('revoke')).toHaveLength(1)
    })
    expect(world.now - last(ann).startedAt).toBeLessThan(18 * SECOND)
  })
})

describe('off', () => {
  it('asks neither the server nor the agent host for anything', async () => {
    const touched: string[] = []
    const refuse = (name: string) => () => {
      touched.push(name)
      throw new Error(name)
    }
    const { runner } = desk('ann', undefined, {
      enabled: false,
      tasks: { fresh: refuse('fresh'), stopElsewhere: refuse('stopElsewhere') },
      teams: {
        openProject: refuse('openProject'),
        runContent: refuse('runContent'),
        snapshot: refuse('snapshot'),
        teamDirs: refuse('teamDirs'),
      },
      resolveTransport: refuse('resolveTransport'),
      connect: refuse('connect'),
      changed: refuse('changed'),
      wait: refuse('wait'),
      takeTurn: refuse('takeTurn'),
    })
    const ref = { teamId: world.teamId, projectId: world.projectId, taskId: generateUuidV4() }
    const id = generateUuidV4()
    const answers = await Promise.all([
      runner.preview(ref),
      runner.start({ ...ref, requestId: id, revision: 1, previewId: id }),
      runner.runs(),
      runner.recoveryCopies({ teamId: ref.teamId, projectId: ref.projectId, myAccountId: id }),
      runner.localResult({ ...ref, attemptId: id, myAccountId: id }),
      runner.answerConfirmation({ runId: id, confirmationId: id, decision: 'allow_once' }),
      runner.stop({ ...ref, attemptId: id }),
      runner.inspectWorktree({ runId: id }),
      runner.openWorktree({ runId: id }),
      runner.removeWorktree({ runId: id }),
    ])
    for (const answer of answers) expect(answer).toEqual({ ok: false, code: 'unsupported' })
    runner.taskChanged({ ...ref, taskIds: null })
    runner.resumed()
    await runner.quit()
    expect([touched, world.requests]).toEqual([[], []])
  })
})

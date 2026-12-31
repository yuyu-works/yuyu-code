// A team with one project, its people and their computers, and a server that keeps its tasks. All
// keys, signatures and receipts are real, and the server refuses what the real one refuses.

import { ed25519 } from '@noble/curves/ed25519.js'
import { bytesToHex as hex, randomBytes } from '@noble/hashes/utils.js'
import { verifyDeviceRequest, verifyExecAuth } from '@shared/team-crypto/attempts'
import { decode, encode, fields, ProtocolError } from '@shared/team-crypto/cbor'
import { active, lead, type State } from '@shared/team-crypto/chain'
import {
  deviceID,
  generateDevice,
  message,
  type Head,
  type Signed,
} from '@shared/team-crypto/suite'
import {
  TaskAction,
  taskEventHash,
  verifyTaskEvent,
  verifyTaskObject,
  type TaskEvent,
} from '@shared/team-crypto/tasks'
import {
  buildProjectGenesisCommits,
  buildProjectMemberGrantOrRoleCommit,
  buildProjectMemberRevokeCommit,
  buildTeamAddMemberAndDeviceCommit,
  buildTeamGenesisCommit,
  buildTeamRemoveMemberCommit,
  buildTeamRevokeDeviceCommit,
  bytesToUuid,
  encodeProjectMetadata,
  fromBase64,
  generateUuidV4,
  toBase64,
  uuidToBytes,
  type SigningDevice,
  type TeamTaskStatus,
} from '@shared/teams'
import type { WireModelOrigin } from '../teams/http'
import type {
  TeamAccount,
  TeamProjectScope,
  TeamRunContent,
  TeamTransportContext,
} from '../teams/manager'
import type { TeamTaskDeskOptions } from './index'
import type { LeaseClock, Moment } from './lease'

type Json = Record<string, unknown>

/** Time for a server and its computers, which passes only when a test lets it. */
export class WorldClock implements LeaseClock {
  wall = 1_800_000_000_000
  /** Stands still while the computer sleeps, and cannot be set. */
  steady = 5_000
  private readonly timers = new Set<{ next: number; every: number | null; run: () => void }>()

  now(): Moment {
    return { wall: this.wall, steady: this.steady }
  }
  every(ms: number, run: () => void): () => void {
    const timer = { next: this.steady + ms, every: ms, run }
    this.timers.add(timer)
    return () => this.timers.delete(timer)
  }
  readonly wait = (ms: number): Promise<void> =>
    new Promise((run) => this.timers.add({ next: this.steady + ms, every: null, run }))

  /** Lets time pass, a second at a time, and what was asked for be answered in between. */
  async pass(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 1_000) {
      this.wall += Math.min(left, 1_000)
      this.steady += Math.min(left, 1_000)
      for (const timer of [...this.timers]) {
        if (this.steady < timer.next) continue
        if (timer.every === null) this.timers.delete(timer)
        else timer.next = this.steady + timer.every
        timer.run()
      }
      for (let i = 0; i < 10; i++) await this.turn()
    }
  }
  /** Lets time pass only while something waits for it, until that is done which is asked for. */
  async until(done: () => boolean): Promise<void> {
    const deadline = Date.now() + 5_000
    while (!done()) {
      if (Date.now() > deadline) throw new Error('It never happened')
      if ([...this.timers].some(({ every }) => every === null)) await this.pass(1_000)
      else await this.turn()
    }
  }
  /** What comes of a promise that may wait for time to pass. */
  async during<T>(answer: Promise<T>): Promise<T> {
    let over = false
    const end = () => {
      over = true
    }
    answer.then(end, end)
    await this.until(() => over)
    return answer
  }
  /** Only one of the clocks goes on, and nothing rings. */
  sleep(ms: number): void {
    this.wall += ms
  }
  private turn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve))
  }
}

export interface Person {
  name: string
  accountId: string
  deviceId: string
  keys: SigningDevice
}

interface FakeAttempt {
  id: string
  attemptNo: number
  mode: 'agent' | 'manual'
  assigneeId: string
  deviceId: string
  status: string
  stopReason?: string
  startedAt: string
  endedAt?: string
  leaseGen: number
  /** Once it is to stop: until when the computer can say that it did. */
  leaseExpiresAt: number
  graceEndsAt?: number
  assignmentGen: number
  reportSeq: number
  hasUncommittedChanges?: boolean
}

export interface FakeTask {
  id: string
  shortNo: number
  status: TeamTaskStatus
  priority: number
  creatorId: string
  assigneeId?: string
  reviewerId?: string
  pendingAssigneeId?: string
  pendingReviewerId?: string
  stopTargetStatus?: TeamTaskStatus
  contentVersion: number
  contentDigest: Uint8Array
  assignmentGen: number
  revision: number
  stopUnconfirmed: boolean
  cancelRequested: boolean
  activeAttemptId?: string
  createdAt: string
  closedAt?: string
  steps: Array<{ body: string; signature: string; receipt: string; hash: Uint8Array; at: string }>
  objects: Map<number, Json>
  attempts: FakeAttempt[]
  deliveries: Array<{ id: string; deliveryNo: number; attemptId: string; status: string }>
}

export interface FakeTeam {
  online: boolean
  /** The project as the pages of the team show it. */
  project: Json
  /** What the project's lists say, or null while they cannot be read. */
  content(): TeamRunContent | null
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Json = {},
  ) {
    super(code)
  }
}
const refuse = (status: number, code: string, extra?: Json): never => {
  throw new Refusal(status, code, extra)
}
/** An answer for `network` and `poll`. */
export const refusal = (status: number, error: string, more: Json = {}): Response =>
  Response.json({ error, ...more }, { status })

export class TaskWorld {
  readonly instanceId = generateUuidV4()
  readonly teamId = generateUuidV4()
  readonly projectId = generateUuidV4()
  readonly origin = 'https://yuyu.shanque.example'
  private readonly receiptSeeds = [randomBytes(32)]
  readonly people = new Map<string, Person>()
  readonly tasks = new Map<string, FakeTask>()
  readonly teamStates = new Map<number, State>()
  readonly projectStates = new Map<number, State>()
  readonly keys: Record<string, string> = {}
  team!: State
  project!: State
  policyVersion = 1
  /** The newest versions of the project's lists, which every lease names. */
  lists = { activations: 0, teamWithdrawals: 0, projectWithdrawals: 0 }
  /** Until when somebody whose sign-in ran out may still finish what runs. */
  graceEndsAt: number | null = null
  readonly modelOrigins: WireModelOrigin[] = [{ origin: 'https://models.shanque.example' }]
  /** What the company's settings leave, where a list that is not set allows everything. */
  allowedModelEndpoints: string[] | undefined
  allowedGitHosts: string[] | undefined = ['git.shanque.example']
  readonly clock = new WorldClock()
  /** The alarms that computers had recorded. */
  readonly alarms: Json[] = []
  /** What was asked, in order, as `POST /tasks/query`. */
  readonly requests: string[] = []
  /** All that was sent with it. */
  readonly bodies: string[] = []
  /** What computers have said of themselves, by device. */
  readonly standing = new Map<string, Json>()
  /** Decides how the next requests fare: lost before or after the server did its part, or refused. */
  network: (request: string) => 'ok' | 'lost' | 'answer lost' | Response = () => 'ok'
  /** Runs before the server takes a request, for what others do meanwhile. */
  before: (request: string) => Promise<void> = async () => {}
  /** Runs while its answer is on the way. */
  after: (request: string) => Promise<void> = async () => {}
  /** What a poll is answered with, and when. Left alone it stays open until it is given up. */
  poll: (cursor: number) => Promise<Json | Response> = () => new Promise(() => {})
  /** Changes an answer on its way, as another server would. */
  tamper: (request: string, answer: Json) => Json = (_request, answer) => answer
  private readonly answers = new Map<string, { body: string; status: number; answer: Json }>()
  private readonly nonces = new Set<string>()
  private readonly signedOut = new Set<string>()
  private readonly renewals = new Map<string, number>()

  get now(): number {
    return this.clock.wall
  }

  static async create(...members: string[]): Promise<TaskWorld> {
    const world = new TaskWorld()
    const owner = world.person('lead')
    const built = await buildTeamGenesisCommit({
      instanceId: world.instanceId,
      teamId: world.teamId,
      mode: 2,
      recoveryMode: 1,
      ownerAccountId: owner.accountId,
      ownerDevice: owner.keys,
      ownerDeviceKind: 1,
      teamRecoverySeed: randomBytes(32),
    })
    world.teamIs(built.nextState)
    for (const name of members) await world.joinTeam(name)
    const project = await buildProjectGenesisCommits({
      teamState: world.team,
      projectId: world.projectId,
      creatorAccountId: owner.accountId,
      signer: owner.keys,
      metadataPayload: encodeProjectMetadata({ name: 'Mobile' }),
    })
    world.projectIs(project.genesisState, project.epochKey)
    world.projectIs(project.metadataState)
    for (const name of members) await world.setRole(name, 'member')
    return world
  }

  private person(name: string): Person {
    const keys = generateDevice()
    const person = {
      name,
      accountId: generateUuidV4(),
      deviceId: bytesToUuid(deviceID(keys)),
      keys,
    }
    this.people.set(name, person)
    return person
  }
  who(name: string): Person {
    return this.people.get(name)!
  }
  private byAccount(hexId: string): Person | undefined {
    return [...this.people.values()].find((p) => hex(uuidToBytes(p.accountId)) === hexId)
  }

  private teamIs(state: State) {
    this.team = state
    this.teamStates.set(state.head![0], state)
  }
  private projectIs(state: State, key?: Uint8Array) {
    this.project = state
    this.projectStates.set(state.head![0], state)
    if (key) this.keys[String(state.epoch)] = toBase64(key)
  }

  /** Lets somebody in, again if they had left. */
  async joinTeam(name: string): Promise<Person> {
    const before = this.people.get(name)
    const person = this.person(name)
    if (before) person.accountId = before.accountId
    const built = await buildTeamAddMemberAndDeviceCommit({
      state: this.team,
      signer: this.who('lead').keys,
      memberAccountId: person.accountId,
      memberDevice: person.keys,
      memberDeviceKind: 1,
      method: 3,
      requestId: generateUuidV4(),
    })
    this.teamIs(built.nextState)
    return person
  }
  async setRole(name: string, role: 'lead' | 'member'): Promise<void> {
    const built = await buildProjectMemberGrantOrRoleCommit({
      projectState: this.project,
      teamState: this.team,
      signer: this.who('lead').keys,
      accountId: this.who(name).accountId,
      role,
    })
    this.projectIs(built.nextState, built.epochKey)
  }
  async leaveProject(name: string): Promise<void> {
    const built = await buildProjectMemberRevokeCommit({
      projectState: this.project,
      teamState: this.team,
      signer: this.who('lead').keys,
      accountId: this.who(name).accountId,
      reason: 'lead-revoked',
    })
    this.projectIs(built.nextState, built.epochKey)
  }
  private anchors() {
    return [{ projectId: this.projectId, head: this.project.head! }]
  }
  async leaveTeam(name: string): Promise<void> {
    const built = await buildTeamRemoveMemberCommit({
      state: this.team,
      signer: this.who('lead').keys,
      accountId: this.who(name).accountId,
      reason: 'removed',
      anchors: this.anchors(),
    })
    this.teamIs(built.nextState)
  }
  async revokeDevice(name: string): Promise<void> {
    const built = await buildTeamRevokeDeviceCommit({
      state: this.team,
      signer: this.who('lead').keys,
      deviceId: this.who(name).deviceId,
      reason: 1,
      anchors: this.anchors(),
    })
    this.teamIs(built.nextState)
  }

  receipt(task: Uint8Array, [seq, hash]: Head): Uint8Array {
    const scope = [this.instanceId, this.teamId, this.projectId].map(uuidToBytes)
    const body = encode(fields(...scope, task, seq, hash))
    return ed25519.sign(message('task-receipt', body), this.receiptSeeds.at(-1)!)
  }
  get receiptKeys(): Uint8Array[] {
    return this.receiptSeeds.map((seed) => ed25519.getPublicKey(seed))
  }
  /** Receipts are signed with a new key from now on. */
  renewReceiptKey(): void {
    this.receiptSeeds.push(randomBytes(32))
  }
  private tokenOf(name: string): string {
    return `token-${name}${'+'.repeat(this.renewals.get(name) ?? 0)}`
  }
  /** Somebody's app gets a new token in place of the last one, which counts no more. */
  renewSignIn(name: string): void {
    this.renewals.set(name, (this.renewals.get(name) ?? 0) + 1)
  }
  /** The server takes this person's sign-in no more, and ends what runs with it. */
  signOut(name: string): void {
    this.signedOut.add(name)
  }
  /** As after a day: a request that was answered before is a new one. */
  forgetAnswers(): void {
    this.answers.clear()
  }

  account(name: string): TeamAccount {
    return {
      instanceId: this.instanceId,
      storageKey: 'a'.repeat(32),
      origin: this.origin,
      name: 'Shanque',
      mode: 'self-hosted',
      accountId: this.who(name).accountId,
      access: 'open',
    }
  }
  /** The project as this person's computer has it once it has read on. */
  scope(name: string, teamDir: string, changes: Partial<TeamProjectScope> = {}): TeamProjectScope {
    const person = this.who(name)
    const ctx: TeamTransportContext = {
      ...this.account(name),
      instanceUuid: this.instanceId,
      egress: 'internal',
      recovery: 'members-only',
      receiptPk: toBase64(this.receiptKeys.at(-1)!),
      allowedGitHosts: this.allowedGitHosts,
      allowedModelEndpoints: this.allowedModelEndpoints,
      accountName: name,
      instanceAdmin: false,
      bearer: this.tokenOf(name),
      fetcher: this.fetcher(name),
    }
    const { keys } = person
    return {
      account: this.account(name),
      ctx,
      failed: null,
      access: 'ready',
      keysUnread: false,
      chains: {
        team: new Map(this.teamStates),
        project: new Map(this.projectStates),
        newestTeam: this.team,
        newestProject: this.project,
      },
      receiptKeys: this.receiptKeys,
      device: {
        deviceId: person.deviceId,
        kind: 1,
        seedB64: toBase64(keys.seed),
        secretB64: toBase64(keys.secret),
        signB64: toBase64(keys.sign),
        kemB64: toBase64(keys.kem),
      },
      keys: { ...this.keys },
      names: new Map([...this.people.values()].map((p) => [p.accountId, p.name])),
      detail: null,
      teamDir,
      ...changes,
    }
  }

  /** What else this person's app knows of the team. */
  teams(name: string, teamDir: string, state: FakeTeam): TeamTaskDeskOptions['teams'] {
    const { teamId, instanceId } = this
    return {
      openProject: async () => {
        const scope = this.scope(name, teamDir)
        return state.online ? scope : { ...scope, ctx: null, chains: null, receiptKeys: [] }
      },
      runContent: async () => state.content(),
      teamDirs: () => [teamDir],
      snapshot: () => {
        const devices = [{ deviceId: this.who(name).deviceId, isCurrentDevice: true }]
        const detail = { summary: { name: 'Mobile team' }, projects: [state.project], devices }
        const myAccountId = this.account(name).accountId
        const teams = [{ teamId, instanceId, myAccountId }]
        return { teams, byTeamId: { [teamId]: detail } } as never
      },
      act: (_team, run) => run(),
      syncTeam: async () => ({ ok: false, code: 'network' }),
    }
  }

  fetcher(name: string) {
    return async (url: string, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(url)
      const method = init?.method ?? 'GET'
      const project = `/api/v1/teams/${this.teamId}/projects/${this.projectId}`
      const request = `${method} ${pathname.replace(project, '')}`
      this.requests.push(request)
      init?.signal?.throwIfAborted()
      const fate = this.network(request)
      if (fate === 'lost') throw new Error('socket hang up')
      if (fate instanceof Response) return fate
      await this.before(request)
      const body = typeof init?.body === 'string' ? init.body : ''
      this.bodies.push(body)
      if (pathname === `/api/v1/teams/${this.teamId}/security-alarms`) {
        this.alarms.push(JSON.parse(body) as Json)
        return Response.json({ recorded: true })
      }
      if (pathname === `/api/v1/teams/${this.teamId}/poll`) {
        const { cursor } = JSON.parse(body) as { cursor: number }
        const answer = await this.poll(cursor)
        return answer instanceof Response ? answer : Response.json(answer)
      }
      const { status, answer } = this.serve(
        name,
        method,
        pathname,
        body,
        new Headers(init?.headers),
      )
      await this.after(request)
      if (fate === 'answer lost') throw new Error('socket hang up')
      // As the real answer: through JSON, so nothing of the server is shared with the client.
      const sent = JSON.stringify(status < 400 ? this.tamper(request, answer) : answer)
      return new Response(sent, { status, headers: { 'content-type': 'application/json' } })
    }
  }

  private serve(name: string, method: string, path: string, body: string, headers: Headers) {
    const key = headers.get('idempotency-key')
    const known = key && this.answers.get(`${name} ${key}`)
    if (known) {
      if (known.body !== `${method} ${path} ${body}`)
        return { status: 409, answer: { error: 'idempotency_conflict' } }
      return known
    }
    try {
      const signedIn = !this.signedOut.has(name)
      if (!signedIn || headers.get('authorization') !== `Bearer ${this.tokenOf(name)}`)
        refuse(401, 'invalid_token')
      const input = body ? (JSON.parse(body) as Json) : {}
      const { status, answer } = this.route(this.who(name), method, path, input, body, headers)
      if (key)
        this.answers.set(`${name} ${key}`, { body: `${method} ${path} ${body}`, status, answer })
      return { status, answer }
    } catch (error) {
      if (error instanceof Refusal)
        return { status: error.status, answer: { error: error.code, ...error.extra } }
      if (error instanceof ProtocolError)
        return { status: 409, answer: { error: 'chain_conflict', message: error.code } }
      throw error
    }
  }

  private iso(at = this.now) {
    return new Date(at).toISOString()
  }

  private route(
    me: Person,
    method: string,
    path: string,
    input: Json,
    raw: string,
    headers: Headers,
  ): { status: number; answer: Json } {
    const ok = (answer: Json, status = 200) => ({ status, answer })
    const project = `/api/v1/teams/${this.teamId}/projects/${this.projectId}`
    const account = hex(uuidToBytes(me.accountId))
    const [, device] = /\/devices\/([^/]+)\/presence$/.exec(path) ?? []
    if (device) {
      strict(input, ['state', 'capability'])
      if (device !== me.deviceId) refuse(403, 'device_not_allowed')
      this.standing.set(device, input)
      return ok({ expiresAt: this.iso(this.now + 75_000) })
    }
    if (!active(this.project, this.team, account)) refuse(404, 'not_found')
    if (path === '/api/v1/teams/inbox') return ok({ updatedAt: this.iso(), items: this.inbox(me) })
    if (method === 'POST' && path === `/api/v1/teams/${this.teamId}/tasks/read`) {
      strict(input, ['tasks'])
      const refs = input.tasks as Array<{ projectId: string; taskId: string }>
      if (!refs.length || refs.length > 20) refuse(400, 'invalid_request')
      const seen = new Set<string>()
      const tasks = refs.flatMap((ref) => {
        strict(ref, ['projectId', 'taskId'])
        const key = `${ref.projectId}/${ref.taskId}`
        if (seen.has(key)) refuse(400, 'invalid_request')
        seen.add(key)
        const task = ref.projectId === this.projectId && this.tasks.get(ref.taskId)
        return task ? [{ projectId: ref.projectId, ...this.detail(task) }] : []
      })
      return ok({ tasks })
    }
    if (!path.startsWith(project)) refuse(404, 'not_found')
    const [area, id, part, ref, last] = path.slice(project.length + 1).split('/')
    if (area === 'presence') {
      const members = [...this.people.values()].map((p) => ({
        accountId: p.accountId,
        status: p === me ? 'available' : 'unavailable',
        ...(p === me ? { capability: 'isolated' } : {}),
      }))
      return ok({ members })
    }
    if (area !== 'tasks') refuse(404, 'not_found')
    if (id === 'query') return ok(this.query(input))
    const write = method !== 'GET' && !(part === 'attempts' && last && last !== 'finish-manual')
    if (write && !headers.get('idempotency-key')) refuse(400, 'invalid_request')
    if (!id) return ok(this.create(me, input), 201)
    const task = this.tasks.get(id) ?? refuse(404, 'not_found')
    if (method === 'GET' && !part) return ok(this.detail(task))
    if (method === 'GET' && part === 'events')
      return ok(task.objects.get(Number(ref)) ?? refuse(404, 'not_found'))
    if (part === 'attempts' && ref)
      return ok(this.attempt(me, task, ref, last, input, { method, path, raw, headers }))
    if (part === 'attempts') return ok(this.start(me, task, input), 201)
    if (part === 'deliveries') return ok(this.deliver(me, task, input), 201)
    return ok(this.command(me, task, part, input))
  }

  private brief(task: FakeTask): Json {
    const { id, shortNo, status, priority, creatorId, assigneeId, reviewerId } = task
    const { contentVersion, assignmentGen, revision, createdAt } = task
    const base = { id, shortNo, status, priority, creatorId, assigneeId, reviewerId }
    return {
      ...base,
      contentVersion,
      assignmentGen,
      revision,
      createdAt,
      updatedAt: this.iso(),
    }
  }

  private query(input: Json): Json {
    strict(input, ['statuses', 'assigneeId', 'reviewerId', 'priority', 'cursor', 'limit'])
    const statuses = (input.statuses as string[] | undefined) ?? []
    const limit = (input.limit as number | undefined) ?? 50
    const from = Number(input.cursor ?? 0)
    const rows = [...this.tasks.values()]
      .filter((t) => !statuses.length || statuses.includes(t.status))
      .filter((t) => !input.assigneeId || t.assigneeId === input.assigneeId)
      .filter((t) => !input.priority || t.priority === input.priority)
      .sort((a, b) => a.priority - b.priority || a.shortNo - b.shortNo)
    const page = rows.slice(from, from + limit).map((task) => {
      const attempt = task.attempts.find((a) => a.id === task.activeAttemptId)
      const delivery = task.deliveries.at(-1)
      return {
        ...this.brief(task),
        ...(attempt ? { activeAttempt: this.showAttempt(attempt, false) } : {}),
        ...(delivery ? { latestDelivery: { ...delivery, attemptId: undefined } } : {}),
      }
    })
    const more = rows.length > from + limit ? { nextCursor: String(from + limit) } : {}
    return { tasks: page, ...more }
  }

  private showAttempt(a: FakeAttempt, whole: boolean): Json {
    const { id, attemptNo, mode, deviceId, status, assigneeId, stopReason, startedAt, endedAt } = a
    const brief = { id, attemptNo, mode, deviceId, status }
    return whole ? { ...brief, assigneeId, stopReason, startedAt, endedAt } : brief
  }

  private detail(task: FakeTask): Json {
    const { pendingAssigneeId, pendingReviewerId, stopTargetStatus, activeAttemptId } = task
    const { stopUnconfirmed, cancelRequested, closedAt } = task
    const content = task.steps.findLastIndex((_, i) => {
      return (task.objects.get(i + 1) as { type?: number } | undefined)?.type === 16
    })
    return {
      task: {
        ...this.brief(task),
        ...{ pendingAssigneeId, pendingReviewerId, stopTargetStatus, activeAttemptId },
        ...{ stopUnconfirmed, cancelRequested, closedAt },
        latestContentDigest: toBase64(task.contentDigest),
        lastEventSeq: task.steps.length,
        lastEventHash: toBase64(task.steps.at(-1)!.hash),
      },
      content: { ...task.objects.get(content + 1), type: undefined, id: undefined },
      events: task.steps.map((step, i) => ({
        eventSeq: i + 1,
        eventHash: toBase64(step.hash),
        body: step.body,
        signature: step.signature,
        receipt: step.receipt,
        createdAt: step.at,
      })),
      attempts: task.attempts.map((a) => this.showAttempt(a, true)),
      deliveries: task.deliveries.map((d) => ({ ...d, createdAt: this.iso() })),
    }
  }

  private inbox(me: Person): Json[] {
    return [...this.tasks.values()]
      .filter((t) => t.assigneeId === me.accountId && !t.closedAt)
      .map((t) => ({
        teamId: this.teamId,
        teamName: 'Mobile team',
        projectId: this.projectId,
        projectCode: 'MOB',
        taskId: t.id,
        shortNo: t.shortNo,
        status: t.status,
        priority: t.priority,
        kind: 'assigned_to_me',
        revision: t.revision,
        updatedAt: this.iso(),
      }))
  }

  private create(me: Person, input: Json): Json {
    strict(input, ['id', 'priority', 'assigneeId', 'reviewerId', 'event', 'object'])
    const id = input.id as string
    if (this.tasks.has(id)) refuse(409, 'version_conflict')
    const task: FakeTask = {
      id,
      shortNo: this.tasks.size + 1,
      status: input.assigneeId ? 'assigned' : 'unclaimed',
      priority: (input.priority as number | undefined) ?? 3,
      creatorId: me.accountId,
      assigneeId: input.assigneeId as string | undefined,
      reviewerId: input.reviewerId as string | undefined,
      contentVersion: 1,
      contentDigest: new Uint8Array(),
      assignmentGen: 1,
      revision: 0,
      stopUnconfirmed: false,
      cancelRequested: false,
      createdAt: this.iso(),
      steps: [],
      objects: new Map(),
      attempts: [],
      deliveries: [],
    }
    const event = this.check(me, task, input, TaskAction.create)
    if (event.priority !== input.priority) refuse(400, 'invalid_event')
    task.contentDigest = event.object!.digest
    const answer = this.take(task, input, event, input.object as Json)
    this.tasks.set(id, task)
    return answer
  }

  /** Checks a signed step as the server does: at the newest heads, after the task's last step. */
  private check(me: Person, task: FakeTask, input: Json, ...actions: number[]): TaskEvent {
    const { body, signature } = input.event as { body: string; signature: string }
    const record: Signed = { body: fromBase64(body), signature: fromBase64(signature) }
    const last = task.steps.at(-1)
    const before: Head | undefined = last && [task.steps.length, last.hash]
    const { event, device } = verifyTaskEvent(this.project, this.team, record, before)
    if (device.account !== hex(uuidToBytes(me.accountId))) refuse(403, 'device_not_allowed')
    if (!actions.includes(event.action)) refuse(400, 'invalid_event')
    if (event.expectedRevision !== (input.expectedRevision ?? 0)) refuse(400, 'invalid_event')
    if (event.expectedRevision !== task.revision) {
      const { revision, status, assignmentGen } = task
      refuse(409, 'revision_conflict', { revision, status, assignmentGen })
    }
    return event
  }

  /** Writes a checked step down and answers as the server does. */
  private take(task: FakeTask, input: Json, event: TaskEvent, object?: Json, extra: Json = {}) {
    if (event.assignmentGen !== task.assignmentGen) refuse(400, 'invalid_event')
    const { body, signature } = input.event as { body: string; signature: string }
    const seq = task.steps.length + 1
    if (Boolean(object) !== Boolean(event.object)) refuse(400, 'invalid_event')
    if (object && event.object) {
      const header = fromBase64(object.header as string)
      const signed = { body: header, signature: fromBase64(object.signature as string) }
      const text = fromBase64(object.ciphertext as string)
      verifyTaskObject(this.project, this.team, event, signed, text)
      const { type, id, version } = event.object
      task.objects.set(seq, { ...object, type, id: bytesToUuid(id), version })
    }
    const hash = taskEventHash(fromBase64(body))
    const receipt = toBase64(this.receipt(event.task, [seq, hash]))
    task.steps.push({ body, signature, receipt, hash, at: this.iso() })
    task.revision++
    const { id, shortNo, status, revision, contentVersion, assignmentGen } = task
    const base = { id, shortNo, status, revision, contentVersion, assignmentGen }
    return { ...base, eventSeq: seq, receipt, cursorSeq: 1, ...extra }
  }

  private isLead(person: Person) {
    return lead(this.project, this.team, hex(uuidToBytes(person.accountId)))
  }

  private command(me: Person, task: FakeTask, part: string, input: Json): Json {
    const reason = input.reasonObject as Json | undefined
    const withReason = (extra: string[]) =>
      strict(input, ['expectedRevision', 'event', 'reasonObject', ...extra])
    const needs = (...statuses: TeamTaskStatus[]) => {
      if (!statuses.includes(task.status)) refuse(409, 'team_conflict')
    }
    switch (part) {
      case 'content': {
        strict(input, ['expectedRevision', 'event', 'object'])
        const event = this.check(me, task, input, TaskAction.updateContent)
        if (!this.isLead(me) && task.creatorId !== me.accountId) refuse(403, 'forbidden')
        needs('unclaimed', 'assigned', 'pending_publish')
        if (event.object!.version !== ++task.contentVersion) refuse(400, 'invalid_event')
        task.contentDigest = event.object!.digest
        task.priority = event.priority ?? task.priority
        task.assignmentGen++
        if (task.status === 'pending_publish') task.status = 'assigned'
        return this.take(task, input, event, input.object as Json)
      }
      case 'claim': {
        strict(input, ['expectedRevision', 'event'])
        if (!['unclaimed', 'lost', 'failed', 'canceled', 'completed'].includes(task.status)) {
          const { revision, status, assignmentGen } = task
          refuse(409, 'already_claimed', { revision, status, assignmentGen })
        }
        const event = this.check(me, task, input, TaskAction.claim)
        needs('unclaimed')
        task.assigneeId = me.accountId
        task.status = 'assigned'
        task.assignmentGen++
        return this.take(task, input, event)
      }
      case 'reject': {
        withReason([])
        const event = this.check(me, task, input, TaskAction.reject)
        if (task.assigneeId !== me.accountId) refuse(403, 'forbidden')
        needs('assigned', 'manual_active')
        this.endManual(task, 'user_stop')
        task.assigneeId = undefined
        task.status = 'unclaimed'
        return this.take(task, input, event, reason)
      }
      case 'assign':
        withReason(['assigneeId', 'reviewerId', 'confirmDuplicateRisk'])
        return this.assign(me, task, input, reason)
      case 'reconfirm': {
        strict(input, ['expectedRevision', 'reviewerId', 'event'])
        const event = this.check(me, task, input, TaskAction.reconfirm)
        needs('unclaimed', 'assigned', 'pending_publish')
        const assignee = event.assignee && bytesToUuid(event.assignee)
        if (assignee !== task.assigneeId) refuse(400, 'invalid_event')
        if (hex(event.contentDigest!) !== hex(task.contentDigest)) refuse(400, 'invalid_event')
        task.reviewerId = (input.reviewerId as string | undefined) ?? task.reviewerId
        task.assignmentGen++
        if (task.status === 'pending_publish') task.status = 'assigned'
        return this.take(task, input, event)
      }
      case 'cancel': {
        withReason([])
        const event = this.check(me, task, input, TaskAction.cancel)
        const running = ['running', 'awaiting_approval', 'stopping'].includes(task.status)
        if (['completed', 'canceled'].includes(task.status)) refuse(409, 'team_conflict')
        if (task.status === 'stopping' && task.cancelRequested) refuse(409, 'team_conflict')
        task.cancelRequested = true
        if (running) this.askToStop(task, 'lead_cancel', 'canceled')
        else {
          this.endManual(task, 'lead_cancel')
          task.status = 'canceled'
          task.closedAt = this.iso()
        }
        return this.take(task, input, event, reason)
      }
      case 'review': {
        strict(input, ['deliveryId', 'decision', 'expectedRevision', 'event', 'reviewObject'])
        const accept = input.decision === 'accept'
        const event = this.check(me, task, input, accept ? TaskAction.accept : TaskAction.return)
        if (!this.isLead(me) && task.reviewerId !== me.accountId) refuse(403, 'forbidden')
        needs('pending_review')
        const delivery = task.deliveries.at(-1)!
        if (delivery.id !== input.deliveryId) refuse(409, 'team_conflict')
        delivery.status = accept ? 'accepted' : 'returned'
        task.status = accept ? 'completed' : 'assigned'
        if (accept) task.closedAt = this.iso()
        else task.assignmentGen++
        const answer = this.take(task, input, event, input.reviewObject as Json)
        return { ...answer, taskStatus: task.status }
      }
      default:
        return refuse(404, 'not_found')
    }
  }

  private assign(me: Person, task: FakeTask, input: Json, reason?: Json): Json {
    const to = input.assigneeId as string | undefined
    const { assign, reassign, release } = TaskAction
    const event = this.check(me, task, input, assign, reassign, release)
    const wanted = task.status === 'unclaimed' ? assign : to ? reassign : release
    const risky = input.confirmDuplicateRisk === true
    if (['stopping', 'pending_review', 'completed', 'canceled'].includes(task.status))
      refuse(409, 'team_conflict')
    if (event.action !== wanted || risky !== Boolean(event.confirmDuplicateRisk))
      refuse(400, 'invalid_event')
    if (task.status === 'lost' && !risky) refuse(409, 'confirm_duplicate_risk_required')
    for (const id of [to, input.reviewerId as string | undefined]) {
      if (id && !active(this.project, this.team, hex(uuidToBytes(id)))) refuse(404, 'not_found')
    }
    task.assignmentGen++
    if (task.status === 'running' || task.status === 'awaiting_approval') {
      this.askToStop(task, 'reassigned', to ? 'assigned' : 'unclaimed')
      task.pendingAssigneeId = to
      task.pendingReviewerId = input.reviewerId as string | undefined
    } else {
      this.endManual(task, 'reassigned')
      task.assigneeId = to
      task.reviewerId = (input.reviewerId as string | undefined) ?? task.reviewerId
      task.status = to ? 'assigned' : 'unclaimed'
      task.activeAttemptId = undefined
    }
    return this.take(task, input, event, reason)
  }

  private endManual(task: FakeTask, stopReason: string) {
    const attempt = task.attempts.find((a) => a.id === task.activeAttemptId)
    if (attempt?.status !== 'manual_active') return
    attempt.status = stopReason === 'user_stop' ? 'stopped' : 'revoked'
    attempt.stopReason = stopReason
    task.activeAttemptId = undefined
  }

  /** Tells the run to stop. Its computer learns of it with its next heartbeat. */
  askToStop(task: FakeTask, stopReason: string, target: TeamTaskStatus) {
    const attempt = task.attempts.find((a) => a.id === task.activeAttemptId)!
    attempt.status = 'stopping'
    attempt.stopReason = stopReason
    attempt.leaseGen++
    task.status = 'stopping'
    task.stopTargetStatus = target
  }

  /** The lease ran out without a word from the computer. */
  loseRun(task: FakeTask) {
    const attempt = task.attempts.find((a) => a.id === task.activeAttemptId)!
    attempt.status = 'lost'
    attempt.stopReason = 'lease_expired'
    task.status = 'lost'
    task.stopUnconfirmed = true
    task.activeAttemptId = undefined
    task.revision++
  }

  private start(me: Person, task: FakeTask, input: Json): Json {
    strict(input, [
      ...['id', 'mode', 'expectedRevision', 'expectedAssignmentGen'],
      ...(input.mode === 'agent' ? ['execAuth'] : ['manualEvent']),
    ])
    const { revision, status, assignmentGen } = task
    if (task.assigneeId !== me.accountId) refuse(403, 'forbidden')
    if (['running', 'awaiting_approval', 'manual_active'].includes(status))
      refuse(409, 'already_claimed', { revision, status, assignmentGen })
    if (input.expectedRevision !== revision || input.expectedAssignmentGen !== assignmentGen)
      refuse(409, 'revision_conflict', { revision, status, assignmentGen })
    if (task.status !== 'assigned') refuse(409, 'team_conflict')
    const attempt: FakeAttempt = {
      id: input.id as string,
      attemptNo: task.attempts.length + 1,
      mode: input.mode as 'agent' | 'manual',
      assigneeId: me.accountId,
      deviceId: me.deviceId,
      status: input.mode === 'agent' ? 'running' : 'manual_active',
      startedAt: this.iso(),
      leaseGen: 1,
      leaseExpiresAt: this.now + 90_000,
      assignmentGen,
      reportSeq: 0,
    }
    const shown = { attemptId: attempt.id, attemptNo: attempt.attemptNo, mode: attempt.mode }
    if (input.mode === 'manual') {
      const signed = { event: input.manualEvent, expectedRevision: revision }
      const event = this.check(me, task, signed, TaskAction.startManual)
      if (bytesToUuid(event.attempt!) !== attempt.id) refuse(400, 'invalid_event')
      task.attempts.push(attempt)
      task.activeAttemptId = attempt.id
      task.status = 'manual_active'
      return this.take(task, signed, event, undefined, { ...shown, leaseGen: 1 })
    }
    const { body, signature } = input.execAuth as { body: string; signature: string }
    const auth = verifyExecAuth(
      this.project,
      this.team,
      { body: fromBase64(body), signature: fromBase64(signature) },
      Math.floor(this.now / 1000),
    )
    const [seq, hash] = auth.eventHead
    const same =
      bytesToUuid(auth.attempt) === attempt.id &&
      bytesToUuid(auth.task) === task.id &&
      seq === task.steps.length &&
      hex(hash) === hex(task.steps.at(-1)!.hash) &&
      hex(auth.contentDigest) === hex(task.contentDigest) &&
      auth.contentVersion === task.contentVersion &&
      auth.assignmentGen === assignmentGen &&
      auth.revision === revision &&
      auth.policyVersion === this.policyVersion &&
      auth.latestResources === this.lists.activations
    if (!same) refuse(400, 'invalid_exec_auth')
    const busy = [...this.tasks.values()].some(({ attempts }) =>
      attempts.some(
        (a) =>
          a.deviceId === me.deviceId &&
          ['running', 'awaiting_approval', 'stopping'].includes(a.status),
      ),
    )
    if (busy) refuse(409, 'device_busy')
    this.freshNonce(auth.nonce)
    task.attempts.push(attempt)
    task.activeAttemptId = attempt.id
    task.status = 'running'
    task.revision++
    return {
      ...shown,
      leaseGen: 1,
      leaseExpiresAt: this.iso(attempt.leaseExpiresAt),
      status: 'running',
      revision: task.revision,
      cursorSeq: 1,
    }
  }

  private freshNonce(nonce: Uint8Array) {
    if (this.nonces.has(hex(nonce))) refuse(401, 'invalid_token')
    this.nonces.add(hex(nonce))
  }

  private attempt(
    me: Person,
    task: FakeTask,
    id: string,
    part: string,
    input: Json,
    sent: { method: string; path: string; raw: string; headers: Headers },
  ): Json {
    const attempt = task.attempts.find((a) => a.id === id) ?? refuse(404, 'not_found')
    if (attempt.assigneeId !== me.accountId) refuse(403, 'forbidden')
    if (part === 'finish-manual') {
      strict(input, ['expectedRevision', 'event'])
      const event = this.check(me, task, input, TaskAction.finishManual)
      if (attempt.deviceId !== me.deviceId) refuse(403, 'device_not_allowed')
      if (task.status !== 'manual_active') refuse(409, 'team_conflict')
      attempt.status = task.status = 'pending_publish'
      return this.take(task, input, event)
    }
    const shown = () => ({
      attemptStatus: attempt.status,
      taskStatus: task.status,
      revision: task.revision,
    })
    if (part === 'stop') {
      strict(input, ['leaseGen', 'reasonCode'])
      if (['stopping', 'stopped'].includes(attempt.status)) return shown()
      if (!['running', 'awaiting_approval'].includes(attempt.status)) refuse(409, 'team_conflict')
      if (input.leaseGen !== undefined && input.leaseGen !== attempt.leaseGen)
        refuse(409, 'lease_expired')
      if (attempt.leaseExpiresAt <= this.now) refuse(409, 'lease_expired')
      this.askToStop(task, 'user_stop', 'assigned')
      task.revision++
      return shown()
    }
    const device = this.team.devices.get(sent.headers.get('yuyu-device')!.replaceAll('-', ''))
    if (!device || device.revoked) refuse(403, 'device_not_allowed')
    const [body, signature] = (sent.headers.get('yuyu-device-signature') ?? '').split('.')
    const proof = verifyDeviceRequest(
      this.project,
      this.team,
      { body: fromBase64(body), signature: fromBase64(signature) },
      { method: sent.method, path: sent.path, body: new TextEncoder().encode(sent.raw) },
      Math.floor(this.now / 1000),
    )
    if (sent.headers.get('yuyu-device') !== bytesToUuid(proof.device)) refuse(401, 'invalid_token')
    if (bytesToUuid(proof.device) !== attempt.deviceId) refuse(403, 'device_not_allowed')
    this.freshNonce(proof.nonce)
    if (part === 'stop-ack') {
      strict(input, ['stoppedLeaseGen', 'worktreePreserved', 'hasUncommittedChanges'])
      if (input.worktreePreserved !== true) refuse(400, 'invalid_request')
      if (attempt.status === 'stopped' && input.stoppedLeaseGen === attempt.leaseGen - 1)
        return shown()
      if (attempt.status === 'lost') refuse(409, 'lease_expired')
      if (attempt.status !== 'stopping') refuse(409, 'team_conflict')
      if (input.stoppedLeaseGen !== attempt.leaseGen - 1) refuse(409, 'lease_expired')
      if (attempt.leaseExpiresAt <= this.now) refuse(409, 'lease_expired')
      attempt.status = 'stopped'
      attempt.endedAt = this.iso()
      attempt.hasUncommittedChanges = input.hasUncommittedChanges as boolean
      task.status = task.stopTargetStatus!
      if (attempt.stopReason === 'reassigned') {
        task.assigneeId = task.pendingAssigneeId
        task.reviewerId = task.pendingReviewerId ?? task.reviewerId
      }
      if (task.status === 'canceled') task.closedAt = this.iso()
      task.activeAttemptId = task.pendingAssigneeId = task.pendingReviewerId = undefined
      task.stopTargetStatus = undefined
      task.revision++
      return shown()
    }
    const next = input.status as TeamTaskStatus
    const live = ['running', 'awaiting_approval'].includes(attempt.status)
    const inGrace = this.graceEndsAt !== null
    if (inGrace && this.graceEndsAt! <= this.now) {
      if (live) this.askToStop(task, 'reauth_expired', 'assigned')
      refuse(401, 'reauth_required')
    }
    if (inGrace && ['running', 'awaiting_approval'].includes(next)) refuse(401, 'reauth_required')
    const revoked = (reason = 'attempt_revoked') =>
      refuse(409, 'attempt_revoked', { action: 'stop', reason })
    if (['stopping', 'revoked'].includes(attempt.status)) revoked(attempt.stopReason)
    if (attempt.status === 'lost') refuse(409, 'lease_expired')
    if (part === 'lease') {
      strict(input, ['leaseGen'])
      if (!live) revoked('attempt_ended')
    } else {
      strict(input, ['leaseGen', 'reportSeq', 'status', 'reasonCode'])
      if ((input.reportSeq as number) <= attempt.reportSeq) return shown()
      if (!live) refuse(409, 'team_conflict')
    }
    if (input.leaseGen !== attempt.leaseGen) refuse(409, 'lease_expired')
    if (attempt.leaseExpiresAt <= this.now) refuse(409, 'lease_expired')
    if (part === 'lease') {
      const until = Math.min(this.now + 90_000, this.graceEndsAt ?? Infinity)
      attempt.leaseExpiresAt = until
      const { activations, teamWithdrawals, projectWithdrawals } = this.lists
      const hint = (version: number) => (version ? { version, digest: 'AAAA' } : undefined)
      const digests = { team: hint(teamWithdrawals), project: hint(projectWithdrawals) }
      return {
        leaseGen: attempt.leaseGen,
        leaseExpiresAt: this.iso(until),
        taskStatus: task.status,
        latestActivationVersion: activations,
        ...(digests.team || digests.project ? { latestWithdrawalDigests: digests } : {}),
        ...(inGrace
          ? {
              reauthRequired: true,
              graceEndsAt: this.iso(this.graceEndsAt!),
              graceReason: 'renewal_off_expiry',
            }
          : {}),
      }
    }
    attempt.reportSeq = input.reportSeq as number
    attempt.status = task.status = next
    // Only the end of a run is a new state of the task.
    if (next === 'pending_publish' || next === 'failed') {
      attempt.endedAt = this.iso()
      task.revision++
    }
    if (next === 'failed') {
      attempt.stopReason = 'adapter_error'
      task.activeAttemptId = undefined
    }
    return shown()
  }

  private deliver(me: Person, task: FakeTask, input: Json): Json {
    strict(input, ['id', 'attemptId', 'expectedRevision', 'event', 'object'])
    const event = this.check(me, task, input, TaskAction.deliver)
    const attempt = task.attempts.find((a) => a.id === input.attemptId)
    if (!attempt || attempt.id !== task.activeAttemptId) return refuse(409, 'attempt_ended')
    if (attempt.deviceId !== me.deviceId) refuse(403, 'device_not_allowed')
    if (!['pending_publish', 'manual_active'].includes(task.status)) refuse(409, 'team_conflict')
    const id = input.id as string
    if (bytesToUuid(event.object!.id) !== id) refuse(400, 'invalid_event')
    if (bytesToUuid(event.attempt!) !== attempt.id) refuse(400, 'invalid_event')
    const deliveryNo = task.deliveries.length + 1
    task.deliveries.push({ id, deliveryNo, attemptId: attempt.id, status: 'pending_review' })
    attempt.status = 'published'
    task.status = 'pending_review'
    task.activeAttemptId = undefined
    return this.take(task, input, event, input.object as Json, { deliveryId: id, deliveryNo })
  }

  /** Who signed a step, by name. */
  signer(step: { body: string }): string | undefined {
    const author = (decode(fromBase64(step.body)) as Map<number, unknown>).get(10) as Uint8Array
    const account = this.team.devices.get(hex(author))?.account
    return account && this.byAccount(account)?.name
  }
}

function strict(input: Json, allowed: string[]) {
  const unknown = Object.keys(input).filter((name) => !allowed.includes(name))
  if (unknown.length) refuse(400, 'invalid_request', { message: unknown.join(' ') })
}

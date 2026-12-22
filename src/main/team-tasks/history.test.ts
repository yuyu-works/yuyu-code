import { beforeAll, describe, expect, it, vi } from 'vitest'
import { bytesToHex as hex, randomBytes } from '@noble/hashes/utils.js'
import { objectDigest } from '@shared/team-crypto/object'
import {
  sealTaskObject,
  signTaskEvent,
  TaskAction,
  taskEventHash,
  TaskObject,
  type TaskEvent,
  type TaskObjectType,
} from '@shared/team-crypto/tasks'
import { fromBase64, generateUuidV4, uuidToBytes as bytes } from '@shared/teams'
import { encodeTaskPayload, type TaskPayloads } from '@shared/teams/task-payloads'
import {
  generationAfter,
  lostSources,
  openObject,
  receiveObject,
  receiveStep,
  resumeHistory,
  type TaskHistory,
  type TaskObjectRecord,
} from './history'
import { TaskWorld } from './testing'

// Every step here is signed, receipted and checked for real.
vi.setConfig({ testTimeout: 30_000 })

const { create, updateContent, assign, claim, reject, reassign, cancel, deliver, accept } =
  TaskAction
const { startManual, release, reconfirm, finishManual } = TaskAction
const giveBack = TaskAction.return

const newId = () => bytes(generateUuidV4())
const ref = (type: TaskObjectType, id = newId(), version = 1) => ({
  object: { type, id, version, digest: randomBytes(32) },
})

/** A task whose steps are signed by whoever takes them, at the newest heads. */
class Chain {
  readonly task = newId()
  readonly records: Array<{ body: Uint8Array; account: string }> = []
  history: TaskHistory | null = null

  constructor(readonly world: TaskWorld) {}

  account(who: string) {
    return bytes(this.world.who(who).accountId)
  }
  content(version: number) {
    return ref(TaskObject.content, this.task, version)
  }
  sign(who: string, action: number, more: Partial<TaskEvent> = {}) {
    const { world, history } = this
    const last = history?.steps.at(-1)?.head
    const event: TaskEvent = {
      instance: bytes(world.instanceId),
      team: bytes(world.teamId),
      project: bytes(world.projectId),
      task: this.task,
      seq: (last?.[0] ?? 0) + 1,
      previous: last?.[1],
      action,
      expectedRevision: history?.revision ?? 0,
      assignmentGen: history ? generationAfter(action, history.generation) : 1,
      author: bytes(world.who(who).deviceId),
      teamHead: world.team.head!,
      projectHead: world.project.head!,
      time: 1_800_000_000,
      ...more,
    }
    return signTaskEvent(event, world.who(who).keys.seed)
  }
  receive(signed: ReturnType<Chain['sign']>, receipt?: Uint8Array): TaskHistory {
    const { world, history, task } = this
    const states = { team: world.teamStates, project: world.projectStates }
    const seq = (history?.steps.length ?? 0) + 1
    const given = receipt ?? world.receipt(task, [seq, taskEventHash(signed.body)])
    return receiveStep(states, task, history, signed, given, world.receiptKeys)
  }
  add(who: string, action: number, more?: Partial<TaskEvent>): this {
    const signed = this.sign(who, action, more)
    this.history = this.receive(signed)
    this.records.push({ body: signed.body, account: this.history.steps.at(-1)!.account })
    return this
  }
  refuse(code: string, who: string, action: number, more?: Partial<TaskEvent>) {
    const signed = this.sign(who, action, more)
    expect(() => this.receive(signed), `${who} ${action}`).toThrow(code)
  }
  lost() {
    const { team, project } = this.world
    return lostSources(this.history!, team, project).map((step) => step.event.action)
  }
}

let world: TaskWorld
beforeAll(async () => {
  world = await TaskWorld.create('ann', 'ben')
})
/** Created by a lead and given to ann, with ben as its reviewer. */
function given(): Chain {
  const chain = new Chain(world)
  return chain
    .add('lead', create, chain.content(1))
    .add('lead', assign, { assignee: chain.account('ann'), reviewer: chain.account('ben') })
}

describe('the signed steps of a task', () => {
  it('follows a task to its acceptance, and resumes from the saved steps alike', () => {
    const chain = given()
    const attempt = newId()
    const first = ref(TaskObject.delivery)
    const second = ref(TaskObject.delivery)
    chain
      .add('ann', deliver, { attempt, ...first })
      .add('ben', giveBack, { delivery: first.object.id, ...ref(TaskObject.review) })
      .add('ann', deliver, { attempt, ...second })
    expect(chain.history).toMatchObject({
      revision: 5,
      generation: 3,
      assignee: hex(chain.account('ann')),
      openDelivery: hex(second.object.id),
      accepted: false,
    })
    chain.add('ben', accept, { delivery: second.object.id, ...ref(TaskObject.review) })
    expect(chain.history!.accepted).toBe(true)
    expect(resumeHistory(chain.task, chain.records)).toEqual(chain.history)
    chain.refuse('chain_conflict', 'lead', cancel)
  })

  it('refuses a step whose author may not take it', () => {
    const chain = given()
    const attempt = newId()
    chain.refuse('commit_forbidden', 'ben', updateContent, chain.content(2))
    chain.refuse('commit_forbidden', 'ben', reject)
    chain.refuse('commit_forbidden', 'ben', startManual, { attempt })
    chain.refuse('commit_forbidden', 'ben', deliver, { attempt, ...ref(TaskObject.delivery) })
    chain.refuse('commit_forbidden', 'ann', reassign, { assignee: chain.account('ben') })
    chain.refuse('commit_forbidden', 'ben', claim, { assignee: chain.account('ann') })
    chain.add('ann', startManual, { attempt })
    chain.refuse('commit_forbidden', 'ben', finishManual, { attempt })
    chain.refuse('commit_forbidden', 'ann', finishManual, { attempt: newId() })
    const sent = ref(TaskObject.delivery)
    chain.add('ann', deliver, { attempt, ...sent })
    const verdict = { delivery: sent.object.id, ...ref(TaskObject.review) }
    chain.refuse('commit_forbidden', 'ann', accept, verdict)
  })

  it('refuses a step that does not follow from the ones before it', () => {
    const chain = given()
    const before = chain.sign('lead', cancel)
    chain.refuse('chain_conflict', 'lead', updateContent, chain.content(3))
    chain.refuse('chain_conflict', 'lead', release, { assignmentGen: 2 })
    chain.refuse('chain_conflict', 'lead', cancel, { expectedRevision: 1 })
    chain.refuse('chain_conflict', 'lead', cancel, { task: newId() })
    chain.refuse('chain_conflict', 'lead', cancel, { previous: randomBytes(32) })
    chain.refuse('chain_conflict', 'lead', reconfirm, { contentDigest: randomBytes(32) })
    const verdict = { delivery: newId(), ...ref(TaskObject.review) }
    chain.refuse('chain_conflict', 'lead', accept, verdict)
    // The server raises both on its own: with each state of a run, and when a member leaves.
    chain.add('lead', release, { expectedRevision: 9, assignmentGen: 7 })
    expect(chain.history).toMatchObject({ revision: 10, generation: 7, assignee: null })
    expect(() => chain.receive(before)).toThrow('chain_conflict')
    const wrong = world.receipt(chain.task, [chain.history!.steps.length + 1, randomBytes(32)])
    expect(() => chain.receive(chain.sign('lead', cancel), wrong)).toThrow('invalid_receipt')
  })

  it('waits for the chains when a step names a head that was not read yet', async () => {
    const later = await TaskWorld.create('ann')
    const chain = new Chain(later)
    const signed = chain.sign('lead', create, chain.content(1))
    const receipt = later.receipt(chain.task, [1, taskEventHash(signed.body)])
    const receive = (project: TaskWorld['projectStates']) => {
      const states = { team: later.teamStates, project }
      return receiveStep(states, chain.task, null, signed, receipt, later.receiptKeys)
    }
    const behind = new Map([...later.projectStates].slice(0, -1))
    expect(() => receive(behind)).toThrow('sync_required')
    expect(receive(later.projectStates).steps).toHaveLength(1)
  })

  it('names the steps whose authors have lost the right to them until a lead steps in', async () => {
    const own = await TaskWorld.create('ann', 'ben', 'cat')
    await own.setRole('ben', 'lead')
    const chain = new Chain(own)
    chain
      .add('cat', create, chain.content(1))
      .add('ben', assign, { assignee: chain.account('ann') })
      .add('ann', startManual, { attempt: newId() })
    expect(chain.lost()).toEqual([])
    await own.setRole('ben', 'member')
    expect(chain.lost()).toEqual([assign])
    await own.leaveProject('cat')
    expect(chain.lost()).toEqual([create, assign])
    // Neither coming back nor leading again brings back the right to what was signed before.
    await own.setRole('cat', 'member')
    await own.setRole('ben', 'lead')
    expect(chain.lost()).toEqual([create, assign])
    const { digest } = chain.history!.content
    chain.add('lead', reconfirm, { assignee: chain.account('ann'), contentDigest: digest })
    expect(chain.lost()).toEqual([])
    await own.revokeDevice('ann')
    expect(chain.lost()).toEqual([])
  })

  it('takes new words from who made the task, and from others only while they lead', async () => {
    const own = await TaskWorld.create('ann', 'ben')
    await own.setRole('ann', 'lead')
    await own.setRole('ben', 'lead')
    const chain = new Chain(own)
    chain.add('ann', create, chain.content(1)).add('ann', updateContent, chain.content(2))
    await own.setRole('ann', 'member')
    expect(chain.lost()).toEqual([])
    chain.add('ben', updateContent, chain.content(3))
    expect(chain.lost()).toEqual([])
    await own.setRole('ben', 'member')
    expect(chain.lost()).toEqual([updateContent])
  })
})

describe('the text of a step', () => {
  type Sealed = { more: Partial<TaskEvent>; record: TaskObjectRecord }
  function seal<T extends keyof TaskPayloads>(
    who: string,
    type: T,
    id: Uint8Array,
    value: TaskPayloads[T],
  ): Sealed {
    const { keys, deviceId } = world.who(who)
    const key = fromBase64(world.keys[String(world.project.epoch)])
    const plain = encodeTaskPayload(type, value)
    const to = { type, id, version: 1 }
    const sealed = sealTaskObject(
      to,
      world.project,
      world.team,
      bytes(deviceId),
      keys.seed,
      key,
      plain,
    )
    const { body: header, ciphertext, signature } = sealed
    const record = { header, ciphertext, signature }
    const digest = objectDigest(header, ciphertext)
    return { more: { object: { ...to, digest } }, record }
  }
  const states = () => ({ team: world.teamStates, project: world.projectStates })
  const keyOf = (epoch: number) => {
    const key = world.keys[String(epoch)]
    return key ? fromBase64(key) : undefined
  }

  it('opens only when it is the one its step was signed for, and says the same', () => {
    const chain = given()
    const attempt = newId()
    const repositories: [] = []
    const note = { summary: 'Done', tests: null, unfinished: null, repositories }
    const id = newId()
    const claimed = seal('ann', 18, id, { ...note, attemptNo: 1, manual: true })
    chain.add('ann', deliver, { attempt, ...claimed.more })
    const step = chain.history!.steps.at(-1)!
    receiveObject(states(), step, claimed.record)
    // It says that the member worked by hand, and no such attempt was ever started.
    expect(() => openObject(chain.history!, step, claimed.record, keyOf)).toThrow('invalid_object')
    expect(openObject(chain.history!, step, claimed.record, () => undefined)).toBeNull()

    const other = seal('ann', 18, id, { ...note, attemptNo: 1, manual: false })
    expect(() => receiveObject(states(), step, other.record)).toThrow('invalid_object')
    const signature = Uint8Array.from(claimed.record.signature)
    signature[0] ^= 1
    expect(() => receiveObject(states(), step, { ...claimed.record, signature })).toThrow(
      'invalid_signature',
    )

    const deliveryId = generateUuidV4()
    const verdict = seal('ben', 19, newId(), { deliveryId, verdict: 'accepted', comment: null })
    chain.add('ben', giveBack, { delivery: id, ...verdict.more })
    const judged = chain.history!.steps.at(-1)!
    receiveObject(states(), judged, verdict.record)
    expect(() => openObject(chain.history!, judged, verdict.record, keyOf)).toThrow(
      'invalid_object',
    )
  })
})

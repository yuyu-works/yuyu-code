// A workflow task that waits for the user, from the agent host's message to the pushes: its step's
// session has no request, so nothing but the task itself says how long the notice applies.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pushedAttention } from '@shared/attention'
import type { HostActivityFollowTask, HostToMain } from '@shared/host-control'
import { DEFAULT_CHOICES, LIVE_ACTIVITY_V2, type DevicePush } from '@shared/remote/push'
import { parseAttention, parseHostActivity } from './notifications'
import { Notifier, type NotifierOptions, type PushJob } from './notifier'
import { withoutActions } from './push-sender'

type TaskMessage = Extract<HostToMain, { kind: 'task-needs-you' | 'task-ended' }>

const phone = (choices: Partial<DevicePush['choices']> = {}): { id: string; push: DevicePush } => ({
  id: 'phone',
  push: {
    target: {
      apns: { token: 'a1'.repeat(32), environment: 'sandbox' },
      activity: { start: 'b2'.repeat(32), version: LIVE_ACTIVITY_V2 },
    },
    choices: { ...DEFAULT_CHOICES, onlyAway: false, ...choices },
  },
})

const needsYou = (over: Partial<TaskMessage> = {}): TaskMessage => ({
  type: 'host:attention',
  kind: 'task-needs-you',
  taskId: 't1',
  sessionId: 'step',
  title: 'Fix login needs you',
  body: 'Review · Ship a change',
  ...over,
})

const ended = (over: Partial<TaskMessage> = {}): TaskMessage =>
  needsYou({
    kind: 'task-ended',
    title: 'Fix login is done',
    body: 'Ship a change · 3 steps',
    ...over,
  })

describe('A workflow task that needs the user', () => {
  let jobs: PushJob[]
  let notifier: Notifier

  const start = (options: Partial<NotifierOptions> = {}): void => {
    jobs = []
    notifier = new Notifier({
      devices: () => [phone()],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 1000,
      ...options,
    })
  }
  const tell = (message: TaskMessage): void => {
    const pushed = pushedAttention(message)
    const attention = pushed && parseAttention(pushed)
    if (attention) notifier.attention(attention)
  }
  /** The host's next snapshot, with the tasks that run and whether each still needs the user. */
  const snapshot = (tasks: Record<string, Partial<HostActivityFollowTask>>): void => {
    const entries = Object.entries(tasks).map(
      ([id, task]) => [id, { title: id, status: 'running', ...task }] as const,
    )
    const activity = parseHostActivity({
      running: [],
      error: [],
      ended: [],
      limit: null,
      waitingMeta: {},
      follow: { bySession: {}, tasks: Object.fromEntries(entries) },
    })
    notifier.setActivity(activity!)
  }
  const pass = (ms = 1500): void => void vi.advanceTimersByTime(ms)
  const alerts = () => jobs.filter((job) => job.type === 'alert')
  const withdrawn = () => jobs.filter((job) => job.type === 'background')

  beforeEach(() => {
    vi.useFakeTimers()
    start()
  })
  afterEach(() => {
    notifier.stop()
    vi.useRealTimers()
  })

  it('is told once, though no request waits in the session of its step', () => {
    tell(needsYou())
    snapshot({ t1: { needsYou: true, told: true } })
    pass()
    expect(alerts()).toMatchObject([
      {
        subject: 'task:t1',
        title: 'Fix login needs you',
        event: { kind: 'permission', sessionId: 'step', taskId: 't1' },
      },
    ])
    expect(notifier.isJobValid(alerts()[0]!)).toBe(true)
    // No request can be answered from it, and no Live Activity counts one.
    expect(alerts()[0]!.event).not.toHaveProperty('requestId')
    expect(jobs.filter((job) => job.type === 'activity')).toEqual([])
  })

  it('stays while requests of other sessions come and go', () => {
    notifier.setWaiting({ other: ['r1'] })
    tell(needsYou())
    notifier.setWaiting({})
    pass()
    expect(alerts()).toHaveLength(1)
    notifier.setWaiting({ other: ['r2'] })
    notifier.setWaiting({})
    notifier.seen('step')
    pass()
    expect(withdrawn()).toEqual([])
    expect(notifier.isJobValid(alerts()[0]!)).toBe(true)
  })

  it.each([
    ['goes on', { t1: {} }],
    ['ends', { t1: { status: 'done' as const } }],
    ['is archived or cancelled', { t2: {} }],
  ])('is taken back once the task %s', (_, tasks) => {
    tell(needsYou())
    snapshot({ t1: { told: true } })
    pass()
    snapshot(tasks)
    expect(withdrawn()).toEqual([
      {
        deviceId: 'phone',
        subject: 'task:t1',
        type: 'background',
        event: { kind: 'withdraw', sessionId: 't1' },
      },
    ])
    expect(notifier.isJobValid(alerts()[0]!)).toBe(false)
    snapshot(tasks)
    expect(withdrawn()).toHaveLength(1)
  })

  it('is not told when the user dealt with it at once', () => {
    tell(needsYou())
    snapshot({ t1: {} })
    pass()
    expect(jobs).toEqual([])
  })

  it('does not go by a snapshot from before it needed the user', () => {
    snapshot({ t1: {} })
    tell(needsYou())
    pass()
    expect(alerts()).toHaveLength(1)
  })

  it('is told anew when another step needs the user', () => {
    tell(needsYou())
    snapshot({ t1: { told: true } })
    pass()
    snapshot({ t1: {} })
    tell(needsYou({ sessionId: 'step2', body: 'Release · Ship a change' }))
    snapshot({ t1: { told: true } })
    pass()
    expect(alerts().map((job) => job.event)).toMatchObject([
      { sessionId: 'step' },
      { sessionId: 'step2' },
    ])
    expect(notifier.isJobValid(alerts()[0]!)).toBe(false)
    expect(notifier.isJobValid(alerts()[1]!)).toBe(true)
  })

  it('checks each device request switch again while a workflow alert retries', () => {
    const first = phone()
    const second = { ...phone(), id: 'other' }
    start({ devices: () => [first, second] })
    tell(needsYou())
    pass()
    first.push.choices.permission = false
    notifier.deviceChanged()
    expect(alerts().map((job) => [job.deviceId, notifier.isJobValid(job)])).toEqual([
      ['phone', false],
      ['other', true],
    ])
  })

  it('waits until the user leaves the computer, for a device that wants that', () => {
    start({ devices: () => [phone({ onlyAway: true })] })
    notifier.setPresent(true)
    tell(needsYou())
    tell(needsYou({ taskId: 't2', sessionId: 'other', title: 'Write docs needs you' }))
    snapshot({ t1: { told: true }, t2: { told: true } })
    pass()
    expect(alerts()).toEqual([])
    snapshot({ t1: { told: true }, t2: {} })
    notifier.setPresent(false)
    pass()
    expect(alerts().map((job) => job.subject)).toEqual(['task:t1'])
    // Coming back and leaving again says nothing new.
    notifier.setPresent(true)
    notifier.setPresent(false)
    pass()
    expect(alerts()).toHaveLength(1)
  })

  it('keeps apart from a request in the session of the same step', () => {
    tell(needsYou())
    snapshot({ t1: { told: true } })
    notifier.attention(
      parseAttention({
        kind: 'permission',
        sessionId: 'step',
        title: 'Fix login',
        body: 'Run tests',
        request: { id: 'r1' },
      })!,
    )
    notifier.setWaiting({ step: ['r1'] })
    pass()
    expect(alerts().map((job) => job.subject)).toEqual(['task:t1', 'step'])
    notifier.setWaiting({})
    expect(withdrawn().map((job) => job.subject)).toEqual(['step'])
    snapshot({ t1: {} })
    expect(withdrawn().map((job) => job.subject)).toEqual(['step', 'task:t1'])
  })

  it('goes by the switch for requests, and not to a device that shows the step', () => {
    start({ devices: () => [phone({ permission: false })] })
    tell(needsYou())
    pass()
    expect(jobs).toEqual([])
    start({ showing: (_, sessionId) => sessionId === 'step' })
    tell(needsYou())
    pass()
    expect(jobs).toEqual([])
  })

  it('names the task when it ended, as the turn of its last step', () => {
    tell(ended())
    pass()
    expect(alerts()).toMatchObject([
      { subject: 'step', event: { kind: 'turn-ended', sessionId: 'step', taskId: 't1' } },
    ])
    notifier.seen('step')
    expect(withdrawn()).toMatchObject([{ subject: 'step' }])
  })

  it('names the task to a device that hides what notifications say', () => {
    tell(needsYou())
    tell(ended({ taskId: 't2', sessionId: 'last' }))
    pass()
    expect(alerts().map((job) => withoutActions(job.event))).toEqual([
      { kind: 'permission', sessionId: 'step', taskId: 't1' },
      { kind: 'turn-ended', sessionId: 'last', taskId: 't2' },
    ])
  })
})

describe('pushedAttention', () => {
  it('sends nothing for a task none of whose steps has a session', () => {
    expect(pushedAttention(needsYou({ sessionId: undefined }))).toBeNull()
  })

  it('passes a session’s own message on as it is', () => {
    const message = {
      type: 'host:attention',
      kind: 'permission',
      sessionId: 's1',
      title: 'Chat',
      body: 'Run tests',
    } as const
    expect(pushedAttention(message)).toBe(message)
    expect(parseAttention(message)).not.toHaveProperty('taskId')
  })

  it.each([42, '', 'x'.repeat(201)])('reads no task from %s', (ofTask) => {
    const pushed = { ...pushedAttention(needsYou())!, ofTask }
    expect(parseAttention(pushed)).not.toHaveProperty('taskId')
  })
})

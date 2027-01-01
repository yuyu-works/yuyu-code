import type { ExpiryItem } from '@shared/subscription-expiry'
import {
  requestMessage,
  requestParts,
  requestText,
  workRequestAttention,
} from '../agent-host/attention'
import { expiryMessage } from '../agent-host/subscription-notices'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostActivitySnapshot } from '@shared/host-control'
import {
  DEFAULT_CHOICES,
  LIVE_ACTIVITY_V1,
  LIVE_ACTIVITY_V2,
  type DevicePush,
} from '@shared/remote/push'
import { parseAttention } from './notifications'
import { AWAY_CATCHUP_MAX_AGE_MS, Notifier, STALE_TURN_ALERT_MS, type PushJob } from './notifier'
import { withoutActions } from './push-sender'

const TOKEN = 'a1'.repeat(32)
const START_TOKEN = 'b2'.repeat(32)
const UPDATE_TOKEN = 'c3'.repeat(32)

const EMPTY_ACTIVITY: HostActivitySnapshot = {
  running: [],
  error: [],
  ended: [],
  limit: null,
  waitingMeta: {},
}

function makeDevice(
  overrides: Partial<DevicePush> = {},
  id = 'phone',
): { id: string; push: DevicePush } {
  return {
    id,
    push: {
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
      choices: { ...DEFAULT_CHOICES, onlyAway: false },
      ...overrides,
    },
  }
}

describe('Side chat notifications', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const sideRequest = {
    kind: 'permission',
    sessionId: 'parent',
    sideSessionId: 'side',
    title: 'Chat',
    body: 'Run tests',
  }

  it.each([
    { visible: ['parent'], alerts: 1 },
    { visible: ['parent', 'other'], alerts: 1 },
    { visible: ['parent', 'side'], alerts: 0 },
  ])('checks the side chat itself when showing $visible', ({ visible, alerts }) => {
    vi.useFakeTimers()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [makeDevice()],
      showing: (_, id) => visible.includes(id),
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })
    notifier.attention(parseAttention(sideRequest)!)
    notifier.setWaiting({ side: ['req'] })
    vi.advanceTimersByTime(20)
    const sent = jobs.filter((job) => job.type === 'alert')
    expect(sent).toHaveLength(alerts)
    if (alerts) {
      const alert = sent[0]!
      const target = { kind: 'permission', sessionId: 'parent', sideSessionId: 'side' }
      expect(alert.subject).toBe('side')
      expect(alert.event).toEqual(target)
      expect(withoutActions(alert.event)).toEqual(target)
      expect(notifier.isJobValid(alert)).toBe(true)
      notifier.setWaiting({ parent: ['req'] })
      expect(notifier.isJobValid(alert)).toBe(false)
    }
    notifier.stop()
  })

  it('never offers a direct answer for a side chat on its parent notification', () => {
    const parsed = parseAttention({
      ...sideRequest,
      request: { id: 'req', allow: { optionId: 'once', name: 'Allow' } },
    })
    expect(parsed).toMatchObject(sideRequest)
    expect(parsed).not.toHaveProperty('requestId')
    expect(parsed).not.toHaveProperty('actions')
  })
})

describe('Notifier reminders', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the destination and both command actions in a legacy phone alert', () => {
    vi.useFakeTimers()
    const jobs: PushJob[] = []
    const phone = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, version: LIVE_ACTIVITY_V1 },
      },
    })
    const notifier = new Notifier({
      devices: () => [phone],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })
    const [title, body, request, , meta] = workRequestAttention(
      {
        id: 'card',
        kind: 'bot_work_request',
        workSessionId: 'work',
        workSessionTitle: 'Check',
        workAgentId: 'codex',
        workHostId: 'studio',
        workHostName: 'Studio',
        workProjectPath: '/app',
        toolTitle: 'Run',
        toolKind: 'execute',
        locations: [],
        rawInput: 'pwd',
        commandInput: JSON.stringify({ command: 'pwd', cwd: '/app/sub' }),
        permission: {
          requestId: 'forwarded',
          options: [
            { id: 'once', name: 'Allow', kind: 'allow_once' },
            { id: 'no', name: 'Deny', kind: 'reject_once' },
          ],
        },
        permissionResult: null,
        after: null,
      },
      'Main',
    )
    notifier.attention(
      parseAttention({ kind: 'permission', sessionId: 'chat', title, body, request, ...meta })!,
    )
    notifier.setWaiting({ chat: ['forwarded'] })
    vi.advanceTimersByTime(100)
    expect(jobs.find((job) => job.type === 'alert')).toMatchObject({
      title: 'Studio · /app/sub · Main',
      body: expect.stringContaining('pwd'),
      event: {
        sessionId: 'chat',
        requestId: 'forwarded',
        actions: { allow: { optionId: 'once' }, deny: { optionId: 'no' } },
      },
    })
    notifier.stop()
  })

  it('only pushes protected command text to notifications and live activities', () => {
    vi.useFakeTimers()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [makeDevice()],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })
    const permission = {
      requestId: 'req',
      options: [{ id: 'once', name: 'Allow', kind: 'allow_once' as const }],
    }
    const rawInput = "env PKG_AUTH='hidden 中文' curl --token hidden\npwd"
    const tool = {
      id: 't',
      kind: 'tool',
      toolKind: 'execute',
      status: 'pending',
      title: rawInput,
      rawInput,
      locations: [],
      content: [],
      permission,
      permissionResult: null,
    } satisfies import('@shared/thread').ToolEntry
    const message = requestMessage(tool, '/repo')
    const parts = requestParts(tool, '/repo')
    notifier.attention(
      parseAttention({
        kind: 'permission',
        sessionId: 's',
        requestId: permission.requestId,
        title: 'Session',
        body: requestText(tool, '/repo'),
        parts,
        bodyTemplate: typeof message === 'string' ? undefined : message,
        front: { any: false, local: false, devices: [] },
      })!,
    )
    notifier.setWaiting({ s: ['req'] })
    vi.advanceTimersByTime(100)
    for (const type of ['alert', 'activity']) {
      const sent = jobs.filter((job) => job.type === type)
      expect(sent.length).toBeGreaterThan(0)
      expect(JSON.stringify(sent)).not.toContain('hidden')
    }
  })

  it('follows the switch of requests, waits while the user is away long, and goes once handled', () => {
    vi.useFakeTimers()
    const base = { ...DEFAULT_CHOICES, turnEnded: false, onlyAway: false }
    const on = makeDevice({ choices: { ...base, permission: true } }, 'on')
    const off = makeDevice({ choices: { ...base, permission: false, turnEnded: true } }, 'off')
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [on, off],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })
    notifier.attention(
      parseAttention({
        kind: 'turn-ended',
        sessionId: 's1',
        reminder: { id: 'r1' },
        title: 'Time to look',
        body: '',
        front: { any: true, local: true, devices: [] },
      })!,
    )
    vi.advanceTimersByTime(20)
    expect(jobs).toMatchObject([{ deviceId: 'on', subject: 'reminder:s1', type: 'alert' }])
    vi.advanceTimersByTime(STALE_TURN_ALERT_MS + 1)
    expect(notifier.isJobValid(jobs[0]!)).toBe(true)
    notifier.seen('s1')
    expect(jobs.at(-1)).toMatchObject({ event: { kind: 'withdraw', sessionId: 's1' } })
    expect(notifier.isJobValid(jobs[0]!)).toBe(false)
  })
})

describe('Notifier plan limit recipients', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function phone(id: string, account: string | null) {
    const device = makeDevice({}, id)
    device.push.choices.planLimits = true
    device.push.target!.activity!.update = UPDATE_TOKEN
    return { ...device, account, registration: Symbol() }
  }

  function setup(...devices: ReturnType<typeof phone>[]) {
    vi.useFakeTimers()
    const host = { account: 'one' as string | null }
    const jobs: PushJob[] = []
    const options = {
      account: () => host.account,
      devices: () => devices,
      showing: () => false,
      send: (job: PushJob) => jobs.push(job),
      mergeMs: 10,
    }
    const notifier = new Notifier(options)
    function pause(pausedAt: number | undefined, pausedSessions = 1) {
      notifier.setActivity({
        ...EMPTY_ACTIVITY,
        limit: {
          limitAccount: host.account ?? undefined,
          agentId: 'codex',
          label: 'Window',
          planLabel: 'Vendor',
          pausedSessions,
          pausedAt,
        },
      })
    }
    function report() {
      notifier.attention({
        kind: 'plan-limit',
        agentId: 'codex',
        limitKey: 'codex:vendor:window',
        limitLevel: 'reached',
        title: 'Limit reached',
        body: '',
        inFront: false,
        devices: [],
      })
      pause(Date.now())
    }
    function flush() {
      vi.advanceTimersByTime(20)
      return jobs.splice(0).filter((job) => {
        if (job.type !== 'activity' || job.action !== 'end') return true
        expect(job.payload).toBeUndefined()
        return false
      })
    }
    return { host, notifier, report, pause, flush }
  }

  it('keeps quota alerts and Live Activity updates on the signed-in account', () => {
    const old = phone('old', 'one')
    const current = phone('current', 'two')
    const { host, notifier, report, flush } = setup(old, current, phone('unknown', null))
    host.account = 'two'
    report()
    const jobs = flush()
    expect(jobs).toMatchObject([
      { deviceId: 'current', type: 'alert', event: { kind: 'plan-limit' } },
      { deviceId: 'current', type: 'activity', action: 'update', payload: { kind: 'limit' } },
    ])
    expect(jobs.every((job) => notifier.isJobValid(job))).toBe(true)
    current.account = null
    expect(jobs.some((job) => notifier.isJobValid(job))).toBe(false)
    current.account = 'two'
    host.account = null
    expect(jobs.some((job) => notifier.isJobValid(job))).toBe(false)
    host.account = 'one'
    current.account = 'one'
    notifier.deviceChanged()
    expect(flush()).toEqual([])
    expect(jobs.some((job) => notifier.isJobValid(job))).toBe(false)
    notifier.stop()
  })

  it('rejects foreign and unowned pauses on the first report after a restart', () => {
    const { notifier, flush } = setup(phone('phone', 'one'))
    const limit = { agentId: 'codex', label: 'Window', pausedAt: Date.now(), pausedSessions: 1 }
    notifier.setActivity({ ...EMPTY_ACTIVITY, limit: { ...limit, limitAccount: 'two' } })
    expect(flush()).toEqual([])
    notifier.setActivity({ ...EMPTY_ACTIVITY, limit })
    expect(flush()).toEqual([])
    notifier.setActivity({ ...EMPTY_ACTIVITY, limit: { ...limit, limitAccount: 'one' } })
    expect(flush()).toMatchObject([{ payload: { kind: 'limit', pausedSessions: 1 } }])
    notifier.stop()
  })

  it('does not reassign pending limits when the host and phone switch accounts together', () => {
    const device = phone('phone', 'one')
    const { host, notifier, report, flush } = setup(device)
    report()
    host.account = 'two'
    device.account = 'two'
    notifier.deviceChanged()
    expect(flush()).toEqual([])
    report()
    expect(flush()).toHaveLength(2)
    notifier.stop()
  })

  it('never replays unowned limits after sign-in and keeps other alerts working', () => {
    const device = phone('phone', null)
    const { host, notifier, report, flush } = setup(device)
    host.account = null
    report()
    notifier.attention({
      kind: 'error',
      sessionId: 'session',
      title: 'Error',
      body: '',
      inFront: false,
      devices: [],
    })
    expect(flush()).toMatchObject([{ type: 'alert', event: { kind: 'error' } }])
    host.account = 'one'
    device.account = 'one'
    notifier.deviceChanged()
    expect(flush()).toEqual([])
    notifier.stop()
  })

  it('keeps the original owner when another snapshot repeats a pause after a switch', () => {
    const device = phone('phone', 'one')
    const { host, notifier, pause, flush } = setup(device)
    const at = Date.now()
    pause(at)
    const [update] = flush()
    expect(update).toMatchObject({ type: 'activity', payload: { kind: 'limit' } })
    host.account = 'two'
    device.account = 'two'
    pause(at)
    expect(flush()).toEqual([])
    pause(Date.now())
    expect(flush()).toMatchObject([{ type: 'activity', payload: { kind: 'limit' } }])
    expect(notifier.isJobValid(update!)).toBe(false)
    notifier.stop()
  })

  it('does not assign a hidden older pause to the next account after an archive', () => {
    const device = phone('phone', 'one')
    const { host, notifier, pause, flush } = setup(device)
    const latest = Date.now()
    pause(latest, 2)
    expect(flush()).toMatchObject([{ payload: { kind: 'limit', pausedSessions: 2 } }])
    host.account = 'two'
    device.account = 'two'
    pause(latest - 1000)
    expect(flush()).toEqual([])
    notifier.setActivity(EMPTY_ACTIVITY)
    pause(latest)
    expect(flush()).toEqual([])
    pause(Date.now())
    expect(flush()).toMatchObject([{ payload: { kind: 'limit' } }])
    pause(latest - 1000)
    expect(flush()).toEqual([])
    notifier.stop()
  })

  it('does not count the previous account in a new pause after switching', () => {
    const device = phone('phone', 'one')
    const { host, notifier, pause, flush } = setup(device)
    pause(Date.now())
    flush()
    vi.advanceTimersByTime(10 * 60_000)
    host.account = 'two'
    device.account = 'two'
    pause(Date.now(), 2)
    const [job] = flush()
    expect(job).toMatchObject({ payload: { kind: 'limit' } })
    if (job?.type !== 'activity' || job.payload?.kind !== 'limit') throw new Error('Missing pause')
    expect(job.payload.pausedSessions).toBeUndefined()
    vi.advanceTimersByTime(21 * 60_000)
    device.registration = Symbol()
    notifier.deviceChanged()
    const [refreshed] = flush()
    expect(refreshed).toMatchObject({ payload: { kind: 'limit' } })
    expect(refreshed).not.toHaveProperty('payload.pausedSessions')
    notifier.stop()
  })

  it('allows an older pause on the same account but never adopts an undated one', () => {
    const device = phone('phone', 'one')
    const { notifier, pause, flush } = setup(device)
    const latest = Date.now()
    pause(latest, 2)
    flush()
    pause(latest - 1000)
    expect(flush()).toMatchObject([{ payload: { kind: 'limit', pausedAt: latest - 1000 } }])
    pause(undefined)
    expect(flush()).toEqual([])
    notifier.stop()
  })

  it('drops old quota jobs on re-registration and honors the current switches', () => {
    const device = phone('phone', 'one')
    const { notifier, report, flush } = setup(device)
    report()
    const jobs = flush()
    expect(jobs).toHaveLength(2)
    device.push.choices.planLimits = false
    expect(jobs.some((job) => notifier.isJobValid(job))).toBe(false)
    device.push.choices.planLimits = true
    device.registration = Symbol()
    notifier.deviceChanged()
    expect(jobs.some((job) => notifier.isJobValid(job))).toBe(false)
    expect(flush()).toMatchObject([{ type: 'activity', payload: { kind: 'limit' } }])
    report()
    device.push.choices.planLimits = false
    expect(flush()).toEqual([])
    device.push.choices.planLimits = true
    device.push.choices.liveActivityProgress = false
    report()
    expect(flush()).toMatchObject([{ type: 'alert', event: { kind: 'plan-limit' } }])
    notifier.stop()
  })

  it('resyncs a reconnected activity without redirecting a queued alert or a stale update', () => {
    const device = phone('phone', 'one')
    const { notifier, report, flush } = setup(device)
    report()
    device.registration = Symbol()
    notifier.deviceChanged()
    const jobs = flush()
    expect(jobs).toMatchObject([{ type: 'activity', payload: { kind: 'limit' } }])
    device.push.target!.activity!.update = 'd4'.repeat(32)
    notifier.deviceChanged()
    expect(notifier.isJobValid(jobs[0]!)).toBe(false)
    const next = flush()
    expect(next).toMatchObject([{ type: 'activity', payload: { kind: 'limit' } }])
    expect(notifier.isJobValid(next[0]!)).toBe(true)
    notifier.stop()
  })
})

describe('Notifier Live Activity push guards and expiry cleanup', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('suppresses remote push-to-start while a device is in the foreground and resumes once backgrounded', () => {
    vi.useFakeTimers()
    let inForeground = true
    const device = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      foreground: (id) => id === device.id && inForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      running: [
        {
          sessionId: 's-run',
          agentId: 'claude-code',
          title: 'Build feature',
          turnStartedAt: now,
          parentId: null,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((j) => j.type === 'activity')).toEqual([])

    // Waiting permission requests also must not push-to-start while the device is foregrounded.
    notifier.attention({
      kind: 'permission',
      sessionId: 's-run',
      title: 'Build feature',
      body: 'Wants to run pnpm test',
      requestId: 'req-1',
      inFront: false,
      devices: [],
    })
    notifier.setWaiting({ 's-run': ['req-1'] })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((j) => j.type === 'activity')).toEqual([])

    // Once backgrounded, re-evaluating the device resumes with a single remote start.
    inForeground = false
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    const activityJobs = jobs.filter((j) => j.type === 'activity')
    expect(activityJobs).toHaveLength(1)
    expect(activityJobs[0]).toMatchObject({
      type: 'activity',
      action: 'start',
      count: 1,
      payload: { kind: 'waiting', count: 1, sessionId: 's-run' },
    })

    notifier.stop()
  })

  it('suppresses remote updates and end while foregrounded and hands over once backgrounded', () => {
    vi.useFakeTimers()
    let inForeground = true
    const device = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
    })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      foreground: () => inForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      running: [
        {
          sessionId: 's-run',
          agentId: 'codex',
          title: 'Investigate test',
          turnStartedAt: now,
          parentId: null,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toEqual([])

    // Backgrounding sends a fresh handover update with the current host state.
    inForeground = false
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'running', sessionId: 's-run' },
    })

    // While foregrounded again, clearing work does not push a remote end that could race local UI.
    inForeground = true
    expect(notifier.isJobValid(jobs[0]!)).toBe(false)
    notifier.setActivity(EMPTY_ACTIVITY)
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)

    // Once backgrounded with the stale update token still present, the host sends end cleanup.
    inForeground = false
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({ type: 'activity', action: 'end', count: 0 })

    notifier.stop()
  })

  it('never push-to-starts a new Live Activity for settled states (turn-ended, error, limit)', () => {
    vi.useFakeTimers()
    const device = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      foreground: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      ended: [
        {
          sessionId: 's-done',
          agentId: 'claude-code',
          title: 'Finished task',
          endedAt: now - 5_000,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toEqual([])

    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      error: [
        {
          sessionId: 's-err',
          agentId: 'codex',
          title: 'Failed task',
          body: 'Exited with code 1',
          endedAt: now - 5_000,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toEqual([])

    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      limit: {
        agentId: 'claude-code',
        label: '5-hour',
        resetsAt: now + 30 * 60_000,
      },
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toEqual([])

    notifier.stop()
  })

  it('updates an already-active Live Activity to turn-ended and auto-ends it after 2 minutes', () => {
    vi.useFakeTimers()
    const device = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
    })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      ended: [
        {
          sessionId: 's-done',
          agentId: 'claude-code',
          title: 'Finished task',
          endedAt: now,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'turn-ended', sessionId: 's-done' },
    })

    // Still active just before the 2-minute window elapses.
    vi.advanceTimersByTime(2 * 60_000 - 30)
    expect(jobs).toHaveLength(1)

    // Without any further host event, the expiry timer triggers an automatic end push.
    vi.advanceTimersByTime(30)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({
      type: 'activity',
      action: 'end',
      count: 0,
      sessionId: null,
      title: null,
    })

    notifier.stop()
  })

  it('auto-ends an active error Live Activity after 15 minutes with no further events', () => {
    vi.useFakeTimers()
    const device = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
    })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      error: [
        {
          sessionId: 's-err',
          agentId: 'codex',
          title: 'Sync job',
          body: 'Command failed',
          endedAt: now,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'error', sessionId: 's-err' },
    })

    vi.advanceTimersByTime(15 * 60_000 - 30)
    expect(jobs).toHaveLength(1)

    vi.advanceTimersByTime(30)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({ type: 'activity', action: 'end', count: 0 })

    notifier.stop()
  })

  it('chains staggered expiry windows and auto-ends reached limit states at resetsAt', () => {
    vi.useFakeTimers()
    const device = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
    })
    const jobs: PushJob[] = []
    const options = {
      account: () => 'one',
      devices: () => [{ ...device, account: 'one' }],
      showing: () => false,
      send: (job: PushJob) => jobs.push(job),
      mergeMs: 10,
    }
    const notifier = new Notifier(options)

    const now = Date.now()
    // Error expires in 10 seconds, exposing the reached limit which resets in 30 seconds.
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      error: [
        {
          sessionId: 's-err',
          agentId: 'codex',
          title: 'Older error',
          endedAt: now - (15 * 60_000 - 10_000),
        },
      ],
      limit: {
        limitAccount: 'one',
        agentId: 'codex',
        label: '5-hour',
        pausedSessions: 1,
        pausedAt: now,
        resetsAt: now + 30_000,
      },
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'error', sessionId: 's-err' },
    })

    // At +10s (+mergeMs), the error expires and transitions to limit.
    vi.advanceTimersByTime(10_000)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'limit', agentId: 'codex', label: '5-hour' },
    })

    // At +30s (+mergeMs), the limit resets and sends end automatically.
    vi.advanceTimersByTime(20_000)
    expect(jobs).toHaveLength(3)
    expect(jobs[2]).toMatchObject({ type: 'activity', action: 'end', count: 0 })

    notifier.stop()
  })

  it('clears expiry timers cleanly on stop() with no dangling timers left behind', () => {
    vi.useFakeTimers()
    const device = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
    })
    const devices = vi.fn(() => [device])
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices,
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })
    const activeJobs: PushJob[] = []
    const activeNotifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      send: (job) => activeJobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    const endedActivity = {
      ...EMPTY_ACTIVITY,
      ended: [
        {
          sessionId: 's-done',
          agentId: 'claude-code',
          title: 'Finished task',
          endedAt: now,
        },
      ],
    }
    notifier.setActivity(endedActivity)
    activeNotifier.setActivity(endedActivity)
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(activeJobs).toHaveLength(1)

    notifier.stop()
    const readsAfterStop = devices.mock.calls.length

    vi.advanceTimersByTime(20 * 60_000)
    // Without stop(), the expiry timer fires and sends end; stop() cancelled it cleanly.
    expect(activeJobs).toHaveLength(2)
    expect(activeJobs[1]).toMatchObject({ type: 'activity', action: 'end' })
    expect(jobs).toHaveLength(1)
    expect(devices).toHaveBeenCalledTimes(readsAfterStop)
    activeNotifier.stop()
  })

  it('keeps an active phone-owned Live Activity updating when returning to desktop under onlyAway, and ends once idle (D1)', () => {
    vi.useFakeTimers()
    let inForeground = false
    const device = makeDevice({
      choices: { ...DEFAULT_CHOICES, onlyAway: true },
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
    })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      foreground: () => inForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    // While away, the background phone receives running Live Activity updates.
    notifier.setPresent(false)
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      running: [
        {
          sessionId: 's-1',
          agentId: 'codex',
          title: 'Run checks',
          turnStartedAt: Date.now(),
          parentId: null,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ type: 'activity', action: 'update' })

    // Returning to the desktop while the phone is foregrounded does not disrupt the local island.
    inForeground = true
    notifier.setPresent(true)
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)

    // Backgrounding the phone while the session still runs continues updating instead of force-killing.
    inForeground = false
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'running', sessionId: 's-1' },
    })

    // Once the session finishes and nothing remains, the host sends end cleanly.
    notifier.setActivity(EMPTY_ACTIVITY)
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(3)
    expect(jobs[2]).toMatchObject({ type: 'activity', action: 'end', count: 0 })

    notifier.stop()
  })

  it('sends only waiting and end Live Activity pushes to legacy devices without v2 capability', () => {
    vi.useFakeTimers()
    const legacy = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN },
      },
    })
    const legacyV1 = makeDevice(
      {
        target: {
          apns: { token: TOKEN, environment: 'sandbox' },
          activity: { start: START_TOKEN, version: LIVE_ACTIVITY_V1 },
        },
        choices: { ...DEFAULT_CHOICES, onlyAway: false, liveActivityProgress: true },
      },
      'phone-v1',
    )
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [legacy, legacyV1],
      showing: () => false,
      foreground: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    const now = Date.now()
    // Running, error, limit and turn-ended states must send zero activity pushes to legacy devices.
    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      running: [
        {
          sessionId: 's-run',
          agentId: 'claude-code',
          title: 'Running task',
          turnStartedAt: now,
          parentId: null,
        },
      ],
      error: [
        {
          sessionId: 's-err',
          agentId: 'codex',
          title: 'Errored task',
          endedAt: now,
        },
      ],
      ended: [
        {
          sessionId: 's-done',
          agentId: 'claude-code',
          title: 'Done task',
          endedAt: now,
        },
      ],
      limit: {
        agentId: 'claude-code',
        label: '5-hour',
        resetsAt: now + 60_000,
      },
    })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((j) => j.type === 'activity')).toEqual([])

    // Waiting permission request triggers a legacy-compatible waiting start with count > 0.
    notifier.attention({
      kind: 'permission',
      sessionId: 's-run',
      title: 'Running task',
      body: 'Wants to run pnpm test',
      requestId: 'req-1',
      inFront: false,
      devices: [],
    })
    notifier.setWaiting({ 's-run': ['req-1'] })
    vi.advanceTimersByTime(20)
    const startJobs = jobs.filter((j) => j.type === 'activity')
    expect(startJobs).toHaveLength(2)
    for (const startJob of startJobs) {
      expect(startJob).toMatchObject({
        type: 'activity',
        action: 'start',
        count: 1,
        payload: { kind: 'waiting', count: 1, sessionId: 's-run' },
      })
    }

    // Once the device reports an update token and waiting clears, legacy devices get `end`
    // even while the session is still running (never a v2 `running` update).
    legacy.push.target!.activity = { start: START_TOKEN, update: UPDATE_TOKEN }
    legacyV1.push.target!.activity = {
      start: START_TOKEN,
      update: UPDATE_TOKEN,
      version: LIVE_ACTIVITY_V1,
    }
    notifier.setWaiting({})
    vi.advanceTimersByTime(20)
    const endJobs = jobs.filter((j) => j.type === 'activity' && j.action === 'end')
    expect(endJobs).toHaveLength(2)
    for (const endJob of endJobs) {
      expect(endJob).toMatchObject({ type: 'activity', action: 'end', count: 0 })
    }

    // Re-validating a non-waiting job against a legacy device returns false.
    expect(
      notifier.isJobValid({
        deviceId: legacy.id,
        subject: 'activity',
        type: 'activity',
        action: 'start',
        count: 0,
        sessionId: 's-run',
        title: 'Running task',
        payload: { kind: 'running', sessionId: 's-run', title: 'Running task' },
      }),
    ).toBe(false)

    notifier.stop()
  })

  it('respects liveActivityProgress opt-out on v2 devices and resumes when re-enabled', () => {
    vi.useFakeTimers()
    const device = makeDevice({
      target: {
        apns: { token: TOKEN, environment: 'sandbox' },
        activity: { start: START_TOKEN, update: UPDATE_TOKEN, version: LIVE_ACTIVITY_V2 },
      },
      choices: { ...DEFAULT_CHOICES, onlyAway: false, liveActivityProgress: false },
    })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      foreground: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    notifier.setActivity({
      ...EMPTY_ACTIVITY,
      running: [
        {
          sessionId: 's-run',
          agentId: 'claude-code',
          title: 'Opted-out running task',
          turnStartedAt: Date.now(),
          parentId: null,
        },
      ],
    })
    vi.advanceTimersByTime(20)
    // Opted out of progress: an existing active update token ends rather than receiving running updates.
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ type: 'activity', action: 'end', count: 0 })

    // Re-enabling progress resumes running updates once the device reports an active update token.
    device.push.choices = { ...device.push.choices, liveActivityProgress: true }
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({
      type: 'activity',
      action: 'update',
      payload: { kind: 'running', sessionId: 's-run' },
    })

    notifier.stop()
  })

  it('does not spam push-to-start while awaiting update token, and recovers if start was not sent', () => {
    vi.useFakeTimers()
    const device = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      foreground: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    notifier.setWaiting({ 's-1': ['req-1'] })
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      type: 'activity',
      action: 'start',
      payload: { kind: 'waiting', count: 1, sessionId: 's-1' },
    })

    // Subsequent waiting updates while still awaiting the update token must not fire extra push-to-start bursts.
    for (let step = 2; step <= 4; step++) {
      notifier.setWaiting({ 's-1': Array.from({ length: step }, (_, idx) => `req-${idx + 1}`) })
      vi.advanceTimersByTime(20)
    }
    expect(jobs).toHaveLength(1)

    // When PushSender confirms the start was never sent to APNs, awaitingToken clears so a new start works.
    notifier.activityStartNotSent(jobs[0]!)
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({ type: 'activity', action: 'start' })

    // A stale callback for the earlier start job must not clear the newer start's awaitingToken.
    notifier.activityStartNotSent(jobs[0]!)
    notifier.deviceChanged()
    vi.advanceTimersByTime(20)
    expect(jobs).toHaveLength(2)

    notifier.stop()
  })
})

describe('Notifier away catch-up window and stale alert guards', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([5, 10])('keeps the newer inbox alert when reading the first after %i ms', (delay) => {
    vi.useFakeTimers()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [makeDevice()],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })
    const post = (inboxItemId: string) =>
      notifier.attention({
        kind: 'turn-ended',
        sessionId: 's1',
        inboxItemId,
        title: 'Build',
        body: 'Finished',
        inFront: false,
        devices: [],
      })
    post('a')
    vi.advanceTimersByTime(10)
    post('b')
    vi.advanceTimersByTime(delay)
    notifier.seen('s1', 'a')
    if (delay === 5) {
      vi.advanceTimersByTime(4)
      expect(jobs.filter((job) => job.type === 'alert')).toHaveLength(1)
      vi.advanceTimersByTime(1)
    }
    const alerts = jobs.filter((job) => job.type === 'alert')
    expect(alerts).toHaveLength(2)
    expect(notifier.isJobValid(alerts[1]!)).toBe(true)
    expect(jobs.find((job) => job.type === 'background')).toMatchObject({
      event: { kind: 'withdraw', sessionId: 's1', inboxItemId: 'a' },
    })
    notifier.seen('s1', 'b')
    expect(notifier.isJobValid(alerts[1]!)).toBe(false)
    expect(jobs.at(-1)).toMatchObject({ event: { kind: 'withdraw', inboxItemId: 'b' } })
    post('c')
    vi.advanceTimersByTime(10)
    const last = jobs.at(-1)!
    notifier.seen('s1')
    expect(notifier.isJobValid(last)).toBe(false)
    expect(jobs.at(-1)).toMatchObject({
      type: 'background',
      event: { kind: 'withdraw', sessionId: 's1' },
    })
    expect(jobs.at(-1)).not.toHaveProperty('event.inboxItemId')
  })

  it('replays recent unseen turn-ended notices within the 5-minute handoff window with original occurredAt', () => {
    vi.useFakeTimers()
    const start = 1_762_560_000_000
    vi.setSystemTime(start)
    const device = makeDevice({ choices: { ...DEFAULT_CHOICES, onlyAway: true } })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    notifier.setPresent(true)
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-recent',
      title: 'Recent session',
      body: 'Finished cleanly',
      inFront: false,
      devices: [],
    })
    vi.advanceTimersByTime(20)
    expect(jobs).toEqual([])

    // Stepping away 3 minutes later still catches up with the original occurredAt timestamp.
    vi.advanceTimersByTime(3 * 60_000)
    notifier.setPresent(false)
    vi.advanceTimersByTime(20)

    const alerts = jobs.filter((job) => job.type === 'alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      type: 'alert',
      subject: 's-recent',
      event: { kind: 'turn-ended', sessionId: 's-recent' },
      occurredAt: start,
    })
    notifier.stop()
  })

  it('does not replay hours-old unseen turn-ended/error/routine-ended notices when leaving, while still replaying waiting permissions', () => {
    vi.useFakeTimers()
    const start = 1_762_560_000_000
    vi.setSystemTime(start)
    const device = makeDevice({
      choices: { ...DEFAULT_CHOICES, onlyAway: true, routines: true },
    })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    notifier.setPresent(true)
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-old-turn',
      title: 'Old finished session',
      body: 'Done hours ago',
      inFront: false,
      devices: [],
    })
    notifier.attention({
      kind: 'error',
      sessionId: 's-old-err',
      title: 'Old errored session',
      body: 'Failed hours ago',
      inFront: false,
      devices: [],
    })
    notifier.attention({
      kind: 'routine-ended',
      sessionId: 's-old-routine',
      title: 'Old routine',
      body: 'Routine done hours ago',
      inFront: false,
      devices: [],
    })
    notifier.attention({
      kind: 'permission',
      sessionId: 's-waiting',
      title: 'Still waiting',
      body: 'Wants to run pnpm test',
      requestId: 'req-wait',
      inFront: false,
      devices: [],
    })
    notifier.setWaiting({ 's-waiting': ['req-wait'] })
    vi.advanceTimersByTime(20)
    expect(jobs).toEqual([])

    // Two hours later the user leaves the desktop: only the still-waiting permission replays.
    vi.advanceTimersByTime(2 * 60 * 60_000)
    notifier.setPresent(false)
    vi.advanceTimersByTime(20)

    const alerts = jobs.filter((job) => job.type === 'alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      type: 'alert',
      subject: 's-waiting',
      event: { kind: 'permission', sessionId: 's-waiting', requestId: 'req-wait' },
      occurredAt: start,
    })
    notifier.stop()
  })

  it('drops stale turn-ended and routine-ended jobs in isJobValid after STALE_TURN_ALERT_MS', () => {
    vi.useFakeTimers()
    const start = 1_762_560_000_000
    vi.setSystemTime(start)
    const device = makeDevice({ choices: { ...DEFAULT_CHOICES, onlyAway: false } })
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: () => false,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Build',
      body: 'Done',
      inFront: false,
      devices: [],
    })
    vi.advanceTimersByTime(20)
    const alertJob = jobs.find((job) => job.type === 'alert')!
    expect(notifier.isJobValid(alertJob)).toBe(true)

    // Still valid inside the away catch-up window.
    vi.advanceTimersByTime(AWAY_CATCHUP_MAX_AGE_MS)
    expect(notifier.isJobValid(alertJob)).toBe(true)

    // Dropped once older than STALE_TURN_ALERT_MS.
    vi.advanceTimersByTime(STALE_TURN_ALERT_MS)
    expect(notifier.isJobValid(alertJob)).toBe(false)

    // Marking the session seen clears open state and withdraws previously sent notices.
    notifier.seen('s-1')
    expect(jobs.some((job) => job.type === 'background' && job.subject === 's-1')).toBe(true)
    notifier.stop()
  })
})

describe('Notifier foreground and background suppression', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('pushes approval alerts to a backgrounded device even when stale attention.devices still lists it', () => {
    vi.useFakeTimers()
    let inForeground = true
    const shown = new Set(['s-1'])
    const device = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [device],
      showing: (id, sessionId) => id === device.id && inForeground && shown.has(sessionId),
      foreground: (id) => id === device.id && inForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    // While foregrounded on `s-1`, the device sees the approval inline and gets no push alert.
    notifier.attention({
      kind: 'permission',
      sessionId: 's-1',
      title: 'Deploy server',
      body: 'Wants to run whoami',
      requestId: 'req-fg-before-bg',
      inFront: true,
      devices: [device.id],
    })
    notifier.setWaiting({ 's-1': ['req-fg-before-bg'] })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert')).toEqual([])

    // Simulates iOS entering background with `pace`: `foreground` and `showing` become false,
    // while `shown` stays retained for Live Activity and agent-host still reports stale `devices`.
    inForeground = false
    notifier.attention({
      kind: 'permission',
      sessionId: 's-1',
      title: 'Deploy server',
      body: 'Wants to run ssh prod',
      requestId: 'req-bg-1',
      inFront: true,
      devices: [device.id],
    })
    notifier.setWaiting({ 's-1': ['req-fg-before-bg', 'req-bg-1'] })
    vi.advanceTimersByTime(20)

    const alerts = jobs.filter((job) => job.type === 'alert')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      deviceId: device.id,
      subject: 's-1',
      type: 'alert',
      title: 'Deploy server',
      body: 'Wants to run ssh prod',
      event: { kind: 'permission', sessionId: 's-1', requestId: 'req-bg-1' },
    })

    // Also verifies away catch-up delivers to a backgrounded device with stale attention.devices.
    const awayDevice = makeDevice({ choices: { ...DEFAULT_CHOICES, onlyAway: true } }, 'phone-away')
    const awayJobs: PushJob[] = []
    const awayNotifier = new Notifier({
      devices: () => [awayDevice],
      showing: () => false,
      foreground: () => false,
      send: (job) => awayJobs.push(job),
      mergeMs: 10,
    })
    awayNotifier.setPresent(true)
    awayNotifier.attention({
      kind: 'permission',
      sessionId: 's-2',
      title: 'Run migration',
      body: 'Wants to run pnpm migrate',
      requestId: 'req-bg-2',
      inFront: true,
      devices: [awayDevice.id],
    })
    awayNotifier.setWaiting({ 's-2': ['req-bg-2'] })
    vi.advanceTimersByTime(20)
    expect(awayJobs.filter((job) => job.type === 'alert')).toEqual([])

    awayNotifier.setPresent(false)
    vi.advanceTimersByTime(20)
    expect(awayJobs.filter((job) => job.type === 'alert')).toMatchObject([
      {
        deviceId: awayDevice.id,
        subject: 's-2',
        type: 'alert',
        event: { kind: 'permission', sessionId: 's-2', requestId: 'req-bg-2' },
      },
    ])

    notifier.stop()
    awayNotifier.stop()
  })

  it('suppresses approval alerts while a device is foregrounded and viewing the session', () => {
    vi.useFakeTimers()
    const inForeground = true
    const shown = new Set(['s-1'])
    const phone = makeDevice({}, 'phone')
    const tablet = makeDevice({}, 'tablet')
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone, tablet],
      showing: (id, sessionId) => id === phone.id && inForeground && shown.has(sessionId),
      foreground: (id) => (id === phone.id || id === tablet.id) && inForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    // `phone` is foregrounded and showing `s-1` (both `showing()` and `attention.devices` match);
    // `tablet` is foregrounded and present in `attention.devices` (e.g. viewing via `bots.show`).
    notifier.attention({
      kind: 'permission',
      sessionId: 's-1',
      title: 'Deploy server',
      body: 'Wants to run ssh prod',
      requestId: 'req-fg-1',
      inFront: true,
      devices: [phone.id, tablet.id],
    })
    notifier.setWaiting({ 's-1': ['req-fg-1'] })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert')).toEqual([])

    // Live `showing()` also suppresses even when `attention.devices` has not caught up yet.
    notifier.attention({
      kind: 'permission',
      sessionId: 's-1',
      title: 'Deploy server',
      body: 'Wants to run ls',
      requestId: 'req-fg-2',
      inFront: false,
      devices: [],
    })
    notifier.setWaiting({ 's-1': ['req-fg-1', 'req-fg-2'] })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert')).toMatchObject([
      {
        deviceId: tablet.id,
        subject: 's-1',
        type: 'alert',
        event: { kind: 'permission', sessionId: 's-1', requestId: 'req-fg-2' },
      },
    ])

    notifier.stop()
  })

  it('pushes turn-ended alerts to a backgrounded device even when stale attention.inFront/devices are true (#5024)', () => {
    vi.useFakeTimers()
    let inForeground = true
    const shown = new Set(['s-1'])
    const phone = makeDevice({}, 'phone')
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone],
      showing: (id, sessionId) => id === phone.id && inForeground && shown.has(sessionId),
      foreground: (id) => id === phone.id && inForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    // While foregrounded on `s-1`, turn-ended is seen inline and suppressed.
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Fix auth bug',
      body: 'Done',
      inFront: true,
      localInFront: false,
      devices: [phone.id],
    })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert')).toEqual([])

    // iOS backgrounds/locks and sends `pace`: `foreground`/`showing` become false, while
    // `agent-host` keeps the port open so `front` still reports `any: true, local: false, devices: [phone]`.
    inForeground = false
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Fix auth bug',
      body: 'Turn completed while locked',
      inFront: true,
      localInFront: false,
      devices: [phone.id],
    })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert')).toMatchObject([
      {
        deviceId: phone.id,
        subject: 's-1',
        type: 'alert',
        title: 'Fix auth bug',
        body: 'Turn completed while locked',
        event: { kind: 'turn-ended', sessionId: 's-1' },
      },
    ])

    // Legacy `front` without explicit `localInFront` also delivers when only backgrounded devices are listed.
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-2',
      title: 'Legacy front payload',
      body: 'Done',
      inFront: true,
      devices: [phone.id],
    })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert' && job.subject === 's-2')).toMatchObject([
      {
        deviceId: phone.id,
        subject: 's-2',
        type: 'alert',
        event: { kind: 'turn-ended', sessionId: 's-2' },
      },
    ])

    // Away catch-up also works for `onlyAway` devices when a turn ends while backgrounded.
    const awayPhone = makeDevice({ choices: { ...DEFAULT_CHOICES, onlyAway: true } }, 'phone-away')
    const awayJobs: PushJob[] = []
    const awayNotifier = new Notifier({
      devices: () => [awayPhone],
      showing: () => false,
      foreground: () => false,
      send: (job) => awayJobs.push(job),
      mergeMs: 10,
    })
    awayNotifier.setPresent(true)
    awayNotifier.attention({
      kind: 'turn-ended',
      sessionId: 's-3',
      title: 'Refactor',
      body: 'Completed',
      inFront: true,
      localInFront: false,
      devices: [awayPhone.id],
    })
    vi.advanceTimersByTime(20)
    expect(awayJobs.filter((job) => job.type === 'alert')).toEqual([])

    awayNotifier.setPresent(false)
    vi.advanceTimersByTime(20)
    expect(awayJobs.filter((job) => job.type === 'alert')).toMatchObject([
      {
        deviceId: awayPhone.id,
        subject: 's-3',
        type: 'alert',
        event: { kind: 'turn-ended', sessionId: 's-3' },
      },
    ])

    notifier.stop()
    awayNotifier.stop()
  })

  it('suppresses turn-ended alerts when a local window or another foreground device is viewing the session (#5024)', () => {
    vi.useFakeTimers()
    const phone = makeDevice({}, 'phone')
    const tablet = makeDevice({}, 'tablet')
    const jobs: PushJob[] = []
    let tabletForeground = false
    let tabletShowing = false
    const notifier = new Notifier({
      devices: () => [phone, tablet],
      showing: (id, sessionId) => id === tablet.id && tabletShowing && sessionId === 's-1',
      foreground: (id) => id === tablet.id && tabletForeground,
      send: (job) => jobs.push(job),
      mergeMs: 10,
    })

    // 1. Local desktop window is viewing the session (even if a backgrounded phone is also in `devices`).
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Local window active',
      body: 'Done',
      inFront: true,
      localInFront: true,
      devices: [phone.id],
    })
    // 2. Legacy local-only payload (`inFront: true`, no `localInFront`, empty `devices`).
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-2',
      title: 'Legacy local window',
      body: 'Done',
      inFront: true,
      devices: [],
    })
    // 3. Another device (`tablet`) is actively foregrounded and listed in `attention.devices`.
    tabletForeground = true
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-3',
      title: 'Tablet active',
      body: 'Done',
      inFront: true,
      localInFront: false,
      devices: [phone.id, tablet.id],
    })
    // 4. Another device (`tablet`) is live-showing `s-1` even before `attention.devices` catches up.
    tabletShowing = true
    notifier.attention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Tablet live showing',
      body: 'Done',
      inFront: false,
      localInFront: false,
      devices: [],
    })
    vi.advanceTimersByTime(20)
    expect(jobs.filter((job) => job.type === 'alert')).toEqual([])

    notifier.stop()
  })

  it('says a turn that left background tasks has replied, not that it is done (#9931)', () => {
    const ended = { kind: 'turn-ended', sessionId: 's-1', title: 'Build', body: 'Started it.' }
    expect(parseAttention({ ...ended, backgroundTasks: 2 })?.body).toBe(
      'Replied, 2 background tasks still running \u00b7 Started it.',
    )
    expect(parseAttention(ended)?.body).toBe('Started it.')
  })

  it('takes what a text is made of only as it knows it, and only for its own kind', () => {
    const parsed = (kind: string, parts: unknown) =>
      parseAttention({ kind, sessionId: 's-1', title: 'Build', body: 'Text', parts })?.parts
    const run = { kind: 'run', command: 'ls', moreLines: 2 }
    const ended = {
      kind: 'turn-ended',
      session: 'Build',
      done: true,
      reply: 'Started it.',
      changedFiles: 3,
      backgroundTasks: 1,
    }
    expect(parsed('permission', run)).toEqual(run)
    expect(parsed('turn-ended', ended)).toEqual(ended)
    expect(parsed('turn-ended', { ...ended, reply: undefined, reason: 'refusal' })).toMatchObject({
      reason: 'refusal',
    })
    expect(parsed('permission', ended)).toBeUndefined()
    expect(parsed('turn-ended', run)).toBeUndefined()
    expect(parsed('error', run)).toBeUndefined()
    expect(parsed('permission', { ...run, moreLines: -1, extra: 'x' })).toEqual({
      kind: 'run',
      command: 'ls',
    })
    expect(parsed('permission', { kind: 'run', command: 'x'.repeat(401) })).toEqual({ kind: 'run' })
    for (const bad of [null, 'run', [], { kind: 'other' }, { kind: 'use' }, { kind: 'ask' }]) {
      expect(parsed('permission', bad)).toBeUndefined()
    }
    expect(parsed('turn-ended', { kind: 'turn-ended', reason: 'toString' })).toBeUndefined()
  })

  it('parses front.local into Attention.localInFront (#5024)', () => {
    const withLocalFalse = parseAttention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Done',
      body: 'Finished',
      front: { any: true, local: false, devices: ['phone'] },
    })
    expect(withLocalFalse).toMatchObject({
      kind: 'turn-ended',
      sessionId: 's-1',
      inFront: true,
      localInFront: false,
      devices: ['phone'],
    })

    const withLocalTrue = parseAttention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Done',
      body: 'Finished',
      front: { any: true, local: true, devices: [] },
    })
    expect(withLocalTrue).toMatchObject({
      inFront: true,
      localInFront: true,
      devices: [],
    })

    const legacy = parseAttention({
      kind: 'turn-ended',
      sessionId: 's-1',
      title: 'Done',
      body: 'Finished',
      front: { any: true, devices: ['phone'] },
    })
    expect(legacy).toMatchObject({ inFront: true, devices: ['phone'] })
    expect(legacy?.localInFront).toBeUndefined()
  })
})

describe('subscription notifications', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('isolates late failure and success from the replacement batch with the same subject', async () => {
    vi.useFakeTimers()
    const phone = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone],
      showing: () => false,
      mergeMs: 10,
      send: (job) => jobs.push(job),
    })
    const one = { group: 'a'.repeat(32), key: 'b'.repeat(32), agentId: 'codex' as const }
    const two = { group: 'c'.repeat(32), key: 'd'.repeat(32), agentId: 'codex~two' as const }
    const tell = (item: ExpiryItem) =>
      notifier.attention(parseAttention(expiryMessage([item, two], 'en'))!)
    tell(one)
    await vi.advanceTimersByTimeAsync(10)
    tell({ ...one, agentId: 'codex~three' })
    await vi.advanceTimersByTimeAsync(10)
    const [old, withdraw, replacement] = jobs
    expect(withdraw).toMatchObject({ type: 'background' })
    expect(replacement).toMatchObject({ subject: old!.subject, type: 'alert' })
    expect(replacement).not.toHaveProperty('event.route')
    expect(notifier.isJobValid(replacement!)).toBe(true)
    notifier.accepted(old!)
    notifier.notSent(old!)
    expect(notifier.isJobValid(replacement!)).toBe(true)
    expect(notifier.isJobValid(old!)).toBe(false)
    notifier.notSent(replacement!)
    notifier.deviceChanged()
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs[3]).toMatchObject({ subject: old!.subject, type: 'alert' })
    notifier.stop()
  })

  it('binds each expiry attempt and receipt to its current push destination', async () => {
    vi.useFakeTimers()
    const phone = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone],
      showing: () => false,
      mergeMs: 10,
      send: (job) => jobs.push(job),
    })
    const item = { group: 'a'.repeat(32), key: 'b'.repeat(32), agentId: 'codex' as const }
    notifier.attention(parseAttention(expiryMessage([item], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    const old = jobs[0]!
    phone.push.target = { apns: { token: TOKEN, environment: 'production' } }
    expect(notifier.isJobValid(old)).toBe(false)
    notifier.accepted(old)
    notifier.deviceChanged()
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(2)
    expect(jobs[1]).toMatchObject({ type: 'alert', subject: old.subject })
    notifier.accepted(old)
    notifier.notSent(old)
    expect(notifier.isJobValid(jobs[1]!)).toBe(true)
    notifier.stop()
  })

  it('releases a rejected delivery for a later retry', async () => {
    vi.useFakeTimers()
    const phone = makeDevice()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone],
      showing: () => false,
      mergeMs: 10,
      send: (job) => jobs.push(job),
    })
    const item = { group: 'c'.repeat(32), key: 'd'.repeat(32), agentId: 'codex' as const }
    notifier.attention(parseAttention(expiryMessage([item], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(1)
    notifier.notSent(jobs[0]!)
    notifier.deviceChanged()
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(2)
    notifier.accepted(jobs[1]!)
    notifier.deviceChanged()
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(2)
    notifier.stop()
  })

  it('replaces a queued route without accepting a late result for the old agent', async () => {
    vi.useFakeTimers()
    const phone = { ...makeDevice(), registration: Symbol() }
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone],
      showing: () => false,
      mergeMs: 10,
      send: (job) => jobs.push(job),
    })
    const item = { group: 'c'.repeat(32), key: 'd'.repeat(32), agentId: 'codex' as const }
    notifier.attention(parseAttention(expiryMessage([item], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    notifier.attention(parseAttention(expiryMessage([{ ...item, agentId: 'codex~two' }], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs[1]).toMatchObject({ type: 'background', event: { kind: 'withdraw' } })
    expect(jobs[2]).toMatchObject({ event: { agentId: 'codex~two', key: item.key } })
    expect(notifier.isJobValid(jobs[0]!)).toBe(false)
    notifier.notSent(jobs[0]!)
    expect(notifier.isJobValid(jobs[2]!)).toBe(true)
    expect(notifier.isJobValid(jobs[1]!)).toBe(true)
    phone.registration = Symbol()
    expect(notifier.isJobValid(jobs[1]!)).toBe(false)
    expect(notifier.isJobValid(jobs[2]!)).toBe(false)
    notifier.accepted(jobs[2]!)
    notifier.deviceChanged()
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs[3]).toMatchObject({ type: 'alert', subject: jobs[2]!.subject })
    notifier.stop()
  })

  it('does not attach a click fingerprint to an anonymous expiry', async () => {
    vi.useFakeTimers()
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [makeDevice()],
      showing: () => false,
      mergeMs: 10,
      send: (job) => jobs.push(job),
    })
    const item: ExpiryItem = {
      group: 'a'.repeat(32),
      key: 'b'.repeat(32),
      agentId: 'codex',
      anonymous: true,
    }
    notifier.attention(parseAttention(expiryMessage([item], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs[0]).toMatchObject({ type: 'alert', event: { agentId: 'codex' } })
    expect(jobs[0]).not.toHaveProperty('event.route')
    notifier.stop()
  })

  it('refreshes an unsent impact count but leaves an accepted device alone', async () => {
    vi.useFakeTimers()
    const devices = [makeDevice(), makeDevice({}, 'other')]
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => devices,
      showing: () => false,
      mergeMs: 10,
      send: (job) => jobs.push(job),
    })
    const item = { group: 'a'.repeat(32), key: 'b'.repeat(32), agentId: 'codex' as const }
    notifier.attention(parseAttention(expiryMessage([item], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    notifier.accepted(jobs[0]!)
    notifier.attention(parseAttention(expiryMessage([{ ...item, routines: 1, bots: 2 }], 'en'))!)
    await vi.advanceTimersByTimeAsync(10)
    expect(notifier.isJobValid(jobs[1]!)).toBe(false)
    expect(jobs.filter((job) => job.deviceId === 'phone')).toHaveLength(1)
    expect(jobs.at(-1)).toMatchObject({
      type: 'alert',
      deviceId: 'other',
      body: expect.stringContaining('1 routine and 2 Bots'),
    })
    notifier.stop()
  })

  it('checks each device again after the delay, groups only unseen items and withdraws by tag', async () => {
    vi.useFakeTimers()
    const phone = makeDevice()
    const other = makeDevice({ choices: { ...DEFAULT_CHOICES, onlyAway: true } }, 'other')
    const jobs: PushJob[] = []
    const notifier = new Notifier({
      devices: () => [phone, other],
      showing: () => false,
      send: (job) => {
        jobs.push(job)
        notifier.accepted(job)
      },
      mergeMs: 10,
    })
    const one = { group: 'a'.repeat(32), key: 'b'.repeat(32), agentId: 'codex' as const }
    const two = { group: 'c'.repeat(32), key: 'd'.repeat(32), agentId: 'codex~two' as const }
    const tell = (...items: ExpiryItem[]) =>
      notifier.attention(parseAttention(expiryMessage(items, 'en'))!)
    notifier.setPresent(true)
    tell(one)
    phone.push.choices.subscriptionExpiry = false
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toEqual([])
    phone.push.choices.subscriptionExpiry = true
    tell(one)
    tell()
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toEqual([])
    tell(one)
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      deviceId: 'phone',
      event: { kind: 'subscription-expiry', level: 'stopped', key: one.key, agentId: 'codex' },
    })
    tell(one, two)
    notifier.setPresent(false)
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(3)
    expect(jobs.find((job) => job.deviceId === 'other')).toMatchObject({
      event: { keys: [one.key, two.key] },
    })
    expect(jobs.filter((job) => job.deviceId === 'phone')[1]).toMatchObject({
      event: { key: two.key, agentId: two.agentId },
    })
    tell(one, two)
    await vi.advanceTimersByTimeAsync(10)
    expect(jobs).toHaveLength(3)
    tell()
    expect(jobs.slice(3).map((job) => job.type === 'background' && job.event)).toEqual(
      Array(3).fill({ kind: 'withdraw' }),
    )
    expect(notifier.isJobValid(jobs[0]!)).toBe(false)
    notifier.stop()
  })
})

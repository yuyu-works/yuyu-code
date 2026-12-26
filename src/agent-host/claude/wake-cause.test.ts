import { describe, expect, it, vi } from 'vitest'
import type { MapperEffect } from '../session-updates'
import type { SdkMessage } from './sdk'
import { WakeCause } from './wake-cause'

const time = 1_700_000_000_000
const system = (subtype: string, fields = {}) => ({ type: 'system', subtype, ...fields })
const init = system('init')
const status = system('status', { status: 'requesting' })
const request = { type: 'stream_event', event: { type: 'message_start' } }
const command = (command_uuid: string, state = 'started') => ({
  type: 'command_lifecycle',
  command_uuid,
  state,
})
const replay = (uuid: string, origin?: object) => ({ type: 'user', isReplay: true, uuid, origin })
const listed = (...tasks: object[]) => system('background_tasks_changed', { tasks })
const task = { task_id: 'build', task_type: 'local_bash', start_time: time }
const notice = (task_id: string) => system('task_notification', { task_id, status: 'completed' })
const done = notice('build')
const foreground = system('task_started', { task_id: 'check', is_backgrounded: false })
const schedule = { ...command('timer'), wakeup_source: 'schedule_wakeup' }
const other = { ...replay('other', { kind: 'peer' }), isSynthetic: true }
const child = replay('child', { kind: 'peer', senderTaskId: 'helper' })
const heard = { kind: 'heardElsewhere' }
const started = { kind: 'agentTurn', phase: 'started' }

function query(withLifecycle = true) {
  const effects: MapperEffect[] = []
  const wake = new WakeCause((effect) => effects.push(effect))
  const read = (...frames: object[]) => {
    for (const frame of frames) wake.observe({ ...frame, session_id: 'session' } as SdkMessage)
  }
  wake.sent('prompt')
  if (withLifecycle) read(command('prompt'))
  read(init, replay('prompt'), request, { type: 'result' })
  return {
    read,
    effects,
    wake,
    start(...frames: object[]) {
      read(...frames)
      wake.start()
      return effects
    },
  }
}

describe('what wakes Claude Code', () => {
  it('uses the background command start after it leaves the list', () => {
    const q = query()
    q.read(listed(task), system('task_started', { task_id: 'build', is_backgrounded: true }))
    q.read(request, { type: 'result' }, system('task_updated', { task_id: 'build' }))
    expect(q.start(done, listed(), init, status)).toStrictEqual([{ ...started, since: time }])
  })

  it('counts the background agent but not its foreground command', () => {
    const agent = { task_id: 'helper', task_type: 'local_agent', start_time: time }
    const q = query()
    q.read(listed(agent), foreground, notice('check'))
    expect(q.start(notice('helper'), listed(), init)).toStrictEqual([{ ...started, since: time }])
  })

  it('recognizes the end of a monitor after an earlier event', () => {
    const q = query()
    q.read(listed(task), init, status, request, {
      type: 'result',
      origin: { kind: 'task-notification' },
    })
    expect(q.start(done, listed(), init, request)).toStrictEqual([{ ...started, since: time }])
  })

  it('needs a notification even for a running monitor', () => {
    expect(query().start(listed(task), system('task_updated', task), init, status)).toStrictEqual([
      started,
    ])
  })

  it('leaves a scheduled wakeup unattributed even with a notification', () => {
    expect(query().start(listed(task), done, schedule, init, request)).toStrictEqual([started])
  })

  it.each([
    { status: 'stopped' },
    { reason: 'worker_restart' },
    { reason: 'unfinished_at_resume' },
  ])('forgets a task that did not wake the agent (%j)', (fields) => {
    const q = query()
    q.read(listed(task), { ...done, ...fields }, done)
    expect(q.start(init)).toStrictEqual([started])
  })

  it('does not reuse a task the user stopped even when it reports completion', () => {
    const q = query()
    q.read(listed(task))
    q.wake.stop('build')
    expect(q.start(listed(task), done, init)).toStrictEqual([started])
  })

  it.each([undefined, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER])(
    'requires every listed completion to have a local start (%s)',
    (start_time) => {
      const q = query()
      q.read(listed(task, { task_id: 'second', start_time }), done, notice('second'))
      expect(q.start(init)).toStrictEqual([started])
    },
  )

  it.each(['listing', 'completion'])('checks the clock at %s for each task', (when) => {
    const clock = vi.spyOn(Date, 'now')
    try {
      const q = query()
      const other = { task_id: 'second', start_time: time + 10 }
      clock.mockReturnValue(when === 'listing' ? time : time + 20)
      q.read(listed(task, other), done)
      clock.mockReturnValue(when === 'completion' ? time : time + 20)
      expect(q.start(notice('second'), init)).toStrictEqual([started])
    } finally {
      clock.mockRestore()
    }
  })

  it.each([time + 1, time - 1, undefined])('rejects conflicting starts (%s)', (start_time) => {
    const q = query()
    q.read(listed(task), listed({ ...task, start_time }), listed(task), done)
    expect(q.start(request)).toStrictEqual([started])
  })

  it.each([time - 1, undefined])(
    'corrects the opening before the first request (%s)',
    (start_time) => {
      const q = query()
      q.start(listed(task, { task_id: 'second', start_time }), done, init)
      q.read(notice('second'), request)
      expect(q.effects).toStrictEqual([
        { ...started, since: time },
        { kind: 'agentTurnCause', ...(start_time === undefined ? {} : { since: start_time }) },
      ])
      expect(q.start(request).at(-1)).toStrictEqual(started)
    },
  )

  it('ignores a stopped task from a previous query', () => {
    const q = query(false)
    q.read(system('task_notification', { task_id: 'old', status: 'stopped' }), init, {
      type: 'result',
    })
    expect(q.start(command('prompt'), init, request)).toStrictEqual([started])
  })

  it('reports a message that did not come through the app before init', () => {
    const q = query()
    q.read(command('other'))
    expect(q.effects).toStrictEqual([heard])
    q.start(init, status)
    q.read(other, request)
    expect(q.effects).toStrictEqual([heard, started])
  })

  it('reports a message that did not come through the app at replay during a turn', () => {
    const q = query()
    q.read(foreground, notice('check'), { type: 'user' }, other)
    expect(q.effects).toStrictEqual([heard])
    q.read(command('other'), request)
    expect(q.effects).toStrictEqual([heard])
  })

  it('accepts the task replay while a foreground tool returns', () => {
    const q = query()
    q.read(listed(task), foreground, done, listed(), notice('check'), { type: 'user' })
    const note = replay('note', { kind: 'task-notification', producer: 'session-task' })
    expect(q.start(note, request)).toStrictEqual([{ ...started, since: time }])
  })

  it('takes the earliest start regardless of completion order', () => {
    const earlier = { task_id: 'first', start_time: time - 10 }
    const q = query()
    q.read(listed(task, earlier), done, notice('first'))
    expect(q.start(request)).toStrictEqual([{ ...started, since: time - 10 }])
  })

  it('does not count a foreground task or a different task', () => {
    expect(query().start(listed(task), foreground, notice('check'), init)).toStrictEqual([started])
  })

  it('requires a start time from the background list', () => {
    const q = query()
    q.read(system('task_started', { ...task, is_backgrounded: true }), listed({ task_id: 'build' }))
    expect(q.start(done, request)).toStrictEqual([started])
  })

  it('requires a valid timestamp and task id', () => {
    const q = query()
    q.read(
      listed({ ...task, start_time: '1' }, { start_time: time }),
      done,
      system('task_notification'),
    )
    expect(q.start(init)).toStrictEqual([started])
  })

  it('does not reuse a notification on a later request', () => {
    const q = query()
    q.read(listed(task), done, request, { type: 'result' })
    expect(q.start(done, init, request)).toStrictEqual([started])
  })

  it('does not reuse an early start if the result comes without a request', () => {
    const q = query()
    expect(q.start(listed(task), done, init)).toStrictEqual([{ ...started, since: time }])
    q.read({ type: 'result' })
    expect(q.start(init).at(-1)).toStrictEqual(started)
  })

  it('keeps the cause until a message starts, including across stream deltas', () => {
    const delta = { type: 'stream_event', event: { type: 'content_block_delta' } }
    expect(query().start(listed(task), done, delta, request)).toStrictEqual([
      { ...started, since: time },
    ])
  })

  it('never reports a correction for an unattributed start', () => {
    const q = query()
    q.start(init)
    q.read(other, command('other'), request)
    expect(q.effects).toStrictEqual([started, heard])
  })

  it('consumes evidence on the next top-level request only', () => {
    const q = query()
    q.read(listed(task), done, { ...request, parent_tool_use_id: 'call' })
    q.read({ ...request, agent_id: 'helper' }, { ...other, agent_id: 'helper' })
    expect(q.start(request)).toStrictEqual([{ ...started, since: time }])
    expect(q.start(request).at(-1)).toStrictEqual(started)
  })

  it('keeps a subagent message separate from a task completion', () => {
    expect(query().start(listed(task), child, done, request)).toStrictEqual([started])
  })

  it('recognizes a subagent replay after init while idle', () => {
    const q = query()
    q.read(listed({ task_id: 'helper', task_type: 'local_agent', start_time: time }), request)
    q.read({ type: 'result' }, foreground, notice('check'))
    q.start(init)
    q.read(status, { ...child, isSynthetic: true }, request)
    expect(q.effects).toStrictEqual([started])
  })

  it('keeps a mid-turn subagent replay separate from its completion notice', () => {
    const q = query()
    q.read(listed({ task_id: 'helper', task_type: 'local_agent', start_time: time }), request)
    q.read(foreground, notice('helper'), listed(), notice('check'), { type: 'user' })
    q.read({ ...child, isSynthetic: true }, replay('done', { kind: 'task-notification' }))
    expect(q.start(request)).toStrictEqual([started])
  })

  it('reports an unknown replay origin even without a command', () => {
    const q = query()
    q.read(listed(task), done, replay('new', { kind: 'unknown' }))
    expect(q.start(request)).toStrictEqual([heard, started])
  })

  it('reports each message id once even across requests', () => {
    const q = query()
    q.read(other, request, command('other'), replay('next', { kind: 'unknown' }))
    expect(q.effects).toStrictEqual([heard, heard])
  })

  it('recognizes a replay by the id the app gave it', () => {
    const q = query()
    q.read(listed(task), done, replay('prompt', { kind: 'unknown' }))
    expect(q.start(request)).toStrictEqual([{ ...started, since: time }])
  })

  it('reports a replay with an origin even if its id is missing', () => {
    const q = query()
    q.read({ ...other, uuid: undefined })
    expect(q.effects).toStrictEqual([heard])
  })

  it('does not treat an invalid timestamp as evidence', () => {
    for (const start_time of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(query().start(listed({ ...task, start_time }), done)).toStrictEqual([started])
    }
  })

  it('requires a replay and a top-level command start', () => {
    const q = query()
    q.read({ ...other, isReplay: false }, { ...command('other'), parent_tool_use_id: 'call' })
    q.read(command('other', 'queued'), command('other', 'completed'), command('other', 'cancelled'))
    expect(q.start(listed(task), done, request)).toStrictEqual([{ ...started, since: time }])
  })

  it('excludes another command only until the next request', () => {
    const q = query()
    q.read(command('other'), listed(task), done)
    expect(q.start(request)).toStrictEqual([heard, started])
    q.read({ type: 'result' })
    expect(q.start(listed(task), done, request).at(-1)).toStrictEqual({ ...started, since: time })
  })

  it('requires a command start for a message sent by the app on this query', () => {
    const q = query(false)
    q.read(command('prompt', 'queued'), command('prompt', 'completed'), replay('prompt'))
    expect(q.start(listed(task), done, request)).toStrictEqual([started])
  })

  it('keeps earlier versions without origins or command events unattributed', () => {
    const q = query(false)
    q.read(replay('old'), listed(task), done)
    expect(q.start(init, request)).toStrictEqual([started])
  })
})

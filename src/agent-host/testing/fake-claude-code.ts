// Claude Code's own side of a running turn, for tests of what a message sent into one does to it:
// its message queue, the calls it runs and what the model gets to read, in the order Claude Code
// 2.1.354 was seen to send them. A test plays the model with `call`, `finish` and `say`.

import type { SdkMessage, UserInput } from '../claude/sdk'
import type { FakeClaudeSdk, FakeQuery } from './fake-claude-sdk'

/** What the model reads for a call that a `now` message or a stop kept from starting. */
export const REFUSED_CALL =
  "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed."

/** What it reads for a call an interrupt cut off. */
export const REJECTED_CALL =
  "The user doesn't want to proceed with this tool use. The tool use was rejected."

const INTERRUPTED_CALL = 'The tool call was interrupted before a result was received.'

type Call = {
  /** Runs: a command, which outlives a `now` message, or another tool, which does not. */
  state: 'command' | 'tool' | 'waiting'
}

export class FakeClaudeCode {
  /** All the model has read so far: each message's text, and each call's id with its result. */
  readonly read: string[] = []
  /** Leaves out of its results which messages they answer, as those of its own turns do. */
  anonymous = false
  /** Knows no request to take a message back, as an older one. */
  keeps = false
  /** Goes idle with messages still in its queue, as if it had lost sight of them. */
  stalls = false
  /** Holds back the `idle` after an answer until a test sends it. */
  lingers = false
  query!: FakeQuery
  private busy = false
  private aborting = false
  private queue: UserInput[] = []
  private answered: string[] = []
  private readonly calls = new Map<string, Call>()
  /** What of its queue tells of a command's end, by the uuid Claude Code gave it. */
  private readonly notes = new Set<string>()
  private messages = 0

  constructor(sdk: FakeClaudeSdk) {
    sdk.script = (query, input) => {
      if (this.query !== query) this.reset(query)
      if (this.busy) this.enqueue(input)
      else this.begin(input)
    }
    sdk.onInterrupt = () => {
      if (!this.busy) return
      for (const id of [...this.calls.keys()]) this.answerCall(id, REJECTED_CALL, true)
      this.end('aborted_tools')
    }
    sdk.onCancelMessage = (_query, uuid) => {
      if (this.keeps) throw new Error('Unsupported control request subtype: cancel_async_message')
      const waits = this.queue.some((input) => input.uuid === uuid)
      this.queue = this.queue.filter((input) => input.uuid !== uuid)
      return waits
    }
  }

  /** The model makes a call: one that runs at once, or `waiting` for another of its batch. */
  call(id: string, state: Call['state'] = 'command'): void {
    this.calls.set(id, { state })
    const command = { type: 'tool_use', id, name: 'Bash', input: { command: `run ${id}` } }
    const other = { type: 'tool_use', id, name: 'mcp__notes__search', input: { query: id } }
    this.assistant(state === 'tool' ? other : command)
  }

  /** A call ends by itself, and with the last of them the model is asked again. */
  finish(id: string, output: string): void {
    if (!this.calls.has(id)) return
    this.answerCall(id, output, false)
    if (this.calls.size > 0) return
    if (this.aborting) this.end('aborted_tools')
    else for (const input of this.queue.splice(0)) this.take(input)
  }

  /** A command goes on beside the turn, which is free to end. */
  runOn(id: string): void {
    this.assistant({
      type: 'tool_use',
      id,
      name: 'Bash',
      input: { command: `run ${id}`, run_in_background: true },
    })
    const task = { task_id: `task-${id}`, task_type: 'local_bash', description: id }
    this.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
    this.emit({ type: 'system', subtype: 'task_started', tool_use_id: id, ...task })
    this.answerCall(id, 'Command running in background', false)
  }

  /** Such a command ends, and the model gets its output: in the turn, after the answer or alone. */
  commandEnds(id: string, output: string): void {
    const task_id = `task-${id}`
    this.emit({ type: 'system', subtype: 'task_updated', task_id, patch: { status: 'completed' } })
    this.emit({
      type: 'system',
      subtype: 'task_notification',
      task_id,
      tool_use_id: id,
      status: 'completed',
      summary: output,
      output_file: '',
    })
    this.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    const note: UserInput = {
      type: 'user',
      uuid: `note-${id}`,
      message: { role: 'user', content: `<task-notification>${output}</task-notification>` },
      parent_tool_use_id: null,
      session_id: this.query.sessionId,
    }
    this.notes.add(note.uuid)
    if (this.busy) this.queue.push(note)
    else this.begin(note)
  }

  /** The model writes its answer, which ends what it was asked. */
  say(text: string): void {
    this.assistant({ type: 'text', text })
    this.end('completed')
  }

  /** The state change after its last answer. */
  idle(): void {
    this.state('idle')
  }

  /** Its result is out, and it goes on with the next message in its queue, or idle. */
  private end(terminal: 'completed' | 'aborted_tools' | 'aborted_streaming'): void {
    const answered = this.answered.splice(0)
    this.aborting = false
    this.emit({
      type: 'result',
      subtype: terminal === 'completed' ? 'success' : 'error_during_execution',
      is_error: terminal !== 'completed',
      result: '',
      stop_reason: terminal === 'completed' ? 'end_turn' : null,
      terminal_reason: terminal,
      ...(this.anonymous
        ? {}
        : { user_message_uuid: answered[0], user_message_uuids: [...answered] }),
      total_cost_usd: 0,
      usage: {},
      modelUsage: {},
    })
    const urgent = this.queue.findIndex((input) => input.priority === 'now')
    const [next] = this.stalls ? [] : this.queue.splice(Math.max(urgent, 0), 1)
    if (next) return this.take(next, true)
    this.busy = false
    if (!this.lingers) this.idle()
  }

  private begin(input: UserInput): void {
    this.busy = true
    this.state('running')
    this.take(input, true)
  }

  private enqueue(input: UserInput): void {
    this.queue.push(input)
    if (input.priority !== 'now') return
    for (const [id, call] of [...this.calls]) {
      if (call.state === 'waiting') this.answerCall(id, REFUSED_CALL, true)
      else if (call.state === 'tool') this.answerCall(id, INTERRUPTED_CALL, true)
    }
    if (this.calls.size > 0) this.aborting = true
    else this.end('aborted_streaming')
  }

  /**
   * The model gets a message, which Claude Code echoes as it takes it up. It says nothing of a
   * command's output that it goes on with after an answer.
   */
  private take(input: UserInput, starts = false): void {
    const { content } = input.message
    const text =
      typeof content === 'string'
        ? content
        : content.map((block) => ('text' in block ? String(block.text) : '')).join('')
    this.read.push(text)
    const note = this.notes.has(input.uuid)
    if (!note) this.answered.push(input.uuid)
    if (starts) this.emit({ type: 'system', subtype: 'init' })
    if (note && starts) return
    this.emit({
      type: 'user',
      message: input.message,
      parent_tool_use_id: null,
      isReplay: true,
      uuid: input.uuid,
      ...(note ? { origin: { kind: 'task-notification' } } : {}),
    })
  }

  private answerCall(id: string, output: string, failed: boolean): void {
    this.calls.delete(id)
    this.read.push(`${id}: ${output}`)
    this.emit({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: failed }],
      },
      parent_tool_use_id: null,
      uuid: `result-${id}`,
    })
  }

  private assistant(block: object): void {
    this.messages++
    this.emit({
      type: 'assistant',
      message: { id: `msg_${this.messages}`, model: 'claude-opus-5', content: [block] },
      parent_tool_use_id: null,
      uuid: `assistant-${this.messages}`,
    })
  }

  private state(state: 'running' | 'idle'): void {
    this.emit({ type: 'system', subtype: 'session_state_changed', state })
  }

  private emit(message: object): void {
    this.query.emit({ ...message, session_id: this.query.sessionId } as SdkMessage)
  }

  private reset(query: FakeQuery): void {
    this.query = query
    this.busy = false
    this.aborting = false
    this.queue = []
    this.answered = []
    this.calls.clear()
  }
}

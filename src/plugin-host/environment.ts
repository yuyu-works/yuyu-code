// One plugin's script in an engine of its own. The script sees no host object: it gets `kettu`,
// `console`, `setTimeout`, `clearTimeout`, `module` and `exports`, which the bootstrap below
// builds inside the engine over six host functions that take and return only numbers and
// strings. Every value crosses as JSON text of a bounded size, and every entry into the script
// runs against a deadline.

import type { QuickJSContext, QuickJSHandle, QuickJSRuntime } from 'quickjs-emscripten-core'
import { redactLogStart, redactLogText, type LogLevel } from '@shared/log/process-log'
import { PLUGIN_BOT_CHANNEL_EVENTS } from '@shared/plugin-bot-channels'
import { CUT_SECRET_CHARS, cutMasked } from '@shared/log/redact'
import type { PluginAsked } from '@shared/plugin-asked'
import {
  PLUGIN_ACTION_TIMEOUT_MS,
  PLUGIN_ANSWER_TIMEOUT_MS,
  PLUGIN_BEFORE_SEND_DEADLINE_MS,
  PLUGIN_CALL_DEADLINE_MS,
  PLUGIN_LOG_LINE_CHARS,
  PLUGIN_MEMORY_LIMIT_BYTES,
  PLUGIN_MESSAGE_LIMIT_CHARS,
  PLUGIN_PENDING_LIMIT,
  PLUGIN_STACK_LIMIT_BYTES,
  PLUGIN_SYNC_MESSAGE_LIMIT_CHARS,
  PluginCallError,
  pluginCallErrorCode,
  PLUGIN_TOOL_ANSWER_MAX_MS,
  PLUGIN_TOOL_CALL,
  PluginRequestError,
  type PluginCallFailure,
  type PluginCrashReason,
  type PluginDeadline,
  type PluginHookReply,
  type PluginLogSource,
} from '@shared/plugin-host'
import { ENGINE_MAX_MEMORY_BYTES, ENGINE_MIN_MEMORY_BYTES, type Engine } from './engine'
import { CallOrigins, type Origin } from './origins'
import { Turns } from './turns'

export interface EnvironmentLimits {
  callMs: number
  beforeSendMs: number
  answerMs: number
  actionMs: number
  memoryBytes: number
  stackBytes: number
  messageChars: number
  pending: number
  /** The arguments of the calls that wait for an answer, all together. */
  pendingChars: number
  /** The answers, either way, that wait for the plugin's turn, all together. */
  waitingChars: number
}

export const DEFAULT_LIMITS: EnvironmentLimits = {
  callMs: PLUGIN_CALL_DEADLINE_MS,
  beforeSendMs: PLUGIN_BEFORE_SEND_DEADLINE_MS,
  answerMs: PLUGIN_ANSWER_TIMEOUT_MS,
  actionMs: PLUGIN_ACTION_TIMEOUT_MS,
  memoryBytes: PLUGIN_MEMORY_LIMIT_BYTES,
  stackBytes: PLUGIN_STACK_LIMIT_BYTES,
  messageChars: PLUGIN_MESSAGE_LIMIT_CHARS,
  pending: PLUGIN_PENDING_LIMIT,
  pendingChars: 4 * PLUGIN_MESSAGE_LIMIT_CHARS,
  waitingChars: 16 * PLUGIN_MESSAGE_LIMIT_CHARS,
}

export interface EnvironmentOptions {
  /** The plugin's id, for what is told whose turn it is. */
  id?: string
  engine: Engine
  /** Calls already sent may outlive a reload of the same plugin. */
  hostCalls?: { count: number; chars: number }
  /** Shared by every plugin of the process. */
  turns?: Turns
  /**
   * Answers a host function the script calls for the sessions in `asked`; a rejection reaches the
   * script as an error.
   */
  callHost(
    name: string,
    args: unknown[],
    asked: readonly PluginAsked[],
    invocation?: string,
  ): unknown
  log(level: LogLevel, text: string, source?: PluginLogSource, context?: string): void
  /** The script passed a limit; the environment is already disposed. */
  onCrash(reason: PluginCrashReason): void
  /** Whether the plugin declares `syncBackend`, expanding `network.fetch` host-call payloads. */
  syncBackend?: boolean
  limits?: Partial<EnvironmentLimits>
}

export class PluginScriptError extends PluginRequestError {
  constructor(
    code: PluginRequestError['code'],
    message: string,
    readonly logContext: string,
  ) {
    super({ code, message })
  }
}

const OUT_OF_MEMORY = 'InternalError: out of memory'
const LOG_LEVELS: readonly string[] = ['debug', 'info', 'warn', 'error']
const MAX_TIMER_MS = 2 ** 31 - 1
const HOST_FUNCTION_NAME_CHARS = 256
// What a log line is made from: twice its length, so that a secret across the cut is masked whole.
const LOG_CONTEXT_CHARS = 2 * PLUGIN_LOG_LINE_CHARS
// The engine looks at the time only within a job, which may be too short for it; the host looks
// after each of these many.
const JOBS_AT_A_TIME = 64
// How many log lines a script may still write once its time is up, until the engine stops it.
const LATE_LINES = 16
// What a hook keeps of the listeners that threw: how many messages, and how long each.
const HOOK_ERRORS_KEPT = 5
const HOOK_ERROR_CHARS = 500

// Runs inside the engine, before the plugin's script. `native` holds the host functions, which
// only this closure keeps; it returns the one function the host enters the script through.
const BOOTSTRAP = `(function (native) {
  'use strict'
  // As much of a text as the host reads, cut here so that no more is copied out of the engine.
  // Taken before the script runs, which may replace the method.
  const slice = Function.prototype.call.bind(String.prototype.slice)
  const brief = (text) => slice(text, 0, ${LOG_CONTEXT_CHARS + 1})
  const module = { exports: {} }
  const pending = new Map()
  const timers = new Map()
  const listeners = new Map()
  let nextId = 1
  const json = (value) => {
    const text = JSON.stringify(value)
    return text === undefined ? 'null' : text
  }
  const InternalErrorCtor = typeof InternalError === 'function' ? InternalError : null
  const describe = (error) => {
    try {
      return error instanceof Error ? error.name + ': ' + error.message : String(error)
    } catch {
      return 'Error'
    }
  }
  const outOfMemory = (error) => {
    // QuickJS falls back to a catchable null when it runs out of memory and cannot allocate an
    // InternalError, and unwinding a function frame can free local allocations before catch runs;
    // treat null as out-of-memory here to stay consistent with the host's thrown() check.
    if (error === null) return true
    try {
      if (
        InternalErrorCtor &&
        error instanceof InternalErrorCtor &&
        error.message === 'out of memory'
      ) {
        return true
      }
      return describe(error) === '${OUT_OF_MEMORY}'
    } catch {
      return false
    }
  }
  const format = (args) =>
    args
      .map((arg) => {
        if (typeof arg === 'string') return brief(arg)
        if (arg instanceof Error) return arg.stack ? describe(arg) + '\\n' + arg.stack : describe(arg)
        try {
          return json(arg)
        } catch {
          return String(arg)
        }
      })
      .join(' ')
  const print = (level) => (...args) => native.log(level, brief(format(args)))
  // What a script threw, as a log line tells it.
  const tell = (error) => {
    if (outOfMemory(error)) return '${OUT_OF_MEMORY}'
    if (typeof error === 'symbol') return 'Symbol'
    if (typeof error !== 'object' && typeof error !== 'function') return brief('' + error)
    const { name, message } = error
    return (
      (typeof name === 'string' ? brief(name) : 'Error') +
      ': ' +
      (typeof message === 'string' ? brief(message) : '')
    )
  }
  globalThis.module = module
  globalThis.exports = module.exports
  globalThis.console = Object.freeze({
    log: print('info'),
    info: print('info'),
    warn: print('warn'),
    error: print('error'),
    debug: print('debug'),
  })
  globalThis.kettu = Object.freeze({
    call(name, ...args) {
      return new Promise((resolve, reject) => {
        const id = nextId++
        pending.set(id, [resolve, reject])
        let refused
        try {
          refused = native.call(id, String(name), json(args))
        } catch (error) {
          pending.delete(id)
          if (!outOfMemory(error) && error instanceof Error) error.code = 'invalid_params'
          reject(error)
          return
        }
        if (refused === undefined) return
        pending.delete(id)
        reject(failed(refused))
      })
    },
    on(name, listener) {
      if (typeof listener !== 'function') throw new TypeError('The listener must be a function')
      let set = listeners.get(name)
      if (!set) listeners.set(name, (set = new Set()))
      set.add(listener)
      return () => {
        set.delete(listener)
      }
    },
  })
  globalThis.setTimeout = (callback, ms, ...args) => {
    if (typeof callback !== 'function') throw new TypeError('The callback must be a function')
    const id = nextId++
    native.timer(id, Number(ms) || 0)
    timers.set(id, () => callback(...args))
    return id
  }
  globalThis.clearTimeout = (id) => {
    if (timers.delete(id)) native.clearTimer(id)
  }
  const failed = (text) => {
    const { code, message } = JSON.parse(text)
    const error = new Error(message)
    error.code = code
    return error
  }
  const fail = (callId, error) =>
    native.settle(callId, 0, outOfMemory(error) ? '${OUT_OF_MEMORY}' : brief(describe(error)))
  return (kind, a, b, c) => {
    if (kind === 'thrown') return tell(a)
    if (kind === 'result') {
      const entry = pending.get(a)
      if (!entry) return
      pending.delete(a)
      if (b) entry[0](JSON.parse(c))
      else entry[1](failed(c))
    } else if (kind === 'timer') {
      const run = timers.get(a)
      if (!run) return
      timers.delete(a)
      const failed = (error) => {
        if (outOfMemory(error)) {
          native.settle(0, 0, '${OUT_OF_MEMORY}')
          return
        }
        native.log('error', brief('A timer callback failed: ' + describe(error)))
      }
      try {
        const result = run()
        if (result && typeof result.then === 'function') result.then(undefined, failed)
      } catch (error) {
        if (outOfMemory(error)) native.settle(0, 0, '${OUT_OF_MEMORY}')
        throw error
      }
    } else if (kind === 'event') {
      const set = listeners.get(a)
      if (!set) return
      const payload = JSON.parse(b)
      const failed = (error) => {
        if (outOfMemory(error)) {
          native.settle(0, 0, '${OUT_OF_MEMORY}')
          return
        }
        native.log('error', brief('A listener of "' + a + '" failed: ' + describe(error)))
      }
      for (const listener of [...set]) {
        try {
          const result = listener(payload)
          if (result && typeof result.then === 'function') result.then(undefined, failed)
        } catch (error) {
          if (outOfMemory(error)) {
            native.settle(0, 0, '${OUT_OF_MEMORY}')
            throw error
          }
          failed(error)
        }
      }
    } else if (kind === 'hook') {
      const set = listeners.get(b)
      const payload = JSON.parse(c)
      const errors = []
      // Reply listeners deliver a message. Their return values are never used.
      const reply = b === '${PLUGIN_BOT_CHANNEL_EVENTS.reply}'
      const failed = (error) => {
        if (outOfMemory(error)) {
          native.settle(0, 0, '${OUT_OF_MEMORY}')
          return
        }
        const text = describe(error)
        if (errors.length < ${HOOK_ERRORS_KEPT}) {
          const kept = slice(text, 0, ${HOOK_ERROR_CHARS + CUT_SECRET_CHARS + 1})
          if (reply) native.failed(a, kept)
          else errors.push(kept)
        }
        native.log('error', brief('A listener of "' + b + '" failed: ' + text))
      }
      const runs = []
      for (const listener of set ? [...set] : []) {
        try {
          const run = Promise.resolve(listener(payload))
          runs.push(reply ? run.then(() => {}, failed) : run)
        } catch (error) {
          if (outOfMemory(error)) {
            native.settle(0, 0, '${OUT_OF_MEMORY}')
            throw error
          }
          failed(error)
        }
      }
      Promise.allSettled(runs).then((settled) => {
        const answers = []
        for (const one of settled) {
          if (one.status === 'fulfilled') {
            if (!reply) answers.push(one.value === undefined ? null : one.value)
          } else if (outOfMemory(one.reason)) {
            fail(a, one.reason)
            return
          } else failed(one.reason)
        }
        let text
        try {
          text = json({ answers, errors })
        } catch (error) {
          fail(a, error)
          return
        }
        native.settle(a, 1, text)
      })
    } else if (kind === 'call') {
      const exported = module.exports
      const fn =
        exported !== null && typeof exported === 'object' && Object.hasOwn(exported, b)
          ? exported[b]
          : undefined
      if (typeof fn !== 'function') {
        native.settle(a, 0, 'The plugin exports no function "' + b + '"')
        return
      }
      let value
      try {
        value = fn(...JSON.parse(c))
      } catch (error) {
        if (outOfMemory(error)) {
          native.settle(0, 0, '${OUT_OF_MEMORY}')
          throw error
        }
        fail(a, error)
        return
      }
      Promise.resolve(value).then((settled) => {
        let text
        try {
          text = json(settled)
        } catch (error) {
          fail(a, error)
          return
        }
        native.settle(a, 1, text)
      }, (error) => fail(a, error))
    }
  }
})`

interface PendingCall {
  resolve(value: unknown): void
  reject(error: PluginRequestError): void
  timer: NodeJS.Timeout
  origin: Origin | null
  /** 本次请求允许回传的最大 JSON 字符数（常规 1 MiB，`sync.*` 钩子扩展至 3 MiB 以承载 2 MiB 密文 Base64）。 */
  maxChars: number
  replyErrors?: string[]
}

/** A text the script passes. Its length is known before any of it is copied out of the engine. */
interface ScriptText {
  chars: number
  read(): string
}

function failure(code: PluginRequestError['code'], message: string): PluginRequestError {
  return new PluginRequestError({ code, message })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Keep the same bounded input the agent host examines while redacting. */
function logContext(text: string): string {
  return text.length > LOG_CONTEXT_CHARS ? `${text.slice(0, LOG_CONTEXT_CHARS)}...` : text
}

function logLine(text: string): string {
  const context = logContext(text)
  const cut = context.length > LOG_CONTEXT_CHARS
  return cutMasked(redactLogText(context), PLUGIN_LOG_LINE_CHARS, cut)
}

/** The messages of the listeners that threw, which leave the process masked, as other errors do. */
function hookErrors(errors: unknown): string[] {
  if (!Array.isArray(errors)) return []
  return errors
    .slice(0, HOOK_ERRORS_KEPT)
    .filter((text) => typeof text === 'string')
    .map((text) => redactLogStart(text, HOOK_ERROR_CHARS))
}

/** A host call's arguments, parsed only as it starts: they can take far more than their text. */
function argumentsOf(json: string): unknown[] {
  let args: unknown
  try {
    args = JSON.parse(json)
  } catch {
    // Not JSON, which is no list either.
  }
  if (Array.isArray(args)) return args
  throw new PluginCallError('invalid_params', 'The arguments must be a list')
}

/** A failed host call as the script's side of the engine reads it. */
function refusal(error: unknown): string {
  const coded = error instanceof PluginCallError || error instanceof PluginRequestError
  const code = pluginCallErrorCode(coded ? error.code : null)
  return JSON.stringify({ code, message: errorText(error) } satisfies PluginCallFailure)
}

function resolveLimits(overrides?: Partial<EnvironmentLimits>): EnvironmentLimits {
  const limits: EnvironmentLimits = { ...DEFAULT_LIMITS }
  if (overrides) {
    if (overrides.callMs !== undefined) limits.callMs = overrides.callMs
    if (overrides.beforeSendMs !== undefined) limits.beforeSendMs = overrides.beforeSendMs
    if (overrides.answerMs !== undefined) limits.answerMs = overrides.answerMs
    if (overrides.actionMs !== undefined) limits.actionMs = overrides.actionMs
    if (overrides.memoryBytes !== undefined) limits.memoryBytes = overrides.memoryBytes
    if (overrides.stackBytes !== undefined) limits.stackBytes = overrides.stackBytes
    if (overrides.messageChars !== undefined) limits.messageChars = overrides.messageChars
    if (overrides.pending !== undefined) limits.pending = overrides.pending
    if (overrides.pendingChars !== undefined) limits.pendingChars = overrides.pendingChars
    if (overrides.waitingChars !== undefined) limits.waitingChars = overrides.waitingChars
  }
  if (
    !Number.isFinite(limits.memoryBytes) ||
    limits.memoryBytes < ENGINE_MIN_MEMORY_BYTES ||
    limits.memoryBytes > ENGINE_MAX_MEMORY_BYTES
  ) {
    throw failure(
      'invalid',
      `Plugin memory limit must be between ${ENGINE_MIN_MEMORY_BYTES} and ${ENGINE_MAX_MEMORY_BYTES} bytes`,
    )
  }
  return limits
}

function disposeHandle(handle: QuickJSHandle | null | undefined): void {
  if (handle?.alive) handle.dispose()
}

function withHandle<T>(handle: QuickJSHandle, use: (value: QuickJSHandle) => T): T {
  try {
    return use(handle)
  } finally {
    disposeHandle(handle)
  }
}

function disposePart(
  part: { alive: boolean; dispose(): void } | null | undefined,
  log: EnvironmentOptions['log'],
): void {
  if (!part?.alive) return
  try {
    part.dispose()
  } catch (error) {
    // The engine's instance is dropped with it either way.
    log('debug', `Could not release the engine cleanly: ${errorText(error)}`, 'host')
  }
}

function disposeRuntime(
  runtime: QuickJSRuntime | null,
  vm: QuickJSContext | null,
  log: EnvironmentOptions['log'],
): void {
  if (runtime?.alive) {
    try {
      runtime.removeInterruptHandler()
    } catch (error) {
      log('debug', `Could not release the engine cleanly: ${errorText(error)}`, 'host')
    }
  }
  disposePart(vm, log)
  disposePart(runtime, log)
}

function unwrapOrDispose(
  vm: QuickJSContext,
  result: ReturnType<QuickJSContext['callFunction']>,
): QuickJSHandle {
  if (!result.error) return result.value
  try {
    return vm.unwrapResult(result)
  } finally {
    disposeHandle(result.error)
  }
}

export class PluginEnvironment {
  readonly id: string | null
  private readonly calls = new Map<number, PendingCall>()
  private readonly timers = new Map<number, NodeJS.Timeout>()
  private readonly origins = new CallOrigins()
  private nextCall = 1
  private readonly hostCalls: { count: number; chars: number }
  private readonly turns: Turns
  private waitingChars = 0
  private overCallLimit = false
  /** The calls of Kettu's own tools the script waits for, and when the last one ended. */
  private toolCalls = 0
  private toolsEndedAt = -Infinity
  private deadline = Infinity
  private lateLines = 0
  private interrupted = false
  private outOfMemory = false
  private disposed = false
  /** Host-side opaque invocation id active only for the current synchronous/microtask turn. */
  private activeInvocation: string | undefined = undefined

  private constructor(
    private readonly options: EnvironmentOptions,
    private readonly limits: EnvironmentLimits,
    private runtime: QuickJSRuntime | null,
    private vm: QuickJSContext | null,
    private entry: QuickJSHandle | null,
  ) {
    this.id = options.id ?? null
    this.hostCalls = options.hostCalls ?? { count: 0, chars: 0 }
    this.turns = options.turns ?? new Turns()
  }

  /**
   * A new engine with `source` run in it. Rejects when the script throws as it loads; when it
   * passes a limit it also reports the crash.
   */
  static async create(options: EnvironmentOptions, source: string): Promise<PluginEnvironment> {
    const limits = resolveLimits(options.limits)
    const runtime = (await options.engine.instantiate(limits.memoryBytes)).newRuntime()
    // Set before the environment exists, so the handler and the host functions can name it.
    const self: { current: PluginEnvironment | null } = { current: null }
    let vm: QuickJSContext | null = null
    let native: QuickJSHandle | null = null
    let boot: QuickJSHandle | null = null
    let entry: QuickJSHandle | null = null
    let environment: PluginEnvironment
    try {
      runtime.setMemoryLimit(limits.memoryBytes)
      runtime.setMaxStackSize(limits.stackBytes)
      vm = runtime.newContext()
      const ctx = vm
      runtime.setInterruptHandler(() => self.current?.overdue() ?? false)
      native = ctx.newObject()
      const nativeObj = native
      const expose = (
        name: string,
        run: (env: PluginEnvironment, ...args: QuickJSHandle[]) => string | void,
      ) =>
        withHandle(
          ctx.newFunction(name, (...args) => {
            const current = self.current
            const text = current ? run(current, ...args) : undefined
            return typeof text === 'string' ? ctx.newString(text) : ctx.undefined
          }),
          (handle) => ctx.setProp(nativeObj, name, handle),
        )
      const textOf = (handle: QuickJSHandle): ScriptText => ({
        // The script may have replaced what makes the text; anything but a string is refused.
        chars:
          ctx.typeof(handle) === 'string'
            ? withHandle(ctx.getProp(handle, 'length'), (length) => ctx.getNumber(length))
            : Infinity,
        read: () => ctx.getString(handle),
      })
      expose('call', (env, id, name, args) =>
        env.hostCall(ctx.getNumber(id!), textOf(name!), textOf(args!)),
      )
      expose('settle', (env, id, ok, text) =>
        env.settle(ctx.getNumber(id!), ctx.getNumber(ok!) === 1, textOf(text!)),
      )
      expose('failed', (env, id, text) => env.noteFailure(ctx.getNumber(id!), textOf(text!)))
      expose('timer', (env, id, ms) => env.startTimer(ctx.getNumber(id!), ctx.getNumber(ms!)))
      expose('clearTimer', (env, id) => env.clearTimer(ctx.getNumber(id!)))
      expose('log', (env, level, text) => env.guestLog(ctx.getString(level!), textOf(text!)))
      boot = unwrapOrDispose(ctx, ctx.evalCode(BOOTSTRAP, 'kettu:bootstrap'))
      entry = unwrapOrDispose(ctx, ctx.callFunction(boot, ctx.undefined, native))
      environment = new PluginEnvironment(options, limits, runtime, vm, entry)
      self.current = environment
    } catch (error) {
      disposePart(entry, options.log)
      disposePart(boot, options.log)
      disposePart(native, options.log)
      disposeRuntime(runtime, vm, options.log)
      throw error
    }
    disposeHandle(boot)
    disposeHandle(native)
    await environment.inTurn(() => {
      const failed = environment.enter(limits.callMs, () => vm.evalCode(source, 'plugin.js'))
      if (failed === null) return
      const crashed = environment.disposed
      // Still in the same turn, so that none of the calls the script made is started.
      environment.dispose()
      const prefix = "The plugin's script failed to load: "
      const context = logContext(prefix + failed)
      throw new PluginScriptError(crashed ? 'crashed' : 'failed', prefix + logLine(failed), context)
    })
    return environment
  }

  /**
   * Calls a function the script exported, with the answer it returns or resolves to. `asked` are
   * the sessions it is called for.
   */
  call(
    name: string,
    args: unknown[],
    deadline: PluginDeadline,
    asked: readonly PluginAsked[] = [],
  ): Promise<unknown> {
    return this.request('call', name, args, deadline, asked)
  }

  /**
   * Asks the listeners the script registered for an event, within the hook deadline unless
   * `deadline` is `call` or `action`: what each returned or resolved to, in the order they were
   * added. A listener that throws is left out of the answers and its message is kept beside them.
   */
  async hook(
    name: string,
    payload: unknown,
    deadline: PluginDeadline = 'before-send',
    invocation?: string,
  ): Promise<PluginHookReply> {
    const reply = await this.request('hook', name, payload ?? null, deadline, [], invocation)
    // The script may have replaced what the engine makes the answer with.
    const { answers, errors } = Object(reply) as Partial<Record<keyof PluginHookReply, unknown>>
    return { answers: Array.isArray(answers) ? answers : [], errors: hookErrors(errors) }
  }

  private request(
    kind: 'call' | 'hook',
    name: string,
    value: unknown,
    deadline: PluginDeadline,
    asked: readonly PluginAsked[] = [],
    invocation?: string,
  ): Promise<unknown> {
    if (this.disposed) return Promise.reject(failure('crashed', 'The plugin has stopped'))
    // `sync.*` 同步后端钩子需支持传输最大 2 MiB 的密文 Base64 载荷，其他调用保持默认 1 MiB 限制。
    const maxChars =
      kind === 'hook' && name.startsWith('sync.')
        ? Math.max(this.limits.messageChars, PLUGIN_SYNC_MESSAGE_LIMIT_CHARS)
        : this.limits.messageChars
    let text: string
    try {
      text = this.encode(value, maxChars)
    } catch (error) {
      return Promise.reject(error as Error)
    }
    const quick = deadline === 'before-send'
    const answerMs = quick
      ? this.limits.beforeSendMs
      : deadline === 'action'
        ? this.limits.actionMs
        : this.limits.answerMs
    return new Promise((resolve, reject) => {
      const id = this.nextCall++
      const startedAt = performance.now()
      const expire = (): void => {
        const left = quick ? 0 : this.answerLeft(startedAt, answerMs)
        if (left > 0) {
          pending.timer = setTimeout(expire, left)
          return
        }
        this.finish(id)
        this.options.log('warn', `"${name}" did not answer within ${answerMs} ms`, 'host')
        // A listener can fail while another is still running.
        if (pending.replyErrors?.length)
          return resolve({ answers: [], errors: pending.replyErrors })
        reject(failure('timeout', `The plugin did not answer within ${answerMs} ms`))
      }
      const pending: PendingCall = {
        resolve,
        reject,
        timer: setTimeout(expire, answerMs),
        origin: this.origins.begin(asked),
        maxChars,
        replyErrors: kind === 'hook' && name === PLUGIN_BOT_CHANNEL_EVENTS.reply ? [] : undefined,
      }
      this.calls.set(id, pending)
      this.turns.enter(this, () => {
        // It was given up on, or the plugin was stopped, before its turn came.
        if (!this.calls.has(id)) return
        const failed = this.dispatch(
          quick ? this.limits.beforeSendMs : this.limits.callMs,
          [kind, id, name, text],
          pending.origin,
          invocation,
        )
        if (failed !== null) this.finish(id)?.reject(failure('failed', logLine(failed)))
      })
    })
  }

  /**
   * How much longer the script's answer is waited for once its time is up: while it waits for one
   * of Kettu's own tools, which may take minutes, its time does not run, and starts over after.
   */
  private answerLeft(startedAt: number, answerMs: number): number {
    const now = performance.now()
    const due = this.toolCalls > 0 ? answerMs : this.toolsEndedAt + answerMs - now
    return Math.min(due, startedAt + PLUGIN_TOOL_ANSWER_MAX_MS - now)
  }

  /** Delivers an event to the listeners the script registered for it. */
  async event(name: string, payload: unknown): Promise<void> {
    if (this.disposed) throw failure('crashed', 'The plugin has stopped')
    const text = this.encode(payload ?? null)
    await this.inTurn(() => {
      const failed = this.dispatch(this.limits.callMs, ['event', name, text])
      if (failed !== null) throw failure(this.disposed ? 'crashed' : 'failed', logLine(failed))
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const id of [...this.calls.keys()]) {
      this.finish(id)?.reject(failure('crashed', 'The plugin has stopped'))
    }
    // An outstanding host answer may still hold this environment.
    const { entry, vm, runtime } = this
    this.entry = null
    this.vm = null
    this.runtime = null
    disposePart(entry, this.options.log)
    disposeRuntime(runtime, vm, this.options.log)
  }

  private overdue(): boolean {
    if (this.overCallLimit) return true
    if (performance.now() <= this.deadline) return false
    this.interrupted = true
    return true
  }

  private encode(value: unknown, maxChars = this.limits.messageChars): string {
    const text = JSON.stringify(value) ?? 'null'
    if (text.length > maxChars) {
      throw failure('too_large', `A value of ${text.length} characters is too large to pass`)
    }
    return text
  }

  /** Settles once `run` had its turn; what it throws rejects. */
  private inTurn(run: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.turns.enter(this, () => {
        try {
          resolve(run())
        } catch (error) {
          reject(error as Error)
        }
      })
    })
  }

  /** Enters the script with `args`, for the call `origin` stands for. */
  private dispatch(
    limitMs: number,
    args: (string | number)[],
    origin: Origin | null = null,
    invocation?: string,
  ): string | null {
    const { vm, entry } = this
    if (!vm || !entry) return 'The plugin has stopped'
    const run = (): ReturnType<QuickJSContext['callFunction']> => {
      const handles: QuickJSHandle[] = []
      try {
        for (const arg of args) {
          handles.push(typeof arg === 'string' ? vm.newString(arg) : vm.newNumber(arg))
        }
        return vm.callFunction(entry, vm.undefined, ...handles)
      } finally {
        for (const handle of handles) disposeHandle(handle)
      }
    }
    return this.origins.within(origin, () => this.enter(limitMs, run, invocation))
  }

  /**
   * Runs the script through `run` and then the jobs it queued, all against one deadline. Returns
   * what it threw, or null; an environment that passed a limit is disposed and reported.
   */
  private enter(
    limitMs: number,
    run: () => ReturnType<QuickJSContext['callFunction']>,
    invocation?: string,
  ): string | null {
    const { runtime, vm } = this
    if (!runtime || !vm) return 'The plugin has stopped'
    let failed: string | null = null
    this.interrupted = false
    this.lateLines = 0
    this.deadline = performance.now() + limitMs
    const prevInvocation = this.activeInvocation
    this.activeInvocation = invocation
    try {
      const result = run()
      if (result.error) failed = this.thrown(vm, result.error)
      else disposeHandle(result.value)
      // Also after an error: a job left behind would run in the next entry, for another call.
      let firstBatch = true
      while (
        !this.interrupted &&
        !this.outOfMemory &&
        !this.overCallLimit &&
        runtime.hasPendingJob() &&
        (firstBatch || !this.overdue())
      ) {
        firstBatch = false
        const jobs = runtime.executePendingJobs(JOBS_AT_A_TIME)
        if (jobs.error) {
          const error = this.thrown(vm, jobs.error)
          failed ??= error
        }
      }
    } catch (error) {
      // The engine could not even take the arguments, which happens when its memory is full.
      this.outOfMemory = true
      failed = errorText(error)
    } finally {
      this.activeInvocation = prevInvocation
      this.deadline = Infinity
    }
    if (this.overCallLimit) {
      this.crash('calls')
      return 'It exceeded the host call limit and was stopped'
    }
    if (this.interrupted) {
      this.crash('deadline')
      return `It ran longer than ${limitMs} ms and was stopped`
    }
    if (this.outOfMemory) {
      this.crash('memory')
      return 'It used more memory than a plugin may and was stopped'
    }
    return failed
  }

  /** What the script threw, told by the engine so that no more is copied than a log line needs. */
  private thrown(vm: QuickJSContext, error: QuickJSHandle): string {
    let text: string | null = null
    try {
      if (vm.sameValue(error, vm.null)) text = OUT_OF_MEMORY
      else if (this.entry) {
        const { entry } = this
        const told = withHandle(vm.newString('thrown'), (kind) =>
          vm.callFunction(entry, vm.undefined, kind, error),
        )
        withHandle(told.error ?? told.value, (answer) => {
          if (!told.error && vm.typeof(answer) === 'string') text = vm.getString(answer)
        })
      }
    } catch {
      // The engine could not take the call, which happens when its memory is full.
    } finally {
      if (text === null) text = this.memoryExhausted(vm) ? OUT_OF_MEMORY : 'Error'
      disposeHandle(error)
    }
    if (text === OUT_OF_MEMORY) this.outOfMemory = true
    return logContext(text)
  }

  private memoryExhausted(vm: QuickJSContext): boolean {
    try {
      const probe = vm.evalCode('({ a: 1 })')
      if (probe.error) {
        probe.error.dispose()
        return true
      }
      probe.value.dispose()
      return false
    } catch {
      return true
    }
  }

  private crash(reason: PluginCrashReason): void {
    if (this.disposed) return
    this.dispose()
    this.options.onCrash(reason)
  }

  private finish(id: number): PendingCall | null {
    const call = this.calls.get(id)
    if (!call) return null
    this.calls.delete(id)
    this.origins.end(call.origin)
    clearTimeout(call.timer)
    return call
  }

  // The host functions. Each is called from inside the script, so it never enters the script
  // itself, and throws only what the script may see.

  private hostCallMaxChars(name: string): number {
    if (this.options.syncBackend === true && name === 'network.fetch') {
      return Math.max(this.limits.messageChars, PLUGIN_SYNC_MESSAGE_LIMIT_CHARS)
    }
    return this.limits.messageChars
  }

  /** Starts a host function for the script; one that cannot start is refused at once. */
  private hostCall(id: number, name: ScriptText, args: ScriptText): string | void {
    // Nothing more is read of a script that passed the limit, until the engine stops it.
    if (this.overCallLimit) return
    if (name.chars > HOST_FUNCTION_NAME_CHARS) {
      this.overCallLimit = true
      return
    }
    if (this.hostCalls.count >= this.limits.pending) {
      return refusal(new PluginCallError('busy', 'Too many calls wait for an answer'))
    }
    const called = name.read()
    const maxChars = this.hostCallMaxChars(called)
    const { chars } = args
    if (chars > maxChars) {
      return refusal(new PluginCallError('too_large', 'The arguments are too large'))
    }
    if (this.hostCalls.chars + chars > this.limits.pendingChars) {
      return refusal(new PluginCallError('busy', 'Too many arguments wait for an answer'))
    }
    const json = args.read()
    const invocation = this.activeInvocation
    const tool = called === PLUGIN_TOOL_CALL
    this.hostCalls.count++
    this.hostCalls.chars += chars
    if (tool) this.toolCalls++
    const asked = this.origins.asked()
    const origin = this.origins.now()
    const answer = (ok: boolean, text: string): void => {
      const fits = this.waitingChars + text.length <= this.limits.waitingChars
      const passed = fits ? text : refusal(new PluginCallError('busy', 'Too many answers wait'))
      this.waitingChars += passed.length
      // The call counts until the script hears of it, so what waits for a turn stays bounded.
      this.turns.enter(this, () => {
        this.waitingChars -= passed.length
        this.hostCalls.count--
        this.hostCalls.chars -= chars
        if (tool) {
          this.toolCalls--
          this.toolsEndedAt = performance.now()
        }
        if (this.disposed) return
        const failed = this.dispatch(
          this.limits.callMs,
          ['result', id, ok && fits ? 1 : 0, passed],
          origin,
          invocation,
        )
        if (failed !== null) {
          const context = logContext(failed)
          this.options.log('error', logLine(context), 'host', context)
        }
      })
    }
    Promise.resolve()
      .then(() =>
        this.disposed ? null : this.options.callHost(called, argumentsOf(json), asked, invocation),
      )
      .then((value) => this.encode(value ?? null, maxChars))
      .then(
        (text) => answer(true, text),
        (error: unknown) => answer(false, refusal(error)),
      )
  }

  private noteFailure(id: number, text: ScriptText): void {
    if (this.interrupted || this.outOfMemory || this.overCallLimit) return
    const errors = this.calls.get(id)?.replyErrors
    if (!errors || errors.length >= HOOK_ERRORS_KEPT) return
    // Keep enough context for hookErrors to mask before truncating.
    const limit = HOOK_ERROR_CHARS + CUT_SECRET_CHARS + 1
    errors.push(text.chars <= limit ? text.read() : 'Reply listener failed')
  }

  private settle(id: number, ok: boolean, text: ScriptText): void {
    if (!ok && text.chars === OUT_OF_MEMORY.length && text.read() === OUT_OF_MEMORY) {
      this.outOfMemory = true
    }
    // A script past a limit still runs its rejection handlers; the crash answers its calls.
    if (this.interrupted || this.outOfMemory || this.overCallLimit) return
    // A script can answer again and again; only what still waits is read.
    const call = this.finish(id)
    if (!call) return
    if (call.replyErrors?.length) return call.resolve({ answers: [], errors: call.replyErrors })
    if (text.chars > call.maxChars) {
      return call.reject(failure('too_large', 'The answer is too large to pass'))
    }
    if (!ok) return call.reject(failure('failed', logLine(text.read())))
    if (this.waitingChars + text.chars > this.limits.waitingChars) {
      return call.reject(failure('too_large', 'Too many answers wait to be passed'))
    }
    const json = text.read()
    this.waitingChars += json.length
    this.turns.pass(this, () => {
      this.waitingChars -= json.length
      try {
        call.resolve(JSON.parse(json))
      } catch {
        call.reject(failure('failed', 'The answer is not JSON'))
      }
    })
  }

  private startTimer(id: number, ms: number): void {
    if (this.timers.size >= this.limits.pending) throw new Error('Too many timers')
    const delay = Math.min(Math.max(Number.isFinite(ms) ? ms : 0, 1), MAX_TIMER_MS)
    const origin = this.origins.now()
    this.timers.set(
      id,
      setTimeout(() => {
        this.turns.enter(this, () => {
          // It counts until its turn comes, and the script may clear it until then.
          if (!this.timers.delete(id)) return
          const failed = this.dispatch(this.limits.callMs, ['timer', id], origin)
          if (failed !== null) {
            const context = logContext(failed)
            this.options.log('error', logLine(context), 'host', context)
          }
        })
      }, delay),
    )
  }

  private clearTimer(id: number): void {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
  }

  private guestLog(level: string, text: ScriptText): void {
    // Masking and writing a line takes longer than the engine counts it for.
    if (performance.now() > this.deadline && this.lateLines++ >= LATE_LINES) return
    const context = logContext(text.read())
    this.options.log(
      LOG_LEVELS.includes(level) ? (level as LogLevel) : 'info',
      logLine(context),
      'plugin',
      context,
    )
  }
}

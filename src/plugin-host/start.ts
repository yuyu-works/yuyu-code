// The plugin host's process, whatever runs it: the control channel of the process that started
// it, and the agent host's port. index.ts runs it in Electron's utility process, node-main.ts
// under Node.js.

import { readFile, stat } from 'node:fs/promises'
import { addLogSecretSource, LOG_LIMITS, writeLog } from '@shared/log/process-log'
import { isPluginAsked } from '@shared/plugin-asked'
import {
  isPluginId,
  isPluginScript,
  pluginCallWaitMs,
  PluginRequestError,
  PluginCallError,
  pluginCallErrorCode,
  type AgentToPluginHost,
  type MainToPluginHost,
  type PluginCallFailure,
  type PluginError,
  type PluginHostToAgent,
  type PluginHostToMain,
} from '@shared/plugin-host'
import type { ControlChannel, PortChannel } from '@shared/port-channel'
import type { LogLevel } from '@shared/log/process-log'
import { loadEngine, type Engine } from './engine'
import type { EnvironmentLimits } from './environment'
import { HOST_FUNCTIONS } from './host-functions'
import { PluginManager, type ManagerLogSource, type ScriptStamp } from './plugins'

export interface StartedPluginHost {
  /** The agent host's port, which replaces the one before it. */
  connect(port: PortChannel<PluginHostToAgent>): void
}

interface Forwarded {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

function asError(error: unknown): PluginError {
  if (error instanceof PluginRequestError) {
    const { code, message, scriptReadRetryAt } = error
    return { code, message, ...(scriptReadRetryAt !== undefined ? { scriptReadRetryAt } : {}) }
  }
  return { code: 'failed', message: error instanceof Error ? error.message : String(error) }
}

/** Serves the agent host's requests on `port` from `manager`; `secrets` are kept as it says. */
function servePort(
  port: PortChannel<PluginHostToAgent>,
  manager: PluginManager,
  secrets: Map<string, string[]>,
  answerFunction: (
    callId: number,
    answer: { result: unknown } | { error: PluginCallFailure },
  ) => void,
): void {
  const answer = (requestId: number, run: () => unknown): void => {
    Promise.resolve()
      .then(run)
      .then((result) => {
        try {
          port.send({ type: 'answer', requestId, result: result ?? null })
        } catch (error) {
          try {
            port.send({ type: 'answer', requestId, error: asError(error) })
          } catch {
            // The port is already unusable, so there is nowhere to report the send failure.
          }
        }
      })
      .catch((error: unknown) => {
        try {
          port.send({ type: 'answer', requestId, error: asError(error) })
        } catch {
          // The port is already unusable, so there is nowhere to report the send failure.
        }
      })
  }
  const invalid = (what: string): never => {
    throw new PluginRequestError({ code: 'invalid', message: what })
  }
  port.onMessage((data) => {
    if (typeof data !== 'object' || data === null) return
    const message = data as AgentToPluginHost
    if (message.type === 'restore') {
      if (Array.isArray(message.disabled)) manager.restore(message.disabled, message.hung)
      return
    }
    if (message.type === 'log-secrets') {
      const { pluginId, values } = message
      if (!isPluginId(pluginId) || !Array.isArray(values)) return
      if (values.length === 0) secrets.delete(pluginId)
      else
        secrets.set(
          pluginId,
          values.filter((value) => typeof value === 'string'),
        )
      return
    }
    if (message.type === 'function-result') {
      if (!Number.isSafeInteger(message.callId)) return
      answerFunction(
        message.callId,
        'error' in message
          ? {
              error: {
                code: pluginCallErrorCode(message.error?.code),
                message: String(message.error?.message ?? 'It failed'),
              },
            }
          : { result: message.result },
      )
      return
    }
    const { requestId } = message
    if (!Number.isSafeInteger(requestId)) return
    answer(requestId, () => {
      switch (message.type) {
        case 'activate':
          if (!isPluginScript(message.plugin) || typeof message.trigger !== 'string') {
            return invalid('The plugin or what wakes it is not valid')
          }
          return manager.activate(message.plugin, message.trigger)
        case 'call':
          if (
            !isPluginId(message.pluginId) ||
            typeof message.name !== 'string' ||
            !Array.isArray(message.args) ||
            !(message.asked ?? []).every(isPluginAsked)
          ) {
            return invalid('The call is not valid')
          }
          return manager.call(
            message.pluginId,
            message.name,
            message.args,
            message.deadline === 'before-send'
              ? 'before-send'
              : message.deadline === 'action'
                ? 'action'
                : 'call',
            message.asked,
          )
        case 'event':
          if (!isPluginId(message.pluginId) || typeof message.name !== 'string') {
            return invalid('The event is not valid')
          }
          return manager.event(message.pluginId, message.name, message.payload)
        case 'hook':
          if (!isPluginId(message.pluginId) || typeof message.name !== 'string') {
            return invalid('The hook is not valid')
          }
          return manager.hook(
            message.pluginId,
            message.name,
            message.payload,
            message.deadline === 'call'
              ? 'call'
              : message.deadline === 'action'
                ? 'action'
                : 'before-send',
            typeof message.invocation === 'string' ? message.invocation : undefined,
          )
        case 'deactivate':
          if (
            !isPluginId(message.pluginId) ||
            (message.forget !== undefined && typeof message.forget !== 'boolean')
          ) {
            return invalid('The plugin is not valid')
          }
          return manager.deactivate(message.pluginId, message.forget === true)
        case 'enable':
          if (!isPluginId(message.pluginId)) return invalid('The plugin is not valid')
          return manager.enable(message.pluginId)
        default:
          return invalid('Unknown request')
      }
    })
  })
}

export interface PluginServiceOptions {
  engine: Engine
  now?(): number
  readScript(scriptPath: string): Promise<string>
  statScript?(scriptPath: string): Promise<ScriptStamp | null>
  log(pluginId: string, level: LogLevel, text: string): void
  onRun?(pluginId: string | null): void
  limits?: Partial<EnvironmentLimits>
}

export interface PluginService {
  /** The agent host's port, which replaces the one before it. */
  connect(port: PortChannel<PluginHostToAgent>): void
  /** Unloads every plugin and closes the port. */
  stop(): void
}

const unreachable = () => new PluginCallError('unavailable', 'The host function cannot be reached')

/** The plugins and the one port they are reached through. */
export function createPluginService(options: PluginServiceOptions): PluginService {
  let port: PortChannel<PluginHostToAgent> | null = null
  const forwarded = new Map<number, Forwarded>()
  const logRates = new Map<string, { start: number; count: number }>()
  /** The secrets each loaded script holds, which this process's log masks. */
  const secrets = new Map<string, string[]>()
  const endMasking = addLogSecretSource(() => [...secrets.values()].flat())
  const now = options.now ?? Date.now
  let nextForward = 1

  function dropForwarded(): void {
    for (const [callId, call] of forwarded) {
      forwarded.delete(callId)
      clearTimeout(call.timer)
      call.reject(unreachable())
    }
  }

  const emitLog = (
    pluginId: string,
    level: LogLevel,
    text: string,
    source?: ManagerLogSource,
    context?: string,
  ): void => {
    options.log(pluginId, level, text)
    if (!port) return
    const at = now()
    if (source !== 'stop') {
      let rate = logRates.get(pluginId)
      if (!rate || at - rate.start >= 60_000) {
        rate = { start: at, count: 0 }
        logRates.set(pluginId, rate)
      }
      if (rate.count >= LOG_LIMITS.linesPerMinute) return
      rate.count++
    }
    port.send({
      type: 'log',
      pluginId,
      level,
      text: context ?? text,
      at,
      ...(source ? { source: source === 'stop' ? 'host' : source } : {}),
    })
  }

  // Apart from the sending, so that nothing here keeps the arguments while the answer is awaited.
  function awaitAnswer(
    callId: number,
    pluginId: string,
    name: string,
    timeoutMs: number,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        forwarded.delete(callId)
        const msg = `Host call "${name}" timed out after ${timeoutMs}ms`
        emitLog(pluginId, 'error', msg, 'host')
        reject(new PluginCallError('timeout', `"${name}" did not answer`))
      }, timeoutMs)
      forwarded.set(callId, { resolve, reject, timer })
    })
  }

  const manager = new PluginManager({
    engine: options.engine,
    functions: HOST_FUNCTIONS,
    forward: (pluginId, name, args, asked, invocation) => {
      const to = port
      if (!to) return Promise.reject(unreachable())
      const callId = nextForward++
      const answer = awaitAnswer(callId, pluginId, name, pluginCallWaitMs(name, args))
      try {
        to.send({
          type: 'function-call',
          callId,
          pluginId,
          name,
          args,
          ...(asked.length > 0 ? { asked } : {}),
          ...(invocation ? { invocation } : {}),
        })
      } catch (error) {
        const call = forwarded.get(callId)
        forwarded.delete(callId)
        clearTimeout(call?.timer)
        call?.reject(error instanceof Error ? error : new Error(String(error)))
      }
      return answer
    },
    readScript: options.readScript,
    ...(options.statScript ? { statScript: options.statScript } : {}),
    log: emitLog,
    onStatus: (plugins) => port?.send({ type: 'status', plugins }),
    onRun: (pluginId) => options.onRun?.(pluginId),
    ...(options.now ? { now: options.now } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  })

  return {
    connect: (next) => {
      // A new port is a new agent host, which knows nothing of what the last one loaded.
      port?.close()
      manager.clear()
      secrets.clear()
      logRates.clear()
      dropForwarded()
      port = next
      next.onClose(() => {
        if (port !== next) return
        port = null
        manager.clear()
        secrets.clear()
        logRates.clear()
        dropForwarded()
      })
      servePort(next, manager, secrets, (callId, answer) => {
        const call = forwarded.get(callId)
        if (!call) return
        forwarded.delete(callId)
        clearTimeout(call.timer)
        if ('error' in answer) {
          call.reject(new PluginCallError(answer.error.code, answer.error.message))
        } else {
          call.resolve(answer.result)
        }
      })
    },
    stop: () => {
      manager.clear()
      secrets.clear()
      endMasking()
      logRates.clear()
      dropForwarded()
      port?.close()
      port = null
    },
  }
}

export function startPluginHost(
  control: ControlChannel<MainToPluginHost, PluginHostToMain>,
): StartedPluginHost {
  let service: PluginService | null = null
  let starting = false
  let waiting: PortChannel<PluginHostToAgent> | null = null

  async function init(message: Extract<MainToPluginHost, { type: 'plugin-host:init' }>) {
    const engine = await loadEngine(new Uint8Array(await readFile(message.wasmPath)))
    service = createPluginService({
      engine,
      readScript: (scriptPath) => readFile(scriptPath, 'utf8'),
      statScript: async (scriptPath) => {
        try {
          const info = await stat(scriptPath)
          return { mtimeMs: info.mtimeMs, size: info.size }
        } catch {
          return null
        }
      },
      log: (pluginId, level, text) => writeLog(level, `plugin:${pluginId}`, text),
      onRun: (pluginId) => control.send({ type: 'plugin-host:running', pluginId }),
    })
    if (waiting) service.connect(waiting)
    waiting = null
    control.send({ type: 'plugin-host:ready' })
  }

  control.onMessage((message) => {
    switch (message.type) {
      case 'plugin-host:init':
        if (starting) return
        starting = true
        init(message).catch((error: unknown) => {
          // Without its engine the host cannot run; the process that started it restarts it.
          console.error('Plugin host failed to start:', error)
          process.exit(1)
        })
        break
      case 'plugin-host:ping':
        control.send({ type: 'plugin-host:pong', id: message.id })
        break
      case 'plugin-host:shutdown':
        service?.stop()
        control.send({ type: 'plugin-host:stopped' })
        // Lets plugin-host:stopped leave before the process ends.
        setImmediate(() => process.exit(0))
        break
    }
  })

  return {
    connect: (next) => {
      if (service) service.connect(next)
      else {
        waiting?.close()
        waiting = next
      }
    },
  }
}

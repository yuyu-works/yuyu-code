// Commands to one `pi --mode rpc` process and what it sends back: each command carries an id its
// response repeats, and every other record is an event of the session.

import type { Readable, Writable } from 'node:stream'
import { t } from '../i18n'
import { LocalizedError } from '../localized-error'
import { responseTimeout } from '../response-timeout'
import { jsonLineWriter, readJsonLines, type JsonLineWriter } from './jsonl'
import type { PiEvent, PiResponse, PiUiAnswer } from './protocol'

const ABORT_TIMEOUT_MS = 15_000

/** A command pi answered with `success: false`. */
export class PiCommandError extends Error {
  constructor(
    readonly command: string,
    message: string,
  ) {
    super(message)
    this.name = 'PiCommandError'
  }
}

/** The process went before the answer came. */
export class PiClosed extends Error {
  constructor() {
    super('The pi process closed its connection')
    this.name = 'PiClosed'
  }
}

export interface PiRpcHandlers {
  event(event: PiEvent): void
  traffic(direction: 'in' | 'out', message: unknown): void
  /** A line of stdout that is no record, which pi keeps for stderr since 0.61.0. */
  garbage(line: string): void
}

interface Pending {
  command: string
  resolve(data: unknown): void
  reject(error: Error): void
  cancelTimer?: () => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class PiRpc {
  /** Settles once the process's stdout ended. */
  readonly closed: Promise<void>
  private readonly writer: JsonLineWriter
  private readonly pending = new Map<string, Pending>()
  private nextId = 1
  private ended = false

  constructor(
    stdin: Writable,
    stdout: Readable,
    private readonly handlers: PiRpcHandlers,
  ) {
    this.writer = jsonLineWriter(stdin)
    this.closed = readJsonLines(stdout, {
      record: (value) => this.take(value),
      garbage: (line) => handlers.garbage(line),
    }).then(() => this.finish())
  }

  get isClosed(): boolean {
    return this.ended
  }

  /** Return on time. Only process termination waits for a fresh window after a host pause. */
  async abort(stop: (error: unknown) => Promise<void>): Promise<void> {
    const due = Promise.withResolvers<void>()
    const timer = setTimeout(due.resolve, ABORT_TIMEOUT_MS).unref()
    const abort = this.request({ type: 'abort' }, ABORT_TIMEOUT_MS).catch(stop)
    await Promise.race([abort, due.promise]).finally(() => clearTimeout(timer))
  }

  /**
   * Sends a command and resolves with its response's `data`. Rejects with `PiCommandError` when pi
   * refuses it, `PiClosed` when the process goes first, and after `timeoutMs` when one is given.
   * An abort timeout triggers a forced stop, so keep its reply eligible across host pauses.
   */
  request<T = unknown>(
    command: { type: string } & Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    if (this.ended) return Promise.reject(new PiClosed())
    const id = `k${this.nextId++}`
    const record = { id, ...command }
    return new Promise<T>((resolve, reject) => {
      const pending: Pending = {
        command: command.type,
        resolve: (data) => resolve(data as T),
        reject,
      }
      if (timeoutMs !== undefined) {
        const expire = () => {
          if (!this.pending.delete(id)) return
          reject(
            new LocalizedError({
              key: 'pi.noAnswer',
              params: { command: command.type, seconds: timeoutMs / 1000 },
            }),
          )
        }
        if (command.type === 'abort') {
          pending.cancelTimer = responseTimeout(timeoutMs, expire, {
            deadline: Infinity,
            unref: true,
          })
        } else {
          const timer = setTimeout(expire, timeoutMs)
          timer.unref?.()
          pending.cancelTimer = () => clearTimeout(timer)
        }
      }
      this.pending.set(id, pending)
      this.handlers.traffic('out', record)
      this.writer.write(record).catch(() => {
        if (!this.pending.delete(id)) return
        pending.cancelTimer?.()
        reject(new PiClosed())
      })
    })
  }

  /** Answers an extension's dialog, which pi takes without a response of its own. */
  answer(id: string, answer: PiUiAnswer): void {
    if (this.ended) return
    const record = { type: 'extension_ui_response', id, ...answer }
    this.handlers.traffic('out', record)
    this.writer.write(record).catch(() => {})
  }

  /** Closes pi's stdin, which asks it for an orderly shutdown. */
  end(): void {
    this.writer.end()
  }

  private take(value: unknown): void {
    this.handlers.traffic('in', value)
    if (!isRecord(value) || typeof value.type !== 'string') return
    if (value.type !== 'response') {
      this.handlers.event(value as unknown as PiEvent)
      return
    }
    const response = value as unknown as PiResponse
    const pending = typeof response.id === 'string' ? this.pending.get(response.id) : undefined
    if (!pending) return
    this.pending.delete(response.id!)
    pending.cancelTimer?.()
    if (response.success) pending.resolve(response.data)
    else {
      pending.reject(new PiCommandError(pending.command, response.error ?? t('pi.refused')))
    }
  }

  private finish(): void {
    if (this.ended) return
    this.ended = true
    for (const pending of this.pending.values()) {
      pending.cancelTimer?.()
      pending.reject(new PiClosed())
    }
    this.pending.clear()
  }
}

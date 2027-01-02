// JSON-RPC 2.0 between Kettu and `codex app-server`, one message per line. Codex sends its own
// messages without the `jsonrpc` field; both forms are read.

import { AgentRequestError } from '../connection'
import type { AgentTransport } from '../driver'
import { t } from '../i18n'
import { providerErrorRedactor } from '../providers/headers'
import { isCodexConfigWarningMessage } from './config-warning'
import { isRecord } from './configured-mcp'
import type { RequestId } from './protocol'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours

export interface MessageStream {
  readable: ReadableStream<unknown>
  writable: WritableStream<unknown>
}

type Unreadable = (prefix: string, bytes: number, tooLarge: boolean) => void

interface RpcChannel {
  readonly broken?: boolean
  write(message: unknown): Promise<void>
  read(onMessage: (message: unknown) => void, unreadable: Unreadable): Promise<void>
  close(): void
}

export type RpcStream = MessageStream | RpcChannel

/** An error answer to a request. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

// Keep the size signal through CodexConnection.toError so only history reads can retry it.
export class RpcReplyTooLarge extends AgentRequestError {
  constructor(
    readonly bytes: number,
    method: string,
  ) {
    const history = ['thread/read', 'thread/items/list', 'thread/turns/list'].includes(method)
    super('agent_error', history ? t('codex.historyTooLarge') : t('codex.unknownError'))
    this.name = 'RpcReplyTooLarge'
  }
}

/** The connection closed before the answer came. */
export class RpcClosed extends Error {
  constructor() {
    super('The Codex app-server connection closed')
    this.name = 'RpcClosed'
  }
}

export interface RpcHandlers {
  notification(method: string, params: unknown): void
  /** Answers a request of the server's; `signal` aborts once the server withdraws it. */
  request(method: string, params: unknown, id: RequestId, signal: AbortSignal): Promise<unknown>
  traffic(direction: 'in' | 'out', message: unknown): void
  log(level: 'warn', message: string): void
}

const METHOD_NOT_FOUND = -32601
const INTERNAL_ERROR = -32603
const MAX_LINE_BYTES = 256 * 1024 * 1024
const LF = 0x0a
const CR = 0x0d
const PREFIX_BYTES = 4096

// Only inspect leading envelope fields. A nested ID in params must never settle a request.
function envelope(prefix: string): { id?: RequestId; request: boolean } {
  const field = /\s*"(id|jsonrpc|method)"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+)\s*(?=[,}])/y
  const start = /^\s*\{/.exec(prefix)
  if (!start) return { request: false }
  field.lastIndex = start[0].length
  let id: RequestId | undefined
  let request = false
  for (;;) {
    const match = field.exec(prefix)
    if (!match) break
    if (match[1] === 'method') request = true
    if (match[1] === 'id') {
      try {
        id = JSON.parse(match[2]!) as RequestId
      } catch {
        break
      }
    }
    if (request && id !== undefined) return { id, request }
    if (prefix[field.lastIndex] !== ',') break
    field.lastIndex++
    // Both peers allocate IDs. Only the next top-level key can confirm a reply.
    if (id !== undefined && /^\s*"(?:result|error)"\s*:/.test(prefix.slice(field.lastIndex))) {
      return { id, request: false }
    }
  }
  return { request: false }
}

interface Pending {
  method: string
  privateConfig?: (message: string) => string
  resolve(value: unknown): void
  reject(error: Error): void
  cleanup?(): void
}

function collectRelaySecrets(config: unknown, secrets: Set<string>): void {
  if (!isRecord(config) || !isRecord(config.model_providers)) return
  for (const provider of Object.values(config.model_providers)) {
    if (!isRecord(provider)) continue
    const headers = isRecord(provider.http_headers) ? Object.values(provider.http_headers) : []
    for (const value of [provider.experimental_bearer_token, ...headers]) {
      if (typeof value !== 'string' || !value) continue
      secrets.add(value)
      const bearer = /^Bearer\s+(.+)$/i.exec(value)
      if (bearer) secrets.add(bearer[1])
    }
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error('The Codex RPC request was aborted')
}

function isRpcChannel(stream: RpcStream): stream is RpcChannel {
  return (
    typeof stream === 'object' &&
    stream !== null &&
    typeof (stream as RpcChannel).write === 'function' &&
    typeof (stream as RpcChannel).read === 'function'
  )
}

function closedChannel(): RpcChannel {
  return {
    broken: true,
    write: () => Promise.reject(new RpcClosed()),
    read: () => Promise.resolve(),
    close: () => {},
  }
}

/**
 * Direct newline-delimited JSON channel over Node.js stdio streams, avoiding `Writable.toWeb` /
 * `Readable.toWeb` adapter races and WebStreams writer state bugs.
 */
function stdioChannel(
  stdin: NodeJS.WritableStream | null | undefined,
  stdout: NodeJS.ReadableStream | null | undefined,
  maxLineBytes: number,
): RpcChannel {
  if (!stdin || !stdout) return closedChannel()
  const writable = stdin as NodeJS.WritableStream & {
    destroyed?: boolean
    writableEnded?: boolean
    writable?: boolean
  }
  const readable = stdout as NodeJS.ReadableStream & {
    destroyed?: boolean
    readableEnded?: boolean
  }
  let closed = false
  let readFailed = false
  let failure: Error | null = null
  let lastWrite: Promise<void> = Promise.resolve()
  let stopRead: (() => void) | null = null

  const onStdinError = (error: Error): void => {
    failure ??= error
  }
  const onStdinClose = (): void => {
    failure ??= new RpcClosed()
    writable.off('error', onStdinError)
  }
  const onStdoutError = (): void => {
    readFailed = true
    stopRead?.()
  }
  const onStdoutClose = (): void => {
    readFailed = true
    stopRead?.()
    readable.off('error', onStdoutError)
  }
  writable.on('error', onStdinError)
  writable.once('close', onStdinClose)
  readable.on('error', onStdoutError)
  readable.once('close', onStdoutClose)

  const writeLine = (line: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (
        closed ||
        failure ||
        writable.destroyed ||
        writable.writableEnded ||
        writable.writable === false
      ) {
        reject(failure ?? new RpcClosed())
        return
      }
      let settled = false
      let writeReturned = false
      let callbackDone = false
      let sawDrain = false
      let drained = true

      const cleanup = (): void => {
        writable.off('drain', onDrain)
        writable.off('error', onError)
        writable.off('close', onClose)
      }
      const finish = (error?: Error | null): void => {
        if (settled) return
        settled = true
        cleanup()
        if (error) {
          failure ??= error
          reject(error)
        } else {
          resolve()
        }
      }
      const onDrain = (): void => {
        if (writeReturned) {
          if (!drained) finish()
        } else {
          sawDrain = true
        }
      }
      const onError = (error: Error): void => finish(error)
      const onClose = (): void => finish(new RpcClosed())

      writable.once('drain', onDrain)
      writable.once('error', onError)
      writable.once('close', onClose)

      try {
        drained = writable.write(line, (error) => {
          if (error) {
            finish(error)
            return
          }
          callbackDone = true
          if (writeReturned && drained) finish()
        })
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
        return
      }
      writeReturned = true
      if (settled) return
      if (drained) {
        if (callbackDone) finish()
      } else if (sawDrain) {
        finish()
      }
    })

  return {
    write(message: unknown): Promise<void> {
      if (
        closed ||
        failure ||
        writable.destroyed ||
        writable.writableEnded ||
        writable.writable === false
      ) {
        return Promise.reject(failure ?? new RpcClosed())
      }
      let serialized: string | undefined
      try {
        serialized = JSON.stringify(message)
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
      if (serialized === undefined) {
        return Promise.reject(new TypeError('JSON-RPC message cannot be serialized'))
      }
      const line = `${serialized}\n`
      const sent = lastWrite.then(
        () => writeLine(line),
        () => writeLine(line),
      )
      lastWrite = sent.catch(() => {})
      return sent
    },

    read(onMessage: (message: unknown) => void, unreadable: Unreadable): Promise<void> {
      if (closed || readFailed || readable.destroyed || readable.readableEnded) {
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        let held: Buffer[] = []
        let heldBytes = 0
        let skipping = false
        let done = false

        const deliver = (line: Buffer): void => {
          const end =
            line.length > 0 && line[line.length - 1] === CR ? line.length - 1 : line.length
          if (end === 0) return
          let parsed: unknown
          try {
            parsed = JSON.parse(line.toString('utf8', 0, end))
          } catch {
            unreadable(line.toString('utf8', 0, Math.min(end, PREFIX_BYTES)), end, false)
            return
          }
          try {
            onMessage(parsed)
          } catch {
            finishRead()
          }
        }

        const finishRead = (): void => {
          if (done) return
          done = true
          stopRead = null
          readable.off('data', onData)
          readable.off('end', onEnd)
          readable.off('close', onClose)
          held = []
          heldBytes = 0
          resolve()
        }

        const oversized = (piece: Buffer): boolean => {
          const bytes = heldBytes + piece.length
          if (bytes <= maxLineBytes) return false
          const prefix = Buffer.concat([...held, piece], Math.min(bytes, PREFIX_BYTES))
          held = []
          heldBytes = 0
          unreadable(prefix.toString('utf8'), bytes, true)
          return true
        }

        const onData = (chunk: Buffer | string): void => {
          if (done || closed) return
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
          let start = 0
          for (;;) {
            const at = buf.indexOf(LF, start)
            if (at === -1) break
            const piece = buf.subarray(start, at)
            start = at + 1
            if (skipping) {
              skipping = false
              continue
            }
            if (oversized(piece)) continue
            const line = held.length > 0 ? Buffer.concat([...held, piece]) : piece
            held = []
            heldBytes = 0
            deliver(line)
            if (done || closed) return
          }
          if (start >= buf.length || skipping) return
          const rest = buf.subarray(start)
          if (oversized(rest)) {
            skipping = true
            return
          }
          held.push(rest)
          heldBytes += rest.length
        }

        const onEnd = (): void => {
          if (!done && !closed && !skipping && held.length > 0) {
            const tail = held.length === 1 ? held[0]! : Buffer.concat(held)
            held = []
            heldBytes = 0
            deliver(tail)
          }
          finishRead()
        }

        const onClose = (): void => finishRead()

        stopRead = finishRead
        readable.on('data', onData)
        readable.once('end', onEnd)
        readable.once('close', onClose)
      })
    },

    close(): void {
      if (closed) return
      closed = true
      stopRead?.()
    },
  }
}

function webStreamChannel(stream: MessageStream): RpcChannel {
  let writer: WritableStreamDefaultWriter<unknown> | null = null
  let closed = false
  try {
    writer = stream?.writable?.getWriter() ?? null
  } catch {
    writer = null
  }
  if (!writer) return closedChannel()

  return {
    write(message: unknown): Promise<void> {
      if (closed || !writer) return Promise.reject(new RpcClosed())
      // Let synchronous writer errors propagate to `RpcPeer.send` so the peer closes immediately.
      const result = writer.write(message)
      return Promise.resolve(result)
    },

    async read(onMessage: (message: unknown) => void): Promise<void> {
      if (closed) return
      let reader: ReadableStreamDefaultReader<unknown> | null = null
      try {
        reader = stream?.readable?.getReader() ?? null
        if (!reader) return
        for (;;) {
          const { value, done } = await reader.read()
          if (done || closed) break
          onMessage(value)
        }
      } catch {
        // A stream that failed ends the connection like one that closed.
      } finally {
        try {
          reader?.releaseLock()
        } catch {
          // Already released.
        }
      }
    },

    close(): void {
      if (closed) return
      closed = true
      const current = writer
      writer = null
      if (!current) return
      try {
        void Promise.resolve(current.close()).catch(() => {})
      } catch {
        // Already closed or errored.
      }
    },
  }
}

/** The message stream over what the launcher gave the driver. */
export function messageStream(
  transport: AgentTransport,
  maxLineBytes = MAX_LINE_BYTES,
): { stream: RpcStream; close(): void } {
  if (transport.kind === 'stdio') {
    const stream = stdioChannel(transport.stdin, transport.stdout, maxLineBytes)
    return { stream, close: () => stream.close() }
  }
  return { stream: transport.stream, close: () => transport.close() }
}

export class RpcPeer {
  private readonly relaySecrets = new Set<string>()
  private readonly configReads = new Set<RequestId>()
  private readonly abandonedReads = new Set<RequestId>()
  private readonly pending = new Map<RequestId, Pending>()
  private readonly served = new Map<RequestId, AbortController>()
  private readonly channel: RpcChannel
  private nextId = 1
  private received = 0
  private ended = false
  private readonly done: Promise<void>
  private markDone!: () => void

  constructor(
    stream: RpcStream,
    private readonly handlers: RpcHandlers,
    private readonly onClose: () => void = () => {},
  ) {
    this.done = new Promise((resolve) => (this.markDone = resolve))
    this.channel = isRpcChannel(stream) ? stream : webStreamChannel(stream)
    if (this.channel.broken) {
      this.finish()
      return
    }
    void this.read()
  }

  get closed(): Promise<void> {
    return this.done
  }

  get isClosed(): boolean {
    return this.ended
  }

  get receivedCount(): number {
    return this.received
  }

  /** A config read exposes native routes. Thread overrides can also contain credentials. */
  private configRedactor(id: RequestId, method: string, params: unknown): Pending['privateConfig'] {
    if (method === 'config/read') {
      this.configReads.add(id)
      // A failed read may quote credentials before we know what to redact. Report only
      // the failure category, never the server's config text or error data.
      return (message) =>
        /\b(?:memory pressure|out of memory|cannot allocate memory)\b/i.test(message)
          ? 'temporary memory pressure'
          : t('codex.unknownError')
    }
    if (!isRecord(params) || !isRecord(params.config)) return
    const servers = params.config.mcp_servers
    let privateBridge = false
    if (isRecord(servers)) {
      for (const server of Object.values(servers)) {
        if (!isRecord(server) || !isRecord(server.env)) continue
        const token = server.env.KETTU_MCP_TOKEN
        if (typeof token !== 'string' || !token) continue
        this.relaySecrets.add(token)
        privateBridge = true
      }
    }
    if (!privateBridge && !isRecord(params.config.model_providers)) {
      return
    }
    collectRelaySecrets(params.config, this.relaySecrets)
    return providerErrorRedactor(null, {}, true, this.relaySecrets)
  }

  private isPrivateWarning(method: string, params: unknown): boolean {
    // The server can echo a value before the config response identifies it as a secret.
    if (this.configReads.size) {
      if (method === 'configWarning') return true
      const message = isRecord(params) ? params.message : null
      if (typeof message === 'string' && isCodexConfigWarningMessage(message)) return true
      for (const id of this.configReads) {
        if (this.pending.has(id)) return true
      }
    }
    const text = JSON.stringify(params)
    if (!text) return false
    if (/experimental_bearer_token|http_headers/i.test(text)) return true
    for (const secret of this.relaySecrets) {
      if (text.includes(JSON.stringify(secret).slice(1, -1))) return true
    }
    return false
  }

  request<T>(
    method: string,
    params?: unknown,
    onId?: (id: RequestId) => void,
    signal?: AbortSignal,
    lateReply?: 'activity',
  ): Promise<T> {
    if (this.ended) return Promise.reject(new RpcClosed())
    if (signal?.aborted) return Promise.reject(abortError(signal))
    const id = this.nextId++
    onId?.(id)
    return new Promise<T>((resolve, reject) => {
      let onAbort: (() => void) | null = null
      const cleanup = (): void => {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort)
          onAbort = null
        }
      }
      if (signal) {
        onAbort = () => {
          const entry = this.pending.get(id)
          if (!entry) return
          this.pending.delete(id)
          // Keep only recent IDs, never their handlers or payloads. A late account response
          // still proves the server is alive. Expired probes do not count.
          if (lateReply === 'activity') {
            if (this.abandonedReads.size >= 64) {
              this.abandonedReads.delete(this.abandonedReads.values().next().value!)
            }
            this.abandonedReads.add(id)
          }
          cleanup()
          reject(abortError(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const redact = this.configRedactor(id, method, params)
      this.pending.set(id, {
        method,
        privateConfig: redact,
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanup,
      })
      try {
        this.send(
          { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) },
          redact ? { id, method } : undefined,
        )
      } catch (error) {
        this.pending.delete(id)
        this.configReads.delete(id)
        cleanup()
        reject(error)
      }
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.ended) return
    this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  /** Aborts the server's request `id`, which it no longer waits for. */
  withdraw(id: RequestId): boolean {
    const served = this.served.get(id)
    if (!served) return false
    this.served.delete(id)
    served.abort(new Error('The request was withdrawn'))
    return true
  }

  close(): void {
    if (this.ended) return
    this.finish()
  }

  private send(message: unknown, traffic = message): void {
    if (this.ended) return
    this.handlers.traffic('out', traffic)
    try {
      const pending = this.channel.write(message)
      void Promise.resolve(pending).catch(() => this.finish())
    } catch {
      this.finish()
    }
  }

  private async read(): Promise<void> {
    try {
      await this.channel.read(
        (value) => {
          if (!this.ended) this.receive(value)
        },
        (prefix, bytes, tooLarge) => this.unreadable(prefix, bytes, tooLarge),
      )
    } catch {
      // A stream that failed ends the connection like one that closed.
    } finally {
      this.finish()
    }
  }

  private unreadable(prefix: string, bytes: number, tooLarge: boolean): void {
    const { id, request } = envelope(prefix)
    const reason = tooLarge ? 'oversized' : 'malformed'
    // Our outbound IDs are numbers. Some servers echo them as decimal strings.
    const key = typeof id === 'string' && String(Number(id)) === id ? Number(id) : id
    const pending = !request && key !== undefined ? this.pending.get(key) : undefined
    this.handlers.log('warn', `Codex ${reason} ${pending?.method ?? 'message'} (${bytes} bytes)`)
    if (id === undefined || key === undefined) return
    if (request) {
      const error = { code: INTERNAL_ERROR, message: 'Cannot read Codex request' }
      this.send({ jsonrpc: '2.0', id, error }, { error })
      return
    }
    this.configReads.delete(key)
    if (this.abandonedReads.delete(key)) {
      this.received++
      return
    }
    if (!pending) return
    this.received++
    this.pending.delete(key)
    pending.cleanup?.()
    pending.reject(
      tooLarge ? new RpcReplyTooLarge(bytes, pending.method) : new Error(t('codex.unknownError')),
    )
  }

  private receive(message: unknown): void {
    if (typeof message !== 'object' || message === null || Array.isArray(message)) return
    const { id, method, params, result, error } = message as {
      id?: RequestId
      method?: unknown
      params?: unknown
      result?: unknown
      error?: { code?: unknown; message?: unknown; data?: unknown }
    }
    if (typeof method === 'string') {
      this.received++
      if (
        (method === 'configWarning' || method === 'warning' || method === 'deprecationNotice') &&
        this.isPrivateWarning(method, params)
      ) {
        return
      }
      this.handlers.traffic('in', message)
      if (id === undefined || id === null) this.handlers.notification(method, params)
      else void this.serve(id, method, params)
      return
    }
    if (id === undefined || id === null) return
    // A timed-out read may still produce warnings and a late reply on this channel.
    if (this.configReads.delete(id) && isRecord(result)) {
      // A subsequent read also covers native credentials if an earlier read never replied.
      for (const read of this.configReads) {
        if (!this.pending.has(read)) this.configReads.delete(read)
      }
      collectRelaySecrets(result.config, this.relaySecrets)
      if (Array.isArray(result.layers)) {
        for (const layer of result.layers) {
          if (isRecord(layer)) collectRelaySecrets(layer.config, this.relaySecrets)
        }
      }
    }
    if (this.abandonedReads.delete(id)) {
      this.received++
      return
    }
    const pending = this.pending.get(id)
    if (!pending) return
    this.received++
    this.handlers.traffic('in', pending.privateConfig ? { id } : message)
    this.pending.delete(id)
    pending.cleanup?.()
    if (error) {
      const detail = typeof error.message === 'string' ? error.message : t('codex.unknownError')
      pending.reject(
        new RpcError(
          typeof error.code === 'number' ? error.code : INTERNAL_ERROR,
          pending.privateConfig ? pending.privateConfig(detail) : detail,
          pending.privateConfig ? undefined : error.data,
        ),
      )
    } else {
      pending.resolve(result)
    }
  }

  private async serve(id: RequestId, method: string, params: unknown): Promise<void> {
    // A replay of an outstanding request must leave the original prompt and reply intact.
    if (this.served.has(id)) return
    const abort = new AbortController()
    this.served.set(id, abort)
    try {
      const result = await this.handlers.request(method, params, id, abort.signal)
      if (!abort.signal.aborted) this.send({ jsonrpc: '2.0', id, result })
    } catch (error) {
      if (abort.signal.aborted || this.ended) return
      const code = error instanceof RpcError ? error.code : INTERNAL_ERROR
      if (!(error instanceof RpcError)) {
        this.handlers.log('warn', `Codex request ${method} failed: ${(error as Error).message}`)
      }
      this.send({ jsonrpc: '2.0', id, error: { code, message: (error as Error).message } })
    } finally {
      // A withdrawn request can finish after its ID has been reused.
      if (this.served.get(id) === abort) this.served.delete(id)
    }
  }

  private finish(): void {
    if (this.ended) return
    this.ended = true
    for (const pending of this.pending.values()) {
      pending.cleanup?.()
      pending.reject(new RpcClosed())
    }
    this.pending.clear()
    this.configReads.clear()
    this.abandonedReads.clear()
    this.relaySecrets.clear()
    for (const served of this.served.values()) served.abort(new RpcClosed())
    this.served.clear()
    this.channel.close()
    this.onClose()
    this.markDone()
  }
}

export function methodNotFound(method: string): RpcError {
  return new RpcError(METHOD_NOT_FOUND, `${PRODUCT_NAME} does not handle ${method}`)
}

/** A request of the agent's app-server. */
export type CodexRequest = <T>(method: string, params?: unknown) => Promise<T>

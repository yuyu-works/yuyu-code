// The line of a session's stdio bridge. Its client starts the bridge once, and some take a lost
// connection, or a call that waits too long, for the end of the whole conversation. So the line
// stays open while the session's token reaches nothing, as after an agent's process kept a session
// that Kettu let go, and refuses what comes over it; and it answers a slow call ahead of its result.

import type { Duplex } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { EMPTY_LISTS, modernResult } from './engine'
import {
  errorResponse,
  INVALID_PARAMS,
  isNotification,
  isRequest,
  isResponse,
  requestEra,
  resultResponse,
  type Id,
  type Message,
  type Request,
  type Response,
} from './jsonrpc'
import { LineTransport } from './transports'

/** How long a tool call keeps its client waiting. Doubao CLI and the MCP SDK give up after 60 s. */
export const SLOW_CALL_MS = 45_000

const REFUSED = `This server is not available to this session in ${PRODUCT_NAME} now.`
const CANCELLED = 'This call was cancelled.'
const SLOW =
  'This call is still running, and may be waiting for the user. To get its result, make the ' +
  'same call again with the same arguments. It does not start over.'

/** A request passed on to the server and not settled yet. */
interface Passed {
  request: Request
  /** The id its client waits under; null once the client was told to make the call again. */
  awaited: Id | null
  /** What the call came to while the client did not wait. */
  answer: Response | null
  timer?: ReturnType<typeof setTimeout>
}

export interface SessionLineOptions {
  /** Whether the session's token reaches the server, asked again for every message. */
  reaches(): boolean
  /** How long a tool call may keep the client waiting; without it, as long as it takes. */
  slowMs?: number
}

export class SessionLine extends LineTransport {
  /** By the id each was passed on with. */
  private readonly passed = new Map<Id, Passed>()
  private over = false

  constructor(
    socket: Duplex,
    private readonly options: SessionLineOptions,
  ) {
    super(socket)
    // Session clients are persistent. Losing their input ends both awaited and detached calls.
    socket.once('end', () => this.end())
  }

  /** The server behind the line is gone: from now on its client is refused rather than cut off. */
  end(): void {
    this.over = true
    this.cancel()
  }

  /** Cancels what runs, answering a client that waits; `left`: only the calls none waits for. */
  cancel(left = false): void {
    for (const [id, { request, awaited, answer }] of [...this.passed]) {
      if (left && awaited !== null) continue
      this.settle(id)
      if (awaited !== null) this.answer({ ...request, id: awaited }, CANCELLED)
      if (answer) continue
      const params = { requestId: id, reason: CANCELLED }
      super.received({ jsonrpc: '2.0', method: 'notifications/cancelled', params })
    }
  }

  protected override received(message: JSONRPCMessage): void {
    const read = message as Message
    if (!this.reaches()) {
      if (isRequest(read)) this.answer(read, REFUSED)
      return
    }
    if (isRequest(read)) {
      if (this.rejoins(read)) return
      const call: Passed = { request: read, awaited: read.id, answer: null }
      this.passed.set(read.id, call)
      this.watch(call)
    } else if (isNotification(read) && read.method === 'notifications/cancelled') {
      // A call made again waits under a new id for the one that went on under its first.
      const requestId = read.params?.requestId
      for (const [id, { awaited }] of [...this.passed]) {
        if (awaited === null || awaited !== requestId) continue
        this.settle(id)
        super.received({ ...read, params: { ...read.params, requestId: id } } as JSONRPCMessage)
      }
      return
    }
    super.received(message)
  }

  override async send(message: JSONRPCMessage): Promise<void> {
    const read = message as Message
    if (!this.reaches()) return
    if (!isResponse(read) || read.id === null) return super.send(message)
    const call = this.passed.get(read.id)
    if (!call) return
    if (call.awaited === null) {
      call.answer = read
      return
    }
    this.settle(read.id)
    return super.send({ ...read, id: call.awaited } as JSONRPCMessage)
  }

  protected override finish(): void {
    for (const id of [...this.passed.keys()]) this.settle(id)
    super.finish()
  }

  private reaches(): boolean {
    return !this.over && this.options.reaches()
  }

  private settle(id: Id): void {
    clearTimeout(this.passed.get(id)?.timer)
    this.passed.delete(id)
  }

  /** Answers a tool call that takes long, so its client makes it again rather than give up. */
  private watch(call: Passed): void {
    const { slowMs } = this.options
    if (slowMs === undefined || call.request.method !== 'tools/call') return
    call.timer = setTimeout(() => {
      if (call.awaited !== null) this.answer({ ...call.request, id: call.awaited }, SLOW)
      call.awaited = null
    }, slowMs)
    call.timer.unref()
  }

  /** Whether `request` makes again a call whose client was told to, which then waits for that one. */
  private rejoins(request: Request): boolean {
    if (request.method !== 'tools/call') return false
    const { name, arguments: input = {} } = request.params ?? {}
    for (const [id, call] of this.passed) {
      const made = call.request.params
      if (call.awaited !== null || made?.name !== name) continue
      if (!isDeepStrictEqual(made?.arguments ?? {}, input)) continue
      call.awaited = request.id
      if (call.answer) void this.send({ ...call.answer, id } as JSONRPCMessage)
      else this.watch(call)
      return true
    }
    return false
  }

  /** Answers in the server's place: nothing is listed, and a call failed for the reason `text`. */
  private answer(request: Request, text: string): void {
    const { id, method } = request
    const result: Record<string, unknown> | undefined =
      method === 'tools/call'
        ? { content: [{ type: 'text', text }], isError: true }
        : method === 'ping'
          ? {}
          : EMPTY_LISTS[method]
    const shaped =
      result && requestEra(request) === 'modern'
        ? modernResult(method, result, { forcePrivateNoCache: true })
        : result
    const answered = shaped ? resultResponse(id, shaped) : errorResponse(id, INVALID_PARAMS, text)
    void super.send(answered as JSONRPCMessage)
  }
}

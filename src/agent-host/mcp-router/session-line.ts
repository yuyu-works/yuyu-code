// The line of a session's stdio bridge. Its client starts the bridge once, and some take a lost
// connection for the end of the whole conversation. So the line stays open while the session's
// token reaches nothing, as after an agent's process kept a session that Kettu let go, and refuses
// what comes over it.

import type { Duplex } from 'node:stream'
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
} from './jsonrpc'
import { LineTransport } from './transports'

const REFUSED = `This server is not available to this session in ${PRODUCT_NAME} now.`
const CANCELLED = 'This call was cancelled.'

export interface SessionLineOptions {
  /** Whether the session's token reaches the server, asked again for every message. */
  reaches(): boolean
}

export class SessionLine extends LineTransport {
  /** The requests passed on to the server and not answered yet. */
  private readonly passed = new Map<Id, Request>()
  private over = false

  constructor(
    socket: Duplex,
    private readonly options: SessionLineOptions,
  ) {
    super(socket)
  }

  /** The server behind the line is gone: from now on its client is refused rather than cut off. */
  end(): void {
    this.over = true
    this.cancel()
  }

  /** Cancels what runs, and answers the client that waits for it. */
  cancel(): void {
    for (const [id, request] of [...this.passed]) {
      this.passed.delete(id)
      this.answer(request, CANCELLED)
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
    if (isRequest(read)) this.passed.set(read.id, read)
    else if (isNotification(read) && read.method === 'notifications/cancelled') {
      this.passed.delete(read.params?.requestId as Id)
    }
    super.received(message)
  }

  override async send(message: JSONRPCMessage): Promise<void> {
    const read = message as Message
    if (!this.reaches()) return
    // What a cancelled request comes to after all is no answer to anyone.
    if (isResponse(read) && read.id !== null && !this.passed.delete(read.id)) return
    return super.send(message)
  }

  private reaches(): boolean {
    return !this.over && this.options.reaches()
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

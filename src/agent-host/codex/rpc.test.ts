// RpcPeer and direct stdio messageStream tests: framing, backpressure, broken/synchronous-throwing
// writers, and clean RpcClosed teardown without surfacing internal stream TypeErrors.

import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  messageStream,
  RpcClosed,
  RpcPeer,
  RpcReplyTooLarge,
  type MessageStream,
  type RpcHandlers,
} from './rpc'

function noopHandlers(overrides: Partial<RpcHandlers> = {}): RpcHandlers {
  return {
    notification: () => {},
    request: () => Promise.reject(new Error('unused')),
    traffic: () => {},
    log: () => {},
    ...overrides,
  }
}

describe('RpcPeer and messageStream', () => {
  it('tracks live approval IDs by type and connection, including reuse after withdrawal', async () => {
    const requests: AbortSignal[] = []
    const replies: unknown[] = []
    const connect = () => {
      let receive!: (message: unknown) => void
      const closed = Promise.withResolvers<void>()
      const peer = new RpcPeer(
        {
          read: (onMessage) => {
            receive = onMessage
            return closed.promise
          },
          write: async (message) => {
            replies.push(message)
          },
          close: () => closed.resolve(),
        },
        noopHandlers({
          request: async (_method, _params, _id, signal) => {
            requests.push(signal)
            await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
            return { decision: 'cancel' }
          },
        }),
      )
      const ask = (id: string | number) =>
        receive({ id, method: 'item/fileChange/requestApproval', params: { threadId: 'child' } })
      return { peer, ask }
    }
    const first = connect()
    first.ask(1)
    first.ask(1)
    first.ask('1')
    expect(requests).toHaveLength(2)
    first.peer.withdraw(1)
    expect(requests.map((s) => s.aborted)).toEqual([true, false])
    first.ask(1)
    await new Promise((resolve) => setImmediate(resolve))
    expect(first.peer.withdraw(1)).toBe(true)
    expect(requests.map((s) => s.aborted)).toEqual([true, false, true])
    first.peer.close()
    expect(requests[1]!.aborted).toBe(true)
    const next = connect()
    next.ask(1)
    expect(requests[3]?.aborted).toBe(false)
    next.peer.close()
    await new Promise((resolve) => setImmediate(resolve))
    expect(replies).toEqual([])
  })

  it('round-trips JSON-RPC over direct stdio streams, handles split UTF-8 chunks, CRLF, and ignores garbage lines', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const written: string[] = []
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk: string) => written.push(chunk))

    const notifications: Array<{ method: string; params: unknown }> = []
    const { stream, close } = messageStream({ kind: 'stdio', stdin, stdout })
    const peer = new RpcPeer(
      stream,
      noopHandlers({
        notification: (method, params) => notifications.push({ method, params }),
      }),
      close,
    )

    const answer = peer.request<{ label: string }>('account/read', { refreshToken: false })
    await new Promise((resolve) => setImmediate(resolve))
    const sent = JSON.parse(written.join('').trim()) as { id: number; method: string }
    expect(sent.method).toBe('account/read')

    // Non-JSON lines, CRLF, and multi-byte UTF-8 split across chunks are handled cleanly.
    stdout.write('warning: stray startup line\r\n')
    const payload = Buffer.from(
      `${JSON.stringify({ id: sent.id, result: { label: 'ChatGPT Pro \u2713' } })}\r\n`,
      'utf8',
    )
    const splitAt = payload.indexOf(0xe2) + 1
    stdout.write(payload.subarray(0, splitAt))
    stdout.write(payload.subarray(splitAt))
    await expect(answer).resolves.toEqual({ label: 'ChatGPT Pro \u2713' })

    // Trailing JSON message at EOF without a final newline is still delivered before closing.
    stdout.end(JSON.stringify({ method: 'account/updated', params: { ok: true } }))
    await peer.closed
    expect(peer.isClosed).toBe(true)
    expect(notifications).toEqual([{ method: 'account/updated', params: { ok: true } }])
  })

  it('handles stdio backpressure and EPIPE / destroyed stdin without throwing undefined-promise errors', async () => {
    let releaseBackpressure!: () => void
    let markFirstWrite!: () => void
    const firstWriteStarted = new Promise<void>((resolve) => {
      markFirstWrite = resolve
    })
    let calls = 0
    const stdin = new Writable({
      highWaterMark: 1,
      write(_chunk, _enc, cb) {
        calls++
        if (calls === 1) {
          releaseBackpressure = () => cb()
          markFirstWrite()
          return
        }
        cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
      },
    })
    const stdout = new PassThrough()
    const { stream, close } = messageStream({ kind: 'stdio', stdin, stdout })
    const peer = new RpcPeer(stream, noopHandlers(), close)

    const first = peer.request('account/read', { refreshToken: true })
    await firstWriteStarted
    releaseBackpressure()
    await new Promise((resolve) => setImmediate(resolve))

    const second = peer.request('config/read', {})
    await expect(first).rejects.toBeInstanceOf(RpcClosed)
    await expect(second).rejects.toBeInstanceOf(RpcClosed)
    await peer.closed
    expect(peer.isClosed).toBe(true)

    // Subsequent calls after close immediately reject with RpcClosed.
    await expect(peer.request('config/read', {})).rejects.toBeInstanceOf(RpcClosed)
  })

  it('closes cleanly with RpcClosed when a WebStream writer throws synchronously reading promise', async () => {
    let onCloseCalls = 0
    let writeCalls = 0
    const fakeStream = {
      readable: new ReadableStream({ start() {} }),
      writable: {
        getWriter() {
          return {
            write() {
              writeCalls++
              throw new TypeError("Cannot read properties of undefined (reading 'promise')")
            },
            close() {
              return Promise.resolve()
            },
          } as unknown as WritableStreamDefaultWriter<unknown>
        },
      } as unknown as WritableStream<unknown>,
    } satisfies MessageStream

    const peer = new RpcPeer(fakeStream, noopHandlers(), () => {
      onCloseCalls++
    })

    await expect(peer.request('config/read', {})).rejects.toBeInstanceOf(RpcClosed)
    expect(peer.isClosed).toBe(true)
    await peer.closed
    expect(onCloseCalls).toBe(1)
    expect(writeCalls).toBe(1)

    // Subsequent requests and notifications never touch the broken writer again.
    await expect(peer.request('account/read', { refreshToken: false })).rejects.toBeInstanceOf(
      RpcClosed,
    )
    expect(() => peer.notify('initialized')).not.toThrow()
    expect(writeCalls).toBe(1)
  })

  it('closes cleanly when stream writer acquisition throws synchronously or stdio streams are null', async () => {
    const lockedStream = {
      readable: new ReadableStream({ start() {} }),
      writable: {
        getWriter() {
          throw new TypeError("Cannot read properties of undefined (reading 'promise')")
        },
      } as unknown as WritableStream<unknown>,
    } satisfies MessageStream

    const lockedPeer = new RpcPeer(lockedStream, noopHandlers())
    expect(lockedPeer.isClosed).toBe(true)
    await expect(lockedPeer.request('config/read', {})).rejects.toBeInstanceOf(RpcClosed)

    const nullStdio = messageStream({
      kind: 'stdio',
      stdin: null as unknown as NodeJS.WritableStream,
      stdout: null as unknown as NodeJS.ReadableStream,
    })
    const nullPeer = new RpcPeer(nullStdio.stream, noopHandlers(), nullStdio.close)
    expect(nullPeer.isClosed).toBe(true)
    await expect(nullPeer.request('account/read', { refreshToken: false })).rejects.toBeInstanceOf(
      RpcClosed,
    )
  })
})

describe('unreadable Codex lines', () => {
  const secret = 'private-content'
  const body = secret.repeat(10)
  function open() {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const logs: string[] = []
    const traffic: unknown[] = []
    const sent: string[] = []
    stdin.setEncoding('utf8')
    stdin.on('data', (line: string) => sent.push(line))
    const { stream } = messageStream({ kind: 'stdio', stdin, stdout }, 80)
    const peer = new RpcPeer(
      stream,
      noopHandlers({
        log: (_, message) => logs.push(message),
        traffic: (_, message) => traffic.push(message),
      }),
    )
    return { peer, stdout, logs, sent, traffic }
  }

  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

  it.each([1, '1'])('rejects only reply %j before its newline', async (id) => {
    const { peer, stdout, logs, traffic } = open()
    const first = peer.request('thread/read').catch((error: unknown) => error)
    const second = peer.request('other')
    const line = JSON.stringify({ jsonrpc: '2.0', id, result: body })
    for (const byte of Buffer.from(line)) stdout.write(Buffer.from([byte]))
    const failure = await Promise.race([first, tick()])
    stdout.write('\n{"id":2,"result":"ok"}\n')
    await expect(second).resolves.toBe('ok')
    peer.close()
    expect(failure).toBeInstanceOf(RpcReplyTooLarge)
    expect(failure).toMatchObject({ bytes: 81, kind: 'agent_error' })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('thread/read')
    expect(logs[0]).toContain('81')
    expect(JSON.stringify({ logs, traffic })).not.toContain(secret)
  })

  it('checks the final chunk including complete lines and keeps the next reply', async () => {
    const { peer, stdout, logs, traffic } = open()
    const first = peer.request('config/read').catch((error: unknown) => error)
    const second = peer.request('other')
    stdout.write('{"id":1,"result":"')
    stdout.write(body + '"}\r\n{"id":2,"result":42}\n')
    await expect(second).resolves.toBe(42)
    peer.close()
    await expect(first).resolves.toBeInstanceOf(RpcReplyTooLarge)
    expect(logs[0]).toContain('config/read')
    expect(JSON.stringify({ logs, traffic })).not.toContain(secret)
  })

  it('rejects a malformed reply without logging the content or the parse error', async () => {
    const { peer, stdout, logs, traffic } = open()
    const first = peer.request('thread/read').catch((error: unknown) => error)
    stdout.write('{"id":1,"result":' + secret + '}\n')
    const failure = await Promise.race([first, tick()])
    peer.close()
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(RpcReplyTooLarge)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('thread/read')
    expect(JSON.stringify({ logs, traffic })).not.toContain(secret)
  })

  it.each([
    ['oversized request', JSON.stringify({ id: 1, params: { body }, method: 'ask' })],
    ['malformed request', '{"id":1,"params":{"result":},"method":"ask"}'],
    ['truncated method', '{"id":1,"method":"' + body],
    ['truncated ID', '{"id":'.padEnd(4095) + '12,"result":false}'],
  ])('ignores an ambiguous %s before the real reply', async (_, line) => {
    const { peer, stdout, logs, sent } = open()
    const pending = peer.request('config/read')
    stdout.write(line + '\n{"id":1,"result":true}\n')
    await expect(pending).resolves.toBe(true)
    await tick()
    expect(sent).toHaveLength(1)
    expect(logs).toHaveLength(1)
    expect(logs[0]).not.toContain('config/read')
    peer.close()
  })

  it('keeps a Codex bridge token out of traffic, warnings and request failures', async () => {
    const { peer, stdout, logs, traffic } = open()
    const pending = peer.request('thread/start', {
      config: { mcp_servers: { local: { env: { KETTU_MCP_TOKEN: secret } } } },
    })
    stdout.write('{"method":"warning","params":{"message":"' + secret + '"}}\n')
    stdout.write('{"id":1,"error":{"code":1,"message":"' + secret + '"}}\n')
    await expect(pending).rejects.not.toThrow(secret)
    expect(JSON.stringify({ logs, traffic })).not.toContain(secret)
    peer.close()
  })

  it('leaves an abandoned config read private until its actual reply', async () => {
    const { peer, stdout, traffic } = open()
    const controller = new AbortController()
    const read = peer.request('config/read', {}, undefined, controller.signal, 'activity')
    controller.abort()
    await expect(read).rejects.toThrow()
    stdout.write('{"id":1,"params":}\n')
    expect(peer.receivedCount).toBe(0)
    stdout.write('{"method":"configWarning","params":{"message":"' + secret + '"}}\n')
    expect(JSON.stringify(traffic)).not.toContain(secret)
    stdout.write('{"id":1,"error":' + body + '}\n')
    expect(peer.receivedCount).toBe(2)
    peer.close()
  })

  it('isolates nested IDs and answers server requests with overlapping IDs', async () => {
    const { peer, stdout, logs, sent, traffic } = open()
    const pending = peer.request('other')
    for (const header of [
      {},
      { method: 'notice' },
      { id: 1, method: 'ask' },
      { method: 'ask', id: 's' },
    ]) {
      stdout.write(JSON.stringify({ ...header, params: { id: 1, body } }) + '\n')
    }
    stdout.write('{"id":1,"result":true}\n')
    await tick()
    peer.close()
    await expect(pending).resolves.toBe(true)
    expect(logs).toHaveLength(4)
    expect(JSON.stringify({ logs, traffic })).not.toContain(secret)
    expect(sent.slice(1).map((line) => JSON.parse(line))).toMatchObject([
      { id: 1, error: { code: expect.any(Number) } },
      { id: 's', error: { code: expect.any(Number) } },
    ])
  })

  it('clears an abandoned config read and counts the late response once', async () => {
    const { peer, stdout, logs, traffic } = open()
    const controller = new AbortController()
    const read = peer.request('config/read', {}, undefined, controller.signal, 'activity')
    controller.abort()
    await expect(read).rejects.toThrow()
    stdout.write(JSON.stringify({ id: 1, result: body }) + '\n')
    stdout.write('{"id":1,"result":null}\n')
    stdout.write('{"method":"configWarning","params":{"message":"visible"}}\n')
    expect(peer.receivedCount).toBe(2)
    expect(traffic).toContainEqual({ method: 'configWarning', params: { message: 'visible' } })
    expect(logs).toHaveLength(1)
    expect(JSON.stringify({ logs, traffic })).not.toContain(secret)
    peer.close()
  })
})

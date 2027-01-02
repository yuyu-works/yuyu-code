import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AsideConnection } from './standby'
import { limited } from './request-limit'
import { RelayPace } from './relay-pace'
import { BYTES_PER_FRAME, Channel } from './channel'
import { makeFakeOpened, makeWelcome } from './testing-link'
import { generateKeyPair, Handshake } from './noise'
import { dialWebSocket, hello, HostLink, type LinkRoute, type LinkState, type Opened } from './link'
import type { Transport } from './transport'

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('HostLink stop lifecycle (#5987)', () => {
  it('closes and rejects a late Noise handshake completion after stop()', async () => {
    const hostKey = await generateKeyPair()
    const deviceKey = await generateKeyPair()
    const responderHandshake = await Handshake.create({
      role: 'responder',
      pattern: 'IK',
      staticKey: hostKey,
      accept: () => true,
    })

    let handshakeMsg1Arrived!: () => void
    const gotMsg1 = new Promise<void>((resolve) => {
      handshakeMsg1Arrived = resolve
    })
    let releaseHandshakeReply!: () => void
    const handshakeGate = new Promise<void>((resolve) => {
      releaseHandshakeReply = resolve
    })

    let transportCloseCalls = 0
    let deviceOnMessage: ((data: Uint8Array) => void) | null = null
    let deviceOnClose: (() => void) | null = null
    let responderChannel: Channel | null = null
    const hostReceivedMessages: unknown[] = []

    // Deliberately defer the Noise responder reply and keep the gate releasable even after close,
    // verifying HostLink does not accept a late handshake or welcome after stop().
    const deviceTransport: Transport = {
      send(frame) {
        if (!responderChannel) {
          void (async () => {
            await responderHandshake.readMessage(frame)
            const reply = await responderHandshake.writeMessage()
            const ciphers = await responderHandshake.split()
            responderChannel = new Channel(ciphers, {
              write: (out) => deviceOnMessage?.(out),
              message: (msg) => {
                if (msg.kind === 'json') {
                  hostReceivedMessages.push(msg.value)
                  if ((msg.value as { type?: string })?.type === 'hello') {
                    void responderChannel?.send({ kind: 'json', value: makeWelcome() })
                  }
                }
              },
              end: () => {},
            })
            handshakeMsg1Arrived()
            await handshakeGate
            // Deliver the late handshake response even though stop() already ran.
            deviceOnMessage?.(reply)
          })()
          return
        }
        void responderChannel.receive(frame)
      },
      onMessage(listener) {
        deviceOnMessage = listener
      },
      onClose(listener) {
        deviceOnClose = listener
      },
      close() {
        transportCloseCalls++
        // Do not fire onClose here so we test the worst-case transport whose handshake resolves late.
      },
      buffered: () => 0,
      drained: async () => {},
      pause: () => {},
      resume: () => {},
    }

    const states: LinkState['kind'][] = []
    const routes: (string | null)[] = []
    const link = new HostLink({
      dial: async () => deviceTransport,
      hostKey: hostKey.publicKey,
      key: deviceKey,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      onRoute: (route) => routes.push(route?.key ?? null),
    })
    link.onState((state) => states.push(state.kind))

    link.start()
    await gotMsg1
    expect(link.state.kind).toBe('connecting')

    link.stop()
    const closesRightAfterStop = transportCloseCalls
    expect(closesRightAfterStop).toBeGreaterThanOrEqual(1)

    releaseHandshakeReply()

    // The late handshake must be closed immediately, never sending hello or establishing a session.
    await expect.poll(() => transportCloseCalls).toBeGreaterThan(closesRightAfterStop)
    await tick()
    expect(hostReceivedMessages).toEqual([])
    expect(link.state.kind).toBe('connecting')
    expect(link.currentRoute).toBeNull()
    expect(states).toEqual(['connecting'])
    expect(routes).toEqual([])
    expect(deviceOnClose).toBeTruthy()
  })

  it('closes and rejects a late welcome arriving after stop() during awaitWelcome', async () => {
    const hostKey = await generateKeyPair()
    const deviceKey = await generateKeyPair()
    const responderHandshake = await Handshake.create({
      role: 'responder',
      pattern: 'IK',
      staticKey: hostKey,
      accept: () => true,
    })

    let helloArrived!: () => void
    const gotHello = new Promise<void>((resolve) => {
      helloArrived = resolve
    })
    let transportCloseCalls = 0
    let deviceOnMessage: ((data: Uint8Array) => void) | null = null
    let responderChannel: Channel | null = null

    const deviceTransport: Transport = {
      send(frame) {
        if (!responderChannel) {
          void (async () => {
            await responderHandshake.readMessage(frame)
            const reply = await responderHandshake.writeMessage()
            const ciphers = await responderHandshake.split()
            responderChannel = new Channel(ciphers, {
              write: (out) => deviceOnMessage?.(out),
              message: (msg) => {
                if (msg.kind === 'json' && (msg.value as { type?: string })?.type === 'hello') {
                  helloArrived()
                }
              },
              end: () => {},
            })
            deviceOnMessage?.(reply)
          })()
          return
        }
        void responderChannel.receive(frame)
      },
      onMessage(listener) {
        deviceOnMessage = listener
      },
      onClose() {},
      close() {
        transportCloseCalls++
      },
      buffered: () => 0,
      drained: async () => {},
      pause: () => {},
      resume: () => {},
    }

    const link = new HostLink({
      dial: async () => deviceTransport,
      hostKey: hostKey.publicKey,
      key: deviceKey,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
    })

    link.start()
    await gotHello
    expect(link.state.kind).toBe('connecting')

    link.stop()
    expect(transportCloseCalls).toBeGreaterThanOrEqual(1)

    // Deliver a late welcome after stop().
    await responderChannel!.send({ kind: 'json', value: makeWelcome() })
    await tick()
    await tick()

    expect(link.state.kind).toBe('connecting')
    expect(link.currentRoute).toBeNull()
  })

  it('disposes an adopted channel if stop() is called before start()', async () => {
    const hostKey = await generateKeyPair()
    const deviceKey = await generateKeyPair()
    let channelClosed = 0
    const opened: Opened = {
      channel: {
        handshakeHash: new Uint8Array(32),
        handshakeMs: 1,
        received: 0,
        onMessage: () => {},
        onBytes: () => {},
        onPart: () => {},
        closed: new Promise<void>(() => {}),
        send: async () => {},
        sendBytes: async () => {},
        buffered: () => 0,
        drained: async () => {},
        close: () => {
          channelClosed++
        },
      },
      transport: {
        send: () => {},
        onMessage: () => {},
        onClose: () => {},
        close: () => {},
        buffered: () => 0,
        drained: async () => {},
        pause: () => {},
        resume: () => {},
      },
    }

    const link = new HostLink({
      dial: async () => {
        throw new Error('Should not dial')
      },
      hostKey: hostKey.publicKey,
      key: deviceKey,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      adopt: { opened, welcome: makeWelcome(), later: [] },
    })

    link.stop()
    link.start()
    await tick()

    expect(channelClosed).toBe(1)
    expect(link.state.kind).toBe('connecting')
    expect(link.currentRoute).toBeNull()
  })
})

describe('HostLink typing in a terminal while the host is away', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => void vi.useRealTimers())

  /** A host that keeps its session through drops and reads `read` requests of it. */
  async function connected() {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let requests: { method: string; params: unknown }[] = []
    let read = 0
    let drop = (): void => {}
    let open: Promise<void> = Promise.resolve()
    const dial = async (): Promise<Transport> => {
      await open
      const handshake = await Handshake.create({
        role: 'responder',
        pattern: 'IK',
        staticKey: hostKey,
        accept: () => true,
      })
      let toDevice: (data: Uint8Array) => void = () => {}
      let closed: () => void = () => {}
      let channel: Channel | null = null
      drop = () => closed()
      return {
        send(frame) {
          if (channel) return void channel.receive(frame)
          void (async () => {
            await handshake.readMessage(frame)
            const reply = await handshake.writeMessage()
            channel = new Channel(await handshake.split(), {
              write: (out) => toDevice(out),
              message: (message) => {
                if (message.kind !== 'json') return
                const value = message.value as {
                  type: string
                  resume?: unknown
                } & (typeof requests)[0]
                if (value.type === 'request') requests.push(value)
                if (value.type !== 'hello') return
                const resumed = value.resume ? { resumed: { request: read } } : {}
                const welcome = { ...makeWelcome(), resume: 'token', ...resumed }
                void channel?.send({ kind: 'json', value: welcome })
              },
              end: () => {},
            })
            toDevice(reply)
          })()
        },
        onMessage: (listener) => void (toDevice = listener),
        onClose: (listener) => void (closed = listener),
        close: () => {},
        buffered: () => 0,
        drained: async () => {},
        pause: () => {},
        resume: () => {},
      }
    }
    const link = new HostLink({
      dial,
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      retryDelay: () => 0,
    })
    link.start()
    await expect.poll(() => link.state.kind).toBe('connected')
    const type = (data: string) => {
      const answer = link.request('terminals.input', { id: 't1', data })
      answer.catch(() => {})
      return answer
    }
    return {
      link,
      type,
      typed: () => requests.map(({ params }) => (params as { data: string }).data),
      /** The connection goes, the host having read `count` requests; returns what lets it back. */
      away: async (count: number) => {
        read = count
        requests = []
        let back = (): void => {}
        open = new Promise((resolve) => (back = resolve))
        drop()
        await expect.poll(() => link.state.kind).toBe('reconnecting')
        return async () => {
          back()
          await expect.poll(() => link.state.kind).toBe('connected')
          // Goes last, so all that went before it is there.
          void link.request('terminals.input', { id: 'end', data: 'end' }).catch(() => {})
        }
      },
    }
  }

  it('sends it after a short drop', async () => {
    const { link, type, typed, away } = await connected()
    const back = await away(0)
    void type('ls\r')
    vi.advanceTimersByTime(1_000)
    await back()
    await expect.poll(typed).toEqual(['ls\r', 'end'])
    link.stop()
  })

  it('never sends it late, whether it had gone unread or not at all', async () => {
    const { link, type, typed, away } = await connected()
    const unread = type('echo ')
    await expect.poll(typed).toEqual(['echo '])
    const back = await away(0)
    const waiting = type('old\r')
    vi.advanceTimersByTime(3_000)
    void type('rm notes\r')
    await back()
    await expect.poll(typed).toEqual(['end'])
    await expect(unread).rejects.toMatchObject({ code: 'unavailable' })
    await expect(waiting).rejects.toMatchObject({ code: 'unavailable' })
    link.stop()
  })
})

describe('HostLink stop settles pending work and cleans up (#11852)', () => {
  it('immediately rejects in-flight requests, downloads, uploads, and post-stop requests', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let uploadStarted!: () => void
    const gotUpload = new Promise<void>((resolve) => {
      uploadStarted = resolve
    })
    let drainBlocked = true
    const fake = makeFakeOpened({
      buffered: () => (drainBlocked ? 4 * 1024 * 1024 : 0),
      drained: () => {
        uploadStarted()
        // Never resolves on its own, proving stop() does not hang on a blocked upload drain.
        return new Promise<void>(() => {})
      },
    })

    const link = new HostLink({
      dial: async () => {
        throw new Error('Should not dial')
      },
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      adopt: { opened: fake.opened, welcome: makeWelcome(), later: [] },
    })

    const states: LinkState[] = []
    const events: unknown[] = []
    link.onState((state) => states.push(state))
    link.onHostEvent((event) => events.push(event))
    link.start()
    expect(link.state.kind).toBe('connected')

    const acInFlight = new AbortController()
    const removeInFlightSpy = vi.spyOn(acInFlight.signal, 'removeEventListener')
    const inFlight = link.request('agents.install', { agentId: 'codex' }, acInFlight.signal)

    const acDownload = new AbortController()
    const removeDownloadSpy = vi.spyOn(acDownload.signal, 'removeEventListener')
    const download = link.request('files.read', { path: 'a.bin' }, acDownload.signal)

    const acUpload = new AbortController()
    const removeUploadSpy = vi.spyOn(acUpload.signal, 'removeEventListener')
    const upload = link.request(
      'files.write',
      { bytes: new Uint8Array(128).fill(7) },
      acUpload.signal,
    )

    // Let non-binary requests send and start the upload past HIGH_WATER.
    await expect.poll(() => fake.sent.length).toBeGreaterThanOrEqual(3)
    await gotUpload

    // Deliver the response header for `download` with a pending byte stream (never finished).
    const downloadReq = fake.sent.find(
      (msg) => (msg as { method?: string }).method === 'files.read',
    ) as { id: number }
    fake.deliver({
      type: 'response',
      id: downloadReq.id,
      result: { bytes: { $stream: 2, size: 100 } },
    })
    fake.deliverBytes(2, new Uint8Array([1, 2, 3]))

    drainBlocked = false
    link.stop()
    // Repeated stop() is idempotent.
    link.stop()

    await expect(inFlight).rejects.toMatchObject({
      name: 'PortRequestError',
      code: 'host_restarted',
    })
    await expect(download).rejects.toMatchObject({
      name: 'PortRequestError',
      code: 'host_restarted',
    })
    await expect(upload).rejects.toMatchObject({ name: 'PortRequestError', code: 'host_restarted' })

    // Requests after stop() fail immediately.
    await expect(link.request('sessions.list', {})).rejects.toMatchObject({
      name: 'PortRequestError',
      code: 'host_restarted',
    })

    // AbortSignal listeners were detached on stop().
    expect(removeInFlightSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(removeDownloadSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(removeUploadSpy).toHaveBeenCalledWith('abort', expect.any(Function))

    // Listeners were cleared and stop() does not emit a host-mandated `stopped` state.
    expect(states.map((s) => s.kind)).toEqual(['connecting', 'connected'])
    fake.deliver({ type: 'event', event: { type: 'session.updated' } })
    expect(events).toEqual([])
  })

  it('marks requests made after the link stopped as unsent', async () => {
    const key = await generateKeyPair()
    const link = new HostLink({
      dial: vi.fn(),
      hostKey: key.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1', platform: 'linux' }),
    })
    link.stop()
    await expect(link.request('routines.create', {})).rejects.toMatchObject({
      code: 'host_restarted',
      message: 'This browser no longer connects to the host',
      data: 'not_sent',
    })
  })

  it('rejects queued requests and held terminal input on stop() while connecting', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    const link = new HostLink({
      dial: () => new Promise<Transport>(() => {}),
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
    })
    link.start()
    expect(link.state.kind).toBe('connecting')

    const acQueued = new AbortController()
    const removeQueuedSpy = vi.spyOn(acQueued.signal, 'removeEventListener')
    const queued = link.request('sessions.list', {}, acQueued.signal)
    const heldInput = link.request('terminals.input', { id: 't1', data: 'ls\r' })

    link.stop()

    await expect(queued).rejects.toMatchObject({ name: 'PortRequestError', code: 'host_restarted' })
    await expect(heldInput).rejects.toMatchObject({
      name: 'PortRequestError',
      code: 'host_restarted',
    })
    expect(removeQueuedSpy).toHaveBeenCalledWith('abort', expect.any(Function))
  })
})

describe('HostLink welcomed() backlog replay ordering and deduplication (#11851)', () => {
  it('sends backlogged requests FIFO before connected listener requests and never duplicates them', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    const fake = makeFakeOpened()
    const link = new HostLink({
      dial: async () => {
        throw new Error('Should not dial')
      },
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      adopt: { opened: fake.opened, welcome: makeWelcome(), later: [] },
    })

    // Queue a request with nested params before the link connects.
    const queued = link.request('sessions.rename', { sessionId: 's1', title: 'Renamed' })

    // Synchronous request from an onState('connected') listener (like webApi hostInfo / bootstrap).
    let fromListener: Promise<unknown> | null = null
    link.onState((state) => {
      if (state.kind === 'connected') {
        fromListener = link.request('sessions.list', undefined)
      }
    })

    link.start()
    await tick()

    const requests = fake.sent.filter(
      (msg): msg is { type: 'request'; id: number; method: string } =>
        (msg as { type?: string }).type === 'request',
    )
    expect(requests.map((r) => [r.id, r.method])).toEqual([
      [1, 'sessions.rename'],
      [2, 'sessions.list'],
    ])

    fake.deliver({ type: 'response', id: 1, result: { ok: true } })
    fake.deliver({ type: 'response', id: 2, result: ['s1'] })
    await expect(queued).resolves.toEqual({ ok: true })
    await expect(fromListener!).resolves.toEqual(['s1'])
    link.stop()
  })

  it('keeps already-read requests intact on resume and replays only unread + queued before listener calls', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let readCount = 0
    let drop = (): void => {}
    let wireRequests: { id: number; method: string }[] = []
    let activeChannel: Channel | null = null

    const dial = async (): Promise<Transport> => {
      const handshake = await Handshake.create({
        role: 'responder',
        pattern: 'IK',
        staticKey: hostKey,
        accept: () => true,
      })
      let toDevice: (data: Uint8Array) => void = () => {}
      let closed: () => void = () => {}
      let channel: Channel | null = null
      drop = () => closed()
      return {
        send(frame) {
          if (channel) return void channel.receive(frame)
          void (async () => {
            await handshake.readMessage(frame)
            const reply = await handshake.writeMessage()
            channel = new Channel(await handshake.split(), {
              write: (out) => toDevice(out),
              message: (msg) => {
                if (msg.kind !== 'json') return
                const value = msg.value as {
                  type?: string
                  id?: number
                  method?: string
                  resume?: unknown
                }
                if (value.type === 'hello') {
                  activeChannel = channel
                  const resumed = value.resume ? { resumed: { request: readCount } } : {}
                  void channel?.send({
                    kind: 'json',
                    value: { ...makeWelcome(), resume: 'tok-1', ...resumed },
                  })
                  return
                }
                if (value.type === 'request' && typeof value.id === 'number' && value.method) {
                  wireRequests.push({ id: value.id, method: value.method })
                }
              },
              end: () => {},
            })
            toDevice(reply)
          })()
        },
        onMessage: (listener) => void (toDevice = listener),
        onClose: (listener) => void (closed = listener),
        close: () => {},
        buffered: () => 0,
        drained: async () => {},
        pause: () => {},
        resume: () => {},
      }
    }

    const link = new HostLink({
      dial,
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      retryDelay: () => 30_000,
    })
    link.start()
    await expect.poll(() => link.state.kind).toBe('connected')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    onTestFinished(() => {
      link.stop()
      vi.useRealTimers()
    })
    const r1 = limited(
      'sessions.list',
      (progress) => link.request('sessions.list', {}, undefined, progress),
      link,
    )
    const done = vi.fn()
    void r1.then(done, done)
    const r2 = link.request('second.unread', { n: 2 })
    await expect.poll(() => wireRequests.length).toBe(2)

    // Drop after the host read id=1 only. Its original reply comes after the 30 s limit.
    await vi.advanceTimersByTimeAsync(5_000)
    readCount = 1
    wireRequests = []
    drop()
    await expect.poll(() => link.state.kind).toBe('reconnecting')

    const r3 = link.request('third.queued', { n: 3 })
    let fromConnected: Promise<unknown> | null = null
    link.onState((state) => {
      if (state.kind === 'connected') {
        fromConnected = link.request('fourth.listener', undefined)
      }
    })

    await vi.advanceTimersByTimeAsync(30_000)
    expect(done).not.toHaveBeenCalled()
    await expect.poll(() => link.state.kind).toBe('connected')
    await expect.poll(() => wireRequests.length).toBe(3)

    // id=1 was already read (not resent); unread r2 and queued r3 go before listener r4, once each.
    expect(wireRequests).toEqual([
      { id: 3, method: 'second.unread' },
      { id: 4, method: 'third.queued' },
      { id: 5, method: 'fourth.listener' },
    ])

    await activeChannel!.send({ kind: 'json', value: { type: 'response', id: 1, result: 'r1' } })
    await activeChannel!.send({ kind: 'json', value: { type: 'response', id: 3, result: 'r2' } })
    await activeChannel!.send({ kind: 'json', value: { type: 'response', id: 4, result: 'r3' } })
    await activeChannel!.send({ kind: 'json', value: { type: 'response', id: 5, result: 'r4' } })

    await expect(r1).resolves.toBe('r1')
    await expect(r2).resolves.toBe('r2')
    await expect(r3).resolves.toBe('r3')
    await expect(fromConnected!).resolves.toBe('r4')
  })

  it('preserves unsent backlogged requests for the next connection if the link drops mid-replay', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let uploadDrainGate!: () => void
    const dropSession1 = { fn: (): void => {} }
    let attempt = 0
    const session2Requests: { id: number; method: string }[] = []
    let session2Channel: Channel | null = null

    const dial = async (): Promise<Transport> => {
      const currentAttempt = ++attempt
      const handshake = await Handshake.create({
        role: 'responder',
        pattern: 'IK',
        staticKey: hostKey,
        accept: () => true,
      })
      let toDevice: (data: Uint8Array) => void = () => {}
      let closed: () => void = () => {}
      let channel: Channel | null = null
      if (currentAttempt === 1) dropSession1.fn = () => closed()
      return {
        send(frame) {
          if (channel) return void channel.receive(frame)
          void (async () => {
            await handshake.readMessage(frame)
            const reply = await handshake.writeMessage()
            channel = new Channel(await handshake.split(), {
              write: (out) => toDevice(out),
              message: (msg) => {
                if (msg.kind !== 'json') return
                const value = msg.value as { type?: string; id?: number; method?: string }
                if (value.type === 'hello') {
                  if (currentAttempt === 2) session2Channel = channel
                  void channel?.send({
                    kind: 'json',
                    value: { ...makeWelcome(), resume: `tok-${currentAttempt}` },
                  })
                  return
                }
                if (value.type === 'request' && typeof value.id === 'number' && value.method) {
                  if (currentAttempt === 2) {
                    session2Requests.push({ id: value.id, method: value.method })
                  }
                }
              },
              end: () => {},
            })
            toDevice(reply)
          })()
        },
        onMessage: (listener) => void (toDevice = listener),
        onClose: (listener) => void (closed = listener),
        close: () => {},
        buffered: () => (currentAttempt === 1 ? 4 * 1024 * 1024 : 0),
        drained: () =>
          currentAttempt === 1
            ? new Promise<void>((resolve) => {
                uploadDrainGate = resolve
                // Drop session 1 while the first backlogged upload is still in progress.
                queueMicrotask(() => dropSession1.fn())
              })
            : Promise.resolve(),
        pause: () => {},
        resume: () => {},
      }
    }

    const link = new HostLink({
      dial,
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      retryDelay: () => 0,
    })

    // Queue an upload-bearing request before connecting: on session 1 it drops before getting an id.
    const uploadReq = link.request('files.write', { bytes: new Uint8Array(64).fill(9) })
    link.start()

    await expect.poll(() => attempt).toBe(2)
    await expect.poll(() => session2Requests.length).toBe(1)
    expect(session2Requests).toEqual([{ id: 1, method: 'files.write' }])

    await session2Channel!.send({
      kind: 'json',
      value: { type: 'response', id: 1, result: { written: true } },
    })
    await expect(uploadReq).resolves.toEqual({ written: true })
    uploadDrainGate?.()
    link.stop()
  })
})

describe('HostLink route move/promote non-resumed session notification (#11843)', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => void vi.useRealTimers())

  async function setupMoveHarness(options: {
    fastUpInitially?: boolean
    fastMode: 'no-resume' | 'resumed' | 'drop-before-welcome'
    promoteMode?: 'no-resume' | 'resumed'
  }) {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let fastUp = options.fastUpInitially ?? false
    const fastRequests: { id: number; method: string }[] = []
    let fastChannel: Channel | null = null
    let slowChannel: Channel | null = null

    const makeRoute = (kind: 'slow' | 'fast'): LinkRoute => ({
      key: `relay ${kind}`,
      relay: true,
      dial: async () => {
        if (kind === 'fast' && !fastUp) throw new Error('Route unavailable')
        const handshake = await Handshake.create({
          role: 'responder',
          pattern: 'IK',
          staticKey: hostKey,
          accept: () => true,
        })
        let toDevice: (data: Uint8Array) => void = () => {}
        let closed: () => void = () => {}
        let channel: Channel | null = null
        return {
          send(frame) {
            if (channel) return void channel.receive(frame)
            void (async () => {
              await handshake.readMessage(frame)
              const reply = await handshake.writeMessage()
              channel = new Channel(await handshake.split(), {
                write: (out) => toDevice(out),
                message: (msg) => {
                  if (msg.kind !== 'json') return
                  const value = msg.value as {
                    type?: string
                    id?: number
                    method?: string
                    resume?: unknown
                  }
                  if (kind === 'slow') {
                    slowChannel = channel
                    if (value.type === 'hello') {
                      void channel?.send({
                        kind: 'json',
                        value: { ...makeWelcome(), resume: 'tok-slow' },
                      })
                    } else if (value.type === 'standby.promote') {
                      const resumed =
                        options.promoteMode === 'resumed' ? { resumed: { request: 0 } } : {}
                      void channel?.send({
                        kind: 'json',
                        value: { ...makeWelcome(), resume: 'tok-promoted', ...resumed },
                      })
                    }
                    return
                  }
                  fastChannel = channel
                  if (value.type === 'hello') {
                    if (options.fastMode === 'drop-before-welcome') {
                      closed()
                      return
                    }
                    const resumed =
                      options.fastMode === 'resumed' && value.resume
                        ? { resumed: { request: 0 } }
                        : {}
                    void channel?.send({
                      kind: 'json',
                      value: { ...makeWelcome(), resume: 'tok-fast', ...resumed },
                    })
                    return
                  }
                  if (value.type === 'request' && typeof value.id === 'number' && value.method) {
                    fastRequests.push({ id: value.id, method: value.method })
                  }
                },
                end: () => {},
              })
              // Advance fake Date so slow route has 250ms handshake and fast route has 10ms.
              vi.advanceTimersByTime(kind === 'slow' ? 250 : 10)
              toDevice(reply)
            })()
          },
          onMessage: (listener) => void (toDevice = listener),
          onClose: (listener) => void (closed = listener),
          close: () => {},
          buffered: () => 0,
          drained: async () => {},
          pause: () => {},
          resume: () => {},
        }
      },
    })

    const states: LinkState[] = []
    const routes: (string | null)[] = []
    const link = new HostLink({
      dial: makeRoute('slow').dial,
      routes: () => [makeRoute('slow'), makeRoute('fast')],
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      onRoute: (route) => routes.push(route?.key ?? null),
      retryDelay: () => 0,
    })
    link.onState((state) => states.push(state))
    link.start()
    await expect.poll(() => link.state.kind).toBe('connected')
    expect(link.currentRoute?.key).toBe('relay slow')

    return {
      link,
      states,
      routes,
      fastRequests,
      enableFast: () => {
        fastUp = true
      },
      fastChannel: () => fastChannel,
      slowChannel: () => slowChannel,
    }
  }

  it('reports reconnecting(kept=false) before connected when move() receives a fresh non-resumed session', async () => {
    const harness = await setupMoveHarness({ fastMode: 'no-resume' })
    const oldInFlight = harness.link.request('sessions.list', {})
    oldInFlight.catch(() => {})
    await tick()

    harness.states.length = 0
    harness.enableFast()
    harness.link.wake()

    await expect.poll(() => harness.link.currentRoute?.key).toBe('relay fast')
    await expect(oldInFlight).rejects.toMatchObject({ code: 'host_restarted' })
    expect(
      harness.states.map((s) => (s.kind === 'reconnecting' ? `reconnecting:${s.kept}` : s.kind)),
    ).toEqual(['reconnecting:false', 'connected'])
    harness.link.stop()
  })

  it('does not emit reconnecting(kept=false) when move() successfully resumes the session', async () => {
    const harness = await setupMoveHarness({ fastMode: 'resumed' })
    harness.states.length = 0
    harness.enableFast()
    harness.link.wake()

    await expect.poll(() => harness.link.currentRoute?.key).toBe('relay fast')
    expect(harness.states.map((s) => s.kind)).toEqual(['connected'])
    harness.link.stop()
  })

  it('reports reconnecting(kept=false) before connected when fallback promote() receives a non-resumed session', async () => {
    const harness = await setupMoveHarness({
      fastMode: 'drop-before-welcome',
      promoteMode: 'no-resume',
    })
    harness.states.length = 0
    harness.enableFast()
    harness.link.wake()

    await expect.poll(() => harness.states.length).toBeGreaterThanOrEqual(2)
    expect(harness.link.currentRoute?.key).toBe('relay slow')
    expect(
      harness.states.map((s) => (s.kind === 'reconnecting' ? `reconnecting:${s.kept}` : s.kind)),
    ).toEqual(['reconnecting:false', 'connected'])
    harness.link.stop()
  })
})

describe('HostLink onMessage listener isolation (#11916)', () => {
  async function connectRealChannel() {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let responderChannel: Channel | null = null
    let toDevice: ((frame: Uint8Array) => void) | null = null
    let deviceOnClose: (() => void) | null = null
    let transportClosed = 0

    const dial = async (): Promise<Transport> => {
      const handshake = await Handshake.create({
        role: 'responder',
        pattern: 'IK',
        staticKey: hostKey,
        accept: () => true,
      })
      return {
        send(frame) {
          if (responderChannel) return void responderChannel.receive(frame)
          void (async () => {
            await handshake.readMessage(frame)
            const reply = await handshake.writeMessage()
            responderChannel = new Channel(await handshake.split(), {
              write: (out) => toDevice?.(out),
              message: (msg) => {
                if (msg.kind !== 'json') return
                const value = msg.value as { type?: string; id?: number; method?: string }
                if (value.type === 'hello') {
                  void responderChannel?.send({ kind: 'json', value: makeWelcome() })
                } else if (value.type === 'request' && typeof value.id === 'number') {
                  void responderChannel?.send({
                    kind: 'json',
                    value: { type: 'response', id: value.id, result: { ok: value.method } },
                  })
                }
              },
              end: () => {},
            })
            toDevice?.(reply)
          })()
        },
        onMessage: (listener) => {
          toDevice = listener
        },
        onClose: (listener) => {
          deviceOnClose = listener
        },
        close: () => {
          transportClosed++
          deviceOnClose?.()
        },
        buffered: () => 0,
        drained: async () => {},
        pause: () => {},
        resume: () => {},
      }
    }

    const link = new HostLink({
      dial,
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      retryDelay: () => 60_000,
    })
    link.start()
    await expect.poll(() => link.state.kind).toBe('connected')

    return {
      link,
      sendFromHost: (value: unknown) => responderChannel!.send({ kind: 'json', value }),
      injectRawFrame: (frame: Uint8Array) => toDevice?.(frame),
      transportClosed: () => transportClosed,
    }
  }

  it('catches throwing onMessage listeners without closing the channel or logging message payloads', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { link, sendFromHost, transportClosed } = await connectRealChannel()
    try {
      const boom = new Error('storage quota exceeded')
      const receivedBySecond: Record<string, unknown>[] = []

      link.onMessage(() => {
        throw boom
      })
      link.onMessage((message) => {
        receivedBySecond.push(message)
      })

      await sendFromHost({ type: 'renamed', name: 'Private-Payload-Marker' })
      await sendFromHost({ type: 'renamed', name: 'Second-Message' })

      await expect.poll(() => receivedBySecond.length).toBe(2)
      expect(receivedBySecond).toEqual([
        { type: 'renamed', name: 'Private-Payload-Marker' },
        { type: 'renamed', name: 'Second-Message' },
      ])
      expect(link.state.kind).toBe('connected')
      expect(transportClosed()).toBe(0)

      // Subsequent RPC requests over the same channel still succeed.
      await expect(link.request('sessions.list', {})).resolves.toEqual({ ok: 'sessions.list' })

      expect(errorSpy).toHaveBeenCalledTimes(2)
      for (const args of errorSpy.mock.calls) {
        expect(args).toContain(boom)
        const serialized = args
          .map((arg) => (arg instanceof Error ? arg.message : String(arg)))
          .join(' ')
        expect(serialized).not.toContain('Private-Payload-Marker')
        expect(serialized).not.toContain('Second-Message')
      }
    } finally {
      link.stop()
      errorSpy.mockRestore()
    }
  })

  it('still closes the channel on protocol errors', async () => {
    const { link, injectRawFrame, transportClosed } = await connectRealChannel()
    try {
      // Send a corrupted Noise transport frame that fails AEAD decryption.
      injectRawFrame(new Uint8Array(64).fill(0xaa))

      await expect.poll(() => link.state.kind).toBe('reconnecting')
      expect(transportClosed()).toBeGreaterThanOrEqual(1)
    } finally {
      link.stop()
    }
  })
})

describe('dialWebSocket and HostLink bounded dial timeouts and stale connect superseding (#12361)', () => {
  afterEach(() => void vi.useRealTimers())

  function makeHungWebSocket() {
    const listeners = new Map<string, Set<() => void>>()
    let closeCalls = 0
    const socket = {
      CONNECTING: 0,
      OPEN: 1,
      CLOSING: 2,
      CLOSED: 3,
      readyState: 0,
      binaryType: 'arraybuffer' as const,
      bufferedAmount: 0,
      protocol: '',
      url: 'wss://hung.test/channel',
      addEventListener: (type: string, fn: () => void) => {
        let set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn)
      },
      send: () => {},
      close: () => {
        closeCalls++
        // Intentionally do not fire 'close' to test the worst-case hung socket.
      },
    } as unknown as WebSocket
    return {
      socket,
      closeCalls: () => closeCalls,
      fireOpen: () => {
        ;(socket as { readyState: number }).readyState = 1
        for (const fn of [...(listeners.get('open') ?? [])]) fn()
      },
    }
  }

  async function makeWorkingTransport(hostKey: Awaited<ReturnType<typeof generateKeyPair>>) {
    const handshake = await Handshake.create({
      role: 'responder',
      pattern: 'IK',
      staticKey: hostKey,
      accept: () => true,
    })
    let toDevice: ((frame: Uint8Array) => void) | null = null
    let onClose: (() => void) | null = null
    let channel: Channel | null = null
    return {
      send(frame: Uint8Array) {
        if (channel) return void channel.receive(frame)
        void (async () => {
          await handshake.readMessage(frame)
          const reply = await handshake.writeMessage()
          channel = new Channel(await handshake.split(), {
            write: (out) => toDevice?.(out),
            message: (msg) => {
              if (msg.kind === 'json' && (msg.value as { type?: string }).type === 'hello') {
                void channel?.send({
                  kind: 'json',
                  value: { ...makeWelcome(), resume: 'tok-ok' },
                })
              }
            },
            end: () => {},
          })
          toDevice?.(reply)
        })()
      },
      onMessage: (listener: (frame: Uint8Array) => void) => {
        toDevice = listener
      },
      onClose: (listener: () => void) => {
        onClose = listener
      },
      close: () => {
        onClose?.()
      },
      buffered: () => 0,
      drained: async () => {},
      pause: () => {},
      resume: () => {},
    } satisfies Transport
  }

  it('times out dialWebSocket on a hung socket, closes the socket, and closes late opens', async () => {
    vi.useFakeTimers()
    try {
      const hung = makeHungWebSocket()
      const dial = dialWebSocket('wss://hung.test/channel', undefined, {
        timeoutMs: 250,
        openSocket: () => hung.socket,
      })

      const attempt = dial()
      const expectation = expect(attempt).rejects.toThrow(/timed out/i)
      await vi.advanceTimersByTimeAsync(250)
      await expectation
      expect(hung.closeCalls()).toBe(1)

      // A late open after timeout must immediately close the socket again rather than leaking.
      hung.fireOpen()
      await Promise.resolve()
      expect(hung.closeCalls()).toBe(2)

      // Aborting via call-time AbortSignal closes the socket immediately with AbortError.
      const hung2 = makeHungWebSocket()
      const dial2 = dialWebSocket('wss://hung.test/channel', undefined, {
        timeoutMs: 10_000,
        openSocket: () => hung2.socket,
      })
      const ac = new AbortController()
      const attempt2 = dial2(ac.signal)
      ac.abort()
      await expect(attempt2).rejects.toMatchObject({ name: 'AbortError' })
      expect(hung2.closeCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a lone WebSocket open after eleven seconds and bounds a hung one', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    const slow = makeHungWebSocket()
    const openSocket = vi.fn(() => slow.socket)
    vi.useFakeTimers()
    const retryDelay = vi.fn(() => 60_000)
    const link = new HostLink({
      dial: dialWebSocket('wss://slow.test/channel', undefined, { openSocket }),
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      retryDelay,
    })
    try {
      link.start()
      await vi.advanceTimersByTimeAsync(11_000)
      expect(slow.closeCalls()).toBe(0)
      slow.fireOpen()
      await vi.advanceTimersByTimeAsync(0)
      expect(retryDelay).not.toHaveBeenCalled()
      expect(openSocket).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(retryDelay).toHaveBeenCalledTimes(1)
      expect(slow.closeCalls()).toBeGreaterThan(0)
    } finally {
      link.stop()
    }
  })

  it.each([
    { relay: false, dialMs: 8_000, handshakeMs: 3_000, offlinePeer: false },
    { relay: true, dialMs: 15_000, handshakeMs: 1_000, offlinePeer: false },
    { relay: true, dialMs: 14_000, handshakeMs: 2_000, offlinePeer: true },
  ])(
    'keeps the available route through a slow handshake (relay=$relay, offlinePeer=$offlinePeer)',
    async ({ relay, dialMs, handshakeMs, offlinePeer }) => {
      const hostKey = await generateKeyPair()
      const key = await generateKeyPair()
      const transport = await makeWorkingTransport(hostKey)
      let release!: () => void
      let sent!: () => void
      const firstFrame = new Promise<void>((resolve) => {
        sent = resolve
      })
      const dial = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, dialMs))
        let first = true
        return {
          ...transport,
          send: (frame: Uint8Array) => {
            if (!first) return transport.send(frame)
            first = false
            release = () => transport.send(frame)
            sent()
          },
        }
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const retryDelay = vi.fn(() => 60_000)
      const link = new HostLink({
        dial,
        routes: () => [
          { key: 'working', relay, dial },
          ...(offlinePeer
            ? [{ key: 'offline', relay: true, dial: () => Promise.reject(new Error('offline')) }]
            : []),
        ],
        hostKey: hostKey.publicKey,
        key,
        hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
        retryDelay,
      })
      try {
        link.start()
        await vi.advanceTimersByTimeAsync(dialMs)
        expect(retryDelay).not.toHaveBeenCalled()
        await firstFrame
        await vi.advanceTimersByTimeAsync(handshakeMs)
        expect(retryDelay).not.toHaveBeenCalled()
        vi.useRealTimers()
        release()
        await expect.poll(() => link.state.kind).toBe('connected')
        expect(dial).toHaveBeenCalledTimes(1)
      } finally {
        link.stop()
      }
    },
  )

  it('allows a slow handshake on retry after the standby relay fails', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    const transport = await makeWorkingTransport(hostKey)
    const sent = Promise.withResolvers<void>()
    let release!: () => void
    let first = true
    const joined = Promise.withResolvers<void>()
    const dial = vi.fn(async () => {
      await joined.promise
      return {
        ...transport,
        send: (frame: Uint8Array) => {
          if (!first) return transport.send(frame)
          first = false
          release = () => transport.send(frame)
          sent.resolve()
        },
      }
    })
    dial.mockImplementationOnce(() => new Promise(() => {}))
    const retryDelay = vi.fn(() => 100)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const link = new HostLink({
      dial,
      routes: () => [
        { key: 'first', relay: true, dial },
        { key: 'other', relay: true, dial: () => Promise.reject(new Error('offline')) },
      ],
      preferredRelay: () => 'first',
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      retryDelay,
    })
    try {
      link.start()
      await vi.advanceTimersByTimeAsync(15_000 + 100 + 14_000)
      expect(dial).toHaveBeenCalledTimes(2)
      joined.resolve()
      await sent.promise
      await vi.advanceTimersByTimeAsync(2_000)
      expect(retryDelay).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
      release()
      await expect.poll(() => link.state.kind).toBe('connected')
    } finally {
      link.stop()
    }
  })

  it('keeps the quick relay deadline when another route is on standby', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    const primary = vi.fn(() => new Promise<Transport>(() => {}))
    const fallback = vi.fn(() => new Promise<Transport>(() => {}))
    vi.useFakeTimers()
    const link = new HostLink({
      dial: primary,
      routes: () => [
        { key: 'first', relay: true, dial: primary },
        { key: 'other', relay: true, dial: fallback },
      ],
      preferredRelay: () => 'first',
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
    })
    try {
      link.start()
      await vi.advanceTimersByTimeAsync(14_999)
      expect(primary).toHaveBeenCalledTimes(1)
      expect(fallback).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(fallback).toHaveBeenCalledTimes(1)
    } finally {
      link.stop()
    }
  })

  it('times out a hung dial in HostLink.race(), retries with backoff, and closes late transports', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let dials = 0
    let resolveLate!: (transport: Transport) => void
    let lateClosed = 0
    const lateTransport: Transport = {
      send: () => {},
      onMessage: () => {},
      onClose: () => {},
      close: () => {
        lateClosed++
      },
      buffered: () => 0,
      drained: async () => {},
      pause: () => {},
      resume: () => {},
    }

    const link = new HostLink({
      dial: () => {
        dials++
        if (dials === 1) {
          return new Promise<Transport>((resolve) => {
            resolveLate = resolve
          })
        }
        return makeWorkingTransport(hostKey)
      },
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      dialTimeoutMs: 40,
      retryDelay: () => 10,
    })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      link.start()
      await vi.advanceTimersByTimeAsync(40 + 9)
      expect(dials).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      // Let the real handshake finish without advancing the retry's 40 ms deadline.
      await expect.poll(() => link.state.kind, { timeout: 5_000, interval: 0 }).toBe('connected')
      expect(dials).toBe(2)

      // Resolving the timed-out first dial late must close its transport immediately.
      resolveLate(lateTransport)
      await tick()
      expect(lateClosed).toBe(1)
    } finally {
      link.stop()
    }
  })

  it('keeps a foreground dial but supersedes stale attempts on network or route changes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let dials = 0
    const abortedSignals: boolean[] = []

    const makeLink = () =>
      new HostLink({
        dial: (signal) => {
          const idx = ++dials
          if (idx === 1) {
            signal?.addEventListener('abort', () => abortedSignals.push(true), { once: true })
            return new Promise<Transport>(() => {})
          }
          return makeWorkingTransport(hostKey)
        },
        hostKey: hostKey.publicKey,
        key,
        hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
        dialTimeoutMs: 60_000,
        staleConnectMs: 30,
        retryDelay: () => 60_000,
      })

    // yuyu: Returning to a tab does not mean the network changed.
    const link1 = makeLink()
    link1.start()
    expect(dials).toBe(1)
    link1.wake()
    expect(dials).toBe(1)
    vi.advanceTimersByTime(3_000)
    link1.wake()
    expect(dials).toBe(1)
    expect(abortedSignals).toEqual([])
    link1.wake(true)
    await expect.poll(() => link1.state.kind, { timeout: 5_000 }).toBe('connected')
    expect(dials).toBe(2)
    expect(abortedSignals).toEqual([true])
    link1.stop()

    // 2. recheckRoutes() supersedes a stale connecting attempt as well.
    dials = 0
    abortedSignals.length = 0
    const link2 = makeLink()
    link2.start()
    expect(dials).toBe(1)
    vi.advanceTimersByTime(45)
    link2.recheckRoutes()
    await expect.poll(() => link2.state.kind, { timeout: 5_000 }).toBe('connected')
    expect(dials).toBe(2)
    expect(abortedSignals).toEqual([true])
    link2.stop()
  })

  it('times out a hung dial in HostLink.probe() so comparing clears and drained() can still move routes', async () => {
    const hostKey = await generateKeyPair()
    const key = await generateKeyPair()
    let altMode: 'hung' | 'working' = 'hung'
    let altDials = 0
    let altAborted = 0
    let resolveLateProbe!: (transport: Transport) => void
    let lateProbeClosed = 0
    const lateProbeTransport: Transport = {
      send: () => {},
      onMessage: () => {},
      onClose: () => {},
      close: () => {
        lateProbeClosed++
      },
      buffered: () => 0,
      drained: async () => {},
      pause: () => {},
      resume: () => {},
    }

    const primaryRoute: LinkRoute = {
      key: 'relay primary',
      relay: true,
      dial: () => makeWorkingTransport(hostKey),
    }
    const altRoute: LinkRoute = {
      key: 'relay alt',
      relay: true,
      dial: (signal) => {
        altDials++
        if (altMode === 'hung') {
          signal?.addEventListener('abort', () => altAborted++, { once: true })
          return new Promise<Transport>((resolve) => {
            resolveLateProbe = resolve
          })
        }
        return makeWorkingTransport(hostKey)
      },
    }

    let routes: LinkRoute[] = [primaryRoute]
    const link = new HostLink({
      dial: primaryRoute.dial,
      routes: () => routes,
      hostKey: hostKey.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1.0.0-test', platform: 'linux' }),
      probeTimeoutMs: 40,
      retryDelay: () => 60_000,
    })

    link.start()
    await expect.poll(() => link.state.kind, { timeout: 5_000 }).toBe('connected')
    expect(link.currentRoute?.key).toBe('relay primary')

    // The deadline covers the handshake too. Host load must not time out the healthy retry.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      routes = [primaryRoute, altRoute]
      link.recheckRoutes()
      await vi.advanceTimersByTimeAsync(39)
      expect(altDials).toBe(1)
      expect(altAborted).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(altAborted).toBe(1)

      resolveLateProbe(lateProbeTransport)
      await tick()
      expect(lateProbeClosed).toBe(1)

      altMode = 'working'
      let left = false
      link.drained('relay primary', () => {
        left = true
      })
      // Poll without advancing the 40 ms probe deadline while the real handshake runs.
      await expect
        .poll(() => link.currentRoute?.key, { timeout: 5_000, interval: 0 })
        .toBe('relay alt')
      expect(left).toBe(false)
      expect(altDials).toBe(2)
    } finally {
      link.stop()
    }
  })
})

describe('main connection uploads', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    })
  })
  afterEach(() => void vi.useRealTimers())

  async function connect(routeKind: LinkRoute['routeKind'], protocol = 3, fake = makeFakeOpened()) {
    const key = await generateKeyPair()
    const dial = async () => fake.opened.transport
    const route = { key: 'test', relay: routeKind?.endsWith('-relay') ?? false, routeKind, dial }
    const link = new HostLink({
      dial,
      hostKey: key.publicKey,
      key,
      hello: hello({ kind: 'web', version: '1', platform: 'linux' }),
      adopt: {
        opened: fake.opened,
        welcome: { ...makeWelcome(), protocol, resume: 'token' },
        later: [],
        route,
      },
    })
    link.start()
    return { ...fake, link }
  }

  it.each(['main-relay', 'own-relay', undefined] as const)(
    'uses paired route %s or falls back to the first ranked route',
    async (kind) => {
      const fake = makeFakeOpened()
      const key = await generateKeyPair()
      const dial = async () => fake.opened.transport
      const link = new HostLink({
        key,
        hostKey: key.publicKey,
        dial,
        hello: hello({ kind: 'web', version: '1', platform: 'linux' }),
        routes: () => [{ key: 'first', relay: true, routeKind: 'community-relay', dial }],
        pairedRoute: (transport) =>
          transport === fake.opened.transport && kind
            ? { key: 'paired', relay: true, routeKind: kind, dial }
            : undefined,
        adopt: { opened: fake.opened, welcome: { ...makeWelcome(), protocol: 3 }, later: [] },
      })
      link.start()
      const answer = link.request('attachments.add', new Uint8Array(50000)).catch(() => {})
      await tick()
      expect(link.currentRoute?.routeKind).toBe(kind ?? 'community-relay')
      expect(fake.sentBytes[0]!.data.length).toBe(kind === 'main-relay' ? 50000 : 8185)
      link.stop()
      await answer
    },
  )

  it('gives taps and short messages a turn before stream.end on a community relay', async () => {
    const { link, sent, sentBytes, deliver } = await connect('community-relay')
    const file = link.request('files.write', new Uint8Array(100_000))
    await tick()
    const tap = link.request('sessions.list', {})
    const chat = link.request('sessions.send', { text: 'Hi' })
    deliver({ type: 'response', id: 1, result: 1 })
    deliver({ type: 'response', id: 2, result: 2 })
    const before = [...sent]
    const pieces = sentBytes.map(({ data }) => data.length)
    link.stop()
    await Promise.allSettled([file, tap, chat])
    expect(before).not.toContainEqual(expect.objectContaining({ type: 'stream.end' }))
    expect(pieces).toEqual([8185])
    await expect(tap).resolves.toBe(1)
    await expect(chat).resolves.toBe(2)
  })

  it.each(['direct', 'p2p', 'main-relay', 'official-relay', 'community-relay'] as const)(
    'leaves frames unchanged on %s without pacing',
    async (kind) => {
      const { link, sentBytes, sent, deliver } = await connect(
        kind,
        kind === 'community-relay' ? 2 : 3,
      )
      const data = new Uint8Array(BYTES_PER_FRAME + 10).map((_, i) => i % 251)
      const result = link.request('files.write', [
        new Uint8Array(),
        data.subarray(0, BYTES_PER_FRAME),
        data,
      ])
      await tick()
      expect(sentBytes.map(({ stream, data }) => [stream, data.length])).toEqual([
        [3, BYTES_PER_FRAME],
        [5, BYTES_PER_FRAME],
        [5, 10],
      ])
      expect(Buffer.concat(sentBytes.slice(1).map((c) => c.data)).equals(data)).toBe(true)
      expect(sent.at(-1)).toMatchObject({
        type: 'request',
        params: [{ $stream: 1 }, { $stream: 3 }, { $stream: 5 }],
      })
      deliver({ type: 'response', id: 1, result: 'done' })
      await expect(result).resolves.toBe('done')
      link.stop()
    },
  )

  it('stops a refused upload, reports the host error and admits the next file', async () => {
    const { link, sent, sentBytes, deliver } = await connect('own-relay')
    const files = Array.from({ length: 7 }, (_, i) =>
      link.request('attachments.add', new Uint8Array(100000 + i)).catch((e) => e),
    )
    await tick()
    expect(sentBytes.map((c) => c.stream)).toEqual([1])
    const error = { code: 'unavailable', message: 'No space left' }
    deliver({ type: 'stream.cancel', stream: 1, error })
    await tick()
    expect(sent).toContainEqual({ type: 'stream.open', stream: 13, size: 100006 })
    await expect(files[0]).resolves.toMatchObject(error)
    for (let i = 0; i < 100; i++) {
      vi.advanceTimersByTime(50)
      await tick()
    }
    expect(sentBytes.filter((c) => c.stream === 1)).toHaveLength(1)
    expect(sent).not.toContainEqual(expect.objectContaining({ params: { $stream: 1 } }))
    link.stop()
    await Promise.all(files)
  })

  it('drops a queued request and releases a cancelled upload without another byte', async () => {
    const { link, sent, sentBytes } = await connect('own-relay')
    const controllers = Array.from({ length: 8 }, () => new AbortController())
    const files = controllers.map(({ signal }, i) =>
      link.request('files.write', new Uint8Array(30000 + i), signal).catch((e) => e.name),
    )
    await tick()
    expect(sentBytes.map((c) => c.stream)).toEqual([1])
    controllers[6]!.abort()
    controllers[0]!.abort()
    await tick()
    vi.advanceTimersByTime(40)
    await tick()
    expect(sentBytes.map((c) => c.stream)).toEqual([1, 3])
    expect(sent).toContainEqual({ type: 'stream.cancel', stream: 1 })
    expect(sent).toContainEqual({ type: 'stream.open', stream: 13, size: 30007 })
    expect(sent).not.toContainEqual(expect.objectContaining({ size: 30006 }))
    link.stop()
    expect((await Promise.all(files))[6]).toBe('AbortError')
  })

  it('keeps standby, padded and earlier keepalive replies out of the upload pace', async () => {
    const fake = makeFakeOpened()
    const aside = new AsideConnection(
      fake.opened.channel,
      {},
      { timings: { quietMs: 100, answerMs: 500 } },
    )
    vi.advanceTimersByTime(101)
    expect(fake.sent).toEqual([{ type: 'ping' }])
    aside.promote(0)
    const { link, sent, deliver } = await connect('community-relay', 3, fake)
    link.wake()
    const count = () => sent.filter((v) => (v as { type: string }).type === 'ping').length
    const earlier = count()
    expect(earlier).toBeGreaterThan(1)
    const answers = vi.spyOn(RelayPace.prototype, 'answered')
    try {
      const result = link.request('files.write', new Uint8Array(100000)).catch(() => {})
      await tick()
      expect(count()).toBe(earlier + 1)
      deliver({ type: 'pong', pad: 'trial' })
      for (let i = 0; i < earlier; i++) deliver({ type: 'pong' })
      expect(answers).not.toHaveBeenCalled()
      deliver({ type: 'pong' })
      expect(answers).toHaveBeenCalledTimes(1)
      link.stop()
      await result
    } finally {
      answers.mockRestore()
      link.stop()
    }
  })

  it('restarts six interrupted files after a move and unblocks the seventh on a reply', async () => {
    const old = await connect('own-relay')
    const next = makeFakeOpened()
    const results = Array.from({ length: 7 }, (_, i) =>
      old.link.request('attachments.add', new Uint8Array(10000 + i)),
    )
    await tick()
    const moved = old.link['move'](next.opened, {
      key: 'peer',
      relay: false,
      routeKind: 'p2p',
      dial: async () => next.opened.transport,
    })
    next.deliver({ ...makeWelcome(), protocol: 3, resumed: { request: 0 } })
    await moved
    await tick()
    expect(old.sentBytes).toHaveLength(1)
    expect(next.sentBytes.map((c) => c.data.length)).toEqual([
      10000, 10001, 10002, 10003, 10004, 10005,
    ])
    next.deliver({ type: 'response.stream', id: 1, stream: 2, size: 1 })
    await tick()
    expect(next.sentBytes.map((c) => c.data.length)).toEqual([
      10000, 10001, 10002, 10003, 10004, 10005, 10006,
    ])
    next.deliverBytes(2, new TextEncoder().encode('1'))
    next.deliver({ type: 'stream.end', stream: 2 })
    for (let id = 2; id <= 7; id++) next.deliver({ type: 'response', id, result: id })
    await expect(Promise.all(results)).resolves.toEqual([1, 2, 3, 4, 5, 6, 7])
    old.link.stop()
  })

  it('marks only the unsent request when stopping during replay', async () => {
    const old = await connect('p2p')
    const sent = old.link.request('files.write', new Uint8Array(90_000))
    await tick()
    expect(old.sent).toContainEqual(expect.objectContaining({ method: 'files.write' }))

    const next = makeFakeOpened()
    const moved = old.link['move'](next.opened, {
      key: 'relay',
      relay: true,
      routeKind: 'community-relay',
      dial: async () => next.opened.transport,
    })
    const queued = old.link.request('files.write', new Uint8Array(90_000))
    next.deliver({ ...makeWelcome(), protocol: 3, resumed: { request: 0 } })
    await moved
    await tick()
    // Both requests now lack a current id, but only the second has never been sent.
    expect(next.sentBytes).toHaveLength(1)
    expect(next.sent).not.toContainEqual(expect.objectContaining({ method: 'files.write' }))
    const results = Promise.allSettled([sent, queued])
    old.link.stop()
    const error = {
      name: 'PortRequestError',
      code: 'host_restarted',
      message: 'The connection to the host was closed',
    }
    expect(await results).toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: { ...error, data: 'not_sent' } },
    ])
  })

  it('replays the whole upload once when P2P takes over during a wait', async () => {
    const old = await connect('own-relay')
    const next = makeFakeOpened()
    const data = new Uint8Array(90000).map((_, i) => i % 251)
    const result = old.link.request('files.write', data)
    await tick()
    expect(old.sentBytes).toHaveLength(1)
    const moved = old.link['move'](next.opened, {
      key: 'peer',
      relay: false,
      routeKind: 'p2p',
      dial: async () => next.opened.transport,
    })
    next.deliver({ ...makeWelcome(), protocol: 3, resumed: { request: 0 } })
    await moved
    old.deliver({ type: 'pong' })
    vi.advanceTimersByTime(200)
    await tick()
    expect(old.sentBytes).toHaveLength(1)
    expect(next.sentBytes.map((c) => c.stream)).toEqual([3, 3])
    expect(Buffer.concat(next.sentBytes.map((c) => c.data)).equals(data)).toBe(true)
    expect(next.sent.filter((v) => (v as { type: string }).type === 'request')).toEqual([
      { type: 'request', method: 'files.write', id: 1, params: { $stream: 3 } },
    ])
    next.deliver({ type: 'response', id: 1, result: true })
    await expect(result).resolves.toBe(true)
    old.link.stop()
  })
})

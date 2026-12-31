import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_REQUEST_LIMITS } from '@shared/host-request-limits'
import {
  isDirectRemoteMethod,
  isOtherHostMethod,
  REMOTE_HOST_CALL_TIMEOUT_MS,
} from '@shared/host-sessions'
import { forbiddenToDevices } from '@shared/remote/allow-list'
import type { HostStatus } from '@shared/remote/hosts'
import { HostsClient } from '../preload/hosts-client'
import type { ClientPort } from '../preload/port-client'

vi.mock('electron', () => ({
  MessageChannelMain: class {
    port1 = new FakePort()
    port2 = new FakePort()
  },
}))

class FakePort extends EventEmitter {
  peer: FakePort | null = null
  onmessage: ClientPort['onmessage'] = null
  closed = false
  started = false
  sent: unknown[] = []

  postMessage(message: unknown): void {
    this.sent.push(message)
    if (this.peer && !this.peer.closed) {
      this.peer.emit('message', { data: message })
      this.peer.onmessage?.({ data: message })
    }
  }

  start(): void {
    this.started = true
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }
}

function portPair(): [FakePort, FakePort] {
  const a = new FakePort()
  const b = new FakePort()
  a.peer = b
  b.peer = a
  return [a, b]
}

const {
  CALL_TIMEOUT_MS,
  createOnDemandHostWaker,
  HostSessions,
  MAX_CONCURRENT_MEDIA_READS,
  shouldWakeOnDemandMethod,
} = await import('./host-sessions')

afterEach(() => {
  vi.useRealTimers()
})

const HOST_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HOST_OFFLINE = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

it('relays workflows.removeBroken with the exact file and returns the remaining flag', () => {
  const method = 'workflows.removeBroken'
  const params = { workflowId: 'draft', file: '/flows/draft.yml', hash: 'a'.repeat(64) }
  expect(isOtherHostMethod(method)).toBe(true)
  expect(isDirectRemoteMethod(method)).toBe(true)
  expect(forbiddenToDevices(method, params)).toBe(false)
  expect(HOST_REQUEST_LIMITS[method]).toBe(HOST_REQUEST_LIMITS['workflows.remove'])
  const relay = new HostSessions()
  const [window, windowPort] = portPair()
  const [host, hostPort] = portPair()
  relay.attach(windowPort)
  relay.opened(HOST_A, hostPort)
  window.postMessage({ hostId: HOST_A, message: { type: 'request', id: 9, method, params } })
  expect(hostPort.sent).toMatchObject([{ type: 'request', method, params }])
  const { id } = hostPort.sent[0] as { id: number }
  host.postMessage({ type: 'response', id, result: { remaining: true } })
  expect(windowPort.sent.at(-1)).toMatchObject({
    hostId: HOST_A,
    message: { id: 9, result: { remaining: true } },
  })
  relay.close()
})

describe.each([true, false])('remote SSH sign-in with direct events %s', (directWindowEvents) => {
  it('offers the sign-in again when its window goes away and isolates the next claim', () => {
    const relay = new HostSessions({ directWindowEvents })
    const [owner, ownerPort] = portPair()
    const [other, otherPort] = portPair()
    const [host, hostPort] = portPair()
    relay.attach(ownerPort)
    relay.attach(otherPort)
    relay.opened(HOST_A, hostPort)
    const askId = 'ask'
    const offer = { type: 'event', event: { type: 'ssh.signInOffer', askId } }
    const claim = {
      hostId: HOST_A,
      message: { type: 'request', id: 1, method: 'ssh.claimSignIn', params: { askId } },
    }
    host.postMessage(offer)
    owner.postMessage(claim)
    const { id } = hostPort.sent[0] as { id: number }
    host.postMessage({ type: 'response', id, result: { taken: true } })
    other.postMessage({
      ...claim,
      message: {
        ...claim.message,
        method: 'ssh.answerSignIn',
        params: { askId, round: 1, answers: null },
      },
    })
    expect(otherPort.sent.at(-1)).toMatchObject({ message: { result: { accepted: false } } })
    other.postMessage(claim)
    expect(hostPort.sent).toHaveLength(1)
    expect(otherPort.sent.at(-1)).toMatchObject({ message: { result: { taken: false } } })
    const ask = { type: 'event', event: { type: 'ssh.signInAsk', ask: { askId, round: 1 } } }
    host.postMessage(ask)
    expect(ownerPort.sent.at(-1)).toMatchObject({ message: ask })
    expect(otherPort.sent).not.toContainEqual(expect.objectContaining({ message: ask }))
    ownerPort.close()
    expect(otherPort.sent.at(-1)).toMatchObject({ message: offer })
    other.postMessage(claim)
    host.postMessage(ask)
    expect(otherPort.sent.at(-1)).toMatchObject({ message: ask })
    otherPort.close()
    const [next, reloadedPort] = portPair()
    relay.attach(reloadedPort)
    expect(reloadedPort.sent.at(-1)).toMatchObject({ message: offer })
    next.postMessage(claim)
    host.postMessage(ask)
    expect(reloadedPort.sent.at(-1)).toMatchObject({ message: ask })
    host.postMessage({ type: 'event', event: { type: 'ssh.signInEnded', askId, reason: 'done' } })
    reloadedPort.close()
    const [, reloaded] = portPair()
    relay.attach(reloaded)
    expect(reloaded.sent).toEqual([{ kind: 'open', hostId: HOST_A }])
    relay.close()
  })
})

describe('HostSessions remote harness update proxy', () => {
  it('allows only the requesting window to return a callback while login is pending', () => {
    const relay = new HostSessions({ directWindowEvents: true })
    const [owner, ownerPort] = portPair()
    const [other, otherPort] = portPair()
    const [host, hostPort] = portPair()
    relay.attach(ownerPort)
    relay.attach(otherPort)
    relay.opened(HOST_A, hostPort)
    const params = { agentId: 'codex', signInId: 'active' }
    owner.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 1,
        method: 'agents.authenticate',
        params: { ...params, methodId: 'chat-gpt' },
      },
    })
    const { id } = hostPort.sent[0] as { id: number }
    const send = (port: FakePort, signInId = 'active') =>
      port.postMessage({
        hostId: HOST_A,
        message: {
          type: 'request',
          id: 2,
          method: 'agents.submitCodexCallback',
          params: { ...params, signInId, callbackUrl: 'synthetic' },
        },
      })
    send(other)
    send(owner, 'old')
    expect(hostPort.sent).toHaveLength(1)
    send(owner)
    expect(hostPort.sent).toHaveLength(2)
    host.postMessage({ type: 'response', id, result: null })
    send(owner)
    expect(hostPort.sent).toHaveLength(2)
    relay.close()
  })

  it('delivers a remote sign-in prompt only to the window with the matching pending attempt', () => {
    const relay = new HostSessions({ directWindowEvents: true })
    const [owner, ownerPort] = portPair()
    const [other, otherPort] = portPair()
    const [host, hostPort] = portPair()
    relay.attach(ownerPort)
    relay.attach(otherPort)
    relay.opened(HOST_A, hostPort)
    ownerPort.sent = []
    otherPort.sent = []
    const params = { agentId: 'codex', methodId: 'chat-gpt-device-code', signInId: 'current' }
    owner.postMessage({
      hostId: HOST_A,
      message: { type: 'request', id: 1, method: 'agents.authenticate', params },
    })
    const { id } = hostPort.sent[0] as { id: number }
    other.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 1,
        method: 'agents.authenticate',
        params: { ...params, signInId: 'another' },
      },
    })
    const event = {
      type: 'agents.signInLink',
      agentId: params.agentId,
      signInId: params.signInId,
      url: 'https://auth.openai.com/codex/device',
      deviceCode: 'DEMO-12345',
    }
    const prompt = { type: 'event', event }
    const authorized = {
      type: 'event',
      event: {
        type: 'agents.signInAuthorized',
        agentId: params.agentId,
        signInId: params.signInId,
      },
    }
    for (const sent of [prompt, authorized]) {
      host.postMessage({ type: 'event', event: { ...sent.event, signInId: undefined } })
      host.postMessage({ type: 'event', event: { ...sent.event, signInId: 'stale' } })
      host.postMessage({ type: 'event', event: { ...sent.event, agentId: 'codex~other' } })
      host.postMessage(sent)
    }
    expect(ownerPort.sent).toEqual(
      [prompt, authorized].map((message) => ({ kind: 'message', hostId: HOST_A, message })),
    )
    host.postMessage({ type: 'response', id, result: null })
    host.postMessage(prompt)
    host.postMessage(authorized)
    expect(ownerPort.sent).toHaveLength(3)
    expect(otherPort.sent).toHaveLength(0)
    const next = { type: 'event', event: { ...event, signInId: 'another' } }
    host.postMessage(next)
    expect(otherPort.sent).toEqual([{ kind: 'message', hostId: HOST_A, message: next }])
    expect(ownerPort.sent).toHaveLength(3)
    relay.close()
  })

  it('allows every harness check, update, skip, cancel, and session guard RPC across remote hosts', () => {
    const methods = [
      'agents.list',
      'agents.checkUpdates',
      'agents.update',
      'agents.updateCli',
      'agents.skipUpdate',
      'agents.unskipUpdate',
      'agents.cancelTask',
      'sessions.list',
      'sessions.cancel',
    ] as const

    for (const method of methods) {
      expect(isOtherHostMethod(method)).toBe(true)
      expect(forbiddenToDevices(method, {})).toBe(false)
    }

    expect(HOST_REQUEST_LIMITS['agents.checkUpdates']).toBeGreaterThan(0)
    expect(HOST_REQUEST_LIMITS['agents.update']).toBeNull()
    expect(HOST_REQUEST_LIMITS['agents.updateCli']).toBeNull()
    expect(isOtherHostMethod('browser.bind')).toBe(false)
    expect(forbiddenToDevices('browser.bind', { sessionId: 's1' })).toBe(false)
  })

  it('forwards remote harness update checks, triggers, and agent.status events and degrades cleanly on offline or dropped hosts', async () => {
    const relay = new HostSessions()
    const [windowEnd, relayWindowEnd] = portPair()
    const [remoteEnd, relayRemoteEnd] = portPair()

    const receivedOnWindow: unknown[] = []
    windowEnd.on('message', ({ data }) => receivedOnWindow.push(data))
    windowEnd.start()

    relay.attach(relayWindowEnd)
    relay.opened(HOST_A, relayRemoteEnd)

    const remoteReceived: { id: number; method: string; params: unknown }[] = []
    remoteEnd.on('message', ({ data }) => {
      const msg = data as { type: string; id: number; method: string; params: unknown }
      if (msg.type !== 'request') return
      remoteReceived.push({ id: msg.id, method: msg.method, params: msg.params })
      if (msg.method === 'agents.checkUpdates') {
        remoteEnd.postMessage({
          type: 'response',
          id: msg.id,
          result: [{ id: 'codex', harnessId: 'codex', isDefault: true }],
        })
      } else if (msg.method === 'agents.updateCli') {
        // Emit live running task event back to the window before completing.
        remoteEnd.postMessage({
          type: 'event',
          event: {
            type: 'agent.status',
            status: { id: 'codex', task: { kind: 'update', state: 'running' } },
          },
        })
        remoteEnd.postMessage({ type: 'response', id: msg.id, result: null })
      }
    })

    // 1. Window triggers agents.checkUpdates on online remote host.
    windowEnd.postMessage({
      hostId: HOST_A,
      message: { type: 'request', id: 10, method: 'agents.checkUpdates', params: undefined },
    })
    // 2. Window triggers agents.updateCli on online remote host.
    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 11,
        method: 'agents.updateCli',
        params: { agentId: 'codex' },
      },
    })
    // 3. Window calls agents.checkUpdates on an offline host -> immediate host_offline error.
    windowEnd.postMessage({
      hostId: HOST_OFFLINE,
      message: { type: 'request', id: 12, method: 'agents.checkUpdates', params: undefined },
    })

    expect(remoteReceived.map((r) => r.method)).toEqual(['agents.checkUpdates', 'agents.updateCli'])
    expect(remoteReceived[1]?.params).toEqual({ agentId: 'codex' })

    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'response',
        id: 10,
        result: [{ id: 'codex', harnessId: 'codex', isDefault: true }],
      },
    })
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'event',
        event: {
          type: 'agent.status',
          status: { id: 'codex', task: { kind: 'update', state: 'running' } },
        },
      },
    })
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: { type: 'response', id: 11, result: null },
    })
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_OFFLINE,
      message: {
        type: 'error',
        id: 12,
        error: expect.objectContaining({ code: 'host_offline' }),
      },
    })

    // 4. In-flight remote agents.update settles cleanly with host_restarted if the remote drops.
    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 13,
        method: 'agents.update',
        params: { agentId: 'claude-code' },
      },
    })
    relay.closed(HOST_A, relayRemoteEnd)

    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'error',
        id: 13,
        error: expect.objectContaining({ code: 'host_restarted' }),
      },
    })

    relay.close()
  })

  it('upgrades remote bots.workspaceRead mediaFile descriptors into HostMedia grants and passes text/legacy results through', () => {
    const granted: Array<{ file: unknown; media: unknown }> = []
    const relay = new HostSessions({
      media: {
        grant: (file, media) => {
          granted.push({ file, media })
          return {
            url: `kettu-media://aaaaaaaaaaaaaaaaaaaaaaaaaa/${media.name}?v=1`,
            kind: media.kind,
            mimeType: media.mimeType,
            size: media.size,
            ...(media.width === undefined ? {} : { width: media.width }),
            ...(media.height === undefined ? {} : { height: media.height }),
          }
        },
      },
    })
    const [windowEnd, relayWindowEnd] = portPair()
    const [remoteEnd, relayRemoteEnd] = portPair()

    const receivedOnWindow: unknown[] = []
    windowEnd.on('message', ({ data }) => receivedOnWindow.push(data))
    windowEnd.start()

    relay.attach(relayWindowEnd)
    relay.opened(HOST_A, relayRemoteEnd)

    remoteEnd.on('message', ({ data }) => {
      const msg = data as { type: string; id: number; method: string; params: { path?: string } }
      if (msg.type !== 'request' || msg.method !== 'bots.workspaceRead') return
      if (msg.params.path === 'inbox/photo.png') {
        remoteEnd.postMessage({
          type: 'response',
          id: msg.id,
          result: {
            path: 'inbox/photo.png',
            content: '',
            truncated: false,
            size: 11200,
            binary: true,
            workspacePath: '/Users/home/Kettu/bots/bot-123456/workspace',
            mediaFile: {
              name: 'photo.png',
              kind: 'image',
              mimeType: 'image/png',
              size: 11200,
              width: 320,
              height: 240,
            },
          },
        })
      } else {
        remoteEnd.postMessage({
          type: 'response',
          id: msg.id,
          result: {
            path: 'notes/readme.md',
            content: '# Hello',
            truncated: false,
            size: 7,
            binary: false,
            workspacePath: '/Users/home/Kettu/bots/bot-123456/workspace',
          },
        })
      }
    })

    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 21,
        method: 'bots.workspaceRead',
        params: { botId: 'bot-123456', path: 'inbox/photo.png' },
      },
    })
    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 22,
        method: 'bots.workspaceRead',
        params: { botId: 'bot-123456', path: 'notes/readme.md' },
      },
    })

    expect(granted).toEqual([
      {
        file: {
          hostId: HOST_A,
          projectPath: '/Users/home/Kettu/bots/bot-123456/workspace',
          path: 'inbox/photo.png',
          sessionId: null,
        },
        media: {
          name: 'photo.png',
          kind: 'image',
          mimeType: 'image/png',
          size: 11200,
          width: 320,
          height: 240,
        },
      },
    ])
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'response',
        id: 21,
        result: {
          path: 'inbox/photo.png',
          content: '',
          truncated: false,
          size: 11200,
          binary: true,
          workspacePath: '/Users/home/Kettu/bots/bot-123456/workspace',
          media: {
            url: 'kettu-media://aaaaaaaaaaaaaaaaaaaaaaaaaa/photo.png?v=1',
            kind: 'image',
            mimeType: 'image/png',
            size: 11200,
            width: 320,
            height: 240,
          },
        },
      },
    })
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'response',
        id: 22,
        result: {
          path: 'notes/readme.md',
          content: '# Hello',
          truncated: false,
          size: 7,
          binary: false,
          workspacePath: '/Users/home/Kettu/bots/bot-123456/workspace',
        },
      },
    })

    relay.close()
  })

  it('allows lazy archived session RPCs and learns session ownership from their responses', () => {
    for (const method of [
      'sessions.listArchived',
      'sessions.archivedStats',
      'sessions.summary',
    ] as const) {
      expect(isOtherHostMethod(method)).toBe(true)
      expect(forbiddenToDevices(method, {})).toBe(false)
      expect(HOST_REQUEST_LIMITS[method]).toBeGreaterThan(0)
    }

    const relay = new HostSessions()
    const [windowEnd, relayWindowEnd] = portPair()
    const [remoteEnd, relayRemoteEnd] = portPair()
    windowEnd.start()
    relay.attach(relayWindowEnd)
    relay.opened(HOST_A, relayRemoteEnd)

    remoteEnd.on('message', ({ data }) => {
      const msg = data as { type: string; id: number; method: string }
      if (msg.type !== 'request') return
      if (msg.method === 'sessions.listArchived') {
        remoteEnd.postMessage({
          type: 'response',
          id: msg.id,
          result: {
            items: [{ summary: { id: 'arch-1' }, parentTitle: null, subSessionCount: 0 }],
            nextCursor: null,
            total: 1,
            totalArchived: 1,
            projectFacets: [],
            agentFacets: [],
          },
        })
      } else if (msg.method === 'sessions.summary') {
        remoteEnd.postMessage({
          type: 'response',
          id: msg.id,
          result: {
            summary: { id: 'arch-2' },
            related: [{ id: 'arch-2-parent' }],
          },
        })
      } else if (msg.method === 'sessions.search') {
        remoteEnd.postMessage({
          type: 'response',
          id: msg.id,
          result: {
            hits: [{ sessionId: 'arch-3', entryId: 'e1', pos: 0, snippet: 'hello' }],
          },
        })
      }
    })

    windowEnd.postMessage({
      hostId: HOST_A,
      message: { type: 'request', id: 31, method: 'sessions.listArchived', params: {} },
    })
    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 32,
        method: 'sessions.summary',
        params: { sessionId: 'arch-2', includeFamily: true },
      },
    })
    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 33,
        method: 'sessions.search',
        params: { query: 'hello', includeArchived: true },
      },
    })

    expect(relay.hostOfSession('arch-1')).toBe(HOST_A)
    expect(relay.hostOfSession('arch-2')).toBe(HOST_A)
    expect(relay.hostOfSession('arch-2-parent')).toBe(HOST_A)
    expect(relay.hostOfSession('arch-3')).toBe(HOST_A)
    relay.close()
  })

  it('learns remote session ownership from direct-session-learned notices without spoofing another host', () => {
    const relay = new HostSessions({ directWindowEvents: true })
    const [remoteEnd, relayRemoteEnd] = portPair()
    relay.opened(HOST_A, relayRemoteEnd)

    remoteEnd.postMessage({
      type: 'direct-session-learned',
      hostId: HOST_A,
      sessionId: 'direct-s1',
    })
    expect(relay.hostOfSession('direct-s1')).toBe(HOST_A)

    // Mismatched hostId or empty sessionId must be ignored.
    remoteEnd.postMessage({
      type: 'direct-session-learned',
      hostId: HOST_OFFLINE,
      sessionId: 'spoofed-s2',
    })
    remoteEnd.postMessage({
      type: 'direct-session-learned',
      hostId: HOST_A,
      sessionId: '',
    })
    expect(relay.hostOfSession('spoofed-s2')).toBeNull()
    expect(relay.hostOfSession('')).toBeNull()

    relay.close()
  })

  it('queues concurrent remote media.read requests per host, prioritizes length=0 probes, and cleans up on detach/disconnect (#7913)', async () => {
    const relay = new HostSessions({
      media: {
        grant: (_file, media) => ({
          url: `kettu-media://tok/${media.name}?v=1`,
          kind: media.kind,
          mimeType: media.mimeType,
          size: media.size,
        }),
      },
    })
    const [windowEnd, relayWindowEnd] = portPair()
    const [remoteEnd, relayRemoteEnd] = portPair()
    const windowReplies: unknown[] = []
    windowEnd.on('message', ({ data }) => windowReplies.push(data))
    windowEnd.start()

    relay.attach(relayWindowEnd)
    relay.opened(HOST_A, relayRemoteEnd)

    const inFlightOnHost: Array<{ id: number; params: { path: string; length?: number } }> = []
    const dispatchedPaths: string[] = []
    let maxInFlight = 0
    remoteEnd.on('message', ({ data }) => {
      const msg = data as {
        type: string
        id: number
        method: string
        params: { path: string; length?: number }
      }
      if (msg.type !== 'request' || msg.method !== 'media.read') return
      inFlightOnHost.push({ id: msg.id, params: msg.params })
      dispatchedPaths.push(msg.params.path)
      maxInFlight = Math.max(maxInFlight, inFlightOnHost.length)
    })

    const replyNext = (): void => {
      const next = inFlightOnHost.shift()
      if (!next) throw new Error('expected an in-flight media.read on host')
      remoteEnd.postMessage({
        type: 'response',
        id: next.id,
        result: {
          kind: 'granted',
          media: {
            name: next.params.path,
            kind: 'image',
            mimeType: 'image/png',
            size: 64,
          },
          offset: 0,
          length: next.params.length ?? 64,
          bytes: new ArrayBuffer(0),
        },
      })
    }

    // Fill all slots with byte reads, then queue 2 more byte reads and 1 metadata probe (length: 0).
    const readPromises = Array.from({ length: MAX_CONCURRENT_MEDIA_READS + 2 }, (_, i) =>
      relay.call(HOST_A, 'media.read', {
        projectPath: '/proj',
        path: `chunk-${i}.png`,
        offset: 0,
        length: 1024,
      }),
    )
    windowEnd.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 500,
        method: 'media.open',
        params: { projectPath: '/proj', path: 'probe-clicked.png', sessionId: 's1' },
      },
    })

    expect(inFlightOnHost).toHaveLength(MAX_CONCURRENT_MEDIA_READS)
    expect(maxInFlight).toBe(MAX_CONCURRENT_MEDIA_READS)

    // Releasing one slot must dispatch the queued length=0 probe ahead of queued byte chunks.
    replyNext()
    expect(dispatchedPaths.at(-1)).toBe('probe-clicked.png')
    expect(inFlightOnHost).toHaveLength(MAX_CONCURRENT_MEDIA_READS)

    // Drain everything and verify all promises and window reply resolve cleanly.
    while (inFlightOnHost.length > 0) replyNext()
    await Promise.all(readPromises)
    expect(maxInFlight).toBe(MAX_CONCURRENT_MEDIA_READS)
    expect(windowReplies).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: {
        type: 'response',
        id: 500,
        result: {
          kind: 'granted',
          grant: expect.objectContaining({ url: 'kettu-media://tok/probe-clicked.png?v=1' }),
        },
      },
    })

    // Queue beyond capacity and drop the host: queued reads must fail with host_restarted.
    const disconnectReads = Array.from({ length: MAX_CONCURRENT_MEDIA_READS + 2 }, (_, i) =>
      relay.call(HOST_A, 'media.read', {
        projectPath: '/proj',
        path: `drop-${i}.png`,
        offset: 0,
        length: 1024,
      }),
    )
    relay.closed(HOST_A, relayRemoteEnd)
    const settled = await Promise.allSettled(disconnectReads)
    expect(settled.every((item) => item.status === 'rejected')).toBe(true)
    for (const item of settled) {
      if (item.status === 'rejected') {
        expect(item.reason).toMatchObject({ code: 'host_restarted' })
      }
    }

    relay.close()
  })

  it('stops waiting at the main timeout without withdrawing a file', () => {
    vi.useFakeTimers()
    const relay = new HostSessions({ callTimeoutMs: 5000 })
    const [owner, port] = portPair()
    const [, remote] = portPair()
    relay.attach(port)
    relay.opened(HOST_A, remote)
    owner.postMessage({
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 1,
        method: 'attachments.add',
        params: { bytes: new Uint8Array(1) },
      },
    })
    vi.advanceTimersByTime(5000)
    expect(port.sent.at(-1)).toMatchObject({
      message: { type: 'error', error: { code: 'timeout' } },
    })
    expect(remote.sent).toHaveLength(1)
    relay.close()
  })

  it('withdraws an upload only on explicit cancellation, never on window close', () => {
    const relay = new HostSessions()
    const [owner, port] = portPair()
    const [other, second] = portPair()
    const [, remote] = portPair()
    relay.attach(port)
    relay.attach(second)
    relay.opened(HOST_A, remote)
    const request = {
      hostId: HOST_A,
      message: {
        type: 'request',
        id: 7,
        method: 'attachments.add',
        params: { bytes: new Uint8Array(2) },
      },
    }
    owner.postMessage(request)
    other.postMessage(request)
    const ids = remote.sent.map((m) => (m as { id: number }).id)
    owner.postMessage({ hostId: HOST_A, message: { type: 'cancel', id: 7 } })
    expect(remote.sent.slice(2)).toEqual([{ type: 'cancel', id: ids[0] }])
    second.close()
    expect(remote.sent.slice(3)).toEqual([])
    relay.close()
  })

  it.each(['sessions.snapshot', 'files.read', 'bots.workspaceRead'])(
    'tells the asking window alone that the answer to %s is on its way (#1104)',
    (method) => {
      const relay = new HostSessions({ media: { grant: vi.fn() } })
      const [asking, askingPort] = portPair()
      const [, otherPort] = portPair()
      const [host, hostPort] = portPair()
      relay.attach(askingPort)
      relay.attach(otherPort)
      relay.opened(HOST_A, hostPort)
      asking.postMessage({ hostId: HOST_A, message: { type: 'request', id: 7, method } })
      const { id } = hostPort.sent[0] as { id: number }
      askingPort.sent = []
      otherPort.sent = []

      host.postMessage({ type: 'progress', id })
      host.postMessage({ type: 'progress', id: id + 1 })
      host.postMessage({ type: 'error', id, error: { code: 'gone', message: 'Gone' } })
      expect(askingPort.sent).toEqual([
        { kind: 'message', hostId: HOST_A, message: { type: 'progress', id: 7 } },
        {
          kind: 'message',
          hostId: HOST_A,
          message: { type: 'error', id: 7, error: { code: 'gone', message: 'Gone' } },
        },
      ])
      expect(otherPort.sent).toEqual([])
      relay.close()
    },
  )
})

describe('HostSessions windows', () => {
  it('keeps one listener on a page that reloads many times', () => {
    const page = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      postMessage: vi.fn(),
    })
    const ports: FakePort[] = []
    const relay = new HostSessions({
      channel: () => {
        const [port1, port2] = portPair()
        ports.push(port1)
        return { port1, port2 }
      },
    })
    for (let i = 0; i < 20; i++) {
      relay.connect(page as unknown as WebContents)
      expect(page.listenerCount('destroyed')).toBe(1)
      // The old document's port closes as the page loads again.
      ports[i]!.close()
    }
    expect(page.listenerCount('destroyed')).toBe(0)
  })
})

function standbyHost(route: 'ssh' | 'wsl'): HostStatus {
  return {
    id: HOST_A,
    publicKey: 'k1',
    name: 'Sandbox',
    platform: 'linux',
    version: '0.2.17',
    addresses: [],
    deviceName: 'Mac',
    addedAt: 1,
    lastOnlineAt: null,
    removed: false,
    ...(route === 'ssh'
      ? {
          ssh: { target: 'dev@sandbox', port: 47821, startup: 'on_demand' },
          connection: { state: 'offline', sshPaused: 'idle' },
        }
      : {
          wsl: { distro: 'Sandbox', port: 47821, startup: 'on_demand' },
          connection: { state: 'offline', wslPaused: 'idle' },
        }),
  }
}

describe.each(['ssh', 'wsl'] as const)('on-demand %s file writes', (route) => {
  function setup() {
    const idle = standbyHost(route)
    let host = idle
    const wake = vi.fn(async () => ({ ok: true }))
    const relay = new HostSessions({
      holdMs: 60,
      wakeOnDemand: (id, method): boolean => waker.trigger(id, method),
    })
    const waker = createOnDemandHostWaker({
      hosts: () => [host],
      sessions: relay,
      wakeSsh: wake,
      wakeWsl: wake,
    })
    const update = (connection: HostStatus['connection']) => {
      host = { ...idle, connection }
      relay.connections([host])
    }
    update(idle.connection)
    const [page, port] = portPair()
    relay.attach(port)
    let attach!: (port: ClientPort) => void
    const client = new HostsClient({
      onPort: (listener) => {
        attach = listener
      },
      requestPort: () => attach(page),
    })
    const write = (text: string) =>
      client.request(HOST_A, 'files.write', { projectPath: '/p', path: 'a', text, version: '1' })
    return { relay, wake, write, update, idle: idle.connection }
  }

  it.each(['online', 'opened'])('delivers a write once when %s arrives first', async (first) => {
    const { relay, wake, write, update, idle } = setup()
    const [remote, port] = portPair()
    const saved = { version: '2', size: 4 }
    remote.on('message', ({ data }) => {
      remote.postMessage({ type: 'response', id: data.id, result: saved })
    })
    const answer = write('edit')
    update(idle)
    update({ state: 'connecting' })
    if (first === 'online') update({ state: 'online', peer: true })
    relay.opened(HOST_A, port)
    if (first === 'opened') update({ state: 'online', peer: true })
    await expect(answer).resolves.toEqual(saved)
    expect(wake).toHaveBeenCalledTimes(1)
    expect(port.sent).toMatchObject([{ method: 'files.write', params: { text: 'edit' } }])
    relay.close()
  })

  it.each(['standby', 'timeout'])('allows a fresh wake after %s', async (reason) => {
    vi.useFakeTimers()
    const { relay, wake, write, update, idle } = setup()
    const failed = vi.fn()
    void write('first').catch(failed)
    if (reason === 'standby') {
      update({ state: 'connecting' })
      update(idle)
    }
    await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 60 : 0)
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'host_offline' }))

    const retry = write('second')
    expect(wake).toHaveBeenCalledTimes(2)
    const [, port] = portPair()
    relay.opened(HOST_A, port)
    expect(port.sent).toMatchObject([{ method: 'files.write', params: { text: 'second' } }])
    relay.closed(HOST_A, port)
    const [, replacement] = portPair()
    relay.opened(HOST_A, replacement)
    await expect(retry).rejects.toMatchObject({ code: 'host_restarted' })
    expect(replacement.sent).toEqual([])
    relay.close()
  })
})

describe('HostSessions on-demand wake', () => {
  it('allows a named SSH retry without waking on discovery or background inspection', async () => {
    const { handleBotRemoteCall } = await import('./bot-remote-dispatch')
    const { handleHostBridgeCall } = await import('./host-bridge')
    const host = standbyHost('ssh')
    host.connection = { state: 'offline', sshFailure: { problem: 'unreachable' } }
    const ensureHostOnline = vi.fn(async () => true)
    const bridge = {
      hosts: [host],
      openHostIds: new Set<string>(),
      ensureHostOnline,
      callHost: vi.fn(async () => []),
    }
    const bot = { ...bridge, getAccountContext: vi.fn() }
    const named = await handleHostBridgeCall({ ...bridge, call: { kind: 'list_targets' } })
    expect(named).toMatchObject({ ok: true, data: [{ online: false, onDemand: true }] })
    const bots = await handleBotRemoteCall({ ...bot, call: { kind: 'list_targets' } })
    expect(bots).toMatchObject({
      ok: true,
      data: [expect.not.objectContaining({ onDemand: true })],
    })
    await handleBotRemoteCall({ ...bot, call: { kind: 'list_remote_bots' } })
    await handleBotRemoteCall({
      ...bot,
      call: { kind: 'session_state', hostId: HOST_A, sessionId: 'work' },
    })
    await handleHostBridgeCall({
      ...bridge,
      call: { kind: 'inspect_session', hostId: HOST_A, sessionId: 'work' },
    })
    await handleHostBridgeCall({ ...bridge, call: { kind: 'list_sessions', hostId: HOST_A } })
    expect(ensureHostOnline).not.toHaveBeenCalled()
    expect(bridge.callHost).not.toHaveBeenCalled()
    const woken = await handleHostBridgeCall({
      ...bridge,
      call: { kind: 'wake_host', hostId: HOST_A },
    })
    expect(woken).toMatchObject({ ok: true, data: { hostId: HOST_A, online: true } })
    await handleBotRemoteCall({ ...bot, call: { kind: 'list_remote_bots', hostId: HOST_A } })
    const send = { kind: 'send_session', hostId: HOST_A, sessionId: 'work', text: 'hi' } as const
    await handleHostBridgeCall({ ...bridge, call: send })
    await handleBotRemoteCall({ ...bot, call: send })
    expect(ensureHostOnline.mock.calls).toEqual([[HOST_A], [HOST_A], [HOST_A], [HOST_A]])
  })

  it('retries a failed SSH wake for a save or named dispatch without waking on reads', async () => {
    const host = standbyHost('ssh')
    const wake = vi.fn(async () => ({ ok: true }))
    const relay = new HostSessions({
      wakeOnDemand: (id, method): boolean => waker.trigger(id, method),
    })
    const waker = createOnDemandHostWaker({
      hosts: () => [host],
      sessions: relay,
      wakeSsh: wake,
      wakeWsl: wake,
    })
    const update = (connection: HostStatus['connection']) => {
      host.connection = connection
      relay.connections([host])
    }
    const failure = { state: 'offline', sshFailure: { problem: 'unreachable' } } as const
    const write = (text: string) => relay.call(HOST_A, 'files.write', { text })
    try {
      const first = write('first')
      update({ state: 'connecting' })
      update(failure)
      await expect(first).rejects.toMatchObject({ code: 'host_offline' })
      await expect(relay.call(HOST_A, 'files.read', {})).rejects.toMatchObject({
        code: 'host_offline',
      })
      expect(wake).toHaveBeenCalledTimes(1)
      const retry = write('second')
      update(failure)
      update({ state: 'connecting' })
      const [remote, port] = portPair()
      relay.opened(HOST_A, port)
      const request = port.sent[0] as { id: number } | undefined
      if (request) remote.postMessage({ type: 'response', id: request.id, result: 'saved' })
      await expect(retry).resolves.toBe('saved')
      expect(port.sent).toMatchObject([{ method: 'files.write', params: { text: 'second' } }])
      relay.closed(HOST_A, port)
      update(failure)
      const named = waker.ensureOnline(HOST_A)
      const next = new FakePort()
      relay.opened(HOST_A, next)
      await expect(named).resolves.toBe(true)
      expect(wake).toHaveBeenCalledTimes(3)
      relay.closed(HOST_A, next)
      update({ ...failure, disconnected: true })
      await expect(waker.ensureOnline(HOST_A)).resolves.toBe(false)
      await expect(write('third')).rejects.toMatchObject({ code: 'host_offline' })
      expect(wake).toHaveBeenCalledTimes(3)
    } finally {
      relay.close()
    }
  })

  it('wakes standby on_demand hosts for explicit interactive RPCs but not passive reads', async () => {
    const woke: string[] = []
    const relay = new HostSessions({
      holdMs: 2_000,
      wakeOnDemand: (hostId) => {
        woke.push(hostId)
        return true
      },
    })
    const [windowEnd, relayWindowEnd] = portPair()
    const [remoteEnd, relayRemoteEnd] = portPair()
    const receivedOnWindow: unknown[] = []
    windowEnd.on('message', ({ data }) => receivedOnWindow.push(data))
    windowEnd.start()
    relay.attach(relayWindowEnd)

    // Passive methods must never wake a standby host.
    expect(shouldWakeOnDemandMethod('sessions.list')).toBe(false)
    expect(shouldWakeOnDemandMethod('sessions.open')).toBe(false)
    expect(shouldWakeOnDemandMethod('host.load.watch')).toBe(false)
    expect(shouldWakeOnDemandMethod('sessions.create')).toBe(true)
    expect(shouldWakeOnDemandMethod('terminals.create')).toBe(true)

    windowEnd.postMessage({
      hostId: HOST_A,
      message: { type: 'request', id: 1, method: 'sessions.list', params: {} },
    })
    expect(woke).toEqual([])
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: { type: 'error', id: 1, error: expect.objectContaining({ code: 'host_offline' }) },
    })

    // Interactive RPC wakes the standby host, holds the request, and delivers it once opened.
    const forwarded: unknown[] = []
    remoteEnd.on('message', ({ data }) => {
      forwarded.push(data)
      const req = data as { id: number }
      remoteEnd.postMessage({ type: 'response', id: req.id, result: { id: 'sess-new' } })
    })
    windowEnd.postMessage({
      hostId: HOST_A,
      message: { type: 'request', id: 2, method: 'sessions.create', params: { agentId: 'codex' } },
    })
    expect(woke).toEqual([HOST_A])
    expect(forwarded).toHaveLength(0)

    relay.opened(HOST_A, relayRemoteEnd)
    expect(forwarded).toHaveLength(1)
    expect(receivedOnWindow).toContainEqual({
      kind: 'message',
      hostId: HOST_A,
      message: { type: 'response', id: 2, result: { id: 'sess-new' } },
    })

    relay.close()
  })

  it('createOnDemandHostWaker wakes on_demand standby hosts and refuses manual/disconnected hosts', async () => {
    const relay = new HostSessions({ holdMs: 2_000 })
    const [, relayRemoteEnd] = portPair()
    const wakeSsh = vi.fn(async () => {
      queueMicrotask(() => relay.opened(HOST_A, relayRemoteEnd))
      return { ok: true }
    })
    const wakeWsl = vi.fn(async () => ({ ok: true }))
    const hosts = [
      {
        id: HOST_A,
        publicKey: 'k1',
        name: 'Sandbox',
        platform: 'linux' as const,
        version: '0.1.90',
        addresses: [],
        deviceName: 'Mac',
        addedAt: 1,
        lastOnlineAt: null,
        removed: false,
        ssh: { target: 'dev@sandbox', port: 47821, startup: 'on_demand' as const },
        connection: { state: 'offline' as const, sshPaused: 'idle' as const },
      },
      {
        id: HOST_OFFLINE,
        publicKey: 'k2',
        name: 'ManualBox',
        platform: 'linux' as const,
        version: '0.1.90',
        addresses: [],
        deviceName: 'Mac',
        addedAt: 1,
        lastOnlineAt: null,
        removed: false,
        ssh: { target: 'dev@manual', port: 47821, startup: 'manual' as const },
        connection: { state: 'offline' as const, sshPaused: 'idle' as const },
      },
    ]

    const waker = createOnDemandHostWaker({
      hosts: () => hosts,
      sessions: relay,
      wakeSsh,
      wakeWsl,
      timeoutMs: 1_000,
    })

    expect(await waker.ensureOnline(HOST_OFFLINE)).toBe(false)
    expect(wakeSsh).not.toHaveBeenCalled()

    expect(await waker.ensureOnline(HOST_A)).toBe(true)
    expect(wakeSsh).toHaveBeenCalledWith(HOST_A)
    relay.close()
  })
})

describe('HostSessions in-flight RPC timeout (#11836)', () => {
  it('shares the 15-minute fallback timeout constant with the daemon host pool', () => {
    expect(CALL_TIMEOUT_MS).toBe(REMOTE_HOST_CALL_TIMEOUT_MS)
    expect(CALL_TIMEOUT_MS).toBe(15 * 60_000)
  })

  it('rejects unanswered RPCs after callTimeoutMs, ignores late replies, and releases media.read slots', async () => {
    vi.useFakeTimers()
    const relay = new HostSessions({ callTimeoutMs: 5_000 })
    const [remoteEnd, relayRemoteEnd] = portPair()
    const receivedIds: number[] = []
    remoteEnd.on('message', ({ data }) => {
      receivedIds.push((data as { id: number }).id)
    })
    relay.opened(HOST_A, relayRemoteEnd)

    const call = relay.call(HOST_A, 'sessions.list', {})
    const settled = call.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(1)
    const outcome = await settled
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error).toMatchObject({ code: 'timeout' })
    expect(vi.getTimerCount()).toBe(0)

    // Late reply for timed-out id is ignored safely.
    remoteEnd.postMessage({ type: 'response', id: receivedIds[0], result: ['late'] })

    // Fill media.read concurrency cap + 1 queued; timing out releases slots and drains the queue.
    const mediaPromises: Array<Promise<{ ok: boolean; error?: unknown }>> = []
    for (let i = 0; i < MAX_CONCURRENT_MEDIA_READS + 1; i++) {
      mediaPromises.push(
        relay
          .call(HOST_A, 'media.read', {
            projectPath: '/p',
            path: `f${i}.png`,
            offset: 0,
            length: 4,
          })
          .then(
            () => ({ ok: true }),
            (error: unknown) => ({ ok: false, error }),
          ),
      )
    }
    const beforeTimeoutSent = receivedIds.length
    expect(beforeTimeoutSent).toBe(1 + MAX_CONCURRENT_MEDIA_READS)

    await vi.advanceTimersByTimeAsync(5_000)
    // Queued media.read should now have been sent onto the freed slot.
    expect(receivedIds.length).toBe(beforeTimeoutSent + 1)
    remoteEnd.postMessage({ type: 'response', id: receivedIds.at(-1), result: { kind: 'ok' } })
    const results = await Promise.all(mediaPromises)
    expect(results.slice(0, MAX_CONCURRENT_MEDIA_READS).every((r) => !r.ok)).toBe(true)
    expect(results.at(-1)).toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)

    relay.close()
  })

  it('clears in-flight timers on response, idle disconnect, window detach, and close without waking standby hosts', async () => {
    vi.useFakeTimers()
    const woke: string[] = []
    const relay = new HostSessions({
      callTimeoutMs: 5_000,
      wakeOnDemand: (hostId) => {
        woke.push(hostId)
        return true
      },
    })
    const [remoteEnd, relayRemoteEnd] = portPair()
    const [windowEnd, relayWindowEnd] = portPair()
    const sentToRemote: Array<{ id: number; method: string }> = []
    remoteEnd.on('message', ({ data }) => {
      sentToRemote.push(data as { id: number; method: string })
    })
    relay.attach(relayWindowEnd)
    relay.opened(HOST_A, relayRemoteEnd)

    // 1. Normal response clears timer immediately.
    const okCall = relay.call(HOST_A, 'agents.list', {})
    expect(vi.getTimerCount()).toBe(1)
    remoteEnd.postMessage({ type: 'response', id: sentToRemote[0]!.id, result: [] })
    await expect(okCall).resolves.toEqual([])
    expect(vi.getTimerCount()).toBe(0)

    // 2. Window detach clears timers for that window's in-flight requests.
    windowEnd.postMessage({
      hostId: HOST_A,
      message: { type: 'request', id: 99, method: 'projects.list', params: undefined },
    })
    expect(vi.getTimerCount()).toBe(1)
    relayWindowEnd.close()
    expect(vi.getTimerCount()).toBe(0)

    // 3. Idle disconnect (closed) clears timers and fails pending RPCs without waking the host.
    const dropped = relay.call(HOST_A, 'sessions.list', {})
    expect(vi.getTimerCount()).toBe(1)
    relay.closed(HOST_A, relayRemoteEnd)
    await expect(dropped).rejects.toMatchObject({ code: 'host_restarted' })
    expect(vi.getTimerCount()).toBe(0)
    expect(woke).toEqual([])

    // 4. relay.close() clears any remaining in-flight timers.
    const [, relayRemoteEnd2] = portPair()
    relay.opened(HOST_A, relayRemoteEnd2)
    const closing = relay.call(HOST_A, 'sessions.list', {})
    expect(vi.getTimerCount()).toBe(1)
    relay.close()
    await expect(closing).rejects.toMatchObject({ code: 'host_restarted' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe.each(['ssh', 'wsl'] as const)('on-demand %s dispatch', (route) => {
  function setup(wake: () => Promise<{ ok: boolean }>) {
    const host = standbyHost(route)
    const relay = new HostSessions({
      wakeOnDemand: (id, method): boolean => waker.trigger(id, method),
    })
    const waker = createOnDemandHostWaker({
      hosts: () => [host],
      sessions: relay,
      wakeSsh: wake,
      wakeWsl: wake,
      timeoutMs: 60,
    })
    relay.connections([host])
    return { relay, host, ensure: () => waker.ensureOnline(HOST_A) }
  }

  it('shares one wake across dispatches and a pending write until the port opens', async () => {
    const wake = vi.fn(async () => ({ ok: false })).mockResolvedValueOnce({ ok: true })
    const { relay, host, ensure } = setup(wake)
    const first = ensure()
    const second = ensure()
    const write = relay.call(HOST_A, 'files.write', {}).catch((error) => error)
    await Promise.resolve()
    host.connection = { state: 'online', peer: true }
    relay.connections([host])
    const third = ensure()
    const [remote, port] = portPair()
    relay.opened(HOST_A, port)
    expect(wake).toHaveBeenCalledTimes(1)
    expect(await Promise.all([first, second, third])).toEqual([true, true, true])
    expect(port.sent).toMatchObject([{ method: 'files.write' }])
    remote.postMessage({ type: 'response', id: (port.sent[0] as { id: number }).id, result: 'ok' })
    await expect(write).resolves.toBe('ok')
    relay.close()
  })

  it('ignores a late wake failure after the last waiter timed out', async () => {
    vi.useFakeTimers()
    const old = Promise.withResolvers<{ ok: boolean }>()
    const wake = vi.fn(async () => ({ ok: true })).mockReturnValueOnce(old.promise)
    const { relay, ensure } = setup(wake)
    const first = ensure()
    await vi.advanceTimersByTimeAsync(60)
    await expect(first).resolves.toBe(false)
    const retry = ensure()
    old.resolve({ ok: false })
    await Promise.resolve()
    relay.opened(HOST_A, new FakePort())
    await expect(retry).resolves.toBe(true)
    expect(wake).toHaveBeenCalledTimes(2)
    relay.close()
  })

  it('keeps a wake shared with a dispatch when its window cancels', async () => {
    const wake = vi.fn(async () => ({ ok: true }))
    const { relay, ensure } = setup(wake)
    const [page, port] = portPair()
    relay.attach(port)
    const request = { hostId: HOST_A, message: { type: 'request', id: 1, method: 'files.write' } }
    const cancel = { hostId: HOST_A, message: { type: 'cancel', id: 1 } }
    page.postMessage(request)
    page.postMessage(cancel)
    page.postMessage(request)
    const first = ensure()
    page.postMessage(cancel)
    const second = ensure()
    const remote = new FakePort()
    relay.opened(HOST_A, remote)
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(wake).toHaveBeenCalledTimes(2)
    expect(remote.sent).toEqual([])
    relay.close()
  })

  it('waits for an online host in both bridges without dialing again', async () => {
    const { handleBotRemoteCall } = await import('./bot-remote-dispatch')
    const { handleHostBridgeCall } = await import('./host-bridge')
    const wake = vi.fn(async () => ({ ok: false }))
    const { relay, host, ensure } = setup(wake)
    host.connection = { state: 'online', peer: true }
    relay.connections([host])
    const bridge = {
      hosts: [host],
      openHostIds: new Set<string>(),
      ensureHostOnline: ensure,
      callHost: vi.fn(async () => []),
    }
    const targeted = handleHostBridgeCall({
      ...bridge,
      call: { kind: 'list_sessions', hostId: HOST_A },
    })
    const bot = handleBotRemoteCall({
      ...bridge,
      getAccountContext: vi.fn(),
      call: { kind: 'send_session', hostId: HOST_A, sessionId: 'work', text: 'hello' },
      callHost: async () => ({ delivered: 'sent' }),
    })
    expect(bridge.callHost).not.toHaveBeenCalled()
    relay.opened(HOST_A, new FakePort())
    expect(await Promise.all([targeted, bot])).toMatchObject([{ ok: true }, { ok: true }])
    expect(wake).not.toHaveBeenCalled()
    relay.close()
  })
})

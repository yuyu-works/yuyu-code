// Real-dispatch integration contract for the unified personal-agent-v1 local-host gate (Refs #408).

import { afterEach, describe, expect, it } from 'vitest'
import { PERSONAL_AGENT_V1_DISABLED_MESSAGE } from '@shared/remote/protocol'
import { PERSONAL_AGENT_V1 } from '@shared/yuyu/features'
import { startTestHost, type TestHost } from '../testing/harness'

describe('Personal Agent v1 unified local-host gate and real-dispatch reassign contract', () => {
  const hosts: TestHost[] = []

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop()
  })

  async function expectMinimalDisabledError(call: Promise<unknown>): Promise<void> {
    let caught: unknown
    try {
      await call
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      code: 'unsupported',
      message: PERSONAL_AGENT_V1_DISABLED_MESSAGE,
    })
    expect((caught as { data?: unknown }).data).toBeUndefined()
  }

  it('defaults local AgentHost to personal-agent-v1 disabled, preserves legacy Bots, and enforces identical minimal refusal on real-dispatch bots.reassign without touching active work', async () => {
    expect(PERSONAL_AGENT_V1).toBe(false)
    const host = await startTestHost()
    hosts.push(host)
    const window = host.connect()
    await window.request('projects.add', { path: host.project })

    const initialList = await window.request('bots.list', undefined)
    expect('personalBotId' in initialList).toBe(false)
    expect('routingMode' in initialList).toBe(false)

    // Legacy Bot create/update/dispatch continue working with no personal-agent-v1 fields.
    const worker = await window.request('bots.create', {
      name: 'Worker Bot',
      handle: 'worker',
      agentId: 'fake-agent',
      grants: [{ kind: 'project', hostId: null, path: host.project, level: 'commands' }],
    })
    const target = await window.request('bots.create', {
      name: 'Target Bot',
      handle: 'target',
      agentId: 'fake-agent',
    })
    const secret = await window.request('bots.create', {
      name: 'Secret Bot',
      handle: 'secret',
      agentId: 'fake-agent',
    })
    await window.request('bots.update', {
      botId: secret.id,
      changes: { collab: { private: true, exceptions: [] } },
    })

    const running = await window.request('bots.dispatch', {
      botId: worker.id,
      targetHostId: null,
      projectPath: host.project,
      title: 'Hold Running Job',
      prompt: '/cancel',
    })
    expect(running.status).toBe('running')

    // All new v1 methods and new v1 parameters reject identically with minimal error.
    await expectMinimalDisabledError(
      window.request('bots.setPersonal', { botId: worker.id, routingMode: 'auto' }),
    )
    await expectMinimalDisabledError(
      window.request('bots.create', {
        name: 'Routed',
        handle: 'routed',
        agentId: 'fake-agent',
        routing: { specialties: ['ops'] },
      }),
    )
    await expectMinimalDisabledError(
      window.request('bots.update', {
        botId: worker.id,
        changes: { routing: { acceptAutoRoute: false } },
      }),
    )
    const artId = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
    await expectMinimalDisabledError(
      window.request('artifacts.read', { id: artId, hostId: 'host-mac' }),
    )
    await expectMinimalDisabledError(
      window.request('artifacts.read', { id: artId, sessionId: 'sess-1' }),
    )
    await expectMinimalDisabledError(
      window.request('artifacts.file', {
        id: artId,
        version: 1,
        path: 'index.html',
        hostId: null,
      }),
    )
    await expectMinimalDisabledError(
      window.request('artifacts.versions', { id: artId, hostId: 'host-mac' }),
    )
    await expectMinimalDisabledError(
      window.request('artifacts.export', {
        id: artId,
        version: 1,
        format: 'md',
        sessionId: 'sess-1',
      }),
    )

    // Real-dispatch bots.reassign contract: valid target, private target, nonexistent request,
    // and malformed payload all receive the exact same minimal refusal and never alter active work.
    const rawRequest = window.request.bind(window) as (
      method: string,
      params: unknown,
    ) => Promise<unknown>
    await expectMinimalDisabledError(
      window.request('bots.reassign', {
        requestId: running.id,
        target: { kind: 'bot', botId: target.id },
      }),
    )
    await expectMinimalDisabledError(
      window.request('bots.reassign', {
        requestId: running.id,
        target: { kind: 'bot', botId: secret.id },
      }),
    )
    await expectMinimalDisabledError(
      window.request('bots.reassign', {
        requestId: 'req-does-not-exist',
        target: { kind: 'bot', botId: 'bot-aabbcc112233' },
      }),
    )
    await expectMinimalDisabledError(rawRequest('bots.reassign', { invalid: true }))

    const after = await window.request('bots.list', undefined)
    expect('personalBotId' in after).toBe(false)
    expect('routingMode' in after).toBe(false)
    const stillRunning = after.requests.find((item) => item.id === running.id)
    expect(stillRunning?.status).toBe('running')
    expect(stillRunning?.reassignedTo).toBeUndefined()
    expect(after.requests).toHaveLength(1)
  })

  it('enforces real-dispatch bots.reassign privacy and handoff gates when enabled without cancelling active work', async () => {
    const host = await startTestHost({ personalAgentV1: true })
    hosts.push(host)
    const window = host.connect()
    await window.request('projects.add', { path: host.project })

    const personal = await window.request('bots.create', {
      name: 'Personal',
      handle: 'personal',
      agentId: 'fake-agent',
      grants: [{ kind: 'project', hostId: null, path: host.project, level: 'commands' }],
    })
    const secret = await window.request('bots.create', {
      name: 'Secret',
      handle: 'secret',
      agentId: 'fake-agent',
    })
    await window.request('bots.update', {
      botId: secret.id,
      changes: { collab: { private: true, exceptions: [] } },
    })
    const solo = await window.request('bots.create', {
      name: 'Solo',
      handle: 'solo',
      agentId: 'fake-agent',
    })
    await window.request('bots.update', {
      botId: solo.id,
      changes: { collab: { acceptHandoffs: false } },
    })
    const helper = await window.request('bots.create', {
      name: 'Helper',
      handle: 'helper',
      agentId: 'fake-agent',
    })
    const setRes = await window.request('bots.setPersonal', {
      botId: personal.id,
      routingMode: 'auto',
    })
    expect(setRes).toEqual({ personalBotId: personal.id, routingMode: 'auto' })

    const running = await window.request('bots.dispatch', {
      botId: personal.id,
      targetHostId: null,
      projectPath: host.project,
      title: 'Protected Active Work',
      prompt: '/cancel',
    })
    expect(running.status).toBe('running')

    await expect(
      window.request('bots.reassign', {
        requestId: running.id,
        target: { kind: 'bot', botId: secret.id },
      }),
    ).rejects.toMatchObject({ code: 'forbidden', data: { reason: 'bot_private' } })

    await expect(
      window.request('bots.reassign', {
        requestId: running.id,
        target: { kind: 'bot', botId: solo.id },
      }),
    ).rejects.toMatchObject({ code: 'forbidden', data: { reason: 'handoffs_disabled' } })

    const mid = await window.request('bots.list', undefined)
    const untouched = mid.requests.find((item) => item.id === running.id)
    expect(untouched?.status).toBe('running')
    expect(untouched?.reassignedTo).toBeUndefined()
    expect(mid.requests).toHaveLength(1)

    const reassigned = await window.request('bots.reassign', {
      requestId: running.id,
      target: { kind: 'bot', botId: helper.id },
    })
    expect(reassigned.handoff?.toBotId).toBe(helper.id)
    const after = await window.request('bots.list', undefined)
    expect(after.requests.find((item) => item.id === running.id)?.status).toBe('cancelled')
    expect(after.requests.find((item) => item.id === running.id)?.reassignedTo).toMatchObject({
      kind: 'bot',
      botId: helper.id,
    })
  })
})

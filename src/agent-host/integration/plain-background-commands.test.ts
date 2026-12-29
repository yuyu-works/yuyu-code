// End-to-end verification that plain ACP v1 background commands clear once their process exits,
// freeing the session for archive and idle release while still holding the process while alive.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { DualAcpConnection } from '../acp/negotiate'
import type { ProcessDriver } from '../driver'
import type { ProcessControl, ProcessRow } from '../process-tree'
import { startTestHost, type TestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

function plainAcpDriver(
  control: ProcessControl,
  plainCommandPollDelaysMs: readonly number[],
  fallbackRoot: { pid: number; startedAt: number },
  onRoot?: (pid: number, startedAt: number) => void,
): ProcessDriver {
  return {
    kind: 'process',
    connect: (transport, context) => {
      const root = context.process ?? fallbackRoot
      onRoot?.(root.pid, root.startedAt)
      return DualAcpConnection.connect(transport, {
        ...context.hooks,
        agentId: context.def.id,
        name: context.def.name,
        ...(context.spec ? { spec: context.spec } : {}),
        ...(context.env ? { env: context.env } : {}),
        ...(context.home ? { home: context.home } : {}),
        ...(context.platform ? { platform: context.platform } : {}),
        process: root,
        processControl: control,
        plainCommandPollDelaysMs,
      })
    },
  }
}

describe('plain ACP v1 background command lifecycle (fake-agent)', () => {
  it('becomes idle, archivable, and releases the agent process when the background command is not running', async () => {
    const fallbackRoot = { pid: 9001, startedAt: Date.now() - 10_000 }
    let listCalls = 0
    const control: ProcessControl = {
      platform: process.platform as ProcessControl['platform'],
      list: async () => [],
      listWithCommand: async () => {
        listCalls++
        return [
          {
            pid: fallbackRoot.pid,
            ppid: process.pid,
            pgid: fallbackRoot.pid,
            startedAt: fallbackRoot.startedAt,
            command: 'fake-agent',
          },
        ]
      },
      kill: () => {},
      taskkill: async () => {},
      delay: async () => {},
    }
    const host = await startTestHost({
      fakeAs: ['qoder'],
      drivers: { acp: plainAcpDriver(control, [30, 30], fallbackRoot) },
      settings: {
        ...DEFAULT_SETTINGS,
        checkAgentUpdates: false,
        agents: { 'fake-agent': { enabled: true }, qoder: { enabled: true } },
        idleSessions: { release: 'custom', outOfView: 0.002, inView: 0.002, limit: null },
      },
      agentTimings: { idleMs: 40 },
      sessionTimings: { checkpointMs: 10 },
    })
    hosts.push(host)
    const window = host.connect()

    const { id } = await window.request('sessions.create', {
      agentId: 'qoder',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')

    const from = window.events.length
    await window.request('sessions.prompt', {
      sessionId: id,
      content: [{ type: 'text', text: '/background' }],
    })
    await window.until(() =>
      window.events
        .slice(from)
        .some(
          (event) =>
            event.type === 'session.summary' &&
            event.summary.id === id &&
            event.summary.status === 'ready',
        ),
    )

    // Once the short poll verifies the command is absent, holdReason and stillRunning clear.
    await vi.waitFor(
      () => {
        expect(listCalls).toBeGreaterThanOrEqual(1)
        expect(host.host.sessions.sessionHoldReason(id)).toBeNull()
        expect(host.host.sessions.summary(id).stillRunning ?? null).toBeNull()
      },
      { timeout: 10_000 },
    )

    // The session is idle so its agent process is released and reaped after idleMs.
    await vi.waitFor(
      () => {
        expect(host.host.agents.runtime('qoder')).toBeNull()
      },
      { timeout: 10_000 },
    )

    // And the session can be archived cleanly (inactive archive no longer blocked as in-use).
    await window.request('sessions.archive', { sessionId: id })
    expect(host.host.sessions.summary(id).archivedAt).toBeTypeOf('number')
  })

  it('keeps holding the process while the command lives, and releases it once the process exits', async () => {
    let commandAlive = true
    let rootPid: number | null = null
    let rootStartedAt = Date.now()
    let commandStartedAt: number | null = null
    let listCalls = 0
    const control: ProcessControl = {
      platform: process.platform as ProcessControl['platform'],
      list: async () => [],
      listWithCommand: async () => {
        listCalls++
        if (rootPid === null) return []
        const rows: ProcessRow[] = [
          {
            pid: rootPid,
            ppid: process.pid,
            pgid: rootPid,
            startedAt: rootStartedAt,
            command: 'fake-agent',
          },
        ]
        if (commandAlive) {
          commandStartedAt ??= Date.now()
          rows.push({
            pid: rootPid + 10_000,
            ppid: rootPid,
            pgid: rootPid + 10_000,
            startedAt: commandStartedAt,
            command: 'npm run dev',
          })
        }
        return rows
      },
      kill: () => {},
      taskkill: async () => {},
      delay: async () => {},
    }

    const host = await startTestHost({
      fakeAs: ['qoder'],
      drivers: {
        acp: plainAcpDriver(
          control,
          [40, 40],
          { pid: 9002, startedAt: Date.now() - 10_000 },
          (pid, startedAt) => {
            rootPid = pid
            rootStartedAt = startedAt
          },
        ),
      },
      settings: {
        ...DEFAULT_SETTINGS,
        checkAgentUpdates: false,
        agents: { 'fake-agent': { enabled: true }, qoder: { enabled: true } },
        idleSessions: { release: 'custom', outOfView: 0.002, inView: 0.002, limit: null },
      },
      agentTimings: { idleMs: 40 },
      sessionTimings: { checkpointMs: 10 },
    })
    hosts.push(host)
    const window = host.connect()

    const { id } = await window.request('sessions.create', {
      agentId: 'qoder',
      projectPath: host.project,
    })
    await window.open(id)
    await window.untilStatus(id, 'ready')

    const from = window.events.length
    await window.request('sessions.prompt', {
      sessionId: id,
      content: [{ type: 'text', text: '/background' }],
    })
    await window.until(() =>
      window.events
        .slice(from)
        .some(
          (event) =>
            event.type === 'session.summary' &&
            event.summary.id === id &&
            event.summary.status === 'ready',
        ),
    )

    // Command is still present in the process table across multiple polls: session stays held.
    await vi.waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(3), { timeout: 10_000 })
    expect(host.host.sessions.sessionHoldReason(id)).toBe('background')
    expect(host.host.agents.runtime('qoder')).not.toBeNull()

    // Once the command leaves the process table, the next poll clears the hold and allows reaping.
    commandAlive = false
    await vi.waitFor(
      () => {
        expect(host.host.sessions.sessionHoldReason(id)).toBeNull()
      },
      { timeout: 10_000 },
    )
    await vi.waitFor(
      () => {
        expect(host.host.agents.runtime('qoder')).toBeNull()
      },
      { timeout: 10_000 },
    )
  })
})

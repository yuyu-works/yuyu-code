import { describe, expect, it, vi } from 'vitest'
import type { HostStatus } from '@shared/remote/hosts'
import { handleBotRemoteCall } from './bot-remote-dispatch'
import { handleHostBridgeCall } from './host-bridge'

describe.each(['Bot', 'Workflow'])('%s stop pairing status', (bridge) => {
  const target = { hostId: 'remote', sessionId: 'old' }
  const host = { id: target.hostId, removed: false } as HostStatus

  async function probe(knownHosts: HostStatus[] | null) {
    const params = { hosts: [], knownHosts, openHostIds: new Set<string>(), callHost: vi.fn() }
    const answer =
      bridge === 'Bot'
        ? await handleBotRemoteCall({
            ...params,
            call: { kind: 'session_state', ...target },
            getAccountContext: async () => ({ hostId: 'local', accessToken: null }),
          })
        : await handleHostBridgeCall({
            ...params,
            call: { kind: 'inspect_session', ...target },
          })
    expect(params.callHost).not.toHaveBeenCalled()
    expect(answer).toMatchObject({ ok: false, code: 'offline' })
    return answer
  }

  it('identifies removed hosts and hosts missing from a complete pairing snapshot', async () => {
    expect(await probe([])).toMatchObject({ unpaired: true })
    expect(await probe([{ ...host, removed: true }])).toMatchObject({ unpaired: true })
  })

  it('keeps pending stops during startup and while a paired host is hidden', async () => {
    expect(await probe(null)).not.toHaveProperty('unpaired')
    expect(await probe([host])).not.toHaveProperty('unpaired')
  })
})

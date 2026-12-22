import { describe, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { PluginPermissionPrompts } from './permission-prompts'

function setup(extra?: { origin?: string | null }) {
  const record = {
    title: 'Example',
    dir: 'v-one',
    source: { kind: 'kettu' as const, id: 'sample' },
    ...(extra?.origin !== undefined ? { origin: extra.origin } : {}),
  }
  const events: HostEvent[] = []
  const prompts = new PluginPermissionPrompts({
    windows: () => ['local'],
    owner: (_, name) => (name === 'usage.read' ? record : null),
    send: (_, event) => events.push(event),
  })
  const ask = () => prompts.ask('example', 'usage.read')
  const id = () => {
    const event = events[0]
    if (event?.type !== 'plugins.permissionAsked') throw new Error('Missing permission prompt')
    return event.ask.requestId
  }
  return { prompts, record, events, ask, id }
}

describe('optional permission prompts', () => {
  it('forwards the plugin origin on permissionAsked when present', async () => {
    const { prompts, events, ask, id } = setup({ origin: '@inkbrush/studio' })
    const pending = ask()
    expect(events[0]).toMatchObject({
      type: 'plugins.permissionAsked',
      ask: {
        pluginId: 'example',
        permission: 'usage.read',
        source: { kind: 'kettu', id: 'sample' },
        origin: '@inkbrush/studio',
      },
    })
    prompts.answer(id(), true, 'local')
    expect(await pending).toBe(true)
  })

  it('coalesces duplicate requests and accepts only the first local decision', async () => {
    const { prompts, events, ask, id } = setup()
    expect(await prompts.ask('example', 'sessions.start')).toBe(false)
    const pending = ask()
    expect(ask()).toBe(pending)
    prompts.answer(id(), true, 'other')
    expect(events).toHaveLength(1)
    prompts.answer(id(), false, 'local')
    prompts.answer(id(), true, 'local')
    expect(await pending).toBe(false)
    expect(events[1]).toEqual({ type: 'plugins.permissionSettled', requestId: id() })
  })

  it('cannot carry a late answer over to another version or another window', async () => {
    const { prompts, record, ask, id } = setup()
    const pending = ask()
    record.dir = 'v-two'
    prompts.answer(id(), true, 'local')
    expect(await pending).toBe(false)
    const disconnected = ask()
    prompts.portClosed('local')
    expect(await disconnected).toBe(false)
    const disabled = ask()
    prompts.cancel('example')
    expect(await disabled).toBe(false)
  })

  it('rejects a reply after the deadline even before the timeout callback runs', async () => {
    vi.useFakeTimers()
    try {
      const { prompts, ask, id } = setup()
      const pending = ask()
      vi.setSystemTime(Date.now() + 20_000)
      prompts.answer(id(), true, 'local')
      expect(await pending).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('expires without a grant', async () => {
    vi.useFakeTimers()
    try {
      const { ask } = setup()
      const pending = ask()
      vi.advanceTimersByTime(20_000)
      expect(await pending).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

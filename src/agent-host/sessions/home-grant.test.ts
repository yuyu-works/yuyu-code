import { afterEach, describe, expect, it, vi } from 'vitest'
import { needsHomeGrant } from '../artifacts/tool-groups'
import { afterPreflight, HomeGrant } from './home-grant'

afterEach(() => {
  vi.useRealTimers()
})

function setup() {
  let now = 0
  let scope: string | undefined = 'current'
  const sent: string[] = []
  const grant = new HomeGrant(
    () => scope,
    (sessionId) => {
      const id = grant.summary(sessionId).botGrantCheck
      if (id) sent.push(id)
    },
    () => now,
  )
  return {
    grant,
    sent,
    time: (value: number) => (now = value),
    change: (value?: string) => (scope = value),
  }
}

describe('remote work grant lifetime', () => {
  it('uses elapsed time since sending, even if the wall clock changes', async () => {
    vi.useFakeTimers()
    const { grant, sent, time } = setup()
    const waiting = grant.ask('work')
    time(4_999)
    grant.answer('work', sent[0]!, true)
    expect(await waiting).toBe(true)
    vi.setSystemTime(0)
    time(14_999)
    const reused = grant.ask('work')
    expect(sent).toHaveLength(1)
    expect(await reused).toBe(true)
    time(15_000)
    expect(grant.holds('work')).toBe(false)
  })

  it('waits five seconds once per turn and ignores late replies', async () => {
    vi.useFakeTimers()
    const { grant, sent } = setup()
    const waiting = grant.ask('work')
    vi.advanceTimersByTime(4_999)
    expect(grant.summary('work')).toEqual({ botGrantCheck: sent[0] })
    vi.advanceTimersByTime(1)
    expect(grant.summary('work')).toEqual({})
    expect(await waiting).toBe(false)
    const skipped = grant.ask('work')
    expect(sent).toHaveLength(1)
    expect(await skipped).toBe(false)
    grant.reset('work')
    const next = grant.ask('work')
    expect(sent).toHaveLength(2)
    grant.answer('work', sent[0]!, true)
    expect(grant.holds('work')).toBe(false)
    grant.answer('work', sent[1]!, true)
    expect(await next).toBe(true)
  })

  it('rejects an expired answer even before a delayed timeout runs', async () => {
    const { grant, time, sent } = setup()
    const waiting = grant.ask('work')
    time(5_000)
    grant.answer('work', sent[0]!, true)
    expect(await waiting).toBe(false)
    expect(grant.holds('work')).toBe(false)
  })

  it('shares a question but keeps simultaneous sessions and answers separate', async () => {
    const { grant, sent } = setup()
    const first = grant.ask('one')
    const again = grant.ask('one')
    const other = grant.ask('two')
    expect(sent).toHaveLength(2)
    expect(sent[0]).not.toBe(sent[1])
    grant.answer('one', sent[1]!, true)
    expect(grant.holds('one')).toBe(false)
    grant.answer('two', sent[1]!, true)
    grant.answer('one', sent[0]!, false)
    grant.answer('one', sent[0]!, true)
    expect(await Promise.all([first, again, other])).toEqual([false, false, true])
    expect(grant.summary('one')).toEqual({})
    expect(grant.holds('one')).toBe(false)
    expect(grant.holds('two')).toBe(true)
  })

  it('does not revive a pending check after restoring the mode', async () => {
    const { grant, sent, change } = setup()
    const waiting = grant.ask('work')
    change()
    grant.invalidateIfChanged('work')
    change('current')
    grant.answer('work', sent[0]!, true)
    expect(await waiting).toBe(false)
  })

  it('drops pending and cached decisions when the source or mode changes', async () => {
    const { grant, sent, change } = setup()
    const first = grant.ask('work')
    change('changed')
    grant.answer('work', sent[0]!, true)
    expect(await first).toBe(false)
    const next = grant.ask('work')
    grant.answer('work', sent[1]!, true)
    expect(await next).toBe(true)
    change()
    expect(grant.holds('work')).toBe(false)
    change('changed')
    expect(grant.holds('work')).toBe(false)
    change()
    expect(await grant.ask('work')).toBe(false)
    expect(sent).toHaveLength(2)
  })

  it('never lends another call permission or upgrades an expired call after a refusal', async () => {
    const { grant, time, sent } = setup()
    const checking = Promise.withResolvers<void>()
    const first = grant.forTool(
      'work',
      true,
      () => true,
      async () => {
        expect(grant.forCurrentCall('work')).toBe(true)
        await grant.forTool(
          'work',
          false,
          () => true,
          async () => {
            expect(grant.forCurrentCall('work')).toBe(false)
          },
        )
        time(15_000)
        const prepared = afterPreflight(Promise.resolve())
        checking.resolve()
        await prepared
        const later = grant.ask('work')
        grant.answer('work', sent[2]!, true)
        await later
        return grant.forCurrentCall('work')
      },
    )
    grant.answer('work', sent[0]!, true)
    await Promise.race([checking.promise, first])
    expect(sent).toHaveLength(2)
    grant.answer('work', sent[1]!, false)
    expect(await first).toBe(false)
  })
})

describe('tools that need a home decision', () => {
  it.each([
    'change_settings',
    'install_extension',
    'switch_extension',
    'add_mcp_server',
    'switch_mcp_servers',
    'remember',
    'update_memory',
    'register_project',
    'unregister_project',
    'browser_navigate',
    'browser_tabs',
    'browser_upload_file',
    'browser_select_target',
    'device_open',
    'device_tap',
    'computer_click',
  ])('checks %s', (name) => {
    expect(needsHomeGrant(name, { layer: 'global', action: 'select' })).toBe(true)
  })

  it.each([
    'read_memory',
    'forget_memory',
    'list_mcp_servers',
    'check_mcp_server',
    'find_settings',
    'list_extensions',
    'browser_snapshot',
    'browser_click',
    'device_list',
    'device_snapshot',
    'device_erase',
    'computer_list_apps',
    'marketplace_publish',
    'marketplace_delete',
    'update_bot',
    'update_routine',
    'ssh_exec',
    'unknown',
  ])('skips %s', (name) => {
    expect(needsHomeGrant(name, { layer: 'global' })).toBe(false)
  })

  it('does not check settings that always require confirmation', () => {
    const changes = [{ id: 'general.strict-permissions', value: false }]
    expect(needsHomeGrant('change_settings', { changes })).toBe(false)
  })

  it('skips project and Bot memory and listing tabs', () => {
    expect(needsHomeGrant('remember', { layer: 'bot' })).toBe(false)
    expect(needsHomeGrant('update_memory', { layer: 'project' })).toBe(false)
    expect(needsHomeGrant('browser_tabs', { action: 'list' })).toBe(false)
  })
})

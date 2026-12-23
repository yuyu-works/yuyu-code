import { afterEach, expect, it, vi } from 'vitest'
import type { PluginHostToMain } from './plugin-host'
import { PluginHostWatch } from './plugin-host-watch'

afterEach(() => {
  vi.useRealTimers()
})

it('names the plugin whose script was running when the process stopped answering, if one was', () => {
  vi.useFakeTimers()
  const hung: (string | null)[] = []
  const watch = new PluginHostWatch(
    () => {},
    (hungIn) => hung.push(hungIn),
  )
  const running = (pluginId: string | null): PluginHostToMain => ({
    type: 'plugin-host:running',
    pluginId,
  })
  for (const last of [['one', null, 'two'], ['one', null], []]) {
    watch.start()
    for (const pluginId of last) watch.receive(running(pluginId))
    vi.advanceTimersByTime(25_000)
  }
  expect(hung).toEqual(['two', null, null])
})

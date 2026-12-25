// A host whose list of plugins cannot be read when it starts, as when it has no file handles left.

import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { startTestHost, type TestHost } from '../../testing/harness'
import { tempFolder } from '../../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

async function start(userDataPath: string) {
  const host = await startTestHost({ userDataPath })
  hosts.push(host)
  const window = host.connect()
  return {
    host,
    window,
    commands: async () =>
      (await window.request('commands.list', undefined)).commands.map(({ name }) => name).sort(),
  }
}

it('starts without the plugins, says why, and has them once the list reads', async () => {
  const dir = await tempFolder('yuyu-unread-plugins-')
  const source = path.join(await tempFolder('yuyu-plugin-'), 'ship-kit')
  await mkdir(path.join(source, 'sh.kettu', 'commands'), { recursive: true })
  await writeFile(
    path.join(source, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'ship-kit',
      version: '1.0.0',
      extensions: { 'sh.kettu': { format: 1 } },
    }),
  )
  const command = '---\ndescription: Ships it.\n---\nShip.'
  await writeFile(path.join(source, 'sh.kettu', 'commands', 'ship.md'), command)
  const first = await start(dir)
  const plan = await first.window.request('plugins.inspect', {
    source: { kind: 'local', path: source },
  })
  const { id } = await first.window.request('plugins.install', { token: plan.token })
  await mkdir(path.join(dir, 'marketplace', 'commands'), { recursive: true })
  await writeFile(path.join(dir, 'marketplace', 'commands', 'mine.md'), command)
  expect(await first.commands()).toEqual(['mine', 'ship'])
  await hosts.pop()!.stop()

  // A folder in its place fails to read on every system.
  const list = path.join(dir, 'state', 'kettu-plugins.json')
  await rename(list, `${list}.aside`)
  await mkdir(list)
  const { window, commands } = await start(dir)
  await expect(window.request('plugins.list', undefined)).rejects.toThrow(/can’t be read/)
  expect(await commands()).toEqual(['mine'])

  await rm(list, { recursive: true })
  await rename(`${list}.aside`, list)
  const { plugins } = await window.request('plugins.list', undefined)
  expect(plugins.map((plugin) => plugin.id)).toEqual([id])
  await window.until(() => window.events.some((event) => event.type === 'plugins.changed'))
  expect(await commands()).toEqual(['mine', 'ship'])
})

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginHostParts } from '../../host/plugin-domains'
import { tempFolder } from '../../testing/temp'
import { modelsDomain } from './models'

afterEach(() => void vi.useRealTimers())

async function installed() {
  const root = await tempFolder('yuyu-plugin-registrations-')
  const folder = (id: string) => path.join(root, id)
  const ids = ['first', 'next']
  for (const id of ids) {
    await mkdir(folder(id))
    await writeFile(
      path.join(folder(id), 'agents.json'),
      JSON.stringify({ helper: { name: id, command: 'helper', args: [], env: {}, icon: null } }),
    )
    await writeFile(
      path.join(folder(id), 'providers.json'),
      JSON.stringify({
        chat: { name: id, baseUrl: 'https://host.example/v1', protocol: 'chat', models: ['small'] },
      }),
    )
  }
  const agents: string[] = []
  const providers: string[] = []
  const parts = {
    plugins: {
      folderOf: vi.fn(folder),
      scripts: () => ids.map((id) => ({ id })),
      permissionsOf: () => ['agents.register', 'providers.register', 'network.custom'],
      titleOf: (id: string) => id,
    },
    agents: {
      startsAs: () => true,
      addPluginAgent: async (id: string) => {
        agents.push(id)
        return { id }
      },
    },
    providers: {
      list: () => [],
      get: () => undefined,
      create: async ({ id }: { id: string }) => void providers.push(id),
    },
    customOrigins: () => ['https://host.example'],
    settings: {},
    log: vi.fn(),
  }
  const domain = modelsDomain(() => parts as unknown as PluginHostParts)
  return { domain, folder, parts, agents, providers }
}

it('restores other agents and both providers when one agent file is corrupt', async () => {
  const { domain, agents, providers, folder } = await installed()
  const file = path.join(folder('first'), 'agents.json')
  await writeFile(file, '{unreadable')
  await domain.start!(Promise.resolve())
  expect(agents).toEqual(['plugin~next-helper'])
  await vi.waitFor(() => expect(providers.sort()).toEqual(['first-chat', 'next-chat']))
  expect(await readFile(file, 'utf8')).toBe('{unreadable')
  await domain.dispose!()
})

it('retries only the unavailable agent file without repeating other registrations', async () => {
  const { domain, parts, agents, providers } = await installed()
  vi.useFakeTimers()
  const busy = () => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  }
  parts.plugins.folderOf.mockImplementationOnce(busy)
  await domain.start!(Promise.resolve())
  expect(agents).toEqual(['plugin~next-helper'])
  await vi.advanceTimersByTimeAsync(30_000)
  await vi.waitFor(() => expect(agents).toEqual(['plugin~next-helper', 'plugin~first-helper']))
  await vi.waitFor(() => expect(providers.sort()).toEqual(['first-chat', 'next-chat']))
  await domain.dispose!()
})

it('cancels a pending provider read on shutdown', async () => {
  const { domain, parts, agents, providers, folder } = await installed()
  vi.useFakeTimers()
  parts.plugins.folderOf.mockImplementationOnce(folder).mockImplementationOnce(() => {
    throw Object.assign(new Error('interrupted'), { code: 'EINTR' })
  })
  await domain.start!(Promise.resolve())
  expect(agents).toEqual(['plugin~first-helper', 'plugin~next-helper'])
  await vi.waitFor(() => expect(providers).toEqual(['next-chat']))
  expect(vi.getTimerCount()).toBe(1)
  await domain.dispose!()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(parts.plugins.folderOf.mock.calls.flat().filter((id) => id === 'first')).toHaveLength(2)
})

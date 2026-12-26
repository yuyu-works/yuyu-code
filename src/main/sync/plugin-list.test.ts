// The plugins of two computers. A list of plugins that one of them cannot read, or that lacks some
// though nobody uninstalled them, takes no plugin away from the other.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PLAN_KIT,
  platformPackage,
  pluginRepos,
  REVIEW_KIT,
  SHIP_KIT,
} from '../../agent-host/plugins/sync-fixture'
import { encodeSyncItemId } from '@shared/config-sync'
import { FakeSyncGateway } from './fake-gateway'
import { removeDevices } from './test-devices'
import { pluginComputer } from './test-plugins'

afterEach(removeDevices)

const NOTES = 'What the plugin keeps.'

type Computer = Awaited<ReturnType<typeof pluginComputer>>

/** Has the plugin keep something on the computer, and gives the file. */
async function keepNotes({ host }: Computer, id: string): Promise<string> {
  const file = join(host().plugins.dataDir(id), 'notes.txt')
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, NOTES)
  return file
}

/** Two computers with the review kit, which keeps something on the second. */
async function pair(files?: Record<string, string>) {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  if (files) repos.files[REVIEW_KIT] = files
  const a = await pluginComputer(gateway, repos, 'dev-a')
  const b = await pluginComputer(gateway, repos, 'dev-b', a)
  const settle = async (): Promise<void> => {
    for (const { sync } of [a, b, a, b]) expect(await sync.sync()).toMatchObject({ status: 'ok' })
  }
  const { id } = await a.host().install(REVIEW_KIT)
  await settle()
  if (files) await b.host().install(REVIEW_KIT)
  expect(await b.names()).toEqual(['review-kit'])
  const kept = await keepNotes(b, id)
  const expectKept = async (): Promise<void> => {
    expect(await b.names()).toContain('review-kit')
    expect(b.removed).toEqual([])
    expect(await readFile(kept, 'utf8')).toBe(NOTES)
  }
  /** What went over the network so far. */
  const traffic = (): number[] => [
    gateway.requests.filter(({ step }) => step === 'put').length,
    repos.downloads,
  ]
  return { a, b, id, settle, expectKept, traffic }
}

/** Starts the app again on a list whose record of the plugin a later version wrote. */
async function restartOnLaterRecord(computer: Computer, id: string): Promise<void> {
  await computer.restart()
  const list = JSON.parse(await readFile(computer.list, 'utf8'))
  Object.assign((list.plugins[id].contents.platform ??= {}), { later: true })
  await writeFile(computer.list, JSON.stringify(list))
}

describe('a computer whose list of plugins cannot be read', () => {
  it('leaves the plugins of the others alone, and syncs again once it reads', async () => {
    const { a, b, settle, expectKept } = await pair()
    await a.restart()
    a.host().disk.fails = true
    await settle()
    await expectKept()
    await b.host().install(SHIP_KIT)
    await settle()
    a.host().disk.fails = false
    await settle()
    await expectKept()
    expect((await a.names()).sort()).toEqual(['review-kit', 'ship-kit'])
  })
})

describe('a computer whose list of plugins was damaged', () => {
  it.each<[string, (list: string, id: string) => string]>([
    ['all of it', () => '{"version":1,"plugins":{'],
    [
      'one record',
      (list, id) => {
        const read = JSON.parse(list)
        read.plugins[id].updatedAt = null
        return JSON.stringify(read)
      },
    ],
  ])('has its plugins back in the same run as they were, for %s', async (_, damage) => {
    const { a, id, settle, expectKept, traffic } = await pair()
    await a.host().install(SHIP_KIT)
    await a.host().plugins.setSetting(id, 'team', 'blue')
    const kept = await keepNotes(a, id)
    await settle()
    await a.restart()
    await writeFile(a.list, damage(await readFile(a.list, 'utf8'), id))
    await settle()
    expect((await a.names()).sort()).toEqual(['review-kit', 'ship-kit'])
    const plugin = (await a.host().plugins.list()).find((one) => one.id === id)
    expect(plugin).toMatchObject({ enabled: true, values: { team: 'blue' } })
    expect(a.removed).toEqual([])
    expect(await readFile(kept, 'utf8')).toBe(NOTES)
    await expectKept()
    const before = traffic()
    await settle()
    expect(traffic()).toEqual(before)
  })

  it('has them back when its user installed another first', async () => {
    const { a, b, settle, expectKept } = await pair()
    await a.restart()
    await writeFile(a.list, '{"version":1,"plugins":{')
    await a.host().install(SHIP_KIT)
    await settle()
    await expectKept()
    for (const { names } of [a, b]) {
      expect((await names()).sort()).toEqual(['review-kit', 'ship-kit'])
    }
  })

  it('leaves one that sync never installs to its user, and downloads it once', async () => {
    const { a, id, settle, expectKept, traffic } = await pair(platformPackage('review-kit'))
    await a.host().plugins.setSetting(id, 'team', 'blue')
    await settle()
    await restartOnLaterRecord(a, id)
    await settle()
    expect(await a.names()).toEqual([])
    expect((await a.sync.getStatus()).issues).toMatchObject([{ reason: 'install_by_hand' }])
    const before = traffic()
    await settle()
    expect(traffic()).toEqual(before)
    await a.host().install(REVIEW_KIT)
    await settle()
    expect(await a.sync.getStatus()).toMatchObject({ issues: [], unresolvedConflicts: 0 })
    expect((await a.host().plugins.list())[0]).toMatchObject({ values: { team: 'blue' } })
    await expectKept()
  })
})

describe('a computer whose list lacks a plugin', () => {
  it('takes none from the others when nobody uninstalled one there', async () => {
    const { a, settle, expectKept } = await pair()
    await a.restart()
    await writeFile(a.list, JSON.stringify({ version: 1, plugins: {} }))
    await settle()
    await expectKept()
    await a.host().install(SHIP_KIT)
    await settle()
    await expectKept()
  })

  it('takes none from the others when a record does not read', async () => {
    const { a, b, id, settle, expectKept } = await pair(platformPackage('review-kit'))
    await a.host().install(SHIP_KIT)
    await settle()
    await restartOnLaterRecord(a, id)
    await settle()
    await expectKept()
    await a.host().install(PLAN_KIT)
    await settle()
    await expectKept()
    await a.restart()
    await settle()
    await expectKept()
    expect((await b.names()).sort()).toEqual(['plan-kit', 'review-kit', 'ship-kit'])
  })

  it.each([
    ['over itself', false],
    ['after it was uninstalled', true],
  ])('takes none away for one installed from another spelling %s', async (_, isUninstalled) => {
    const { a, id, settle, expectKept, traffic } = await pair()
    if (isUninstalled) await a.host().plugins.uninstall(id)
    expect((await a.host().install('https://github.com/Example/Review-Kit')).id).toBe(id)
    await settle()
    await expectKept()
    const before = traffic()
    await settle()
    expect(traffic()).toEqual(before)
  })

  it('takes away what its user uninstalled, also when the app started again since', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().plugins.uninstall(id)
    await a.restart()
    await settle()
    expect(await b.names()).toEqual([])
    expect(b.removed).toEqual([id])
  })

  it('removes a mixed-case GitHub plugin on both computers without a conflict', async () => {
    const url = 'https://github.com/Example/Review-Kit'
    const gateway = new FakeSyncGateway()
    const repos = pluginRepos()
    const a = await pluginComputer(gateway, repos, 'dev-a')
    const b = await pluginComputer(gateway, repos, 'dev-b', a)
    const { id } = await a.host().install(url)
    const settle = async () => {
      for (const { sync } of [a, b, a, b]) {
        expect(await sync.sync()).toMatchObject({ status: 'ok', conflicts: [] })
      }
    }
    await settle()
    expect(await b.names()).toEqual(['review-kit'])
    expect(gateway.live('acc', 'plugins')).toEqual([encodeSyncItemId(`github:${url}`)])
    await a.host().plugins.uninstall(id)
    await settle()
    for (const each of [a, b]) expect(await each.names()).toEqual([])
    expect(b.removed).toEqual([id])
    expect(gateway.live('acc', 'plugins')).toEqual([])
  })

  it('takes away only the one its user uninstalled', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().install(SHIP_KIT)
    await settle()
    await a.host().plugins.uninstall(id)
    await settle()
    expect(await b.names()).toEqual(['ship-kit'])
    expect(b.removed).toEqual([id])
  })

  it.each([
    ['where it was installed', 'a'],
    ['on the other computer', 'b'],
  ] as const)('takes away one from a link to its readme, uninstalled %s', async (_, where) => {
    const { settle, ...both } = await pair()
    const { id } = await both.a.host().install(`${SHIP_KIT}#readme`)
    await settle()
    expect(await both.b.names()).toContain('ship-kit')
    await both[where].host().plugins.uninstall(id)
    await settle()
    for (const { names } of [both.a, both.b]) expect(await names()).toEqual(['review-kit'])
  })

  it('takes away a plugin that came back and was uninstalled again', async () => {
    const { a, b, id, settle } = await pair()
    await a.host().plugins.uninstall(id)
    await a.host().install(REVIEW_KIT)
    await settle()
    expect(await b.names()).toEqual(['review-kit'])
    await a.host().plugins.uninstall(id)
    await settle()
    expect(await b.names()).toEqual([])
  })
})

it('remembers an unsynced uninstall when the rest of the list is lost', async () => {
  const { a, b, id, settle } = await pair()
  await a.host().install(SHIP_KIT)
  await settle()
  await a.host().plugins.uninstall(id)
  await a.restart()
  await writeFile(a.list, '{"version":1,"plugins":{')
  await settle()
  for (const each of [a, b]) expect(await each.names()).toEqual(['ship-kit'])
  expect(b.removed).toEqual([id])
})

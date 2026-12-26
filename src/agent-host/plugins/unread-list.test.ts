// A list of installed plugins that cannot be read says nothing about what is installed: nothing is
// taken for uninstalled, nothing is written over it, and it is read again.

import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LogFn } from '../storage'
import { pluginRepos, pluginsOf, REVIEW_KIT, SHIP_KIT } from './sync-fixture'

const LIST = path.join('state', 'kettu-plugins.json')
const UNREAD = { code: 'unavailable' }

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-plugin-list-'))
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

const list = (): Promise<string> => readFile(path.join(dir, LIST), 'utf8')

/** A computer with the review kit installed, whose host starts again. */
async function restarted(options: { onChanged?: () => void; log?: LogFn } = {}) {
  const repos = pluginRepos()
  const before = pluginsOf(dir, repos)
  const plugin = await before.install(REVIEW_KIT)
  await before.plugins.flush()
  return { plugin, repos, text: await list(), ...pluginsOf(dir, repos, options) }
}

describe('a list of plugins that cannot be read for now', () => {
  it('gives no list, changes nothing and keeps the file as it is', async () => {
    const { plugin, plugins, disk, install, text } = await restarted()
    disk.fails = true
    await expect(plugins.listForSync()).rejects.toMatchObject(UNREAD)
    await expect(plugins.list()).rejects.toMatchObject(UNREAD)
    await expect(install(SHIP_KIT)).rejects.toMatchObject(UNREAD)
    await expect(plugins.setEnabled(plugin.id, false)).rejects.toMatchObject(UNREAD)
    await expect(plugins.uninstall(plugin.id)).rejects.toMatchObject(UNREAD)
    await expect(plugins.syncRemove(`github:${REVIEW_KIT}`)).rejects.toMatchObject(UNREAD)
    await plugins.flush()
    expect(await list()).toBe(text)
    expect(existsSync(plugins.folderOf(plugin.id))).toBe(true)
  })

  it('works as before once it reads', async () => {
    const { plugin, plugins, disk, install } = await restarted()
    disk.fails = true
    await expect(plugins.list()).rejects.toMatchObject(UNREAD)
    disk.fails = false
    expect((await plugins.listForSync()).map(({ id }) => id)).toEqual([plugin.id])
    const other = await install(SHIP_KIT)
    await plugins.flush()
    expect(Object.keys(JSON.parse(await list()).plugins).sort()).toEqual(
      [plugin.id, other.id].sort(),
    )
  })

  it('is read again without being asked, and the host hears of the plugins then', async () => {
    const onChanged = vi.fn()
    const { plugin, plugins, disk } = await restarted({ onChanged })
    disk.fails = true
    await plugins.load().catch(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    plugins.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(plugins.on(plugin.id)).toBe(false)
    expect(onChanged).not.toHaveBeenCalled()
    disk.fails = false
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(plugins.on(plugin.id)).toBe(true))
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled())
    plugins.stop()
  })
})

describe('a record of a plugin that does not read', () => {
  it.each<[string, (plugins: Record<string, Record<string, unknown>>, id: string) => void]>([
    ['id', (plugins, id) => Object.assign(plugins, { review: plugins[id], [id]: undefined })],
    ['source', (plugins, id) => (plugins[id]!.source = { kind: 'later' })],
    ['contents', (plugins, id) => (plugins[id]!.contents = { platform: { later: true } })],
    ['folder', (plugins, id) => (plugins[id]!.dir = '..')],
    ['install time', (plugins, id) => (plugins[id]!.installedAt = 'today')],
    ['update time', (plugins, id) => (plugins[id]!.updatedAt = null)],
  ])('is kept aside for its %s, and the others go on', async (_, damage) => {
    const repos = pluginRepos()
    const before = pluginsOf(dir, repos)
    const { id } = await before.install(REVIEW_KIT)
    const other = await before.install(SHIP_KIT)
    await before.plugins.flush()
    const saved = JSON.parse(await list())
    damage(saved.plugins, id)
    const text = JSON.stringify(saved)
    await writeFile(path.join(dir, LIST), text)

    const { plugins } = pluginsOf(dir, repos)
    expect((await plugins.list()).map((plugin) => plugin.id)).toEqual([other.id])
    await plugins.setEnabled(other.id, false)
    await plugins.flush()
    const state = path.join(dir, 'state')
    const copies = (await readdir(state)).filter((name) => name.includes('.corrupt-'))
    expect(copies).toHaveLength(1)
    expect(await readFile(path.join(state, copies[0]!), 'utf8')).toBe(text)
  })
})

describe('a list of plugins that is damaged or missing', () => {
  it('sets a damaged one aside, and says of no plugin that it was uninstalled', async () => {
    const { plugins } = await restarted()
    await writeFile(path.join(dir, LIST), '{"version":1,"plugins":{')
    expect(await plugins.listForSync()).toEqual([])
    expect(await plugins.uninstalledForSync()).toEqual([])
    const names = await readdir(path.join(dir, 'state'))
    expect(names.filter((name) => name.includes('.corrupt-'))).toHaveLength(1)
  })

  it('syncs nothing of one that a later version wrote, and leaves it as it is', async () => {
    const { plugins } = await restarted()
    const later = JSON.stringify({ ...JSON.parse(await list()), version: 99 })
    await writeFile(path.join(dir, LIST), later)
    await expect(plugins.listForSync()).rejects.toThrow('newer version')
    await plugins.flush()
    expect(await list()).toBe(later)
  })

  it('keeps what a lost plugin kept when installing it again fails', async () => {
    const { plugin, plugins, disk, install } = await restarted()
    const notes = path.join(plugins.dataDir(plugin.id), 'notes.txt')
    await writeFile(notes, 'What it keeps.')
    await writeFile(path.join(dir, LIST), '{"version":1,"plugins":{')
    disk.isFull = true
    await expect(install(REVIEW_KIT)).rejects.toThrow('ENOSPC')
    expect(await readFile(notes, 'utf8')).toBe('What it keeps.')
    disk.isFull = false
    expect((await install(REVIEW_KIT)).id).toBe(plugin.id)
    expect(await readFile(notes, 'utf8')).toBe('What it keeps.')
  })

  it('is empty when there is no file', async () => {
    const { plugins } = pluginsOf(dir, pluginRepos())
    expect(await plugins.list()).toEqual([])
    expect(await plugins.listForSync()).toEqual([])
  })
})

it('keeps uninstall records through list damage and clears them on reinstall', async () => {
  const repos = pluginRepos()
  const first = pluginsOf(dir, repos)
  const { id } = await first.install(REVIEW_KIT)
  await first.plugins.uninstall(id)
  await first.plugins.flush()
  await writeFile(path.join(dir, LIST), '{')
  const next = pluginsOf(dir, repos)
  expect(await next.plugins.uninstalledForSync()).toEqual([`github:${REVIEW_KIT}`])
  await next.install('https://github.com/Example/Review-Kit.git')
  await next.plugins.flush()
  await writeFile(path.join(dir, LIST), '{')
  expect(await pluginsOf(dir, repos).plugins.uninstalledForSync()).toEqual([])
})

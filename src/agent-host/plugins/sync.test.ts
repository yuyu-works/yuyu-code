// Plugins that come from another computer of the user's: their packages are downloaded anew here,
// so what they may do is held against what the user agreed to there.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { heldKeys } from '@shared/yuyu/mcp-key-targets'
import type { HostSyncPluginItem } from '@shared/config-sync-bridge'
import {
  DOES_MORE,
  localServer,
  ownProgram,
  pluginPackage,
  pluginRepos,
  pluginsOf,
  REVIEW_KIT,
  type PluginComputer,
} from './sync-fixture'

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'yuyu-plugin-sync-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Starts the plugins of a folder again as an earlier version kept them, with the package gone. */
async function restartedWithoutPackage(dir: string, { plugins }: PluginComputer) {
  const { id } = (await plugins.list())[0]!
  await plugins.flush()
  const file = path.join(dir, 'state', 'kettu-plugins.json')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  await rm(path.join(plugins.folderOf(id), saved.plugins[id].dir), { recursive: true })
  delete saved.plugins[id].accessDigests
  await writeFile(file, JSON.stringify(saved))
  return pluginsOf(dir, pluginRepos())
}

/** What the first computer says of the plugin it has, and the plugins of a second one. */
async function between(more: Record<string, string>, isPackageLost = false) {
  const repos = pluginRepos()
  repos.files[REVIEW_KIT] = pluginPackage('review-kit', more)
  const dir = path.join(root, 'first')
  let first = pluginsOf(dir, repos)
  await first.install(REVIEW_KIT)
  if (isPackageLost) first = await restartedWithoutPackage(dir, first)
  const [plugin] = await first.plugins.listForSync()
  const item: HostSyncPluginItem = {
    id: `github:${REVIEW_KIT}`,
    source: { kind: 'github', url: REVIEW_KIT },
    name: 'review-kit',
    title: 'review-kit',
    version: '1.0.0',
    revision: plugin!.revision,
    origin: null,
    enabled: true,
    values: {},
    hasScript: false,
    permissions: [],
    needsCredentials: true,
    ...(plugin!.hasNativeBinary ? { hasNativeBinary: true } : {}),
    ...(plugin!.agreedAccess ? { agreedAccess: plugin!.agreedAccess } : {}),
  }
  const other = pluginsOf(path.join(root, 'second'), repos)
  return { repos, item, second: other.plugins, servers: other.servers }
}

describe('what a synced plugin lets agents do', () => {
  it('asks for this computer’s variables after a sync install', async () => {
    const { second, item, servers } = await between({
      'mcp.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: {
          tracker: {
            type: 'streamable-http',
            url: 'https://tracker.example.com/mcp',
            headers: { Team: '${TEAM_TOKEN}' },
          },
        },
      }),
    })
    expect(await second.syncUpsert(item)).toEqual({ status: 'installed' })
    expect(heldKeys(servers()[0]!, undefined)).toEqual(['${TEAM_TOKEN}'])
  })

  it('installs a plugin that does what the user agreed to', async () => {
    const { item, second } = await between(DOES_MORE)
    expect(item.agreedAccess).toHaveLength(2)
    expect(await second.syncUpsert(item)).toEqual({ status: 'installed' })
  })

  it.each(Object.keys(DOES_MORE))('leaves one whose %s does more to the user', async (file) => {
    const { repos, item, second } = await between({})
    repos.files[REVIEW_KIT] = pluginPackage('review-kit', { [file]: DOES_MORE[file]! })
    const result = await second.syncUpsert(item)
    expect(result).toMatchObject({ status: 'skipped', byHand: true })
    expect(result.warning).toContain('Marketplace')
    expect(await second.list()).toEqual([])
  })

  it('leaves one that brings a program now to the user', async () => {
    const { repos, item, second } = await between({})
    repos.files[REVIEW_KIT] = pluginPackage('review-kit', ownProgram('1'))
    expect(await second.syncUpsert(item)).toMatchObject({ status: 'skipped', byHand: true })
    expect(await second.list()).toEqual([])
  })

  it.each([
    ['command', localServer('1')],
    ['program', ownProgram('1')],
  ])('leaves one whose %s the other computer cannot tell to the user', async (_, files) => {
    const { item, second } = await between(files, true)
    expect(await second.syncUpsert(item)).toMatchObject({ status: 'skipped', byHand: true })
    expect(await second.list()).toEqual([])
  })

  it('requests the agreed GitHub commit and keeps the original source for updates', async () => {
    const { repos, item } = await between({})
    const fetch = repos.fetch
    const requests: string[] = []
    repos.fetch = async (input) => {
      requests.push(new URL(String(input)).pathname)
      return String(input).endsWith(`/${item.revision}`)
        ? fetch(input)
        : new Response(null, { status: 404 })
    }
    const { plugins } = pluginsOf(path.join(root, 'third'), repos)
    const source = { kind: 'github' as const, url: `${REVIEW_KIT}/tree/main` }
    const result = await plugins.syncUpsert({ ...item, source })
    expect(requests).toEqual([`/example/review-kit/tar.gz/${item.revision}`])
    expect(result.status).toBe('installed')
    expect((await plugins.list())[0]).toMatchObject({ source, revision: item.revision })
  })

  it('leaves a downloaded but invalid archive to the user', async () => {
    const { repos, item } = await between({})
    repos.fetch = async () => new Response('not a tarball')
    const { plugins } = pluginsOf(path.join(root, 'third'), repos)
    const result = await plugins.syncUpsert(item)
    expect(result).toMatchObject({ status: 'skipped', byHand: true })
    expect(result.downloadFailed).toBeUndefined()
    expect(result.warning).not.toMatch(/failed to download/i)
    expect(await plugins.list()).toEqual([])
  })

  it('leaves an unavailable GitHub commit to the user without trying the branch', async () => {
    const { repos, item, second } = await between({})
    delete repos.files[REVIEW_KIT]
    const before = repos.downloads
    expect(await second.syncUpsert(item)).toMatchObject({
      status: 'skipped',
      byHand: true,
      downloadFailed: true,
    })
    expect(repos.downloads).toBe(before + 1)
    expect(await second.list()).toEqual([])
  })

  it('leaves another version of one from GitHub to the user, as an update of it waits', async () => {
    const { item, second } = await between({})
    const other = { ...item, revision: 'f'.repeat(40) }
    expect(await second.syncUpsert(other)).toMatchObject({ status: 'skipped', byHand: true })
    expect(await second.list()).toEqual([])
  })

  it('takes an item of an earlier version for one that agreed to nothing', async () => {
    const plain = await between({})
    expect(plain.item).not.toHaveProperty('agreedAccess')
    expect(await plain.second.syncUpsert(plain.item)).toEqual({ status: 'installed' })
    await rm(root, { recursive: true, force: true })
    const { item, second } = await between(DOES_MORE)
    delete item.agreedAccess
    expect(await second.syncUpsert(item)).toMatchObject({ status: 'skipped', byHand: true })
  })
})

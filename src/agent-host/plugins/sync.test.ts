// Plugins that come from another computer of the user's: their packages are downloaded anew here,
// so what they may do is held against what the user agreed to there.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostSyncPluginItem } from '@shared/config-sync-bridge'
import { DOES_MORE, pluginPackage, pluginRepos, pluginsOf, REVIEW_KIT } from './sync-fixture'

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'yuyu-plugin-sync-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** What the first computer says of the plugin it has, and the plugins of a second one. */
async function between(more: Record<string, string>) {
  const repos = pluginRepos()
  repos.files[REVIEW_KIT] = pluginPackage('review-kit', more)
  const first = pluginsOf(path.join(root, 'first'), repos)
  await first.install(REVIEW_KIT)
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
    ...(plugin!.agreedAccess ? { agreedAccess: plugin!.agreedAccess } : {}),
  }
  return { repos, item, second: pluginsOf(path.join(root, 'second'), repos).plugins }
}

describe('what a synced plugin lets agents do', () => {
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

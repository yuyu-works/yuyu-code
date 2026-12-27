// A plugin whose newest package does more than the user agreed to on the computer it comes from.

import { afterEach, describe, expect, it } from 'vitest'
import type { HostSyncSnapshot } from '@shared/config-sync-bridge'
import {
  DOES_MORE,
  localServer,
  ownProgram,
  pluginPackage,
  pluginRepos,
  REVIEW_KIT,
} from '../../agent-host/plugins/sync-fixture'
import { FakeSyncGateway } from './fake-gateway'
import { removeDevices } from './test-devices'
import { pluginComputer } from './test-plugins'

afterEach(removeDevices)

const MORE = pluginPackage('review-kit', DOES_MORE)
const BY_HAND = {
  domain: 'plugins',
  itemId: `github:${REVIEW_KIT}`,
  title: 'review-kit',
  reason: 'install_by_hand',
}

/** Two computers, the first of which has the review kit. */
async function setup(files = pluginPackage('review-kit')) {
  const gateway = new FakeSyncGateway()
  const repos = pluginRepos()
  repos.files[REVIEW_KIT] = files
  const a = await pluginComputer(gateway, repos, 'dev-a')
  const b = await pluginComputer(gateway, repos, 'dev-b', a)
  const { id } = await a.host().install(REVIEW_KIT)
  const settle = async (): Promise<void> => {
    for (const { sync } of [a, b, a, b]) expect(await sync.sync()).toMatchObject({ status: 'ok' })
  }
  const uploads = (): number => gateway.requests.filter(({ step }) => step === 'put').length
  const another = () => pluginComputer(gateway, repos, 'dev-c', a)
  return { a, b, id, repos, settle, uploads, another }
}

/** What a version before this says of its plugins. */
function asEarlier(snapshot: HostSyncSnapshot): HostSyncSnapshot {
  const plugins = snapshot.plugins.map((plugin) => ({ ...plugin, agreedAccess: undefined }))
  return { ...snapshot, plugins }
}

describe('a synced plugin that does more now', () => {
  it('waits for the user to install it, and then takes the settings', async () => {
    const { a, b, id, repos, settle, uploads } = await setup()
    await a.host().plugins.setEnabled(id, false)
    repos.files[REVIEW_KIT] = MORE
    await settle()
    expect(await b.names()).toEqual([])
    expect((await b.sync.getStatus()).issues).toEqual([BY_HAND])
    const { downloads } = repos
    await settle()
    expect(repos.downloads).toBe(downloads)

    await b.host().install(REVIEW_KIT)
    await settle()
    expect((await b.host().plugins.list())[0]).toMatchObject({ enabled: false })
    expect(await b.sync.getStatus()).toMatchObject({ issues: [], unresolvedConflicts: 0 })
    const before = uploads()
    await settle()
    expect(uploads()).toBe(before)
  })

  it.each([
    ['command', localServer],
    ['program', ownProgram],
  ])('waits for the user when the %s it runs here is another', async (_, files) => {
    const { b, repos, settle } = await setup(pluginPackage('review-kit', files('1')))
    repos.files[REVIEW_KIT] = pluginPackage('review-kit', files('2'))
    await settle()
    expect(await b.names()).toEqual([])
    expect((await b.sync.getStatus()).issues).toEqual([BY_HAND])
    const { downloads } = repos
    await settle()
    expect(repos.downloads).toBe(downloads)
  })

  it('asks which settings to keep when the user also set it up here', async () => {
    const { b, repos, settle } = await setup()
    repos.files[REVIEW_KIT] = MORE
    await settle()
    const { id } = await b.host().install(REVIEW_KIT)
    await b.host().plugins.setEnabled(id, false)
    await settle()
    expect((await b.sync.getStatus()).unresolvedConflicts).toBe(1)
    expect((await b.host().plugins.list())[0]).toMatchObject({ enabled: false })
  })

  it.each([
    ['does the same', DOES_MORE],
    ['runs the same command', localServer('1')],
    ['runs the same program', ownProgram('1')],
  ])('installs one that %s on both', async (_, files) => {
    const { b, settle } = await setup(pluginPackage('review-kit', files))
    await settle()
    expect(await b.names()).toEqual(['review-kit'])
    expect((await b.sync.getStatus()).issues).toEqual([])
  })

  it('installs it once the other computer, with an earlier version until now, says what it does', async () => {
    const { a, b, settle, uploads } = await setup(MORE)
    const { as } = a.reads
    a.reads.as = asEarlier
    await settle()
    expect(await b.names()).toEqual([])
    a.reads.as = as
    await settle()
    expect(await b.names()).toEqual(['review-kit'])
    const before = uploads()
    await settle()
    expect(uploads()).toBe(before)
    expect((await b.sync.getStatus()).unresolvedConflicts).toBe(0)
  })

  it('says again what one does after an earlier version left that out', async () => {
    const { a, b, settle, another } = await setup(MORE)
    await settle()
    b.reads.as = asEarlier
    const [plugin] = await b.host().plugins.list()
    await b.host().plugins.setEnabled(plugin!.id, false)
    await settle()
    expect((await a.host().plugins.list())[0]).toMatchObject({ enabled: false })
    const c = await another()
    await c.sync.sync()
    expect(await c.names()).toEqual(['review-kit'])
  })
})

it('delays automatic plugin download retries across restarts', async () => {
  const { a, b, repos } = await setup()
  delete repos.files[REVIEW_KIT]
  const before = repos.downloads
  await a.sync.sync()
  await b.sync.sync({ automatic: true })
  expect((await b.sync.getStatus()).issues).toEqual([
    { ...BY_HAND, reason: 'plugin_download_failed' },
  ])
  expect(repos.downloads).toBe(before + 1)
  const restarted = b.open()
  b.clock.offset += 5 * 60_000
  await restarted.sync({ automatic: true })
  expect(repos.downloads).toBe(before + 1)
  expect((await restarted.getStatus()).issues).toMatchObject([{ reason: 'plugin_download_failed' }])
  repos.files[REVIEW_KIT] = pluginPackage('review-kit')
  b.clock.offset += 60 * 60_000
  await restarted.sync({ automatic: true })
  expect(repos.downloads).toBe(before + 2)
  expect(await b.names()).toEqual(['review-kit'])
  expect((await restarted.getStatus()).issues).toEqual([])
})

it('retries a failed plugin download immediately on manual sync and clears the issue', async () => {
  const { a, b, repos } = await setup()
  await a.sync.sync()
  delete repos.files[REVIEW_KIT]
  await b.sync.sync({ automatic: true })
  expect((await b.sync.getStatus()).issues).toMatchObject([{ reason: 'plugin_download_failed' }])
  const { downloads } = repos
  repos.files[REVIEW_KIT] = pluginPackage('review-kit')
  await b.sync.sync()
  expect(repos.downloads).toBe(downloads + 1)
  expect(await b.names()).toEqual(['review-kit'])
  expect((await b.sync.getStatus()).issues).toEqual([])
})

it('retries a fresh install despite an earlier uninstall on this computer', async () => {
  const { a, b, id, repos, settle } = await setup()
  await settle()
  await a.host().plugins.uninstall(id)
  await settle()
  expect(await b.names()).toEqual([])

  await b.host().install(REVIEW_KIT)
  await b.sync.sync()
  delete repos.files[REVIEW_KIT]
  await a.sync.sync({ automatic: true })
  expect((await a.sync.getStatus()).issues).toMatchObject([{ reason: 'plugin_download_failed' }])

  repos.files[REVIEW_KIT] = pluginPackage('review-kit')
  await settle()
  expect(await a.names()).toEqual(['review-kit'])
  expect(await b.names()).toEqual(['review-kit'])
  expect((await a.sync.getStatus()).issues).toEqual([])
})

it('leaves an incompatible plugin to the user without retrying the download', async () => {
  const { a, b, repos } = await setup()
  await a.sync.sync()
  repos.files[REVIEW_KIT] = pluginPackage(
    'review-kit',
    {},
    {
      'sh.kettu': { format: 1, kettu: '>=9.0.0' },
    },
  )
  await b.sync.sync()
  expect((await b.sync.getStatus()).issues).toEqual([{ ...BY_HAND, reason: 'plugin_app_too_old' }])
  const { downloads } = repos
  b.clock.offset += 61 * 60_000
  await b.sync.sync({ automatic: true })
  expect(repos.downloads).toBe(downloads)
  expect(await b.names()).toEqual([])
  repos.files[REVIEW_KIT] = pluginPackage('review-kit')
  await b.host().install(REVIEW_KIT)
  await b.sync.sync()
  expect((await b.sync.getStatus()).issues).toEqual([])
})

it('takes the settings immediately after the user replaces a failed download', async () => {
  const { a, b, id, repos, settle } = await setup()
  await a.host().plugins.setEnabled(id, false)
  delete repos.files[REVIEW_KIT]
  await settle()
  repos.files[REVIEW_KIT] = pluginPackage('review-kit')
  await b.host().install(REVIEW_KIT)
  await settle()
  expect((await b.host().plugins.list())[0]).toMatchObject({ enabled: false })
  expect((await b.sync.getStatus()).issues).toEqual([])
})

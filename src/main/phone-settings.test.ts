import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PairedDevice } from '@shared/remote/device'
import type { ProxySettings } from '@shared/settings-proxy'
import { HostAdmin } from './host-admin'
import { withKeptBrowserProxy } from './phone-settings'
import { SettingsStore } from './settings'

const KINDS = ['ios', 'android', 'harmonyos', 'desktop', 'web', 'daemon']
const idOf = (kind: string): string => KINDS.indexOf(kind).toString(16).padStart(32, '0')

function paired(kind: string): PairedDevice {
  return {
    id: idOf(kind),
    publicKey: 'pk',
    name: kind,
    kind,
    platform: kind,
    model: '',
    addedAt: 0,
    lastConnectedAt: null,
    account: null,
  }
}

const inBrowser: ProxySettings = {
  mode: 'custom',
  url: 'http://127.0.0.1:7890',
  noProxy: 'localhost',
  applyToBrowser: true,
}
const outside: ProxySettings = {
  mode: 'custom',
  url: 'http://127.0.0.1:7890',
  noProxy: 'localhost',
}
const edited = { mode: 'custom', url: 'http://127.0.0.1:8080', noProxy: '' }

describe('a device changes the proxy', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'phone-settings-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function saved(kind: string, before: ProxySettings, proxy: unknown): Promise<unknown> {
    const settings = await SettingsStore.load(dir)
    settings.update({ proxy: before })
    const admin = new HostAdmin({
      settings,
      agentFolders: {} as never,
      platform: 'darwin',
      remote: { pendingDiscovery: () => null } as never,
      remoteStatus: () => ({
        state: 'on',
        hostName: 'Host',
        systemName: 'Host',
        devices: KINDS.map(paired),
        online: [],
        plainTextKey: false,
        direct: { state: 'off' },
        relay: { state: 'off' },
      }),
      info: async () => ({}) as never,
      restart: vi.fn(),
      sharing: null,
      updates: null,
      themes: {} as never,
      marketKeys: {
        editedBy: (_id: string, apply: () => unknown) => apply(),
        versions: {},
      } as never,
      thumbnail: null,
      png: null,
      send: vi.fn(),
    })
    const answer = await admin.answer(idOf(kind), 'settings.update', { patch: { proxy } })
    if ('error' in answer) return answer
    return settings.get().proxy
  }

  it.each(['ios', 'android', 'harmonyos'])(
    'keeps the browser on the custom proxy when %s changes only its address',
    async (kind) => {
      expect(await saved(kind, inBrowser, edited)).toEqual({ ...edited, applyToBrowser: true })
    },
  )

  it.each(['desktop', 'web', 'daemon'])('takes a change from %s as it is', async (kind) => {
    expect(await saved(kind, inBrowser, edited)).toEqual(edited)
  })

  it('takes what a phone says of the browser', async () => {
    expect(await saved('ios', inBrowser, { ...edited, applyToBrowser: false })).toEqual(edited)
    expect(await saved('ios', outside, { ...edited, applyToBrowser: true })).toEqual({
      ...edited,
      applyToBrowser: true,
    })
  })

  it('never turns it on, and leaves the other modes alone', async () => {
    expect(await saved('ios', outside, edited)).toEqual(edited)
    expect(await saved('ios', { mode: 'off' }, edited)).toEqual(edited)
    expect(await saved('ios', inBrowser, { mode: 'environment' })).toEqual({ mode: 'environment' })
    expect(await saved('ios', inBrowser, { mode: 'off' })).toEqual({ mode: 'off' })
  })

  it('passes on what is not a proxy change, or not a proxy at all', () => {
    const phone = vi.fn(() => paired('ios'))
    for (const patch of [
      {},
      { proxy: null },
      { proxy: 'off' },
      { general: { sessionTitles: true } },
    ]) {
      expect(withKeptBrowserProxy(patch, { proxy: inBrowser }, phone)).toBe(patch)
    }
    expect(phone).not.toHaveBeenCalled()
    const patch = { proxy: edited }
    expect(withKeptBrowserProxy(patch, { proxy: inBrowser }, () => undefined)).toBe(patch)
  })
})

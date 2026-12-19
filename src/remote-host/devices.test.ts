import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deviceId } from '@shared/remote/device'
import { generateKeyPair } from '@shared/remote/noise'
import { DeviceStore } from './devices'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const log = (): void => {}

async function folder(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-devices-'))
  dirs.push(dir)
  return dir
}

describe('two-way desktop grants', () => {
  const host = '1'.repeat(32)
  const other = '2'.repeat(32)
  const desktop = async () => ({
    publicKey: Buffer.from((await generateKeyPair()).publicKey).toString('base64'),
    name: 'Laptop',
    kind: 'desktop',
    platform: 'macOS',
    model: '',
  })

  it('links and rolls back only the matching grant without changing the paired device', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const device = (await store.add(await desktop()))!
    expect(device.twoWayHostId).toBeUndefined()
    expect(await store.linkHost(device, host)).toBe(true)
    expect(store.isCurrent(device)).toBe(true)
    expect((await DeviceStore.load(dir, log)).get(device.id)?.twoWayHostId).toBe(host)
    expect(await store.linkHost(device, other)).toBe(false)
    expect(await store.unlinkHost(device, other)).toBe(false)
    expect(await store.unlinkHost(device, host)).toBe(true)
    expect((await DeviceStore.load(dir, log)).get(device.id)).toEqual(device)
  })

  it('persists a reverse grant without replacing an existing pairing or sharing a host', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const laptop = await desktop()
    const device = (await store.add({ ...laptop, twoWayHostId: host }))!
    expect((await DeviceStore.load(dir, log)).get(device.id)?.twoWayHostId).toBe(host)
    expect(await store.add({ ...laptop, twoWayHostId: other })).toBeNull()
    expect(store.isCurrent(device)).toBe(true)
    const second = await desktop()
    expect(await store.add({ ...second, twoWayHostId: host })).toBeNull()
    const paired = (await store.add(second))!
    expect(await store.linkHost(paired, host)).toBe(false)
    expect(await store.add({ ...second, twoWayHostId: other })).toBeNull()
    expect(store.isCurrent(paired)).toBe(true)
  })

  it('remembers automatic expiry separately from owner removal across restarts', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const laptop = await desktop()
    const device = (await store.add({ ...laptop, twoWayHostId: host }))!
    const key = Buffer.from(laptop.publicKey, 'base64')
    expect(await store.remove(device.id, true)).toBe(true)
    const loaded = await DeviceStore.load(dir, log)
    expect(loaded.removedWithKey(key)?.expired).toBe(true)
    await loaded.add(laptop)
    expect(await loaded.remove(device.id)).toBe(true)
    expect(loaded.removedWithKey(key)?.expired).toBeUndefined()
  })

  it('does not publish the staged grant through another write or grant change', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const laptop = await desktop()
    const device = (await store.stageReturn({ ...laptop, twoWayHostId: host }))!
    const key = Buffer.from(laptop.publicKey, 'base64')
    expect(store.withKey(key)).toBeNull()
    expect(await store.unlinkHost(device, host)).toBe(false)
    expect(await store.add(laptop)).toBeNull()
    const unrelated = await store.add(await desktop())
    expect((await DeviceStore.load(dir, log)).list()).toEqual([unrelated])
    expect(await store.remove(device.id)).toBe(true)
    expect(await store.commitReturn(device)).toBe(false)
    expect(store.removedWithKey(key)).toBeNull()
  })

  it('rejects non-desktops and malformed host ids', async () => {
    const store = await DeviceStore.load(await folder(), log)
    const phone = { ...(await desktop()), kind: 'ios' }
    expect(await store.add({ ...phone, twoWayHostId: host })).toBeNull()
    expect(await store.linkHost((await store.add(phone))!, host)).toBe(false)
    expect(await store.add({ ...(await desktop()), twoWayHostId: 'bad' })).toBeNull()
    expect(await store.linkHost((await store.add(await desktop()))!, 'bad')).toBe(false)
  })

  it('serializes competing links and keeps concurrent changes to the original device', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const first = (await store.add(await desktop()))!
    const second = (await store.add(await desktop()))!
    const linking = store.linkHost(first, host)
    const competing = store.linkHost(second, host)
    await store.rename(first.id, 'Work')
    expect(await linking).toBe(true)
    expect(await competing).toBe(false)
    const loaded = await DeviceStore.load(dir, log)
    expect(loaded.get(first.id)).toMatchObject({ name: 'Work', twoWayHostId: host })
    expect(loaded.get(second.id)?.twoWayHostId).toBeUndefined()
  })

  it('does not restore a revoked grant or link a later pairing with the same key', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const laptop = await desktop()
    const device = (await store.add(laptop))!
    const linking = store.linkHost(device, host)
    expect(await store.remove(device.id)).toBe(true)
    expect(await linking).toBe(false)
    expect((await DeviceStore.load(dir, log)).get(device.id)).toBeNull()
    const next = await store.add(laptop)
    expect(await store.linkHost(device, host)).toBe(false)
    expect(store.get(device.id)).toEqual(next)
  })
})

describe("a paired device's account", () => {
  it('reads as none from a file kept before accounts, and is kept as its hellos name it', async () => {
    const dir = await folder()
    const key = await generateKeyPair()
    const publicKey = Buffer.from(key.publicKey).toString('base64')
    const id = await deviceId(key.publicKey)
    await mkdir(path.join(dir, 'remote'), { recursive: true })
    const device = { id, publicKey, name: 'Phone', kind: 'ios', platform: 'iOS 26.1' }
    const old = { ...device, model: '', addedAt: 1, lastConnectedAt: null }
    await writeFile(
      path.join(dir, 'remote', 'devices.json'),
      JSON.stringify({ version: 1, devices: [old] }),
    )
    const store = await DeviceStore.load(dir, log)
    expect(store.get(id)?.account).toBeNull()

    store.noteAccount(id, 'acc_a')
    store.connected(id)
    expect(store.get(id)?.account).toBe('acc_a')
    await store.flush()
    expect((await DeviceStore.load(dir, log)).get(id)?.account).toBe('acc_a')
    store.noteAccount(id, null)
    expect(store.get(id)?.account).toBeNull()
  })

  it('is taken from pairing, and refused when it is no account id', async () => {
    const store = await DeviceStore.load(await folder(), log)
    const key = await generateKeyPair()
    const base = {
      publicKey: Buffer.from(key.publicKey).toString('base64'),
      name: 'Laptop',
      kind: 'desktop',
      platform: 'macOS 26.1',
      model: '',
    }
    expect(await store.add({ ...base, account: 'a\nb' })).toBeNull()
    expect((await store.add({ ...base, account: 'acc_a' }))?.account).toBe('acc_a')
    expect((await store.add(base))?.account).toBeNull()
  })

  it('updates a paired device platform when a later hello names a newer value', async () => {
    const dir = await folder()
    const store = await DeviceStore.load(dir, log)
    const key = await generateKeyPair()
    const added = await store.add({
      publicKey: Buffer.from(key.publicKey).toString('base64'),
      name: 'Phone',
      kind: 'ios',
      platform: 'ios',
      model: 'iPhone 17 Pro',
    })
    expect(added?.platform).toBe('ios')

    expect(store.notePlatform(added!.id, 'ios')).toBe(false)
    expect(store.notePlatform(added!.id, '')).toBe(false)
    expect(store.notePlatform(added!.id, 'x'.repeat(65))).toBe(false)
    expect(store.notePlatform(added!.id, 'iOS 26.1')).toBe(true)
    expect(store.get(added!.id)?.platform).toBe('iOS 26.1')

    await store.flush()
    expect((await DeviceStore.load(dir, log)).get(added!.id)?.platform).toBe('iOS 26.1')
  })
})

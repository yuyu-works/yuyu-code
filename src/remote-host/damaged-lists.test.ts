import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { deviceId } from '@shared/remote/device'
import { DamagedRecords } from '../agent-host/damaged-records'
import { tempFolder } from '../agent-host/testing/temp'
import { hasStoredHosts, loadStoredDevices } from '../main/remote-devices'
import { blockFileWrites, clearBlockedFileWrites } from '../main/testing/block-write'
import { DeviceStore } from './devices'
import { HostStore } from './hosts'

afterEach(() => {
  clearBlockedFileWrites()
  vi.useRealTimers()
})

const log = (): void => {}
async function peer(n: number) {
  const key = Buffer.alloc(32, n)
  return {
    id: await deviceId(key),
    publicKey: key.toString('base64'),
    name: 'Computer ' + n,
    platform: 'linux',
    kind: 'desktop',
    addedAt: 1,
    lastConnectedAt: null,
    version: '1',
    deviceName: 'Laptop',
    lastOnlineAt: null,
    addresses: [],
  }
}

async function setup() {
  const dir = await tempFolder('remote-damage-')
  const remote = join(dir, 'remote')
  await mkdir(remote)
  const ledger = new DamagedRecords(dir, log)
  await ledger.load()
  return { dir, remote, ledger }
}

it.each(['devices.json', 'damaged-devices.json'])(
  'does not restore a removed device when the outgoing owner cannot write %s',
  async (blocked) => {
    const { dir, remote } = await setup()
    const paired = await peer(1)
    const file = join(remote, 'devices.json')
    const ledger = join(remote, 'damaged-devices.json')
    const text = JSON.stringify({ version: 1, devices: [paired, null] })
    await writeFile(file, text)
    vi.useFakeTimers()
    const unblock = blockFileWrites(join(remote, blocked))
    const old = await loadStoredDevices(dir, log)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    expect(old.list().map(({ id }) => id)).toEqual([paired.id])
    await expect(old.release()).rejects.toThrow()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    expect(await readFile(file, 'utf8')).toBe(text)
    unblock()
    await old.release()
    expect(vi.getTimerCount()).toBe(0)
    vi.setSystemTime(Date.now() + 1000)
    const current = await DeviceStore.load(dir, log)
    expect(await current.remove(paired.id)).toBe(true)
    const saved = await readFile(ledger, 'utf8')
    expect(JSON.parse(await readFile(file, 'utf8')).devices).toEqual([])

    await vi.advanceTimersByTimeAsync(65_000)
    await old.release()
    const after = await DeviceStore.load(dir, log)
    expect(after.list()).toEqual([])
    expect(after.removedWithKey(Buffer.from(paired.publicKey, 'base64'))?.id).toBe(paired.id)
    expect(await readFile(ledger, 'utf8')).toBe(saved)
  },
)

it('keeps main edits writable while the activity file blocks handoff', async () => {
  const { dir, remote } = await setup()
  const paired = await peer(1)
  const file = join(remote, 'devices.json')
  await writeFile(file, JSON.stringify({ version: 1, devices: [paired] }))
  const old = await loadStoredDevices(dir, log)
  const unblock = blockFileWrites(join(remote, 'activity.json'))
  expect(await old.rename(paired.id, 'Updated')).toBe(true)
  await expect(old.release()).rejects.toThrow()
  unblock()
  expect(await old.remove(paired.id)).toBe(true)
  await old.release()
  expect((await DeviceStore.load(dir, log)).list()).toEqual([])
})

it('preserves a device read error if releasing its ledger also fails', async () => {
  const { dir, remote } = await setup()
  await mkdir(join(remote, 'devices.json'))
  const cleanup = vi
    .spyOn(DamagedRecords.prototype, 'release')
    .mockRejectedValueOnce(new Error('cleanup'))
  try {
    await expect(DeviceStore.load(dir, log)).rejects.toMatchObject({ code: 'EISDIR' })
    expect(cleanup).toHaveBeenCalled()
  } finally {
    cleanup.mockRestore()
  }
})

it('preserves an activity read error if releasing devices also fails', async () => {
  const { dir, remote } = await setup()
  await mkdir(join(remote, 'activity.json'))
  const cleanup = vi
    .spyOn(DeviceStore.prototype, 'release')
    .mockRejectedValueOnce(new Error('cleanup'))
  try {
    await expect(loadStoredDevices(dir, log)).rejects.toMatchObject({ code: 'EISDIR' })
    expect(cleanup).toHaveBeenCalled()
  } finally {
    cleanup.mockRestore()
  }
})

it('retires a device writer when loading activity fails first', async () => {
  const { dir, remote } = await setup()
  const paired = await peer(1)
  const file = join(remote, 'devices.json')
  await writeFile(file, JSON.stringify({ version: 1, devices: [paired, null] }))
  await mkdir(join(remote, 'activity.json'))
  vi.useFakeTimers()
  const unblock = blockFileWrites(file)
  const load = vi.spyOn(DeviceStore, 'load')
  try {
    await expect(loadStoredDevices(dir, log)).rejects.toMatchObject({ code: 'EISDIR' })
    const old = await load.mock.results[0]!.value
    unblock()
    const current = await DeviceStore.load(dir, log)
    expect(await current.remove(paired.id)).toBe(true)
    await vi.runOnlyPendingTimersAsync()
    await old.flush()
    const after = await DeviceStore.load(dir, log)
    expect(after.list()).toEqual([])
    expect(after.removedWithKey(Buffer.from(paired.publicKey, 'base64'))?.id).toBe(paired.id)
  } finally {
    load.mockRestore()
  }
})

it('writes pending device changes once and ignores later saves by the outgoing owner', async () => {
  const { dir, remote } = await setup()
  const paired = await peer(1)
  const file = join(remote, 'devices.json')
  await writeFile(file, JSON.stringify({ version: 1, devices: [paired] }))
  vi.useFakeTimers()
  const old = await DeviceStore.load(dir, log, () => 42)
  old.connected(paired.id)
  await old.release()
  const current = await DeviceStore.load(dir, log)
  expect(current.get(paired.id)?.lastConnectedAt).toBe(42)
  expect(await current.remove(paired.id)).toBe(true)
  old.connected(paired.id)
  await vi.advanceTimersByTimeAsync(1000)
  await old.flush()
  expect((await DeviceStore.load(dir, log)).list()).toEqual([])
})

it('drops the temporary host ledger writer after checking for stored hosts', async () => {
  const { dir, remote } = await setup()
  const ledger = join(remote, 'damaged-hosts.json')
  await writeFile(join(remote, 'hosts.json'), '{')
  vi.useFakeTimers()
  const unblock = blockFileWrites(ledger)
  await expect(hasStoredHosts(dir, log)).rejects.toThrow('cannot be read')
  unblock()
  expect(vi.getTimerCount()).toBe(0)
})

it('protects missing hosts while the replacement ledger is still unwritten', async () => {
  const { dir, remote } = await setup()
  const ledger = join(remote, 'damaged-hosts.json')
  await writeFile(ledger, '{')
  const unblock = blockFileWrites(ledger)
  const store = await HostStore.load(dir, log)
  try {
    expect(await DamagedRecords.hostIds(dir)).toBeNull()
  } finally {
    unblock()
    await store.release()
  }
  expect(await DamagedRecords.hostIds(dir)).toBeNull()
})

it.each(['devices', 'hosts'] as const)(
  'keeps the other %s and one original across owners',
  async (kind) => {
    const { dir, remote, ledger } = await setup()
    const [a, b, c] = await Promise.all([peer(1), peer(2), peer(3)])
    const text = JSON.stringify({ version: 1, [kind]: [a, { ...b, name: 0 }, c] }, null, 3)
    await writeFile(join(remote, kind + '.json'), text)
    const store =
      kind === 'devices' ? await loadStoredDevices(dir, log) : await HostStore.load(dir, log)
    expect(store.list().map((item) => item.id)).toEqual([a.id, c.id])
    await store.release()
    const again =
      kind === 'devices' ? await DeviceStore.load(dir, log) : await HostStore.load(dir, log)
    expect(again.list().map((item) => item.id)).toEqual([a.id, c.id])
    await again.flush()
    const copies = (await readdir(remote)).filter((name) => name.includes('.corrupt-'))
    expect(copies).toHaveLength(1)
    const backup = join(remote, String(copies[0]))
    expect(await readFile(backup, 'utf8')).toBe(text)
    expect(await ledger.take()).toEqual([{ kind, count: 1, backup }])
    await ledger.flush()
    const after = new DamagedRecords(dir, log)
    await after.load()
    expect(await after.take()).toEqual([])
  },
)

it.each(['devices', 'hosts'] as const)(
  'reports mismatched %s ids before rewriting',
  async (kind) => {
    const { dir, remote, ledger } = await setup()
    const wrong = { ...(await peer(1)), id: '0'.repeat(32) }
    const text = JSON.stringify({ version: 1, [kind]: [wrong] })
    await writeFile(join(remote, kind + '.json'), text)
    const store =
      kind === 'devices' ? await DeviceStore.load(dir, log) : await HostStore.load(dir, log)
    expect(store.list()).toEqual([])
    await store.flush()
    const notices = await ledger.take()
    expect(notices).toMatchObject([{ kind, count: 1 }])
    await ledger.flush()
    expect(await readFile(String(notices[0]?.backup), 'utf8')).toBe(text)
  },
)

it.each([{ removedAt: null }, { id: '0'.repeat(32) }, { id: null }])(
  'keeps a readable removed key denied despite %o, including after restart',
  async (bad) => {
    const { dir, remote, ledger } = await setup()
    const paired = await peer(1)
    const removed = await peer(2)
    const text = JSON.stringify({
      version: 1,
      devices: [paired],
      removed: [{ ...removed, removedAt: 7, ...bad }],
    })
    await writeFile(join(remote, 'devices.json'), text)
    for (const first of [true, false]) {
      const store = await DeviceStore.load(dir, log)
      const key = Buffer.from(removed.publicKey, 'base64')
      expect(store.withKey(key)).toBeNull()
      expect(store.removedWithKey(key)?.id).toBe(removed.id)
      expect(store.get(paired.id)?.name).toBe(paired.name)
      await store.flush()
      expect(await ledger.take()).toMatchObject(first ? [{ kind: 'devices', count: 1 }] : [])
      await ledger.flush()
    }
  },
)

it('keeps a revocation ahead of a conflicting live grant', async () => {
  const { dir, remote } = await setup()
  const paired = await peer(1)
  await writeFile(
    join(remote, 'devices.json'),
    JSON.stringify({
      version: 1,
      devices: [paired],
      removed: [{ ...paired, removedAt: 3 }],
    }),
  )
  const devices = await DeviceStore.load(dir, log)
  expect(devices.list()).toEqual([])
  expect(devices.withKey(Buffer.from(paired.publicKey, 'base64'))).toBeNull()
})

it('keeps one original for damaged and mismatched devices together', async () => {
  const { dir, remote, ledger } = await setup()
  const good = await peer(1)
  const text = JSON.stringify({
    version: 1,
    devices: [null, good, { ...(await peer(2)), id: good.id }],
  })
  await writeFile(join(remote, 'devices.json'), text)
  const devices = await DeviceStore.load(dir, log)
  expect(devices.list().map(({ id }) => id)).toEqual([good.id])
  const notices = (await Promise.all([ledger.take(), ledger.take()])).flat()
  expect(notices).toMatchObject([{ kind: 'devices', count: 2 }])
  expect(await readFile(String(notices[0]?.backup), 'utf8')).toBe(text)
  expect((await readdir(remote)).filter((name) => name.includes('.corrupt-'))).toHaveLength(1)
})

it.each(['devices', 'hosts'] as const)('leaves clean and newer %s files alone', async (kind) => {
  const { dir, remote, ledger } = await setup()
  const file = join(remote, kind + '.json')
  for (const version of [1, 999]) {
    const text = JSON.stringify({ version, [kind]: [await peer(1)] })
    await writeFile(file, text)
    const store =
      kind === 'devices' ? await DeviceStore.load(dir, log) : await HostStore.load(dir, log)
    expect(store.list()).toHaveLength(version === 1 ? 1 : 0)
    await store.flush()
    expect(await readFile(file, 'utf8')).toBe(text)
    expect(await ledger.take()).toEqual([])
    expect((await readdir(remote)).filter((name) => name.includes('.corrupt-'))).toEqual([])
  }
})

it('keeps a whole unreadable hosts file even with remote access off', async () => {
  const { dir, remote, ledger } = await setup()
  await writeFile(join(remote, 'hosts.json'), '{')
  await expect(hasStoredHosts(dir, log)).rejects.toThrow('cannot be read')
  const notices = await ledger.take()
  expect(notices).toMatchObject([{ kind: 'hosts', count: null }])
  expect(await readFile(String(notices[0]?.backup), 'utf8')).toBe('{')
  expect(await hasStoredHosts(dir, log)).toBe(false)
  expect(await ledger.take()).toEqual([])
})

it.each(['grant', 'readable removal', 'unknown removal', 'whole file'])(
  'only requires manual discovery for lost removals after %s damage',
  async (how) => {
    const { dir, remote } = await setup()
    const other = await peer(2)
    const grant = await peer(1)
    const text =
      how === 'whole file'
        ? '{'
        : JSON.stringify({
            version: 1,
            devices: [grant, ...(how === 'grant' ? [null] : [])],
            removed:
              how === 'readable removal'
                ? [{ ...other, removedAt: null }]
                : how === 'unknown removal'
                  ? [{ id: other.id, publicKey: '?' }]
                  : [],
          })
    await writeFile(join(remote, 'devices.json'), text)
    for (let pass = 0; pass < 2; pass++) {
      const devices = await DeviceStore.load(dir, log)
      expect(devices.requiresConfirmation).toBe(how === 'unknown removal' || how === 'whole file')
      expect(devices.get(other.id)).toBeNull()
      if (how === 'readable removal') {
        expect(devices.removedWithKey(Buffer.from(other.publicKey, 'base64'))?.id).toBe(other.id)
      }
    }
  },
)

it.each([false, true])('checks legacy copies for an unknown removal key (%s)', async (unknown) => {
  const { dir, remote } = await setup()
  const removed = unknown ? [{ publicKey: '?' }] : []
  await writeFile(
    join(remote, 'devices.json.corrupt-1700000000000.json'),
    JSON.stringify({
      version: 1,
      devices: [null],
      removed,
    }),
  )
  expect((await DeviceStore.load(dir, log)).requiresConfirmation).toBe(unknown)
})

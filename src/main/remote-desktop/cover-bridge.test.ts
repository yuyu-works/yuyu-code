import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { PrivacyScreen } from './privacy-screen'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  REMOTE_DESKTOP_CAPABILITIES,
} from '@shared/remote-desktop'
import type { ManagedNativeProcess } from '../native-plugins/host'
import { LocalRemoteDesktopPluginBridge } from './plugin-bridge'

const state = { ok: true, displays: [1, 5], inputBlocked: true }
const result = { type: 'rd.cover.result', ...state, imageFailed: false }

async function setup(supported = true, quitDelay = 0) {
  const socketDir = await mkdtemp(join(tmpdir(), 'rd-'))
  const written: { type: string; id: number }[] = []
  let stdout: (chunk: Uint8Array) => void = () => {}
  let exit: (code: number | null, signal: string | null) => void = () => {}
  const send = (value: object) => stdout(Buffer.from(JSON.stringify(value) + '\n'))
  const kill = vi.fn(() => exit(null, 'SIGKILL'))
  let stderr: (chunk: string) => void = () => {}
  const warn = vi.fn()
  const program: ManagedNativeProcess = {
    write(line) {
      const msg = JSON.parse(line)
      if (msg.type === 'kettu.handshake')
        send({ type: 'rd.ready', capabilities: supported ? ['screen.cover', 'input.clicks'] : [] })
      else if (msg.type === 'quit') {
        if (quitDelay) setTimeout(() => exit(0, null), quitDelay)
        else exit(0, null)
      } else written.push(msg)
    },
    onStdout(fn) {
      stdout = fn
    },
    onStderr(fn) {
      stderr = fn
    },
    onExit(fn) {
      exit = fn
    },
    kill,
  }
  const bridge = new LocalRemoteDesktopPluginBridge({
    socketDir,
    log: { warn, error: vi.fn(), info: vi.fn() },
    platform: 'darwin',
    spawnProcess: () => program,
  })
  onTestFinished(async () => {
    await bridge.dispose()
    await rm(socketDir, { recursive: true, force: true })
  })
  const ready = await bridge.ensureStarted('/fake/bin')
  return { written, send, kill, stderr, warn, ready, bridge, crash: () => exit(1, null) }
}

it('refreshes the cover channel on every ready and rejects outstanding requests on loss', async () => {
  const { bridge, send } = await setup(false)
  send({ type: 'rd.ready', capabilities: ['screen.cover'] })
  expect(bridge.cover).toBeDefined()
  const cover = bridge.cover!
  send({ type: 'rd.ready', capabilities: ['screen.cover'] })
  expect(bridge.cover).toBe(cover)
  const pending = Promise.allSettled([cover.set({ on: false }), cover.set({ on: false })])
  send({ type: 'rd.ready' })
  expect(bridge.cover).toBeUndefined()
  expect((await pending).map((r) => r.status)).toEqual(['rejected', 'rejected'])
  await expect(cover.set({ on: false })).rejects.toThrow()
})

it('withdraws a previously advertised cover channel', async () => {
  const { bridge, send } = await setup()
  send({ type: 'rd.ready', capabilities: [] })
  expect(bridge.cover).toBeUndefined()
})

it('redacts only echoed image paths across stderr chunks', async () => {
  const { bridge, send, written, stderr, warn } = await setup()
  const on = bridge.cover!.set({ on: true, image: '/private/photo.jpg', lockIfHostGone: false })
  send({ ...result, id: written[0]!.id })
  await on
  stderr('failed /private/ph')
  stderr('oto.jpg\nother warning\n')
  expect(warn.mock.calls.flat().join(' ')).toContain('failed [picture]')
  expect(warn.mock.calls.flat().join(' ')).toContain('other warning')
  expect(JSON.stringify(warn.mock.calls)).not.toContain('/private')
})

it('stops the same helper when a malformed release reply times out', async () => {
  const { bridge, send, written, kill } = await setup()
  vi.useFakeTimers()
  try {
    const screen = new PrivacyScreen(
      async () => bridge.cover,
      () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true, privacyScreen: true }),
      async () => ({
        locale: 'en',
        hint: 'preview',
        current: async () => null,
        choose: async () => null,
      }),
    )
    const done = screen.preview().catch(() => 'unexpected')
    await vi.advanceTimersByTimeAsync(0)
    send({ ...result, id: written[0]!.id })
    await vi.advanceTimersByTimeAsync(5000)
    send({ ...result, id: written[1]!.id, inputBlocked: 'false' })
    await vi.advanceTimersByTimeAsync(7999)
    expect(kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(written).toHaveLength(2)
    expect(kill).toHaveBeenCalledWith('SIGKILL')
    expect(await done).toBeUndefined()
    vi.useRealTimers()
    await bridge.ensureStarted('/fake/bin')
    vi.useFakeTimers()
    const again = screen.preview()
    await vi.advanceTimersByTimeAsync(0)
    send({ ...result, id: written[2]!.id })
    send({ type: 'rd.localInput', kind: 'press' })
    await vi.advanceTimersByTimeAsync(0)
    send({ ...result, id: written[3]!.id, displays: [], inputBlocked: false })
    await again
    expect(kill).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps screen.cover local and ignores malformed events and mismatched replies', async () => {
  const { bridge, ready, written, send } = await setup()
  expect(ready.capabilities).toEqual(['input.clicks'])
  expect(REMOTE_DESKTOP_CAPABILITIES).not.toContain('screen.cover')
  const cover = bridge.cover!
  const changed = vi.fn(),
    input = vi.fn()
  cover.onState(changed)
  cover.onLocalInput(input)
  const pending = cover.set({ on: true, hint: 'test', lockIfHostGone: false })
  const id = written[0]!.id
  expect(written).toEqual([{ type: 'rd.cover', id, on: true, hint: 'test', lockIfHostGone: false }])
  send({ type: 'rd.probe.result', id })
  for (const patch of [
    { ok: 'yes' },
    { inputBlocked: 1 },
    { displays: [null] },
    { imageFailed: 0 },
  ]) {
    send({ ...result, id, ...patch })
    send({ ...state, type: 'rd.cover.state', ...patch })
  }
  send({ ...result, id: String(id) })
  send({ type: 'rd.localInput', kind: 'scroll' })
  expect(changed).not.toHaveBeenCalled()
  expect(input).not.toHaveBeenCalled()
  send({ ...result, id, imageFailed: true })
  expect(await pending).toEqual({ ...state, imageFailed: true })
  send({ type: 'rd.cover.state', ...state })
  send({ type: 'rd.localInput', kind: 'move' })
  send({ type: 'rd.localInput', kind: 'press' })
  expect(changed).toHaveBeenCalledWith(state)
  expect(input.mock.calls).toEqual([['move'], ['press']])
  const off = cover.set({ on: false })
  expect(written[1]).toEqual({ type: 'rd.cover', id: id + 1, on: false })
  send({ ...result, id: id + 1, displays: [], inputBlocked: false })
  await off
})

it('does not send cover requests without a ready capability', async () => {
  const { bridge, send, written } = await setup(false)
  send({ type: 'rd.state', capabilities: ['screen.cover'] })
  expect(bridge.cover).toBeUndefined()
  expect(written).toEqual([])
})

it.each(['stop', 'crash'])('clears cover and all waiting requests on %s', async (reason) => {
  const { bridge, crash, written, send } = await setup()
  const cover = bridge.cover!
  const changed = vi.fn()
  cover.onState(changed)
  const pending = Promise.allSettled([
    cover.set({ on: true, lockIfHostGone: false }),
    cover.set({ on: false }),
  ])
  if (reason === 'stop') await bridge.stop()
  else crash()
  expect((await pending).map((x) => x.status)).toEqual(['rejected', 'rejected'])
  expect(changed).toHaveBeenCalledWith(null)
  send({ type: 'rd.ready', capabilities: ['screen.cover'] })
  expect(bridge.cover).toBeUndefined()
  await expect(cover.set({ on: false })).rejects.toThrow()
  expect(written).toHaveLength(2)
})

it.each([
  ['covered', 5000, false],
  ['covered', 15000, true],
  ['released', 5000, true],
  ['idle', 5000, true],
] as const)('allows the helper to lock on quit when %s (%i ms)', async (mode, delay, killed) => {
  const { bridge, send, written, kill } = await setup(true, delay)
  vi.useFakeTimers()
  try {
    const cover = bridge.cover!
    if (mode !== 'idle') {
      const on = cover.set({ on: true, lockIfHostGone: true })
      send({ ...result, id: written[0]!.id })
      await on
      if (mode === 'released') {
        const off = cover.set({ on: false })
        send({ ...result, id: written[1]!.id, displays: [], inputBlocked: false })
        await off
      }
    }
    const stop = bridge.stop()
    await vi.advanceTimersByTimeAsync(mode === 'covered' ? 11999 : 999)
    expect(kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(kill).toHaveBeenCalledTimes(killed ? 1 : 0)
    await stop
  } finally {
    vi.useRealTimers()
  }
})

it.each(['stop', 'exit', 'withdrawn'] as const)('identifies cover loss on %s', async (reason) => {
  const { bridge, send, crash } = await setup()
  const cover = bridge.cover!
  const ended = vi.fn()
  cover.onState(() => ended(cover.ended))
  if (reason === 'stop') await bridge.stop()
  else if (reason === 'exit') crash()
  else send({ type: 'rd.ready' })
  expect(ended).toHaveBeenCalledWith(reason)
})

it.each([
  ['partial cover', { ...result, ok: false, displays: [1] }],
  ['blocked input alone', { ...result, ok: false, displays: [] }],
  ['pending cover', null],
  ['timed out cover', null],
  ['cover following a late release', null],
] as const)('allows twelve seconds to lock on quit with a %s', async (mode, reply) => {
  const { bridge, send, written, kill } = await setup(true, 15000)
  vi.useFakeTimers()
  try {
    const previous =
      mode === 'cover following a late release' ? bridge.cover!.set({ on: false }) : null
    const on = bridge.cover!.set({ on: true, lockIfHostGone: true }).catch(() => null)
    if (previous) {
      send({ ...result, id: written[0]!.id, displays: [], inputBlocked: false })
      await previous
    }
    if (mode === 'timed out cover') await vi.advanceTimersByTimeAsync(10000)
    if (reply) {
      send({ ...reply, id: written[0]!.id })
      await on
    }
    const stop = bridge.stop()
    await vi.advanceTimersByTimeAsync(11999)
    expect(kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(kill).toHaveBeenCalledOnce()
    await Promise.all([on, stop])
  } finally {
    vi.useRealTimers()
  }
})

it('keeps capture pause support private to the running Mac helper', async () => {
  const { bridge, send, crash } = await setup(false)
  expect(bridge.capturePause).toBe(false)
  send({ type: 'rd.ready', capabilities: ['capture.pause', 'input.clicks'] })
  expect(bridge.capturePause).toBe(true)
  expect(bridge.state.capabilities).toEqual(['input.clicks'])
  send({ type: 'rd.ready' })
  expect(bridge.capturePause).toBe(false)
  send({ type: 'rd.ready', capabilities: ['capture.pause'] })
  crash()
  expect(bridge.capturePause).toBe(false)
})

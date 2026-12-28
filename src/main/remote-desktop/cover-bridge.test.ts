import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { REMOTE_DESKTOP_CAPABILITIES } from '@shared/remote-desktop'
import type { ManagedNativeProcess } from '../native-plugins/host'
import { LocalRemoteDesktopPluginBridge } from './plugin-bridge'

const state = { ok: true, displays: [1, 5], inputBlocked: true }
const result = { type: 'rd.cover.result', ...state, imageFailed: false }

async function setup(supported = true) {
  const socketDir = await mkdtemp(join(tmpdir(), 'rd-'))
  const written: { type: string; id: number }[] = []
  let stdout: (chunk: Uint8Array) => void = () => {}
  let exit: (code: number | null, signal: string | null) => void = () => {}
  const send = (value: object) => stdout(Buffer.from(JSON.stringify(value) + '\n'))
  const program: ManagedNativeProcess = {
    write(line) {
      const msg = JSON.parse(line)
      if (msg.type === 'kettu.handshake')
        send({ type: 'rd.ready', capabilities: supported ? ['screen.cover', 'input.clicks'] : [] })
      else if (msg.type === 'quit') exit(0, null)
      else written.push(msg)
    },
    onStdout(fn) {
      stdout = fn
    },
    onStderr() {},
    onExit(fn) {
      exit = fn
    },
    kill() {
      exit(null, 'SIGKILL')
    },
  }
  const bridge = new LocalRemoteDesktopPluginBridge({
    socketDir,
    platform: 'darwin',
    spawnProcess: () => program,
  })
  onTestFinished(async () => {
    await bridge.dispose()
    await rm(socketDir, { recursive: true, force: true })
  })
  const ready = await bridge.ensureStarted('/fake/bin')
  return { written, send, ready, bridge, crash: () => exit(1, null) }
}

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

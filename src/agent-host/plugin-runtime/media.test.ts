import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PluginCallError } from '@shared/plugin-host'
import { MEDIA_LIMITS, type ProcessedImage } from '@shared/plugin-media'
import { MediaParser } from './media-parser'
import { PluginMedia, type MediaOrigin } from './media'

const remote = { pluginId: 'photo', portId: 'paired', instance: 'page' }
const local = { ...remote, portId: 'window' }
const pixel = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)
const parsed: ProcessedImage = {
  mime: 'image/png',
  width: 1,
  height: 1,
  data: pixel,
  thumbnail: pixel,
}
const denied = { code: 'permission_denied' }

function fixture() {
  const state = { now: 0, generation: 1, granted: true, device: 'phone' }
  const parse = vi.fn(async (): Promise<ProcessedImage | null> => parsed)
  const media = new PluginMedia({
    now: () => state.now,
    device: (port) => (port === 'window' ? null : port === 'new' ? 'phone' : state.device),
    generation: () => (state.granted ? state.generation : null),
    parse,
  })
  function allow(origin: MediaOrigin = remote) {
    media.setImportGrant(origin.pluginId, state.device, true)
  }
  return { media, allow, state, parse }
}

describe('paired plugin image import', () => {
  it('requires an independent device grant before signing or pulling any bytes', async () => {
    const { media, state, allow } = fixture()
    expect(() => media.issue(remote, [1])).toThrowError(expect.objectContaining(denied))
    allow()
    const { ticket } = media.issue(remote, [1])
    const pull = vi.fn(async () => Uint8Array.of(1))
    media.setImportGrant(remote.pluginId, state.device, false)
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    allow()
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    expect(pull).not.toHaveBeenCalled()
  })

  it('binds a single transfer to the host, installation, page, device and connection', async () => {
    const { media, state, allow } = fixture()
    allow()
    const { ticket } = media.issue(remote, [1])
    const pull = vi.fn(async () => Uint8Array.of(1))
    const other = fixture()
    other.allow()
    await expect(other.media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    for (const origin of [
      local,
      { ...remote, portId: 'new' },
      { ...remote, pluginId: 'other' },
      { ...remote, instance: 'other' },
    ]) {
      await expect(media.receive(origin, ticket, pull)).rejects.toMatchObject(denied)
    }
    state.device = 'other'
    allow()
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    state.device = 'phone'
    await expect(media.receive(remote, ticket + 'x', pull)).rejects.toMatchObject(denied)
    expect(pull).not.toHaveBeenCalled()
    const first = media.receive(remote, ticket, pull)
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    await expect(first).resolves.toHaveLength(1)
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    expect(pull).toHaveBeenCalledTimes(1)
  })

  it('expires grants before the first chunk and during an outstanding read', async () => {
    const { media, state, allow, parse } = fixture()
    allow()
    const expired = media.issue(remote, [1])
    state.now = expired.expiresAt
    const pull = vi.fn(async () => Uint8Array.of(1))
    await expect(media.receive(remote, expired.ticket, pull)).rejects.toMatchObject(denied)
    expect(pull).not.toHaveBeenCalled()
    const next = media.issue(remote, [2])
    await expect(
      media.receive(remote, next.ticket, async () => {
        state.now = next.expiresAt
        return Uint8Array.of(1)
      }),
    ).rejects.toMatchObject(denied)
    expect(parse).not.toHaveBeenCalled()
  })

  it('enforces item, file, batch and chunk limits, even when the caller mutates sizes', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const { fileBytes, chunkBytes } = MEDIA_LIMITS
    for (const sizes of [
      [],
      [0],
      [-1],
      [NaN],
      [1.5],
      [fileBytes + 1],
      Array(15).fill(1),
      Array(4).fill(fileBytes),
    ]) {
      expect(() => media.issue(remote, sizes)).toThrow()
    }
    for (const [bytes, chunk] of [
      [2, 0],
      [2, 3],
      [chunkBytes + 1, chunkBytes + 1],
    ] as const) {
      const sizes = [bytes]
      const { ticket } = media.issue(remote, sizes)
      sizes[0] = chunk
      const pull = vi.fn(async () => new Uint8Array(chunk))
      await expect(media.receive(remote, ticket, pull)).rejects.toThrow()
      await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
      expect(pull).toHaveBeenCalledTimes(1)
    }
    expect(parse).not.toHaveBeenCalled()
  })

  it('pulls in order with backpressure and rejects a cumulative overrun', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const { ticket } = media.issue(remote, [2, 3])
    const pull = vi.fn(async () => Uint8Array.of(1, 2))
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject({ code: 'too_large' })
    expect(pull.mock.calls.map((args) => args.slice(0, 3))).toEqual([
      [0, 0, 2],
      [1, 0, 3],
      [1, 2, 1],
    ])
    expect(parse).toHaveBeenCalledTimes(1)
  })

  it('releases a stalled read on disconnect without waiting for another chunk', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const { ticket } = media.issue(remote, [1])
    const entered = Promise.withResolvers<void>()
    const blocked = Promise.withResolvers<Uint8Array>()
    const transfer = media.receive(remote, ticket, async () => {
      entered.resolve()
      return blocked.promise
    })
    await entered.promise
    media.portClosed(remote.portId)
    try {
      const outcome = await Promise.race([
        transfer.catch((error: PluginCallError) => error.code),
        new Promise<string>((resolve) => setImmediate(() => resolve('still waiting'))),
      ])
      expect(outcome).toBe('permission_denied')
      expect(parse).not.toHaveBeenCalled()
    } finally {
      blocked.resolve(Uint8Array.of(1))
      await transfer.catch(() => {})
    }
  })

  it('handles two large images without interleaving their blocks', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const size = 3 * 1024 * 1024
    const { ticket } = media.issue(remote, [size, size])
    const seen = [0, 0]
    const result = await media.receive(remote, ticket, async (index, offset, limit) => {
      expect(index).toBe(seen[0] === size ? 1 : 0)
      expect(offset).toBe(seen[index])
      expect(limit).toBe(MEDIA_LIMITS.chunkBytes)
      seen[index] = offset + limit
      return new Uint8Array(limit).fill(index + 1)
    })
    expect(seen).toEqual([size, size])
    expect(result).toHaveLength(2)
    expect(parse).toHaveBeenCalledTimes(2)
    media.clear()
  })

  it('stops on revocation, disconnect, page close or reload while reading', async () => {
    for (const reason of ['grant', 'port', 'page', 'reload', 'permission']) {
      const { media, allow, state, parse } = fixture()
      allow()
      const { ticket } = media.issue(remote, [2])
      const pull = vi.fn(async () => {
        if (reason === 'grant') media.setImportGrant(remote.pluginId, state.device, false)
        if (reason === 'port') media.portClosed(remote.portId)
        if (reason === 'page') media.close(remote)
        if (reason === 'reload') state.generation++
        if (reason === 'permission') state.granted = false
        return Uint8Array.of(1)
      })
      await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
      expect(pull).toHaveBeenCalledTimes(1)
      expect(parse).not.toHaveBeenCalled()
    }
  })
})

describe('temporary plugin media', () => {
  it('cancels a pending decoder and ignores late results', async () => {
    const requests: { type: string; id: string }[] = []
    const parser = new MediaParser((message) => {
      if (message.type === 'host:plugin-media-parse' || message.type === 'host:plugin-media-cancel')
        requests.push({ type: message.type, id: message.id })
    })
    const controller = new AbortController()
    const first = parser.parse(pixel, controller.signal)
    controller.abort()
    await expect(first).resolves.toBeNull()
    expect(requests[1]).toEqual({ type: 'host:plugin-media-cancel', id: requests[0]!.id })
    const next = parser.parse(pixel, new AbortController().signal)
    parser.finish(requests[0]!.id, parsed)
    parser.finish(requests[2]!.id, null)
    await expect(next).resolves.toBeNull()
  })

  it('limits outstanding transfers and frees reservations on disconnect', () => {
    const { media, allow } = fixture()
    allow()
    media.issue(remote, [1])
    media.issue(remote, [1])
    expect(() => media.issue(remote, [1])).toThrowError(expect.objectContaining({ code: 'busy' }))
    media.portClosed(remote.portId)
    expect(media.issue({ ...remote, portId: 'new' }, [1])).toHaveProperty('ticket')
    media.clear()
  })

  it('keeps user files and previous references intact across a parser crash', async () => {
    const { media, parse } = fixture()
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'media-'))
    const file = join(dir, 'original')
    try {
      await writeFile(file, pixel)
      const [item] = await media.pick(local, [file])
      expect(item).toEqual({
        ref: expect.any(String),
        expiresAt: 900000,
        bytes: pixel.length,
        width: 1,
        height: 1,
        mime: 'image/png',
      })
      parse.mockResolvedValueOnce(parsed).mockResolvedValueOnce(null)
      await expect(media.pick(local, [file, file])).rejects.toMatchObject({ code: 'unavailable' })
      expect(await readFile(file)).toEqual(Buffer.from(pixel))
      expect(media.describe(local, [item!.ref])).toEqual([item])
      expect(media.open(local, item!.ref).data).toEqual(pixel)
      await expect(media.pick(local, [dir])).rejects.toThrow()
      if (process.platform !== 'win32') {
        const link = join(dir, 'link')
        await symlink(file, link)
        await expect(media.pick(local, [link])).rejects.toThrow()
      }
      expect(parse).toHaveBeenCalledTimes(3)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not accept a local path from a paired device or expose raw bytes to scripts', async () => {
    const { media, allow, state } = fixture()
    allow()
    await expect(media.pick(remote, ['/unknown'])).rejects.toMatchObject(denied)
    const [item] = await media.pick(local, [pixel])
    const refs = [item!.ref]
    expect(() => media.describe(remote, refs)).toThrow()
    expect(() => media.release({ ...local, instance: 'another' }, refs)).toThrow()
    expect(() => media.describe(local, ['pf_old'])).toThrow()
    media.open(local, item!.ref).data.fill(0)
    expect(media.open(local, item!.ref).data[0]).toBe(137)
    state.now = item!.expiresAt
    expect(() => media.describe(local, refs)).toThrow()
  })

  it('permits one job snapshot after page close but never after revocation or cancellation', async () => {
    const { media, allow } = fixture()
    allow()
    for (const outcome of ['confirmed', 'cancelled', 'revoked']) {
      const { ticket } = media.issue(remote, [1])
      const [item] = await media.receive(remote, ticket, async () => Uint8Array.of(42))
      const refs = [item!.ref]
      media.pin(remote, refs, outcome)
      media.close(remote)
      expect(() => media.describe(remote, refs)).toThrow()
      expect(() => media.take(local, outcome)).toThrow()
      if (outcome === 'confirmed') expect(media.take(remote, outcome)[0]!.data).toEqual(pixel)
      if (outcome === 'cancelled') media.unpin(outcome)
      if (outcome === 'revoked') media.setImportGrant(remote.pluginId, 'phone', false)
      expect(() => media.take(remote, outcome)).toThrow()
    }
  })

  it('rechecks authority after processing and invalidates references on release', async () => {
    const { media, state, parse } = fixture()
    const [item] = await media.pick(local, [pixel])
    media.release(local, [item!.ref])
    expect(() => media.open(local, item!.ref)).toThrow()
    parse.mockImplementationOnce(async () => {
      state.granted = false
      return parsed
    })
    await expect(media.pick(local, [pixel])).rejects.toMatchObject(denied)
  })
})

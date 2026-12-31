import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, readFile, writeFile, mkdir, symlink, readdir, utimes, rm } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { ClipboardShare } from './clipboard'
import { FileShelf, HostClipboardFiles, PageFiles } from './clipboard-files'
import { ViewerClipboard, type ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import { ClipTransfer } from '@shared/remote-desktop-clip'
import { parseFileOffer, type FileStatus, type FileGrant } from '@shared/remote-desktop-files'
import { grantFiles, resolveFiles, fileStillSelected } from '../../remote-host/clipboard-files'
import type { RemoteHost } from '../remote-host'
import { reportClipboardTransfer } from './clipboard-transfers'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'rd-clip-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const download = join(root, 'download')
  await mkdir(download)
  const marks: string[] = []
  const written: string[][] = []
  const opened: string[] = []
  const system = {
    read: async () => [] as string[],
    write: async (paths: string[]) => {
      written.push(paths)
    },
    mark: async (file: string) => {
      marks.push(file)
    },
    show: (file: string) => {
      opened.push(file)
    },
    data: () => root,
    downloads: () => download,
  }
  const shelf = new FileShelf(system)
  return { root, download, marks, written, opened, shelf, system }
}
describe('desktop clipboard files', () => {
  it.each(['missing', 'mark', 'disk', 'cancel'] as const)(
    'publishes a complete download batch without overwriting on %s',
    async (mode) => {
      const f = await fixture()
      const offer = { kind: 'files' as const, count: 2, names: ['a.txt', 'b.txt'], total: 2 }
      const paths = await f.shelf.stage(offer)
      await Promise.all(paths.map((p) => writeFile(p, 'x')))
      if (mode === 'missing') await rm(f.download, { recursive: true })
      else await writeFile(join(f.download, 'a.txt'), 'keep')
      let current = true
      const mark = f.system.mark
      f.system.mark = async (p) => {
        await mark(p)
        expect.soft(offer.names).not.toContain(basename(p))
        if (mode === 'cancel') current = false
        if (f.marks.length === 2 && (mode === 'mark' || mode === 'disk'))
          throw Object.assign(new Error('mark failed'), {
            code: mode === 'disk' ? 'ENOSPC' : 'EACCES',
          })
      }
      const finish = () => f.shelf.finish(paths, offer, true, () => current)
      if (mode === 'missing') {
        expect((await finish()).map((p) => basename(p))).toEqual(offer.names)
      } else {
        await expect(finish()).rejects.toThrow()
        expect.soft(await readdir(f.download)).toEqual(['a.txt'])
        current = true
        f.system.mark = mark
        expect((await finish()).map((p) => basename(p))).toEqual(['a (1).txt', 'b.txt'])
        expect(await readFile(join(f.download, 'a.txt'), 'utf8')).toBe('keep')
      }
      expect((await readdir(f.download)).sort()).toEqual(
        mode === 'missing' ? offer.names : ['a (1).txt', 'a.txt', 'b.txt'],
      )
    },
  )

  it.each(['size', 'mtime'] as const)(
    'checks each queued source again for a change in %s',
    async (change) => {
      const f = await fixture()
      const paths = ['a', 'b'].map((name) => join(f.root, name))
      await Promise.all(paths.map((p) => writeFile(p, 'x')))
      const jobs: string[] = []
      const page = new PageFiles(f.shelf, {
        startFileTransfer({ transferId, op }) {
          jobs.push(op.name)
          void (async () => {
            if (change === 'size') await writeFile(paths[1]!, 'changed')
            else await utimes(paths[1]!, 0, 0)
            reportClipboardTransfer({ id: transferId, state: 'done' })
          })()
          return true
        },
        cancelFileTransfer() {},
      })
      const selected = await page.request(1, { op: 'inspect', hostId: 'h' }, paths)
      if (!selected || typeof selected === 'string' || !('source' in selected))
        throw Error('No source')
      const result = await page.request(1, {
        op: 'transfer',
        hostId: 'h',
        token: 'b'.repeat(32),
        ...selected,
      })
      expect.soft(jobs).toEqual(['a'])
      expect(result).toMatchObject({ failure: 'changed' })
    },
  )
  it('keeps a recent selection usable if an older inspection finishes last', async () => {
    const f = await fixture()
    const first = join(f.root, 'first'),
      second = join(f.root, 'second')
    await Promise.all([writeFile(first, 'x'), writeFile(second, 'y')])
    const old = Promise.withResolvers<string[]>()
    f.system.read = () => old.promise
    const page = new PageFiles(f.shelf, {
      startFileTransfer({ transferId }) {
        reportClipboardTransfer({ id: transferId, state: 'done' })
        return true
      },
      cancelFileTransfer() {},
    })
    const inspect = { op: 'inspect' as const, hostId: 'h' }
    const slow = page.request(1, inspect)
    const selection = await page.request(1, inspect, [second])
    old.resolve([first])
    await slow
    if (!selection || typeof selection === 'string' || !('source' in selection))
      throw Error('No selection')
    try {
      expect(
        await page.request(1, { op: 'transfer', hostId: 'h', token: 'd'.repeat(32), ...selection }),
      ).toBe('done')
    } finally {
      page.close(1)
    }
  })
  it('ends an unrecoverable disk error without waiting for cancellation', async () => {
    const f = await fixture()
    const page = new PageFiles(f.shelf, {
      startFileTransfer({ transferId }) {
        reportClipboardTransfer({ id: transferId, state: 'error', failure: 'disk_full' })
        return true
      },
      cancelFileTransfer() {},
    })
    const token = 'f'.repeat(32)
    const task = page.request(1, {
      op: 'transfer',
      hostId: 'h',
      token,
      offer: { kind: 'files', names: ['a'], count: 1, total: 3 },
    })
    try {
      const result = await Promise.race([task, new Promise((resolve) => setTimeout(resolve, 300))])
      expect(result).toMatchObject({ failure: 'disk_full' })
    } finally {
      await page.request(1, { op: 'cancel', token })
      await task.catch(() => {})
    }
  })

  it('tells the viewer about folders and never starts a transfer', async () => {
    const say = vi.fn()
    const client = new ViewerClipboard({
      own: {
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        files: async () => 'folder',
      },
      hostId: 'h',
      send() {},
      type() {},
      fileAction() {},
      say,
    })
    const send = vi.fn(async () => {})
    client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, send)
    await client.pasteFiles()
    expect(say).toHaveBeenCalledWith({ kind: 'folder' })
    expect(send).not.toHaveBeenCalled()
  })
  it('asks again with the updated total before restarting a changed selection', async () => {
    const notices: (ClipboardNotice | null)[] = []
    const sent: Uint8Array[] = []
    const offer = { kind: 'files' as const, count: 1, names: ['growing.mov'], total: 1 }
    const total = 500 * 1024 * 1024 + 1
    const client = new ViewerClipboard({
      hostId: 'host',
      own: {
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        files: async (r) =>
          r.op === 'inspect'
            ? { offer, source: 'first' }
            : r.op === 'transfer'
              ? { failure: 'changed', updated: { source: 'next', offer: { ...offer, total } } }
              : null,
      },
      send() {},
      type() {},
      fileAction() {},
      say: (n) => notices.push(n),
    })
    client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, async (_, frame) => {
      if (frame[1] === 1) sent.push(frame)
    })
    await client.pasteFiles()
    client.fileStatus({ type: 'clipboard.files', id: 1, status: 'ready', token: 'c'.repeat(32) })
    await vi.waitFor(() => expect(notices.at(-1)).toMatchObject({ kind: 'confirmFiles', total }))
    expect(sent).toHaveLength(1)
    const ask = notices.at(-1)
    if (ask?.kind === 'confirmFiles') {
      ask.accept()
      ask.accept()
    }
    expect(sent).toHaveLength(2)
    client.reset()
  })

  it('keeps a disconnected job until the transfer list retries it', async () => {
    const f = await fixture()
    const file = join(f.root, 'save')
    await writeFile(file, 'ok')
    f.system.read = async () => [file]
    const started = Promise.withResolvers<string>()
    const page = new PageFiles(f.shelf, {
      startFileTransfer({ transferId }) {
        started.resolve(transferId)
        return true
      },
      cancelFileTransfer() {},
    })
    const selection = await page.request(1, { op: 'inspect', hostId: 'host' })
    if (!selection || typeof selection === 'string' || !('source' in selection))
      throw new Error('No files')
    const task = page
      .request(1, { op: 'transfer', hostId: 'host', token: 'e'.repeat(32), ...selection })
      .catch(() => 'failed')
    const id = await started.promise
    reportClipboardTransfer({ id, state: 'error', failure: 'connection_lost' })
    reportClipboardTransfer({ id, state: 'running' })
    reportClipboardTransfer({ id, state: 'done' })
    expect(await task).toBe('done')
    await page.request(1, { op: 'settle', token: 'e'.repeat(32), success: true })
  })
  it('retries a disconnected paste in place without restarting its batch', async () => {
    const f = await fixture()
    const file = join(f.root, 'source')
    await writeFile(file, 'x')
    f.system.read = async () => [file]
    const start = vi.fn(({ transferId: id }: { transferId: string }) => {
      reportClipboardTransfer({ id, state: 'error', failure: 'unreachable' })
      return true
    })
    const retry = vi.fn((id: string) => {
      reportClipboardTransfer({ id, state: 'running' })
      reportClipboardTransfer({ id, state: 'done' })
      return true
    })
    const cancel = vi.fn()
    const page = new PageFiles(f.shelf, {
      startFileTransfer: start,
      retryFileTransfer: retry,
      cancelFileTransfer: cancel,
    })
    const notices: (ClipboardNotice | null)[] = []
    const actions: unknown[] = []
    const client = new ViewerClipboard({
      hostId: 'h',
      own: {
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        files: (request, drop, progress) => page.request(1, request, drop as string[], progress),
      },
      send() {},
      type() {},
      fileAction: (m) => actions.push(m),
      say: (n) => notices.push(n),
    })
    client.lane({ type: 'clip', open: true, viewerId: 'v', files: true }, async () => {})
    await client.pasteFiles()
    const token = 'c'.repeat(32)
    client.fileStatus({ type: 'clipboard.files', id: 1, status: 'ready', token })
    await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe('fileRetry'))
    await page.request(2, { op: 'retry', token })
    expect(retry).not.toHaveBeenCalled()
    const notice = notices.at(-1)
    if (notice?.kind === 'fileRetry') {
      notice.retry()
      notice.retry()
    }
    await vi.waitFor(() =>
      expect(actions).toEqual([{ type: 'clipboard.files', id: 1, action: 'done' }]),
    )
    expect(start).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledExactlyOnceWith(start.mock.calls[0]![0].transferId)
    expect(cancel).not.toHaveBeenCalled()
    client.fileStatus({ type: 'clipboard.files', id: 1, status: 'done' })
    expect(notices.at(-1)).toBeNull()
    client.reset()
  })
  it('only rolls back files still belonging to this download if clipboard commit fails', async () => {
    const f = await fixture()
    const offer = { kind: 'files' as const, count: 2, names: ['a', 'b'], total: 2 }
    const page = new PageFiles(f.shelf, {
      startFileTransfer({ transferId, op }) {
        if (op.kind !== 'pull-file') throw Error('Unexpected operation')
        void writeFile(op.destPath, 'x').then(() =>
          reportClipboardTransfer({ id: transferId, state: 'done' }),
        )
        return true
      },
      cancelFileTransfer() {},
    })
    f.system.write = async (paths) => {
      await rm(paths[0]!)
      await writeFile(paths[0]!, 'other')
      throw Object.assign(new Error('Write failed'), { code: 'ENOSPC' })
    }
    const result = await page
      .request(1, { op: 'transfer', token: '2'.repeat(32), offer, hostId: 'h' })
      .catch(() => 'failed')
    expect.soft(result).toMatchObject({ failure: 'disk_full' })
    expect.soft(await readdir(f.download)).toEqual(['a'])
    expect(await readFile(join(f.download, 'a'), 'utf8')).toBe('other')
  })

  it('uses the first file read as a baseline and prompts once per new copy of the same item', async () => {
    const f = await fixture()
    const path = join(f.root, 'test.txt')
    await writeFile(path, 'text')
    const delay = Promise.withResolvers<string[]>()
    f.system.read = vi.fn(async () => [path]).mockReturnValueOnce(delay.promise)
    let stamp = 1
    const offered: Uint8Array[] = []
    const files = new HostClipboardFiles(f.shelf, {
      active: () => true,
      sequence: async () => stamp,
      deliver: vi.fn(),
      grant() {},
      status() {},
    })
    const link = new ClipTransfer({
      write: async (packet) => {
        if (packet[1] === 1) offered.push(packet)
      },
      files,
      image: async () => {},
    })
    const clip = { link, files, aim() {}, start() {}, close() {}, picture() {}, blur() {} }
    const board = {
      read: async () => ({ kind: 'none' as const }),
      write: async () => {},
      sequence: async () => stamp,
    }
    const share = new ClipboardShare(board, vi.fn())
    const peer = { viewerId: 'x', clip: () => clip, send: vi.fn() }
    share.follow(peer)
    onTestFinished(() => {
      share.follow(null)
      link.close()
    })
    const poll = () => share['look'](peer, true)
    await poll()
    expect.soft(offered).toHaveLength(0)
    stamp++
    const late = poll()
    await vi.waitFor(() => expect(f.system.read).toHaveBeenCalledOnce())
    await poll()
    delay.resolve([path])
    await late
    link.cancel()
    await poll()
    expect.soft(offered).toHaveLength(1)
    stamp++
    await poll()
    await poll()
    expect(offered).toHaveLength(2)
  })
  it('preserves an unconsumed text while file reads race and resends it after a file copy', async () => {
    const f = await fixture()
    const path = join(f.root, 'test.txt')
    await writeFile(path, 'text')
    const wait = Promise.withResolvers<string[]>()
    let delayed = false
    let stamp = 1
    let text = ''
    f.system.read = async () => {
      if (stamp === 2 && !delayed) {
        delayed = true
        return wait.promise
      }
      return stamp === 3 ? [path] : []
    }
    const files = new HostClipboardFiles(f.shelf, {
      active: () => true,
      sequence: async () => stamp,
      deliver: vi.fn(),
      grant() {},
      status() {},
    })
    const link = new ClipTransfer({ write: async () => {}, files, image: async () => {} })
    const clip = { link, files, aim() {}, start() {}, close() {}, picture() {}, blur() {} }
    const board = {
      read: async () => (text ? { kind: 'text' as const, text } : { kind: 'none' as const }),
      write: async () => {},
      sequence: async () => stamp,
    }
    const share = new ClipboardShare(board, vi.fn())
    const sent: unknown[] = []
    const peer = {
      viewerId: 'x',
      clip: () => clip,
      send: (message: unknown) => void sent.push(message),
    }
    share.follow(peer)
    onTestFinished(() => {
      share.follow(null)
      link.close()
    })
    const poll = () => share['look'](peer, true)
    await poll()
    text = 'A'
    stamp++
    const first = poll()
    await new Promise((resolve) => setImmediate(resolve))
    await poll()
    wait.resolve([])
    await first
    await poll()
    expect.soft(sent).toHaveLength(1)
    text = ''
    stamp++
    await poll()
    text = 'A'
    stamp++
    await poll()
    expect(sent).toEqual([
      expect.objectContaining({ text: 'A' }),
      expect.objectContaining({ text: 'A' }),
    ])
  })
  it('cleans only old owned batches without following links', async () => {
    const { shelf, root } = await fixture()
    const expired = await shelf.batch(),
      recent = await shelf.batch()
    const unrelated = join(root, 'untouched')
    await mkdir(unrelated)
    await writeFile(join(unrelated, 'keep'), 'ok')
    await symlink(unrelated, join(expired, 'alias'))
    const old = new Date(Date.UTC(2021, 0, 2))
    await utimes(expired, old, old)
    await shelf.clean()
    expect(await readFile(join(unrelated, 'keep'), 'utf8')).toBe('ok')
    expect(await readdir(recent)).toEqual([])
    await expect(readdir(expired)).rejects.toThrow()
  })
  it('rejects folders, symlinks, bad names and mismatched offers', async () => {
    const { shelf, root, download } = await fixture()
    const alias = join(root, 'link')
    await symlink(download, alias)
    for (const path of [download, alias]) expect(await shelf.inspect([path])).toBe('folder')
    for (const name of ['..', '/tmp/file', 'a/b', 'a\\b', 'CON', 'bad:ext'])
      expect(parseFileOffer({ kind: 'files', count: 1, names: [name], total: 1 })).toBeNull()
    expect(parseFileOffer({ kind: 'files', count: 2, names: ['a'], total: 1 })).toBeNull()
  })
  it('limits path grants to the device, direction, filename and lifetime of a transfer', () => {
    const token = 'a'.repeat(32)
    const path = 'rd-clip:' + token + ':0'
    const drop = grantFiles('a', { token, paths: ['/owned/a'], direction: 'download' })
    expect(resolveFiles('b', { op: 'pull-file', path })).toBeNull()
    expect(resolveFiles('a', { op: 'push-file', targetDir: path, filename: 'a' })).toBeNull()
    expect(resolveFiles('a', { op: 'hash-file', path })?.path).toBe('/owned/a')
    drop()
    expect(resolveFiles('a', { op: 'pull-file', path })).toBeNull()
  })
  it.each(['paste', 'moved', 'drop', 'take', 'revoked', 'full', 'changed'] as const)(
    'runs %s through the transfer list with no path in the offer',
    async (mode) => {
      const f = await fixture()
      const file = join(f.root, 'photo #1.png')
      await writeFile(file, 'data')
      await writeFile(join(f.download, basename(file)), 'old')
      f.system.read = async () => [file]
      if (mode === 'full')
        f.system.mark = async () => {
          throw Object.assign(Error(file), { code: 'ENOSPC' })
        }
      const reveal = vi.fn()
      const jobs: unknown[] = []
      const statuses: FileStatus[] = []
      const notices: (ClipboardNotice | null)[] = []
      const packets: string[] = []
      let active = true,
        focus = true,
        pastes = 0
      let revoke: (() => void) | undefined
      const barrier = Promise.withResolvers<void>()
      const remote = {
        startFileTransfer: ({ op, transferId }: Parameters<RemoteHost['startFileTransfer']>[0]) => {
          jobs.push(op)
          void barrier.promise.then(async () => {
            if (!active) return
            const resolved = resolveFiles('device', { op: op.kind, ...op })
            if (!resolved) throw new Error('No grant')
            if (!(await fileStillSelected(resolved))) {
              reportClipboardTransfer({ id: transferId, state: 'error', failure: 'changed' })
              return
            }
            if (op.kind === 'push-file')
              await writeFile(
                join(String(resolved.targetDir), op.filename!),
                await readFile(op.localPath),
              )
            if (op.kind === 'pull-file')
              await writeFile(op.destPath, await readFile(String(resolved.path)))
            reportClipboardTransfer({ id: transferId, state: 'done' }, reveal)
          })
          return true
        },
        cancelFileTransfer: vi.fn(),
      }
      const page = new PageFiles(f.shelf, remote)
      const sendText = vi.fn()
      const client = new ViewerClipboard({
        own: {
          read: async () => ({ kind: 'text', text: 'A' }),
          write: async () => {},
          files: async (request, drop) => page.request(1, request, drop as string[]),
        },
        hostId: 'host',
        send: sendText,
        type() {},
        say: (n) => notices.push(n),
        fileAction: (m) => host.action(m),
      })
      const host = new HostClipboardFiles(f.shelf, {
        active: () => active,
        grant: (g?: FileGrant) => {
          revoke?.()
          if (g) revoke = grantFiles('device', g)
        },
        status: (s) => {
          statuses.push(s)
          client.fileStatus(s)
        },
        sequence: async () => 1,
        deliver: async (offer, write, done) => {
          if (!offer.current()) return
          await write(() => {})
          if (!offer.current()) return
          const paste = focus && offer.paste
          if (paste) pastes++
          done(paste)
        },
      })
      const record = (data: Uint8Array) => {
        if (data[1] === 1) packets.push(new TextDecoder().decode(data.subarray(16)))
      }
      const wire = new ClipTransfer({
        write: async (data) => {
          record(data)
          client.lane({ type: 'clip', viewerId: 'v', data }, send)
        },
        image: async () => {},
        files: host,
      })
      const send = async (_: string, data: Uint8Array) => {
        record(data)
        wire.read(data)
      }
      client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, send)
      await client.offer()
      await client.offer()
      expect(sendText).toHaveBeenCalledOnce()
      if (mode === 'take' || mode === 'changed') {
        host.offer(wire, (await host.read())!)
        expect(jobs).toEqual([])
        const take = notices.at(-1)
        expect(take?.kind).toBe('files')
        if (take?.kind === 'files') take.accept()
      } else await client.pasteFiles(mode === 'drop' ? [file] : undefined)
      await vi.waitFor(() => expect(jobs).toHaveLength(1))
      expect(packets.map((s) => JSON.parse(s))).toEqual([
        { kind: 'files', names: [basename(file)], count: 1, total: 4 },
      ])
      if (mode === 'revoked') {
        active = false
        wire.cancel()
        client.cancelInput()
      }
      if (mode === 'take' || mode === 'drop') client.cancelInput()
      if (mode === 'moved') focus = false
      if (mode === 'changed') await writeFile(file, 'longer')
      barrier.resolve()
      if (mode === 'changed') {
        await vi.waitFor(() => expect(notices.at(-1)).toMatchObject({ kind: 'files', total: 6 }))
        expect(f.written).toEqual([])
        expect(jobs).toHaveLength(1)
        const next = notices.at(-1)
        if (next?.kind === 'files') next.accept()
        await vi.waitFor(() => expect(f.written).toHaveLength(1))
        expect(jobs).toHaveLength(2)
        expect(await readFile(f.written[0]![0]!, 'utf8')).toBe('longer')
        wire.close()
        return
      }
      if (mode === 'revoked') {
        expect(f.written).toEqual([])
        expect(remote.cancelFileTransfer).toHaveBeenCalled()
        return
      }
      if (mode === 'full') {
        await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe('fileFailed'))
        expect(notices.at(-1)).toMatchObject({ failure: 'disk_full' })
        expect(f.written).toEqual([])
        expect(pastes).toBe(0)
        expect(JSON.stringify(statuses)).not.toContain(f.root)
        wire.close()
        return
      }
      await vi.waitFor(() => expect(f.marks).toHaveLength(1))
      if (mode === 'drop') {
        await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe('dropped'))
        const notice = notices.at(-1)
        expect(f.opened).toEqual([])
        if (notice?.kind === 'dropped') notice.show()
        expect(f.opened[0]).toContain(f.download)
        expect(f.marks[0]).toContain(join(f.download, '.rd-clip-'))
        expect(f.written).toEqual([])
      } else {
        await vi.waitFor(() => expect(f.written).toHaveLength(1))
        expect(await readFile(f.written[0]![0]!, 'utf8')).toBe('data')
        if (mode !== 'take') expect(f.marks).toEqual(f.written[0])
        if (mode === 'take') {
          expect(f.written[0]![0]).toContain(f.download)
          expect(reveal).toHaveBeenCalledWith(f.written[0]![0], undefined)
        }
        if (mode === 'moved') expect(statuses.at(-1)?.status).toBe('stored')
      }
      expect(await readFile(join(f.download, basename(file)), 'utf8')).toBe('old')
      expect(pastes).toBe(mode === 'paste' ? 1 : 0)
      await client.offer()
      expect(sendText).toHaveBeenCalledTimes(mode === 'drop' ? 1 : 2)
      wire.close()
    },
  )
})

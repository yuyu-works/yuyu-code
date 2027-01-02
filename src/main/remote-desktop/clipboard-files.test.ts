import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, readFile, writeFile, mkdir, symlink, readdir, utimes, rm } from 'node:fs/promises'
import { rename, lstat } from 'node:fs/promises'
import { join, basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { ClipboardShare, ownClipboard } from './clipboard'
import { ownClipboard as windowClipboard } from '../../preload/rd-viewer'
import { FileShelf, HostClipboardFiles, PageFiles } from './clipboard-files'
import { ViewerClipboard, type ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import { CLIP_CHANNEL, CLIP_WINDOW, ClipTransfer } from '@shared/remote-desktop-clip'
import { writeClipFrame } from '@shared/remote-desktop-clip-lane'
import {
  parseFileOffer,
  type FileAction,
  type FileStatus,
  type FileGrant,
} from '@shared/remote-desktop-files'
import {
  encodeRemoteDesktopControlMessage,
  RemoteDesktopControlDecoder,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  REMOTE_DESKTOP_ID,
} from '@shared/remote-desktop'
import { StreamMux, type MuxStream, type StreamMuxTransport } from '@shared/remote/stream-mux'
import { grantFiles, resolveFiles, fileStillSelected } from '../../remote-host/clipboard-files'
import type { RemoteHost } from '../remote-host'
import type { RemoteTransferItem } from '@shared/remote/transfers'
import { clipboardTransferEvent, reportClipboardTransfer } from './clipboard-transfers'

/** A click whose change number is not known. */
const operation = { at: Promise.resolve(null), from: Promise.resolve(null) }

const invoke = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  ipcRenderer: { on: vi.fn(), invoke },
  webUtils: { getPathForFile: () => '' },
}))

const disk = vi.hoisted(() => ({
  linkError: '',
  cross: false,
  fail: '',
  renamed: undefined as ((path: string) => void | Promise<void>) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    link: async (from: string, to: string) => {
      if (disk.linkError) throw Object.assign(Error('no links'), { code: disk.linkError })
      return fs.link(from, to)
    },
    rename: async (from: string, to: string) => {
      if (disk.cross && dirname(from) !== dirname(to))
        throw Object.assign(Error('volume'), { code: 'EXDEV' })
      if (to === disk.fail) throw Object.assign(Error('full'), { code: 'ENOSPC' })
      await fs.rename(from, to)
      await disk.renamed?.(to)
    },
  }
})
async function fixture() {
  onTestFinished(() => {
    disk.linkError = ''
    disk.cross = false
    disk.fail = ''
    disk.renamed = undefined
  })
  const root = await mkdtemp(join(tmpdir(), 'rd-clip-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const download = join(root, 'download')
  await mkdir(download)
  const marks: string[] = []
  const written: string[][] = []
  const opened: string[] = []
  const system = {
    read: async () => [] as string[],
    sequence: async (): Promise<number | null> => 7,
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

async function clipboardLanes() {
  const transport = (peer: () => StreamMux): StreamMuxTransport => ({
    async sendJson(message) {
      peer().handleJson(message)
    },
    async sendBytes(id, data, start) {
      if (!start || start()) peer().handleBytes(id, data)
    },
  })
  const client: StreamMux = new StreamMux({ role: 'initiator', transport: transport(() => server) })
  const server = new StreamMux({
    role: 'responder',
    transport: transport(() => client),
    onIncoming(request) {
      request.accept({ initWindow: request.initWindow })
    },
  })
  onTestFinished(() => {
    client.close()
    server.close()
  })
  const open = async (channel: string, initWindow: number) => {
    const stream = await client.openStream(
      { kind: 'plugin', pluginId: REMOTE_DESKTOP_ID, channel },
      { initWindow },
    )
    return [stream, server.getStream(stream.id)!] as const
  }
  const [viewer, host] = await open(REMOTE_DESKTOP_CONTROL_CHANNEL, 262_144)
  const [out, back] = await open(CLIP_CHANNEL, CLIP_WINDOW)
  function direction<T>(sender: MuxStream, receiver: MuxStream, clip: MuxStream, peer: MuxStream) {
    let withheld = 0
    const delayed: T[] = []
    const received: T[] = []
    return {
      delayed,
      received,
      async stall() {
        // Previous traffic fills just this direction of rd/control.
        withheld = sender.sendCredit
        await sender.write(new Uint8Array(withheld))
        expect(sender.sendCredit).toBe(0)
      },
      control(message: T) {
        if (withheld) delayed.push(message)
        void sender.write(encodeRemoteDesktopControlMessage(message))
      },
      write: (bytes: Uint8Array) => writeClipFrame(clip, bytes),
      listen(control: (message: T) => void, receive: (bytes: Uint8Array) => void) {
        const decoder = new RemoteDesktopControlDecoder()
        receiver.onData((bytes) => {
          if (withheld) return
          receiver.consume(bytes.length)
          const result = decoder.push(bytes)
          if (!result.ok) throw Error(result.message)
          for (const message of result.messages) {
            control(message as T)
            received.push(message as T)
          }
        })
        peer.onData((bytes) => {
          peer.consume(bytes.length)
          receive(bytes)
          // Only the new OFFER on rd/clip lets the earlier receipt catch up.
          if (withheld && bytes[1] === 1) {
            const credit = withheld
            withheld = 0
            receiver.consume(credit)
          }
        })
      },
    }
  }
  return {
    fromViewer: direction<FileAction>(viewer, host, out, back),
    fromHost: direction<FileStatus | { type: 'clipboard.image'; id: number; status: 'pasted' }>(
      host,
      viewer,
      back,
      out,
    ),
  }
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
        expect.soft(paths).toContain(p)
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
  it.each(['same', 'other', 'same name', 'private', 'no path', 'no path or list'])(
    'matches paste event paths to the current system list (%s)',
    async (mode) => {
      const f = await fixture()
      const a = join(f.root, 'a')
      const b = mode === 'same' ? a : join(f.download, mode === 'same name' ? 'a' : 'b')
      await writeFile(a, 'A')
      await writeFile(b, 'B')
      const list = Promise.withResolvers<string[]>()
      f.system.read = vi.fn(() => list.promise)
      const page = new PageFiles(f.shelf, {
        startFileTransfer: vi.fn(),
        cancelFileTransfer: vi.fn(),
      })
      const lookup = page.request(
        1,
        { op: 'inspect', hostId: 'h', paste: true },
        mode.startsWith('no path') ? undefined : [a],
      )
      list.resolve(mode === 'private' || mode === 'no path or list' ? [] : [b])
      const result = await lookup
      expect.soft(f.system.read).toHaveBeenCalledOnce()
      if (mode === 'same') expect(result).toMatchObject({ offer: { names: [basename(b)] } })
      else if (mode === 'no path or list') expect(result).toBeNull()
      else expect(result).toBe('pasteAgain')
    },
  )

  it.each(['image/png', 'image/jpeg', 'private', 'file', 'empty'])(
    'uses the pathless item pasted in the window (%s)',
    async (mode) => {
      const f = await fixture()
      const name = 'second-note.txt'
      const content = 'only on the local computer'
      const path = join(f.root, name)
      await writeFile(path, content)
      f.system.read = vi.fn(async () => (mode === 'empty' ? [] : [path]))
      const startFileTransfer = vi.fn()
      const page = new PageFiles(f.shelf, { startFileTransfer, cancelFileTransfer: vi.fn() })
      const read = vi.fn(async () => [])
      const board = ownClipboard(
        {
          has: async (format) => format === 'text/uri-list' || mode === 'private',
          readText: async () => path,
          writeText: vi.fn(),
          read,
        },
        'darwin',
      )
      invoke.mockImplementation(async (channel, request, paths) => {
        if (channel === 'remote-desktop:read-clipboard') return board.read(request)
        if (channel === 'remote-desktop:clip-files') return page.request(1, request, paths)
        throw new Error(channel)
      })
      const say = vi.fn()
      const other = vi.fn()
      const client = new ViewerClipboard({
        own: windowClipboard,
        hostId: 'host',
        send: other,
        type: other,
        fileAction: other,
        say,
      })
      const received: Uint8Array[] = []
      const frames: Uint8Array[] = []
      const peer = new ClipTransfer({
        image: async (bytes) => void received.push(bytes),
        write: async (data) => client.lane({ type: 'clip', viewerId: 'v', data }, send),
      })
      const send = async (_: string, data: Uint8Array) => {
        frames.push(data)
        peer.read(data)
      }
      onTestFinished(() => {
        client.reset()
        peer.close()
        invoke.mockReset()
      })
      client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, send)
      const image = mode !== 'file' && mode !== 'empty'
      const bytes = Uint8Array.from(
        mode === 'image/jpeg'
          ? Buffer.from('ffd8ffc0000b080001000201011100ffd9', 'hex')
          : Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
              'base64',
            ),
      )
      const file = image
        ? new File([bytes], 'screenshot', { type: mode === 'private' ? 'image/png' : mode })
        : new File(['note'], 'first.txt', { type: 'text/plain' })
      await client.paste('', true, [file], image ? file : undefined)
      if (image) expect(f.system.read).not.toHaveBeenCalled()
      else expect(f.system.read).toHaveBeenCalledOnce()
      if (image && mode !== 'private') {
        await vi.waitFor(() => expect(received).toEqual([bytes]))
        const messages = Buffer.concat(frames)
        expect(messages.includes(name)).toBe(false)
        expect(messages.includes(content)).toBe(false)
      } else {
        expect(frames).toEqual([])
        if (mode === 'file') expect(say).toHaveBeenCalledWith({ kind: 'pasteAgain' })
      }
      expect(read).not.toHaveBeenCalled()
      expect(other).not.toHaveBeenCalled()
      expect(startFileTransfer).not.toHaveBeenCalled()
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

  it('shows a saved download without claiming a clipboard write and reports an unsupported list without a batch', async () => {
    const say = vi.fn()
    let stamp = 1
    const files = vi.fn(async () => 'downloaded' as const)
    const client = new ViewerClipboard({
      hostId: 'h',
      own: {
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        sequence: async () => stamp,
        files,
      },
      say,
      send() {},
      type() {},
      fileAction() {},
    })
    const peer = new ClipTransfer({
      image: async () => {},
      files: { offered() {}, cancel() {}, want() {} },
      write: async (data) => client.lane({ type: 'clip', viewerId: 'v', data }, async () => {}),
    })
    client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, async () => {})
    peer.offerFiles({ kind: 'files', count: 1, names: ['note'], total: 1 }, false, () => {})
    const notice = say.mock.lastCall?.[0]
    expect(notice?.kind).toBe('files')
    notice.accept()
    stamp++
    client.fileStatus({ type: 'clipboard.files', status: 'ready', id: 2, token: 'a'.repeat(32) })
    await vi.waitFor(() => expect(say).toHaveBeenLastCalledWith({ kind: 'downloaded' }))
    expect(files).toHaveBeenCalledWith(
      expect.objectContaining({ expected: 1 }),
      undefined,
      expect.any(Function),
    )
    client.fileStatus({ type: 'clipboard.files', status: 'failed', id: 0 })
    expect(say).toHaveBeenLastCalledWith({ kind: 'unsupportedFiles' })
    peer.close()
    client.reset()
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
  it('settles a cancelled upload when the last transfer reply crosses cancellation', async () => {
    const done = Promise.withResolvers<'done'>()
    const actions: unknown[] = []
    const say = vi.fn()
    const requests: unknown[] = []
    const client = new ViewerClipboard({
      hostId: 'h',
      say,
      send() {},
      type() {},
      fileAction: (m) => actions.push(m),
      own: {
        read: async () => ({ kind: 'none' }),
        write: async () => {},
        files: async (r) => {
          requests.push(r)
          if (r.op === 'inspect')
            return { source: 'a', offer: { kind: 'files', count: 1, total: 1, names: ['a'] } }
          return r.op === 'transfer' ? done.promise : null
        },
      },
    })
    client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, async () => {})
    await client.pasteFiles()
    const token = 'a'.repeat(32)
    client.fileStatus({ type: 'clipboard.files', id: 1, status: 'ready', token })
    say.mock.lastCall?.[0].cancel()
    done.resolve('done')
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ op: 'settle', token, success: false }))
    expect(actions).toEqual([])
    client.reset()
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
    client.cancelInput()
    expect(cancel).not.toHaveBeenCalled()
    await page.request(2, { op: 'retry', token })
    expect(retry).not.toHaveBeenCalled()
    const notice = notices.at(-1)
    if (notice?.kind === 'fileRetry') {
      notice.retry()
      notice.retry()
    }
    await vi.waitFor(() =>
      expect(actions).toEqual([{ type: 'clipboard.files', id: 1, action: 'store' }]),
    )
    expect(notices.at(-1)).not.toHaveProperty('cancel')
    if (notice?.kind === 'fileRetry') notice.cancel()
    expect(await page.request(1, { op: 'cancel', token })).toBe('failed')
    expect(start).toHaveBeenCalledTimes(1)
    expect(retry).toHaveBeenCalledExactlyOnceWith(start.mock.calls[0]![0].transferId)
    expect(cancel).not.toHaveBeenCalled()
    client.fileStatus({ type: 'clipboard.files', id: 1, status: 'done' })
    expect(notices.at(-1)).toBeNull()
    client.reset()
  })
  it.each(['none', 'busy', 'changed', 'write', 'late cancel', 'ok'])(
    'keeps a completed download when clipboard is %s',
    async (mode) => {
      const f = await fixture()
      const saved = vi.fn()
      const page = new PageFiles(f.shelf, {
        startFileTransfer({ transferId, op }) {
          if (op.kind !== 'pull-file') throw Error('Unexpected operation')
          void writeFile(op.destPath, 'x').then(() =>
            reportClipboardTransfer({ id: transferId, state: 'done' }, saved),
          )
          return true
        },
        cancelFileTransfer() {},
      })
      f.system.sequence = async () => {
        if (mode === 'busy') throw Error('busy')
        return mode === 'none' ? null : 7
      }
      const token = '2'.repeat(32)
      const write = vi.fn(async () => {
        if (mode === 'late cancel') {
          expect.soft(saved).toHaveBeenCalledWith(join(f.download, 'a'), undefined)
          await page.request(1, { op: 'cancel', token })
        }
        if (mode !== 'ok') throw Error('Clipboard unavailable')
      })
      f.system.write = write
      const result = await page.request(1, {
        op: 'transfer',
        token,
        hostId: 'h',
        offer: { kind: 'files', count: 1, names: ['a'], total: 1 },
      })
      expect.soft(result).toBe(mode === 'ok' ? 'done' : 'downloaded')
      expect.soft(write).toHaveBeenCalledTimes(mode === 'busy' || mode === 'none' ? 0 : 1)
      expect.soft(saved).toHaveBeenCalledWith(join(f.download, 'a'), undefined)
      expect(await readFile(join(f.download, 'a'), 'utf8')).toBe('x')
    },
  )

  it.each(['ENOTSUP', 'EPERM', 'EXDEV', 'disk'])(
    'publishes without links on %s and never overwrites old files',
    async (mode) => {
      const f = await fixture()
      disk.linkError = mode === 'disk' ? 'EPERM' : mode
      disk.cross = mode === 'EXDEV'
      const offer = { kind: 'files' as const, count: 2, names: ['a', 'b'], total: 2 }
      const paths = await f.shelf.stage(offer)
      await Promise.all(paths.map((path) => writeFile(path, 'x')))
      await mkdir(join(f.download, 'a'))
      const first = join(f.download, 'a (1)')
      if (mode === 'disk') disk.fail = join(f.download, 'b')
      const result = f.shelf.finish(paths, offer, true, () => true)
      if (mode === 'disk') {
        await expect(result).rejects.toMatchObject({ code: 'ENOSPC' })
        expect((await readdir(f.download)).sort()).toEqual(['a', 'a (1)'])
        expect(await readFile(first, 'utf8')).toBe('x')
      } else {
        expect(await result).toEqual([first, join(f.download, 'b')])
        expect(await readFile(first, 'utf8')).toBe('x')
        expect(f.marks).toEqual(expect.arrayContaining(paths))
        expect(f.marks).toHaveLength(disk.cross ? 4 : 2)
        expect(await readdir(f.download)).toHaveLength(3)
      }
    },
  )

  it.each(
    ['unchanged', 'equal', 'longer', 'replaced']
      .flatMap((edit) => ['cancel', 'disk', 'finish'].map((stop) => ({ edit, stop })))
      .concat(['rename', 'first row', 'second row'].map((stop) => ({ edit: 'unchanged', stop }))),
  )('keeps the first $edit download and its list entry on $stop', async ({ edit, stop }) => {
    const f = await fixture()
    disk.cross = true
    const token = '9'.repeat(32)
    const original = join(f.download, 'a')
    const first = join(f.download, 'a (1)')
    await writeFile(original, 'keep')
    const rows: RemoteTransferItem[] = []
    const page = new PageFiles(f.shelf, {
      startFileTransfer({ transferId, op, hostId }) {
        if (op.kind !== 'pull-file') throw Error('Expected a download')
        void writeFile(op.destPath, 'x').then(() =>
          clipboardTransferEvent(
            {
              id: transferId,
              hostId,
              name: op.name,
              savedPath: op.destPath,
              direction: 'download',
              kind: 'file',
              bytesDone: 1,
              bytesTotal: 1,
              startedAt: 1,
              updatedAt: 1,
              state: 'done',
            },
            (row) => rows.push(row),
          ),
        )
        return true
      },
      cancelFileTransfer() {},
    })
    disk.renamed = (path) => {
      if (stop === 'rename' && path === first) void page.request(1, { op: 'cancel', token })
    }
    let marked = 0
    const content = edit === 'unchanged' ? 'x' : edit === 'longer' ? 'new content' : 'y'
    f.system.mark = async (path) => {
      if (dirname(path) !== f.download || ++marked !== 2) return
      if (stop.endsWith('row')) {
        const [a, b] = rows.slice(0, 2)
        expect
          .soft(rows.filter((row) => row.id === a!.id).at(-1))
          .toMatchObject({ state: 'done', savedPath: first })
        expect
          .soft(rows.filter((row) => row.id === b!.id).at(-1))
          .toMatchObject({ state: 'running', phase: 'verifying' })
        const firstRow = stop === 'first row'
        expect
          .soft(reportClipboardTransfer({ id: firstRow ? a!.id : b!.id, state: 'cancelled' }))
          .toBe(!firstRow)
      }
      if (edit === 'replaced') await rename(first, first + '.original')
      if (edit !== 'unchanged') await writeFile(first, content)
      if (stop === 'cancel') await page.request(1, { op: 'cancel', token })
      if (stop === 'disk') throw Object.assign(Error('full'), { code: 'ENOSPC' })
    }
    const result = await page.request(1, {
      op: 'transfer',
      token,
      hostId: 'h',
      offer: { kind: 'files', count: 2, names: ['a', 'b'], total: 2 },
    })
    const complete = stop === 'finish' || stop === 'first row'
    expect(result).toEqual(
      stop === 'disk' ? { failure: 'disk_full' } : complete ? 'done' : 'cancelled',
    )
    expect(await readFile(original, 'utf8')).toBe('keep')
    expect.soft(await readFile(first, 'utf8').catch(() => null)).toBe(content)
    expect
      .soft(rows.filter((row) => row.state !== 'running'))
      .toMatchObject([
        { name: 'a', state: 'done', savedPath: first },
        complete
          ? { name: 'b', state: 'done', savedPath: join(f.download, 'b') }
          : stop === 'disk'
            ? { name: 'b', state: 'error', failure: 'disk_full' }
            : { name: 'b', state: 'cancelled' },
      ])
    expect((await readdir(f.download)).sort()).toEqual([
      'a',
      'a (1)',
      ...(edit === 'replaced' ? ['a (1).original'] : []),
      ...(complete ? ['b'] : []),
    ])
    expect(f.written).toHaveLength(complete ? 1 : 0)
  })

  it.each(['viewer', 'transfer list', 'before the rename', 'never'])(
    'leaves the clipboard alone once the last file is cancelled (%s)',
    async (cancelled) => {
      const f = await fixture()
      const token = '8'.repeat(32)
      const rows: RemoteTransferItem[] = []
      const page = new PageFiles(f.shelf, {
        startFileTransfer({ transferId, op, hostId }) {
          if (op.kind !== 'pull-file') throw Error('Expected a download')
          void writeFile(op.destPath, 'x').then(() =>
            clipboardTransferEvent(
              {
                id: transferId,
                hostId,
                name: op.name,
                direction: 'download',
                kind: 'file',
                bytesDone: 1,
                bytesTotal: 1,
                startedAt: 1,
                updatedAt: 1,
                state: 'done',
              },
              (row) => rows.push(row),
            ),
          )
          return true
        },
        cancelFileTransfer() {},
      })
      const cancel = () => page.request(1, { op: 'cancel', token })
      const reached = Promise.withResolvers<void>()
      const held = Promise.withResolvers<void>()
      disk.renamed = () => {
        reached.resolve()
        return held.promise
      }
      f.system.mark = async () => {
        if (cancelled === 'before the rename') await cancel()
      }
      const result = page.request(1, {
        op: 'transfer',
        token,
        hostId: 'h',
        offer: { kind: 'files', count: 1, names: ['a'], total: 1 },
      })
      const saved = join(f.download, 'a')
      if (cancelled === 'before the rename') {
        expect(await result).toBe('cancelled')
        expect(await readdir(f.download)).toEqual([])
        expect(rows.at(-1)).toMatchObject({ state: 'cancelled' })
        expect(f.written).toEqual([])
        return
      }
      await reached.promise
      if (cancelled === 'viewer') await cancel()
      if (cancelled === 'transfer list')
        expect(reportClipboardTransfer({ id: rows[0]!.id, state: 'cancelled' })).toBe(true)
      held.resolve()
      expect(await result).toBe(cancelled === 'never' ? 'done' : 'downloaded')
      expect(await readFile(saved, 'utf8')).toBe('x')
      expect(rows.at(-1)).toMatchObject({ state: 'done', savedPath: saved })
      expect(f.written).toEqual(cancelled === 'never' ? [[saved]] : [])
    },
  )

  it.each(['owned', 'replacement', 'offline owned', 'offline replacement'])(
    'cleans only a recorded cross-volume temporary file on restart (%s)',
    async (mode) => {
      const f = await fixture()
      const offer = { kind: 'files' as const, count: 1, names: ['a'], total: 1 }
      const paths = await f.shelf.stage(offer)
      const batch = dirname(paths[0]!)
      await writeFile(paths[0]!, 'x')
      const userDir = join(f.download, '.batch-' + 'a'.repeat(32) + '.tmp')
      await mkdir(userDir)
      const user = join(userDir, 'keep')
      await writeFile(user, 'keep')
      disk.linkError = 'EXDEV'
      disk.cross = true
      let inspected = false
      f.system.mark = async (path) => {
        if (path === paths[0]) return
        expect.soft(dirname(path)).toBe(f.download)
        const info = await lstat(path, { bigint: true })
        const records = await Promise.all(
          (await readdir(batch)).map((n) => readFile(join(batch, n), 'utf8')),
        )
        expect
          .soft(
            records.some(
              (s) =>
                s.includes(path) && s.includes(String(info.ino)) && s.includes(String(info.dev)),
            ),
          )
          .toBe(true)
        if (mode.endsWith('replacement')) {
          await rename(path, path + '.original')
          await writeFile(path, 'other')
          await rm(path + '.original')
        }
        const old = new Date(0)
        await utimes(batch, old, old)
        if (mode.startsWith('offline')) {
          const other = await f.shelf.batch()
          const online = join(f.root, '.' + basename(other) + '.tmp')
          await writeFile(online, 'x')
          const { dev, ino } = await lstat(online, { bigint: true })
          await writeFile(
            join(other, basename(online)),
            JSON.stringify({ path: online, id: String(dev) + '/' + String(ino) }),
          )
          await utimes(other, old, old)
          const offline = f.download + '-offline'
          await rename(f.download, offline)
          await new FileShelf(f.system).clean()
          await expect(lstat(online)).rejects.toMatchObject({ code: 'ENOENT' })
          await expect(lstat(other)).rejects.toMatchObject({ code: 'ENOENT' })
          await rename(offline, f.download)
          expect.soft(await readdir(batch).catch(() => [])).toEqual([basename(path)])
        }
        await new FileShelf(f.system).clean()
        await expect(lstat(batch)).rejects.toMatchObject({ code: 'ENOENT' })
        if (mode.endsWith('owned'))
          await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
        else expect(await readFile(path, 'utf8')).toBe('other')
        inspected = true
        throw Error('stopped')
      }
      await expect(f.shelf.finish(paths, offer, true, () => true)).rejects.toThrow('stopped')
      expect(inspected).toBe(true)
      expect(await readFile(user, 'utf8')).toBe('keep')
      expect(await readdir(f.download)).toHaveLength(mode.endsWith('owned') ? 1 : 2)
    },
  )

  it.each(['cut short', 'empty', 'without a place', 'naming another file'])(
    'keeps one damaged journal and what it was about, and cleans the other staged files (%s)',
    async (damage) => {
      const f = await fixture()
      const offer = { kind: 'files' as const, count: 2, names: ['a', 'b'], total: 2 }
      disk.linkError = 'EXDEV'
      disk.cross = true
      // The app ends while the second file is copied to another volume, three times.
      const stopped = async () => {
        const paths = await f.shelf.stage(offer)
        for (const path of paths) await writeFile(path, 'x')
        const temp = await new Promise<string>((resolve, reject) => {
          let copies = 0
          f.system.mark = async (path) => {
            if (dirname(path) !== f.download || ++copies < 2) return
            resolve(path)
            await new Promise(() => {})
          }
          f.shelf.finish(paths, offer, true, () => true).catch(reject)
        })
        const batch = dirname(paths[0]!)
        return { batch, temp, journal: join(batch, basename(temp)) }
      }
      const [first, broken, last] = [await stopped(), await stopped(), await stopped()]
      const delivered = ['a', 'a (1)', 'a (2)']
      expect((await readdir(f.download)).sort()).toEqual(
        [first, broken, last]
          .map(({ temp }) => basename(temp))
          .concat(delivered)
          .sort(),
      )

      const whole = await readFile(broken.journal, 'utf8')
      const damaged = {
        'cut short': whole.slice(0, -3),
        empty: '',
        'without a place': '{}',
        'naming another file': whole.replace(basename(broken.temp), 'a'),
      }[damage]!
      await writeFile(broken.journal, damaged)
      // Nothing here makes folders, so this one is not surely its own.
      await mkdir(join(broken.batch, 'folder'))
      for (const { batch } of [first, broken, last]) await utimes(batch, 0, 0)

      for (let start = 0; start < 2; start++) {
        await new FileShelf(f.system).clean()
        for (const { batch } of [first, last])
          await expect(lstat(batch)).rejects.toMatchObject({ code: 'ENOENT' })
        expect((await readdir(broken.batch)).sort()).toEqual([basename(broken.journal), 'folder'])
        expect(await readFile(broken.journal, 'utf8')).toBe(damaged)
        expect((await readdir(f.download)).sort()).toEqual([basename(broken.temp), ...delivered])
        for (const name of delivered)
          expect(await readFile(join(f.download, name), 'utf8')).toBe('x')
      }
    },
  )

  it('continues startup cleanup past a broken journal', async () => {
    const f = await fixture()
    const [broken, other] = (await Promise.all([f.shelf.batch(), f.shelf.batch()])).sort()
    await writeFile(join(broken, '.' + basename(broken) + '.tmp'), '{')
    await utimes(broken, 0, 0)
    await utimes(other, 0, 0)
    await new FileShelf(f.system).clean()
    await expect(lstat(other)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['count', 'names', 'folder', 'remote', 'transient'])(
    'retires stale grants only for a definite unsupported copy (%s)',
    async (mode) => {
      const f = await fixture()
      const a = join(f.root, 'a')
      const long = join(f.root, 'z'.repeat(148))
      await writeFile(a, 'a')
      await writeFile(long, 'long')
      let stamp = 1
      const status = vi.fn(),
        grant = vi.fn()
      const files = new HostClipboardFiles(f.shelf, {
        active: () => true,
        sequence: async () => stamp,
        deliver: vi.fn(),
        status,
        grant,
      })
      const frames: number[] = []
      const link = new ClipTransfer({
        files,
        write: async (data) => {
          frames.push(data[1]!)
        },
        image: async () => {},
      })
      const clip = { link, files, aim() {}, start() {}, close() {}, picture() {}, blur() {} }
      const share = new ClipboardShare(
        {
          read: async () => ({ kind: 'none' }),
          sequence: async () => stamp,
          write: async () => {},
        },
        vi.fn(),
      )
      const peer = { viewerId: 'v', clip: () => clip, send: vi.fn() }
      share.follow(peer)
      onTestFinished(() => {
        share.follow(null)
        link.close()
      })
      const poll = () => share['look'](peer, operation)
      await poll()
      stamp++
      f.system.read = async () => [a]
      await poll()
      expect(frames).toEqual([1])
      stamp++
      f.system.read = async () => {
        if (mode === 'transient') throw Error('busy')
        if (mode === 'folder') return [f.download]
        if (mode === 'remote') return ['relative']
        return mode === 'names' ? Array(40).fill(long) : Array(129).fill(a)
      }
      await poll()
      await poll()
      files.want(2)
      if (mode === 'transient') {
        expect(grant).toHaveBeenCalledWith(expect.objectContaining({ paths: [a] }))
        expect(frames).toEqual([1])
      } else {
        expect.soft(frames).toEqual([1, 4])
        expect.soft(status).toHaveBeenCalledTimes(1)
        expect
          .soft(status)
          .toHaveBeenCalledWith(
            expect.objectContaining({ id: 0, status: mode === 'folder' ? 'folder' : 'failed' }),
          )
        expect(grant).not.toHaveBeenCalledWith(expect.objectContaining({ paths: [a] }))
        stamp++
      }
      f.system.read = async () => [a]
      await poll()
      expect(frames.filter((kind) => kind === 1)).toHaveLength(2)
    },
  )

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
    const poll = () => share['look'](peer, operation)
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
    const poll = () => share['look'](peer, operation)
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
  const transferScenarios = [
    'paste',
    'moved',
    'drop',
    'dropText',
    'dropFailed',
    'dropPartial',
    'dropDisconnect',
    'dropExit',
    'dropClose',
    'dropLostReply',
    'dropThenTake',
    'pasteThenTake',
    'takeThenDrop',
    'takeThenPaste',
    'takeThenImageStalled',
    'takeThenDropStalled',
    'takeThenPasteStalled',
    'dropImageThenTakeStalled',
    'imageThenTakeStalled',
    'dropLate',
    'dropLateFailure',
    'dropCancel',
    'dropRevoke',
    'take',
    'revoked',
    'full',
    'changed',
  ] as const
  it.each(transferScenarios)(
    'runs %s through the transfer list with no path in the offer',
    async (mode) => {
      const f = await fixture()
      const drop = mode.startsWith('drop')
      const split = [
        'dropPartial',
        'dropDisconnect',
        'dropExit',
        'dropClose',
        'dropRevoke',
        'dropLostReply',
      ].includes(mode)
      const duringMark = mode === 'dropText' || mode === 'dropFailed'
      const rows: RemoteTransferItem[] = []
      const release = Promise.withResolvers<void>()
      if (duringMark || split) {
        disk.cross = true
        const mark = f.system.mark
        f.system.mark = async (path) => {
          await mark(path)
          if (dirname(path) !== f.download || (split && f.marks.length < 4)) return
          await release.promise
          if (mode === 'dropFailed') throw Object.assign(Error('full'), { code: 'ENOSPC' })
        }
      }
      const file = join(f.root, 'photo #1.png')
      const dropped = [file]
      if (split) {
        const next = join(f.root, 'second')
        await writeFile(next, 'next')
        dropped.push(next)
        if (mode === 'dropPartial') disk.fail = join(f.download, 'second')
      }
      await writeFile(file, 'data')
      await writeFile(join(f.download, basename(file)), 'old')
      f.system.read = async () => [file]
      if (mode === 'full' || mode === 'dropLateFailure')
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
            if (split)
              clipboardTransferEvent(
                {
                  id: transferId,
                  hostId: 'host',
                  direction: 'upload',
                  kind: 'file',
                  name: op.name,
                  state: 'done',
                  bytesDone: 4,
                  bytesTotal: 4,
                  startedAt: 1,
                  updatedAt: 2,
                  savedPath: join(f.root, 'stage'),
                },
                (row) => rows.push(row),
              )
            else reportClipboardTransfer({ id: transferId, state: 'done' }, reveal)
          })
          return true
        },
        cancelFileTransfer: vi.fn(),
      }
      const page = new PageFiles(f.shelf, remote)
      const text = vi.fn(async () => {})
      const images: Uint8Array[] = []
      let lanes: Awaited<ReturnType<typeof clipboardLanes>> | undefined
      let copyingImage = false
      let stamp = 1
      const share = new ClipboardShare(
        { read: async () => ({ kind: 'none' }), write: text, sequence: async () => stamp },
        vi.fn(),
      )
      const sendText = vi.fn((part: Parameters<ClipboardShare['receive']>[0]) => {
        if (!part.paste) return
        const received = share.receive(part)
        if (received) void share.keep(received)
      })
      const client = new ViewerClipboard({
        own: {
          read: async () => (copyingImage ? { kind: 'none' } : { kind: 'text', text: 'A' }),
          write: async () => {},
          files: async (request, drop) => page.request(1, request, drop as string[]),
        },
        hostId: 'host',
        send: sendText,
        type() {},
        say: (n) => notices.push(n),
        fileAction: (m) => (lanes ? lanes.fromViewer.control(m) : host.action(m)),
      })
      const host = new HostClipboardFiles(f.shelf, {
        active: () => active,
        grant: (g?: FileGrant) => {
          revoke?.()
          if (g) revoke = grantFiles('device', g)
        },
        status: (s) => {
          statuses.push(s)
          if (lanes) return lanes.fromHost.control(s)
          if (mode === 'dropLostReply' && s.status === 'dropped') return
          if (!mode.startsWith('dropLate') || s.status === 'ready') client.fileStatus(s)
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
      const frames: number[] = []
      const offers: number[] = []
      const record = (data: Uint8Array) => {
        frames.push(data[1]!)
        if (data[1] === 1) {
          offers.push(new DataView(data.buffer, data.byteOffset).getUint32(4))
          packets.push(new TextDecoder().decode(data.subarray(16)))
        }
      }
      const wire = new ClipTransfer({
        write: async (data) => {
          record(data)
          if (lanes) return lanes.fromHost.write(data)
          client.lane({ type: 'clip', viewerId: 'v', data }, send)
        },
        image: async (bytes, { id }) => {
          images.push(bytes)
          lanes!.fromHost.control({ type: 'clipboard.image', id, status: 'pasted' })
        },
        files: host,
      })
      const send = async (_: string, data: Uint8Array) => {
        record(data)
        if (lanes) return lanes.fromViewer.write(data)
        wire.read(data)
      }
      const clip = {
        link: wire,
        files: host,
        aim() {},
        start() {},
        close() {},
        picture() {},
        blur() {},
      }
      const peer = { viewerId: 'v', clip: () => clip, send: vi.fn() }
      share.follow(peer)
      onTestFinished(() => {
        release.resolve()
        share.follow(null)
        wire.close()
        client.reset()
      })
      client.lane({ type: 'clip', viewerId: 'v', open: true, files: true }, send)
      await client.offer()
      await client.offer()
      expect(sendText).toHaveBeenCalledOnce()
      if (mode.includes('Then')) {
        barrier.resolve()
        lanes = await clipboardLanes()
        lanes.fromViewer.listen(
          (m) => host.action(m),
          (bytes) => wire.read(bytes),
        )
        lanes.fromHost.listen(
          (m) =>
            m.type === 'clipboard.image'
              ? client.imageStatus(m.status, m.id)
              : client.fileStatus(m),
          (data) => client.lane({ type: 'clip', viewerId: 'v', data }, send),
        )
        const b = join(f.root, 'B')
        await writeFile(b, 'return')
        const drag = drop || mode.startsWith('takeThenDrop')
        const upload = async () => {
          f.system.read = async () => [file]
          await client.pasteFiles(drag ? [file] : undefined)
          await vi.waitFor(() => expect(statuses.at(-1)?.status).toBe(drag ? 'dropped' : 'done'))
          await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe(drag ? 'dropped' : undefined))
          const path = drag ? join(f.download, 'photo #1 (1).png') : f.written.at(-1)![0]!
          expect(await readFile(path, 'utf8')).toBe('data')
        }
        const take = async () => {
          f.system.read = async () => [b]
          stamp++
          await share['look'](peer, operation)
          await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe('files'))
          const notice = notices.at(-1)
          if (notice?.kind !== 'files') throw Error('Missing reverse offer')
          notice.accept()
          await vi.waitFor(() => expect(statuses.at(-1)?.status).toBe('ready'))
          await vi.waitFor(() => expect(notices.at(-1)).toBeNull())
          expect(await readFile(join(f.download, 'B'), 'utf8')).toBe('return')
        }
        const firstTake = mode.startsWith('take')
        const image = mode.toLowerCase().includes('image')
        const stalled = mode.endsWith('Stalled')
        const lane = firstTake ? lanes.fromViewer : lanes.fromHost
        if (mode === 'dropImageThenTakeStalled') await upload()
        if (stalled) await lane.stall()
        if (firstTake) await take()
        if (image) {
          const png = Uint8Array.from(
            Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
              'base64',
            ),
          )
          copyingImage = true
          await client.pasteImage(new Blob([png]))
          await vi.waitFor(() => expect(images).toEqual([png]))
        } else await upload()
        if (!firstTake) await take()
        const count = image && !drop ? 1 : 2
        expect(jobs).toHaveLength(count)
        const ready = statuses.filter((s) => s.status === 'ready')
        expect(ready).toHaveLength(count)
        expect(offers).toHaveLength(count + Number(image))
        expect(new Set(offers).size).toBe(offers.length)
        expect(ready.map((s) => s.id)).toEqual(
          offers.filter((_, i) => JSON.parse(packets[i]!).kind === 'files'),
        )
        if (stalled) {
          expect(lane.delayed).toMatchObject([
            firstTake ? { action: 'done' } : { type: 'clipboard.image' },
          ])
          expect(lane.received).toContainEqual(lane.delayed[0])
          expect(frames).toContain(4)
        } else expect(frames).not.toContain(4)
        await vi.waitFor(() => expect(client['link']?.sending).toBeUndefined())
        expect(images).toHaveLength(image ? 1 : 0)
        expect(['fileProgress', 'progress']).not.toContain(notices.at(-1)?.kind)
        return
      }
      if (mode === 'take' || mode === 'changed') {
        host.offer(wire, (await host.read())!)
        expect(jobs).toEqual([])
        const take = notices.at(-1)
        expect(take?.kind).toBe('files')
        if (take?.kind === 'files') take.accept()
      } else await client.pasteFiles(drop ? dropped : undefined)
      await vi.waitFor(() => expect(jobs).toHaveLength(1))
      expect(packets.map((s) => JSON.parse(s))).toEqual([
        {
          kind: 'files',
          names: dropped.map((path) => basename(path)),
          count: dropped.length,
          total: dropped.length * 4,
        },
      ])
      if (mode === 'dropCancel') {
        await client.paste('after drop', true)
        expect(text).toHaveBeenCalledWith('after drop', undefined)
        expect(remote.cancelFileTransfer).toHaveBeenCalledOnce()
        expect(await readdir(f.download)).toEqual([basename(file)])
        return
      }
      if (mode === 'revoked') {
        active = false
        wire.cancel()
        client.cancelInput()
      }
      if (mode === 'take' || mode === 'drop') client.cancelInput()
      if (mode === 'moved') focus = false
      if (mode === 'changed') await writeFile(file, 'longer')
      barrier.resolve()
      if (split) {
        await vi.waitFor(() => expect(f.marks).toHaveLength(4))
        expect(rows.filter((row) => row.cancelable === false)).toHaveLength(2)
        expect(await readFile(join(f.download, 'photo #1 (1).png'), 'utf8')).toBe('data')
        if (mode === 'dropDisconnect') {
          wire.close()
          client.lane({ type: 'clip', viewerId: 'v', open: false }, send)
        } else if (mode === 'dropExit') {
          wire.close()
          client.reset()
        } else if (mode === 'dropClose') {
          page.close(1)
          wire.close()
        } else if (mode === 'dropRevoke') {
          active = false
          client.cancelInput(true)
        }
        release.resolve()
        if (mode === 'dropLostReply') {
          await vi.waitFor(() => expect(statuses.at(-1)?.status).toBe('dropped'))
          client.reset()
        }
        if (mode === 'dropPartial') {
          await vi.waitFor(() =>
            expect(notices.at(-1)).toMatchObject({ kind: 'fileFailed', failure: 'disk_full' }),
          )
          expect(statuses.at(-1)).toMatchObject({ status: 'failed', savedCount: 1 })
        }
        const files = [
          'photo #1.png',
          'photo #1 (1).png',
          ...(mode === 'dropLostReply' ? ['second'] : []),
        ]
        await vi.waitFor(async () =>
          expect((await readdir(f.download)).sort()).toEqual(files.sort()),
        )
        expect(JSON.stringify([statuses, rows])).not.toContain(f.root)
        const final = rows.filter((row) => row.state !== 'running')
        expect(final.map((row) => [row.state, row.failure])).toEqual(
          mode === 'dropPartial'
            ? [
                ['done', undefined],
                ['error', 'disk_full'],
              ]
            : [
                ['unconfirmed', undefined],
                ['unconfirmed', undefined],
              ],
        )
        expect(final.every((row) => !row.savedPath)).toBe(true)
        return
      }
      if (duringMark || mode.startsWith('dropLate')) {
        const failed = mode === 'dropFailed' || mode === 'dropLateFailure'
        if (duringMark) await vi.waitFor(() => expect(f.marks).toHaveLength(2))
        else
          await vi.waitFor(() =>
            expect(statuses.at(-1)?.status).toBe(failed ? 'failed' : 'dropped'),
          )
        expect(notices.at(-1)).toEqual({ kind: 'fileProgress' })
        expect(reveal.mock.calls).toEqual([[undefined, 'handoff']])
        await client.paste('after drop', true)
        expect(text).toHaveBeenCalledWith('after drop', undefined)
        expect.soft(reveal).toHaveBeenCalledTimes(1)
        release.resolve()
        if (mode.startsWith('dropLate')) client.fileStatus(statuses.at(-1)!)
        await vi.waitFor(() => expect(reveal).toHaveBeenCalledTimes(2))
        expect(reveal).toHaveBeenLastCalledWith(undefined, failed ? 'disk_full' : undefined)
        expect(statuses.map((s) => s.status)).toEqual(['ready', failed ? 'failed' : 'dropped'])
        expect(notices.at(-1)).toMatchObject(
          failed ? { kind: 'fileFailed', failure: 'disk_full' } : { kind: 'dropped' },
        )
        expect(await readFile(join(f.download, basename(file)), 'utf8')).toBe('old')
        expect(await readdir(f.download)).toHaveLength(failed ? 1 : 2)
        if (!failed) {
          const saved = join(f.download, 'photo #1 (1).png')
          expect(await readFile(saved, 'utf8')).toBe('data')
          const notice = notices.at(-1)
          if (notice?.kind === 'dropped') notice.show()
          expect(f.opened).toEqual([saved])
        }
        return
      }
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
        expect(f.marks[0]).toContain('rd-clipboard')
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

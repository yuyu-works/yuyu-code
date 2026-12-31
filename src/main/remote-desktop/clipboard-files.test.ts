import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mkdtemp, readFile, writeFile, mkdir, symlink, readdir, utimes, rm } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { FileShelf, HostClipboardFiles, PageFiles } from './clipboard-files'
import { ViewerClipboard, type ClipboardNotice } from '@shared/remote-desktop-viewer-clipboard'
import { ClipTransfer } from '@shared/remote-desktop-clip'
import { parseFileOffer, type FileStatus, type FileGrant } from '@shared/remote-desktop-files'
import { grantFiles, resolveFiles } from '../../remote-host/clipboard-files'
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
    if (!selection || typeof selection === 'string') throw new Error('No files')
    const task = page
      .request(1, { op: 'transfer', hostId: 'host', token: 'e'.repeat(32), ...selection })
      .catch(() => 'failed')
    const id = await started.promise
    reportClipboardTransfer({ id, state: 'error', failure: 'connection_lost' })
    reportClipboardTransfer({ id, state: 'running' })
    reportClipboardTransfer({ id, state: 'done' })
    expect(await task).toBe('done')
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
  it.each(['paste', 'moved', 'drop', 'take', 'revoked'] as const)(
    'runs %s through the transfer list with no path in the offer',
    async (mode) => {
      const f = await fixture()
      const file = join(f.root, 'photo #1.png')
      await writeFile(file, 'data')
      await writeFile(join(f.download, basename(file)), 'old')
      f.system.read = async () => [file]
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
      const client = new ViewerClipboard({
        own: {
          read: async () => ({ kind: 'none' }),
          write: async () => {},
          files: async (request, drop) => page.request(1, request, drop as string[]),
        },
        hostId: 'host',
        send() {},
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
        paste: async (current) => {
          if (current()) pastes++
        },
        focused: () => focus,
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
      if (mode === 'take') {
        await host.look(wire, true)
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
      if (mode === 'moved') focus = false
      barrier.resolve()
      if (mode === 'revoked') {
        expect(f.written).toEqual([])
        expect(remote.cancelFileTransfer).toHaveBeenCalled()
        return
      }
      await vi.waitFor(() => expect(f.marks).toHaveLength(1))
      if (mode === 'drop') {
        await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe('dropped'))
        const notice = notices.at(-1)
        expect(f.opened).toEqual([])
        if (notice?.kind === 'dropped') notice.show()
        expect(f.opened[0]).toContain(f.download)
        expect(f.marks).toEqual(f.opened)
        expect(f.written).toEqual([])
      } else {
        await vi.waitFor(() => expect(f.written).toHaveLength(1))
        expect(await readFile(f.written[0]![0]!, 'utf8')).toBe('data')
        expect(f.marks).toEqual(f.written[0])
        if (mode === 'take') {
          expect(f.written[0]![0]).toContain(f.download)
          expect(reveal).toHaveBeenCalledWith(f.written[0]![0])
        }
        if (mode === 'moved') expect(statuses.at(-1)?.status).toBe('stored')
      }
      expect(await readFile(join(f.download, basename(file)), 'utf8')).toBe('old')
      expect(pastes).toBe(mode === 'paste' ? 1 : 0)
      wire.close()
    },
  )
})

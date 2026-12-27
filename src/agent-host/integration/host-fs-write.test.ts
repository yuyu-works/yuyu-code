import { execFile } from 'node:child_process'
import { constants, promises as fs } from 'node:fs'
import { open, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FILE_READ_LIMIT } from '@shared/files'
import { HostFsService } from '../host-fs'
import { tempFolder } from '../testing/temp'

// Inject faults at the filesystem boundary in an isolated process. Fixtures use the real fs.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: vi.fn(real.open),
    rename: vi.fn(real.rename),
    stat: vi.fn(real.stat),
    writeFile: vi.fn(real.writeFile),
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

const run = promisify(execFile)
const windows = process.platform === 'win32'

async function setup() {
  const dir = await fs.realpath(await tempFolder('host-fs-write-'))
  const file = path.join(dir, 'note')
  const alias = path.join(dir, 'alias')
  const service = new HostFsService({
    platform: process.platform,
    media: async () => null,
    describeMedia: async () => null,
    trash: async () => {},
  })
  return { service, dir, file, alias }
}

function errno(code: string) {
  return Object.assign(new Error(code), { code })
}

function duringTempWrite(edit: () => Promise<void>) {
  vi.mocked(open).mockImplementation(async (at, flags, mode) => {
    const handle = await fs.open(at, flags, mode)
    if (flags === 'wx') {
      const sync = handle.sync.bind(handle)
      vi.spyOn(handle, 'sync').mockImplementationOnce(async () => {
        await sync()
        await edit()
      })
    }
    return handle
  })
}

describe('Host file saves', () => {
  it.each(['replace', 'in place', 'create'])(
    'leaves no partial file after ENOSPC (%s)',
    async (kind) => {
      const { service, dir, file, alias } = await setup()
      const original = Buffer.from([0, 1, 2, 255, 10])
      if (kind !== 'create') await fs.writeFile(file, original)
      if (kind === 'in place') await fs.link(file, alias)
      const entries = await fs.readdir(dir)
      const text = 'new contents'
      const part = Buffer.from(text.slice(0, 7))

      // Cover a truncating path write as well as both ways of writing to a file handle.
      vi.mocked(writeFile).mockImplementationOnce(async (at) => {
        await fs.writeFile(at, part)
        throw errno('ENOSPC')
      })
      vi.mocked(open).mockImplementation(async (at, flags, mode) => {
        const handle = await fs.open(at, flags, mode)
        if (flags === 'wx' || flags === 'r+') {
          const write = handle.write.bind(handle)
          const fail = async () => {
            await write(part, 0, part.length, 0)
            throw errno('ENOSPC')
          }
          vi.spyOn(handle, 'writeFile').mockImplementationOnce(fail)
          vi.spyOn(handle, 'write').mockImplementationOnce(fail)
        }
        return handle
      })

      await expect(service.write(file, text, null)).rejects.toMatchObject({
        code: 'internal',
        message: 'ENOSPC',
      })
      expect(await fs.readdir(dir)).toEqual(entries)
      if (kind !== 'create') expect(await fs.readFile(file)).toEqual(original)
      if (kind === 'in place') expect(await fs.readFile(alias)).toEqual(original)
    },
  )

  it('does not overwrite a file created after the initial check', async () => {
    const { service, file } = await setup()
    vi.mocked(stat).mockImplementationOnce(async () => {
      await fs.writeFile(file, 'other')
      throw errno('ENOENT')
    })
    await expect(service.write(file, 'edit', null)).rejects.toMatchObject({ code: 'conflict' })
    expect(await fs.readFile(file, 'utf8')).toBe('other')
  })

  it('rechecks the version after syncing the temporary file', async () => {
    const { service, file, dir } = await setup()
    const { version } = await service.write(file, 'first', null)
    duringTempWrite(() => fs.writeFile(file, 'other'))
    await expect(service.write(file, 'edit', version)).rejects.toMatchObject({ code: 'conflict' })
    expect(await fs.readFile(file, 'utf8')).toBe('other')
    expect(await fs.readdir(dir)).toEqual(['note'])
  })

  it('writes through every name of a hard link', async () => {
    const { service, file, alias } = await setup()
    await fs.writeFile(file, 'original')
    await fs.link(file, alias)
    const { ino, uid, gid } = await fs.stat(file)
    await service.write(file, 'new', null)
    expect(await fs.stat(file)).toMatchObject({ ino, uid, gid, nlink: 2 })
    expect(await fs.readFile(alias, 'utf8')).toBe('new')
    expect(open).toHaveBeenCalledWith(file, 'r+')
    expect(rename).not.toHaveBeenCalled()
  })

  it.skipIf(windows).each(['uid', 'gid'] as const)(
    'keeps the inode for a foreign %s',
    async (field) => {
      const { service, file } = await setup()
      await fs.writeFile(file, 'original')
      const { ino, uid, gid } = await fs.stat(file)
      vi.mocked(stat).mockImplementationOnce(async () => {
        const info = await fs.stat(file)
        info[field]++
        return info
      })
      await service.write(file, 'new', null)
      expect(await fs.stat(file)).toMatchObject({ ino, uid, gid })
      expect(await fs.readFile(file, 'utf8')).toBe('new')
      expect(open).toHaveBeenCalledWith(file, 'r+')
      expect(rename).not.toHaveBeenCalled()
    },
  )

  it.each(['EACCES', 'EPERM', 'EROFS'])(
    'saves in place if temp creation fails with %s',
    async (code) => {
      const { service, file } = await setup()
      await fs.writeFile(file, 'original')
      const { ino, uid, gid } = await fs.stat(file)
      vi.mocked(open).mockImplementationOnce(async (_at, flags) => {
        expect(flags).toBe('wx')
        throw errno(code)
      })
      await service.write(file, 'new', null)
      expect(await fs.stat(file)).toMatchObject({ ino, uid, gid })
      expect(await fs.readFile(file, 'utf8')).toBe('new')
      expect(open).toHaveBeenCalledWith(file, 'r+')
      expect(rename).not.toHaveBeenCalled()
    },
  )

  it.runIf(windows)('falls back in place when Windows refuses replacement', async () => {
    const { service, file, dir } = await setup()
    const { version } = await service.write(file, 'first', null)
    vi.mocked(rename).mockRejectedValueOnce(errno('EBUSY'))
    await service.write(file, 'new', version)
    expect(open).toHaveBeenCalledWith(file, 'r+')
    expect(await fs.readFile(file, 'utf8')).toBe('new')
    expect(await fs.readdir(dir)).toEqual(['note'])
  })

  it.skipIf(windows)(
    'replaces the real file without changing the link or permissions',
    async () => {
      const { service, file, alias } = await setup()
      const { version } = await service.write(file, 'old', null)
      await fs.chmod(file, 0o751)
      await fs.symlink(path.basename(file), alias)
      const { ino, uid, gid } = await fs.stat(file)
      await service.write(alias, 'new', version)
      const saved = await fs.stat(file)
      expect(saved.ino).not.toBe(ino)
      expect(saved).toMatchObject({ uid, gid })
      expect(saved.mode & 0o777).toBe(0o751)
      expect(await fs.readlink(alias)).toBe(path.basename(file))
      expect(await fs.readFile(file, 'utf8')).toBe('new')
    },
  )

  it.skipIf(windows)('creates a missing symlink target without replacing the link', async () => {
    const { service, file, alias } = await setup()
    await fs.symlink(path.basename(file), alias)
    await service.write(alias, 'new', null)
    expect(await fs.readlink(alias)).toBe(path.basename(file))
    expect(await fs.readFile(file, 'utf8')).toBe('new')
  })

  it.skipIf(windows)(
    'resolves a linked folder before a parent segment in a dangling link',
    async () => {
      const { service, dir, file, alias } = await setup()
      await fs.mkdir(path.join(dir, 'real', 'child'), { recursive: true })
      await fs.symlink('real/child', path.join(dir, 'hop'))
      await fs.symlink('hop/../note', alias)
      await fs.writeFile(file, 'unrelated')
      await service.write(alias, 'new', null)
      expect(await fs.readFile(file, 'utf8')).toBe('unrelated')
      expect(await fs.readFile(alias, 'utf8')).toBe('new')
    },
  )

  it('does not fall back when an error occurs after temp creation', async () => {
    const { service, file, dir } = await setup()
    await fs.writeFile(file, 'old')
    duringTempWrite(async () => {
      throw errno('EACCES')
    })
    await expect(service.write(file, 'new', null)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await fs.readFile(file, 'utf8')).toBe('old')
    expect(await fs.readdir(dir)).toEqual(['note'])
  })

  it.runIf(process.platform === 'darwin')('preserves macOS extended attributes', async () => {
    const { service, file } = await setup()
    await fs.writeFile(file, 'old')
    const attr = 'com.example.host-file'
    await run('/usr/bin/xattr', ['-w', attr, 'tag', file])
    await service.write(file, 'new', null)
    expect((await run('/usr/bin/xattr', ['-p', attr, file])).stdout.trim()).toBe('tag')
    expect(await fs.readFile(file, 'utf8')).toBe('new')
  })

  it.skipIf(windows || process.getuid?.() === 0)('does not replace a read-only file', async () => {
    const { service, file } = await setup()
    await fs.writeFile(file, 'old', { mode: 0o444 })
    await expect(service.write(file, 'new', null)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await fs.readFile(file, 'utf8')).toBe('old')
  })

  it.skipIf(windows)('writes to a FIFO without replacing it', async () => {
    const { service, file } = await setup()
    await run('mkfifo', [file])
    const reader = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      await service.write(file, 'pipe', null)
      expect((await fs.stat(file)).isFIFO()).toBe(true)
      const bytes = Buffer.alloc(4)
      expect((await reader.read(bytes)).bytesRead).toBe(4)
      expect(bytes.toString()).toBe('pipe')
      expect(rename).not.toHaveBeenCalled()
    } finally {
      await reader.close()
    }
  })

  it.each(['hard link', 'denied temp', 'grew before open'])(
    'refuses an oversized in-place save (%s)',
    async (reason) => {
      const { service, file, alias, dir } = await setup()
      const original = Buffer.alloc(FILE_READ_LIMIT + 1, 0x61)
      await fs.writeFile(file, reason === 'grew before open' ? 'small' : original)
      if (reason === 'denied temp') {
        vi.mocked(open).mockRejectedValueOnce(errno('EACCES'))
      } else {
        await fs.link(file, alias)
        if (reason === 'grew before open') {
          vi.mocked(open).mockImplementationOnce(async (at, flags) => {
            await fs.writeFile(file, original)
            return fs.open(at, flags)
          })
        }
      }
      const names = await fs.readdir(dir)
      await expect(service.write(file, 'short', null)).rejects.toMatchObject({
        code: 'invalid_params',
        message: expect.stringMatching(/too large/i),
      })
      expect((await fs.readFile(file)).equals(original)).toBe(true)
      expect(await fs.readdir(dir)).toEqual(names)
    },
  )

  it('still replaces an oversized file when no in-place backup is needed', async () => {
    const { service, file } = await setup()
    await fs.writeFile(file, Buffer.alloc(FILE_READ_LIMIT + 1, 0x61))
    await service.write(file, 'short', null)
    expect(await fs.readFile(file, 'utf8')).toBe('short')
    expect(rename).toHaveBeenCalledOnce()
  })

  it.each(['restored', 'write failed', 'sync failed'])(
    'reports an interrupted in-place save according to rollback status (%s)',
    async (outcome) => {
      const { service, file, alias } = await setup()
      await fs.writeFile(file, 'original')
      await fs.link(file, alias)
      vi.mocked(open).mockImplementationOnce(async (at, flags) => {
        const handle = await fs.open(at, flags)
        const sync = vi.spyOn(handle, 'sync')
        sync.mockImplementationOnce(async () => {
          if (outcome === 'write failed')
            vi.spyOn(handle, 'write').mockRejectedValueOnce(errno('EIO'))
          if (outcome === 'sync failed') sync.mockRejectedValueOnce(errno('EIO'))
          throw errno('EACCES')
        })
        return handle
      })
      const save = service.write(file, 'cut', null)
      if (outcome === 'restored') {
        await expect(save).rejects.toMatchObject({ code: 'forbidden' })
      } else {
        await expect(save).rejects.toMatchObject({
          code: 'internal',
          message: expect.stringMatching(/file may be incomplete/i),
        })
      }
      expect(await fs.readFile(alias, 'utf8')).toBe(outcome === 'write failed' ? 'cut' : 'original')
    },
  )

  it.each([false, true])(
    'waits for hard-link rollback before saving another name (versioned: %s)',
    async (versioned) => {
      const { service, file, alias } = await setup()
      const { version } = await service.write(file, 'original', null)
      await fs.link(file, alias)
      const writing = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const lookedUpAlias = Promise.withResolvers<void>()
      const events: string[] = []
      vi.mocked(stat).mockImplementation(async (at) => {
        const info = await fs.stat(at)
        if (at === alias) lookedUpAlias.resolve()
        return info
      })
      vi.mocked(open).mockImplementation(async (at, flags, mode) => {
        if (at === alias) events.push('opened alias')
        const handle = await fs.open(at, flags, mode)
        if (at === file && flags === 'r+') {
          const sync = handle.sync.bind(handle)
          vi.spyOn(handle, 'sync')
            .mockImplementationOnce(async () => {
              writing.resolve()
              await release.promise
              throw errno('ENOSPC')
            })
            .mockImplementationOnce(async () => {
              await sync()
              events.push('restored')
            })
        }
        return handle
      })
      const first = expect(service.write(file, 'cut', null)).rejects.toMatchObject({
        code: 'internal',
      })
      await writing.promise
      const second = service.write(alias, 'second', versioned ? version : null)
      await lookedUpAlias.promise
      release.resolve()
      await Promise.all([first, second])
      expect(events).toEqual(['restored', 'opened alias'])
      expect(await fs.readFile(file, 'utf8')).toBe('second')
      expect(await fs.readFile(alias, 'utf8')).toBe('second')
    },
  )

  it('rejects a different inode opened under a hard-link name', async () => {
    const { service, file, alias } = await setup()
    await fs.writeFile(file, 'original')
    await fs.link(file, alias)
    vi.mocked(open).mockImplementationOnce(async (at, flags) => {
      await fs.unlink(file)
      await fs.writeFile(file, 'replacement')
      return fs.open(at, flags)
    })
    await expect(service.write(file, 'edit', null)).rejects.toMatchObject({ code: 'conflict' })
    expect(await fs.readFile(file, 'utf8')).toBe('replacement')
    expect(await fs.readFile(alias, 'utf8')).toBe('original')
  })

  it('checks the version on the hard-link handle that will be written', async () => {
    const { service, file, alias } = await setup()
    const { version } = await service.write(file, 'original', null)
    await fs.link(file, alias)
    vi.mocked(open).mockImplementation(async (at, flags) => {
      if (flags === 'r+') await fs.writeFile(alias, 'external')
      return fs.open(at, flags)
    })
    await expect(service.write(file, 'edit', version)).rejects.toMatchObject({ code: 'conflict' })
    expect(await fs.readFile(alias, 'utf8')).toBe('external')
  })

  it('keeps a replacement installed while creating a file that fails', async () => {
    const { service, file, alias } = await setup()
    await fs.writeFile(alias, 'external')
    vi.mocked(open).mockImplementationOnce(async (at, flags, mode) => {
      const handle = await fs.open(at, flags, mode)
      vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
        await handle.write('part')
        await fs.rename(alias, file)
        throw errno('ENOSPC')
      })
      return handle
    })
    await expect(service.write(file, 'partial', null)).rejects.toMatchObject({
      code: 'internal',
      message: 'ENOSPC',
    })
    expect(await fs.readFile(file, 'utf8')).toBe('external')
  })

  it.skipIf(windows)(
    'keeps a symlink to the failed creation installed at its old name',
    async () => {
      const { service, file, alias } = await setup()
      vi.mocked(open).mockImplementationOnce(async (at, flags, mode) => {
        const handle = await fs.open(at, flags, mode)
        vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
          await handle.write('part')
          await fs.rename(file, alias)
          await fs.symlink(alias, file)
          throw errno('ENOSPC')
        })
        return handle
      })
      await expect(service.write(file, 'partial', null)).rejects.toMatchObject({ code: 'internal' })
      expect(await fs.readlink(file)).toBe(alias)
    },
  )

  it('hides only the atomic save temporary name when hidden files are shown', async () => {
    const { service, file, dir } = await setup()
    await fs.writeFile(file, 'old')
    for (const name of [
      '.kettu-1234.kettu-tmp',
      '.kettu-0123456789abcdef.kettu-tmp.bak',
      '.hidden',
    ]) {
      await fs.writeFile(path.join(dir, name), 'keep')
    }
    const names = (await fs.readdir(dir)).sort()
    let onDisk: string[] = []
    let visible: string[] = []
    let truncated = false
    duringTempWrite(async () => {
      onDisk = await fs.readdir(dir)
      const listing = await service.listDir({ path: dir, includeHidden: true, limit: names.length })
      truncated = listing.truncated
      visible = listing.entries.map((entry) => entry.name).sort()
    })
    await service.write(file, 'new', null)
    expect(onDisk).toHaveLength(names.length + 1)
    expect(truncated).toBe(false)
    expect(visible).toEqual(names)
    expect(await fs.readFile(file, 'utf8')).toBe('new')
  })
})

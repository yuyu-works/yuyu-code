import { promises as fs } from 'node:fs'
import { link, open, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { tempFolder } from '../testing/temp'
import { inspectExport, retireExport } from './export'
import { isAtomicWriteTempName, versionOf } from './write'

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    link: vi.fn(real.link),
    open: vi.fn(real.open),
    rename: vi.fn(real.rename),
    unlink: vi.fn(real.unlink),
  }
})

afterEach(() => {
  vi.resetAllMocks()
})

async function setup() {
  const dir = await tempFolder('export-')
  const target = path.join(dir, 'plan.md')
  const temp = path.join(dir, 'new')
  await fs.writeFile(target, 'ours')
  await fs.writeFile(temp, 'next')
  const expected = { size: 4, hash: versionOf(Buffer.from('ours')) }
  const replace = () =>
    retireExport(target, 'plan.md', process.platform, expected, async () => true, temp)
  return { dir, target, temp, expected, replace }
}

it.each([true, false])(
  'keeps the target readable throughout replacement (links: %s)',
  async (links) => {
    const { dir, target, temp, replace } = await setup()
    const read = () => fs.readFile(target, 'utf8')
    vi.mocked(link).mockImplementation(async (from, to) => {
      expect(await read()).toBe('ours')
      if (!links) throw Object.assign(new Error('No hard links'), { code: 'EOPNOTSUPP' })
      await fs.link(from, to)
      expect(await read()).toBe('ours')
    })
    vi.mocked(rename).mockImplementation(async (from, to) => {
      expect(await read()).toBe('ours')
      await fs.rename(from, to)
      expect(await read()).toBe('next')
    })
    vi.mocked(unlink).mockImplementation(async (file) => {
      await fs.unlink(file)
      expect(await read()).toBe('next')
    })
    await replace()
    expect(link).toHaveBeenCalledWith(target, expect.any(String))
    const backup = String(vi.mocked(link).mock.calls[0]![1])
    expect(isAtomicWriteTempName(path.basename(backup))).toBe(true)
    expect(rename).toHaveBeenCalledExactlyOnceWith(temp, target)
    expect(await fs.readdir(dir)).toEqual(['plan.md'])
    expect(await read()).toBe('next')
  },
)

it('drops only the extra link when the original does not match', async () => {
  const { dir, target, replace } = await setup()
  await fs.writeFile(target, 'mine')
  await expect(replace()).rejects.toMatchObject({ code: 'conflict' })
  expect(rename).not.toHaveBeenCalled()
  expect(await fs.readFile(target, 'utf8')).toBe('mine')
  expect((await fs.readdir(dir)).sort()).toEqual(['new', 'plan.md'])
})

it('keeps an edit made through the old file after the atomic swap', async () => {
  const { target, replace } = await setup()
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await fs.rename(from, to)
    if (to === target) await fs.writeFile(String(vi.mocked(link).mock.calls[0]![1]), 'mine')
  })
  await expect(replace()).rejects.toMatchObject({ code: 'conflict', data: { committed: true } })
  const backup = String(vi.mocked(link).mock.calls[0]![1])
  expect(await fs.readFile(backup, 'utf8')).toBe('mine')
  expect(await fs.readFile(target, 'utf8')).toBe('next')
})

it.each([2, 3])('bounds retries when metadata changes during %i reads', async (changes) => {
  const { target } = await setup()
  let reads = 0
  vi.mocked(open).mockImplementation(async (...args) => {
    const handle = await fs.open(...args)
    if (++reads <= changes) await fs.utimes(target, 100 + reads, 100 + reads)
    return handle
  })
  const reading = inspectExport(target, 'plan.md', 4)
  if (changes === 2) {
    expect((await reading).hash).toBe(versionOf(Buffer.from('ours')))
  } else {
    await expect(reading).rejects.toMatchObject({ code: 'unavailable' })
  }
  expect(reads).toBe(3)
})

it('keeps a replacement by another editor after linking the backup', async () => {
  const { dir, target, replace } = await setup()
  const editor = path.join(dir, 'editor')
  await fs.writeFile(editor, 'mine')
  vi.mocked(link).mockImplementation(async (from, to) => {
    await fs.link(from, to)
    await fs.rename(editor, target)
  })
  await expect(replace()).rejects.toMatchObject({ code: 'conflict' })
  expect(await fs.readFile(target, 'utf8')).toBe('mine')
})

it('rechecks a timestamp change between the backup read and the swap', async () => {
  const { target, temp, expected } = await setup()
  let checks = 0
  const sameParent = async () => {
    if (++checks === 2) await fs.utimes(target, 101, 101)
    return true
  }
  await retireExport(target, 'plan.md', process.platform, expected, sameParent, temp)
  expect(await fs.readFile(target, 'utf8')).toBe('next')
})

it('keeps the backup without reporting an edit if it is busy after the swap', async () => {
  const { target, replace } = await setup()
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await fs.rename(from, to)
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
  })
  await replace()
  const backup = String(vi.mocked(link).mock.calls[0]![1])
  expect(await fs.readFile(backup, 'utf8')).toBe('ours')
  expect(await fs.readFile(target, 'utf8')).toBe('next')
})

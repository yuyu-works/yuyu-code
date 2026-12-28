import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { iconSize, iconType } from '@shared/image-header'
import {
  PrivacyPictures,
  convertMacPicture,
  pictureSize,
  windowsPictureSize,
} from './privacy-picture'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'privacy-'))
  const store = new PrivacyPictures(
    dir,
    async (source, file) => {
      await writeFile(file, source)
      if (source === 'partial') throw new Error('sensitive filename')
    },
    async (file) => {
      const bytes = await readFile(file, 'utf8')
      if (bytes === 'broken') throw new Error(file)
      return 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64')
    },
  )
  return { dir, store }
}

it('cleans only abandoned private conversions and keeps the last good copy', async () => {
  const { dir, store } = await fixture()
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const uuid = '10000000-1234-4321-a123-123456789123'
  const live = '.cover-' + process.pid + '-' + uuid + '.jpg'
  const dead = '.cover-2147483647-' + uuid + '.jpg'
  const old = '.' + uuid + '.jpg'
  const keep = [
    live,
    'cover-123.jpg',
    '.unrelated.jpg',
    '.cover-12-temp.jpg',
    '.' + uuid.replace('1000', '2000') + '.jpg',
  ]
  for (const name of [...keep, dead, old]) await writeFile(join(dir, name), 'fixture')
  await utimes(join(dir, old), 1, 1)
  await store.cleanup()
  expect((await readdir(dir)).sort()).toEqual(keep.sort())
})

it('aborts a pending conversion on shutdown without publishing it', async () => {
  const { dir, store } = await fixture()
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await store.replace('old')
  const before = await store.current()
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const pending = new PrivacyPictures(
    dir,
    async (_, file, signal) => {
      await writeFile(file, 'half')
      started.resolve()
      await finish.promise
      expect(signal.aborted).toBe(true)
    },
    async () => 'new',
  )
  const result = pending.replace('new')
  await started.promise
  pending.stop()
  finish.resolve()
  await expect(result).rejects.toThrow('Cannot open picture')
  expect(await store.current()).toEqual(before)
  expect(await readdir(dir)).toHaveLength(1)
})

it('keeps only the new copy after a successful replacement, even after a clock rollback', async () => {
  const { dir, store } = await fixture()
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'cover-9000000000000.jpg'), 'old')
  const thumbnail = await store.replace('new')
  expect(await readdir(dir)).toEqual(['cover-9000000000001.jpg'])
  expect(await store.current()).toEqual({ path: join(dir, 'cover-9000000000001.jpg'), thumbnail })
})

it.each(['partial', 'broken'])(
  'preserves the original after a %s write without leaking paths',
  async (source) => {
    const { dir, store } = await fixture()
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await store.replace('old')
    const before = await store.current()
    await expect(store.replace(source)).rejects.toThrow(/^Cannot open picture$/)
    expect(await store.current()).toEqual(before)
    expect(await readdir(dir)).toHaveLength(1)
    await writeFile(before!.path, 'broken')
    expect(await store.current()).toBeNull()
  },
)

it.runIf(process.platform === 'darwin')(
  'stores upright HEIC pixels and never upscales a small photo',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'privacy-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const source = join(dir, 'test image.heic')
    const target = join(dir, 'copy.jpg')
    const create = `
 ObjC.import('Foundation')
 ObjC.import('CoreGraphics')
 ObjC.import('ImageIO')
 function run(a) {
   const ctx=$.CGBitmapContextCreate(null,60,40,8,0,$.CGColorSpaceCreateDeviceRGB(),1)
   const dest=$.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(a[0]),$('public.heic'),1,null)
   $.CGImageDestinationAddImage(dest,$.CGBitmapContextCreateImage(ctx),$({Orientation:6}))
   if (!$.CGImageDestinationFinalize(dest)) throw Error()
 }`
    await promisify(execFile)('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      create,
      '--',
      source,
    ])
    await convertMacPicture(source, target)
    const jpeg = await readFile(target)
    expect(iconType(jpeg)).toBe('image/jpeg')
    expect(iconSize(jpeg, 'image/jpeg')).toEqual({ width: 40, height: 60 })
    await writeFile(source, 'bad')
    await expect(convertMacPicture(source, join(dir, 'bad.jpg'))).rejects.toThrow()
    expect(await readdir(dir)).not.toContain('bad.jpg')
  },
)

it('reads the intended portrait size on Windows and rejects a truncated saved JPEG', async () => {
  const { dir } = await fixture()
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'photo.jpg')
  const exif = '45786966000049492a0008000000010012010300010000000600000000000000'
  await writeFile(source, Buffer.from('ffd8ffe10022' + exif + 'ffc0000b080028003c01011100', 'hex'))
  expect(await pictureSize(source)).toEqual({ width: 40, height: 60 })
  await expect(pictureSize(source, true)).rejects.toThrow()
})

it('checks Windows thumbnails for orientation and caps their size at the original or 5120', () => {
  const portrait = { width: 40, height: 60 }
  expect(windowsPictureSize(portrait, { width: 400, height: 600 })).toEqual(portrait)
  expect(windowsPictureSize({ width: 6000, height: 3000 }, { width: 6000, height: 3000 })).toEqual({
    width: 5120,
    height: 2560,
  })
  expect(() => windowsPictureSize(portrait, { width: 600, height: 400 })).toThrow()
})

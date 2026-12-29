import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Theme } from '@shared/themes'
import { Graphics, parseGraphics, startGraphics } from './graphics'
import { resolveWindowMaterial } from './theme-window'

const { app, broadcast } = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { getPath: vi.fn() }),
    broadcast: vi.fn(),
  }
})
vi.mock('electron', () => ({ app }))
vi.mock('./events', () => ({ broadcast }))
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Graphics, parseGraphics } from './graphics'
=======
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Theme } from '@shared/themes'
import { Graphics, parseGraphics } from './graphics'
import { resolveWindowMaterial } from './theme-window'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

let folder = ''
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'kettu-graphics-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const DEFAULTS = { acceleration: true, active: true, crashedLastRun: false }

test('tells open windows about the first GPU crash but ignores normal exits and other processes', async () => {
  app.getPath.mockReturnValue(folder)
  startGraphics()
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'clean-exit' })
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'killed' })
  app.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed' })
  await vi.dynamicImportSettled()
  expect(broadcast).not.toHaveBeenCalled()

  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' })
  await vi.dynamicImportSettled()
  expect(broadcast).toHaveBeenCalledTimes(1)
  expect(broadcast).toHaveBeenCalledWith('app:command', { kind: 'gpu-crashed' })
  expect(new Graphics(folder).status()).toEqual(DEFAULTS)
})

test('keeps acceleration on for a missing or damaged file', async () => {
  expect(new Graphics(folder).status()).toEqual(DEFAULTS)
  for (const text of ['', '{', 'null', '[]', '{"acceleration":"no","crashedAt":"x"}']) {
    expect(parseGraphics(text)).toEqual({ acceleration: true, crashedAt: null })
  }
  await writeFile(join(folder, 'graphics.json'), '{"acceleration":')
  expect(new Graphics(folder).status()).toEqual(DEFAULTS)
})

test('tells the next start of two crashes close together, until the user answers', async () => {
  const run = new Graphics(folder)
  run.crashed(1_000)
  run.crashed(1_000 + 11 * 60_000)
  expect(new Graphics(folder).status()).toEqual(DEFAULTS)
  run.crashed(1_000 + 12 * 60_000)
  // This run says nothing: its window may be gone at any moment.
  expect(run.status()).toEqual(DEFAULTS)

  const next = new Graphics(folder)
  expect(next.status()).toEqual({ ...DEFAULTS, crashedLastRun: true })
  await next.dismissNotice()
  expect(next.status()).toEqual(DEFAULTS)
  expect(new Graphics(folder).status()).toEqual(DEFAULTS)
})

test('applies the choice at the next start', async () => {
  const run = new Graphics(folder)
  expect(await run.setAcceleration(false)).toEqual({
    acceleration: false,
    active: true,
    crashedLastRun: false,
  })
  expect(new Graphics(folder).status()).toEqual({
    acceleration: false,
    active: false,
    crashedLastRun: false,
  })
  expect(JSON.parse(await readFile(join(folder, 'graphics.json'), 'utf8'))).toEqual({
    version: 1,
    acceleration: false,
    crashedAt: null,
  })
})

test('saves the choice and the closed notice at the same time', async () => {
  await writeFile(join(folder, 'graphics.json'), '{"crashedAt":1}')
  const run = new Graphics(folder)
  await Promise.all([run.setAcceleration(false), run.dismissNotice(), run.dismissNotice()])
  expect(parseGraphics(await readFile(join(folder, 'graphics.json'), 'utf8'))).toEqual({
    acceleration: false,
    crashedAt: null,
  })
})

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
test('forces opaque Windows window material when hardware acceleration is disabled', () => {
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
=======
test('forces opaque Windows window material when hardware acceleration is disabled (#13483)', () => {
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  const acrylicTheme = {
    window: { material: 'acrylic' },
  } as unknown as Theme
  const micaTheme = {
    window: { material: 'mica' },
  } as unknown as Theme

  expect(resolveWindowMaterial(acrylicTheme, 'dark', 'win32', false, true)).toEqual({
    kind: 'material',
    material: 'acrylic',
  })
  expect(resolveWindowMaterial(micaTheme, 'dark', 'win32', false, true)).toEqual({
    kind: 'material',
    material: 'mica',
  })
  expect(resolveWindowMaterial(acrylicTheme, 'dark', 'win32', false, false)).toEqual({
    kind: 'opaque',
  })
  expect(resolveWindowMaterial(micaTheme, 'dark', 'win32', false, false)).toEqual({
    kind: 'opaque',
  })
})

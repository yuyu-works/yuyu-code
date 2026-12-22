import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { WebContents } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotFileResult } from '@shared/host-control'

const ARTIFACT = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
const HOST = 'a'.repeat(32)

const { write, icon } = vi.hoisted(() => ({
  write: vi.fn<(items: { data: Record<string, unknown> }[]) => Promise<void>>(async () => {}),
  icon: { isEmpty: () => false },
}))
vi.mock('electron', () => ({
  app: { getFileIcon: vi.fn(async () => icon) },
  clipboard: { write },
  ClipboardItem: class {
    constructor(readonly data: Record<string, unknown>) {}
  },
  nativeImage: { createEmpty: () => ({ isEmpty: () => true }) },
}))
vi.mock('./artifacts/files', async () => {
  const { parseArtifactRef } = await import('@shared/artifacts')
  return {
    parseVersion: (id: unknown, version: unknown) => {
      if (!parseArtifactRef(id)) throw new Error('Not an artifact id')
      if (!Number.isSafeInteger(version) || (version as number) < 1)
        throw new Error('Not a version')
      return { id, version }
    },
  }
})
vi.mock('./file-access', () => ({ loadDragIcon: () => icon }))
vi.mock('./i18n', () => ({ t: (key: string) => key }))

const { parseResultFiles, ResultFiles } = await import('./result-files')

const inBot = (name: string): string => path.join(os.tmpdir(), 'bot 1', name)

function make(botFile: (botId: string, file: string) => Promise<BotFileResult>) {
  return new ResultFiles({
    artifact: async (id, version) => path.join(os.tmpdir(), `${id}-v${version}`, 'Quote.xlsx'),
    botFile,
  })
}

function windowContents() {
  const startDrag = vi.fn<(item: Electron.Item) => void>()
  return { contents: { isDestroyed: () => false, startDrag } as unknown as WebContents, startDrag }
}

beforeEach(() => write.mockClear())

describe('parseResultFiles', () => {
  it('takes versions and files of a Bot, and nothing else of theirs', () => {
    expect(
      parseResultFiles([
        { kind: 'artifact', id: `${HOST}:${ARTIFACT}`, version: 2, path: '/etc/passwd' },
        { kind: 'file', botId: 'bot_1', path: 'out/quote.xlsx', absolutePath: '/etc/passwd' },
      ]),
    ).toEqual([
      { kind: 'artifact', id: `${HOST}:${ARTIFACT}`, version: 2 },
      { kind: 'file', botId: 'bot_1', path: 'out/quote.xlsx' },
    ])
  })

  it.each([
    ['no list', { kind: 'artifact', id: ARTIFACT, version: 1 }],
    ['an empty list', []],
    ['more than a result holds', Array(33).fill({ kind: 'artifact', id: ARTIFACT, version: 1 })],
    ['a path on the disk', ['/etc/passwd']],
    ['another kind', [{ kind: 'path', path: '/etc/passwd' }]],
    ['no artifact', [{ kind: 'artifact', id: '../../etc/passwd', version: 1 }]],
    ['no version', [{ kind: 'artifact', id: ARTIFACT, version: 0 }]],
    ['a file without its Bot', [{ kind: 'file', path: 'quote.xlsx' }]],
    ['a file without its path', [{ kind: 'file', botId: 'bot_1', path: '' }]],
    ['a path with a NUL', [{ kind: 'file', botId: 'bot_1', path: 'quote.xlsx\0.txt' }]],
    ['a path too long', [{ kind: 'file', botId: 'bot_1', path: 'a'.repeat(4_097) }]],
  ])('refuses %s', (_, value) => {
    expect(() => parseResultFiles(value)).toThrow()
  })
})

describe('ResultFiles', () => {
  it('copies the files the host checked, as the system lists copied files', async () => {
    const asked: string[] = []
    const files = make(async (botId, file) => {
      asked.push(`${botId} ${file}`)
      return { kind: 'found', path: inBot('11 月 #1.csv') }
    })

    await files.copy([
      { kind: 'artifact', id: ARTIFACT, version: 3 },
      { kind: 'file', botId: 'bot_1', path: 'out/11 月 #1.csv' },
    ])

    expect(asked).toEqual(['bot_1 out/11 月 #1.csv'])
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]![0][0]!.data).toEqual({
      'text/uri-list': [
        pathToFileURL(path.join(os.tmpdir(), `${ARTIFACT}-v3`, 'Quote.xlsx')).href,
        pathToFileURL(inBot('11 月 #1.csv')).href,
      ].join('\r\n'),
    })
  })

  it.each<[BotFileResult, string]>([
    [{ kind: 'not_found' }, 'media.goneNamed'],
    [{ kind: 'failed' }, 'artifacts.hostSilent'],
  ])('leaves the clipboard alone when one file is %j', async (result, message) => {
    const files = make(async () => result)
    await expect(
      files.copy([
        { kind: 'artifact', id: ARTIFACT, version: 1 },
        { kind: 'file', botId: 'bot_1', path: 'gone.csv' },
      ]),
    ).rejects.toThrow(message)
    expect(write).not.toHaveBeenCalled()
  })

  it('drags only a file made ready for that window, the last one asked for, once', async () => {
    let release: (result: BotFileResult) => void = () => {}
    const files = make((_, file) =>
      file === 'slow.csv'
        ? new Promise((resolve) => (release = resolve))
        : Promise.resolve({ kind: 'found', path: inBot(file) }),
    )
    const window = windowContents()
    const other = windowContents()

    const slow = files.readyDrag(window.contents, { kind: 'file', botId: 'b', path: 'slow.csv' })
    files.drag(window.contents)
    await files.readyDrag(window.contents, { kind: 'file', botId: 'b', path: 'last.csv' })
    release({ kind: 'found', path: inBot('slow.csv') })
    await slow
    files.drag(other.contents)
    files.drag(window.contents)
    files.drag(window.contents)

    expect(other.startDrag).not.toHaveBeenCalled()
    expect(window.startDrag.mock.calls).toEqual([[{ file: inBot('last.csv'), icon }]])
  })
})

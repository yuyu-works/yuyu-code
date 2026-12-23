import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginPickAnswer, PluginPickRequest } from '@shared/plugin-files'

interface Choice {
  canceled: boolean
  filePaths: string[]
}

const electron = vi.hoisted(() => ({
  windows: new Map<number, unknown>(),
  showOpenDialog: vi.fn(),
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromId: (id: number) => electron.windows.get(id) ?? null },
  dialog: { showOpenDialog: electron.showOpenDialog },
}))
vi.mock('./i18n', () => ({
  t: (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key),
}))

const { pickPluginFiles } = await import('./plugin-files')

function addWindow(id: number, more: Record<string, boolean> = {}): object {
  const is = {
    destroyed: false,
    gone: false,
    focused: true,
    visible: true,
    loading: false,
    ...more,
  }
  const window = {
    isDestroyed: () => is.destroyed,
    isFocused: () => is.focused,
    isVisible: () => is.visible,
    webContents: { isDestroyed: () => is.gone, isLoadingMainFrame: () => is.loading },
  }
  electron.windows.set(id, window)
  return window
}

const request: PluginPickRequest = {
  id: 'pick_1',
  windowId: 7,
  title: 'Reference images',
  accept: ['image/png', 'image/jpeg'],
  maxItems: 3,
}

function pick(more: Partial<PluginPickRequest> = {}) {
  const answers: PluginPickAnswer[] = []
  const done = pickPluginFiles({ ...request, ...more }, (answer) => {
    answers.push(answer)
  })
  return { answers, done }
}

/** Has the next picker stay open until the test closes it. */
function heldPicker(): (choice: Choice) => void {
  const choice = Promise.withResolvers<Choice>()
  electron.showOpenDialog.mockReturnValueOnce(choice.promise)
  return choice.resolve
}

let dir = ''

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'plugin-files-')))
  electron.windows.clear()
  electron.showOpenDialog.mockReset()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe("the picker of a plugin's page", () => {
  it.each([
    ['is gone', null],
    ['is closed', { destroyed: true }],
    ['has lost its page', { gone: true }],
    ['is behind another', { focused: false }],
    ['is hidden', { visible: false }],
    ['is loading another page', { loading: true }],
  ])('opens over no window that %s', async (_, state) => {
    if (state) addWindow(7, state)
    const { answers, done } = pick()
    await done
    expect(answers).toEqual([{ state: 'refused', code: 'unavailable' }])
    expect(electron.showOpenDialog).not.toHaveBeenCalled()
  })

  it('names the plugin, offers the types asked for and says at once that it opened', async () => {
    const window = addWindow(7)
    const close = heldPicker()
    const { answers, done } = pick()
    expect(answers).toEqual([{ state: 'opened' }])
    const label = 'dialogs.pluginImages {"plugin":"Reference images","count":3}'
    expect(electron.showOpenDialog.mock.calls).toEqual([
      [
        window,
        {
          title: label,
          message: label,
          properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
          filters: [{ name: 'dialogs.imagesFilter', extensions: ['png', 'jpg', 'jpeg'] }],
        },
      ],
    ])
    close({ canceled: true, filePaths: [] })
    await done
    expect(answers).toEqual([{ state: 'opened' }, { state: 'cancelled' }])
  })

  it('opens one picker in a window, also after the page that asked is gone', async () => {
    addWindow(7)
    addWindow(8)
    const close = heldPicker()
    const first = pick({ maxItems: 1 })
    expect(electron.showOpenDialog.mock.lastCall![1].properties).not.toContain('multiSelections')
    const second = pick()
    await second.done
    expect(second.answers).toEqual([{ state: 'refused', code: 'busy' }])
    const closeOther = heldPicker()
    const other = pick({ windowId: 8 })
    expect(other.answers).toEqual([{ state: 'opened' }])
    close({ canceled: true, filePaths: [] })
    closeOther({ canceled: true, filePaths: [] })
    await Promise.all([first.done, other.done])
    electron.showOpenDialog.mockRejectedValueOnce(new Error('No picker'))
    const failed = pick()
    await failed.done
    expect(failed.answers.at(-1)).toEqual({ state: 'refused', code: 'unavailable' })
    heldPicker()({ canceled: true, filePaths: [] })
    const next = pick()
    await next.done
    expect(next.answers).toEqual([{ state: 'opened' }, { state: 'cancelled' }])
  })

  it.skipIf(process.platform === 'win32')(
    'gives the real folder of a file, and a link in place of a file as the link it is',
    async () => {
      addWindow(7)
      await mkdir(join(dir, 'real'))
      await writeFile(join(dir, 'real', 'a.png'), 'a')
      await symlink(join(dir, 'real'), join(dir, 'shortcut'))
      await symlink(join(dir, 'real', 'a.png'), join(dir, 'real', 'link.png'))
      const chosen = ['shortcut/a.png', 'shortcut/link.png', 'gone/b.png', 'real/a.png', 'more.png']
      electron.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: chosen.map((name) => join(dir, name)),
      })
      const { answers, done } = pick()
      await done
      // One more than asked for is all it takes to refuse a choice.
      const paths = ['real/a.png', 'real/link.png', 'gone/b.png', 'real/a.png']
      expect(answers[1]).toEqual({ state: 'chosen', paths: paths.map((name) => join(dir, name)) })
    },
  )
})

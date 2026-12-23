// The system's file picker for a plugin's page (`yuyu.files.pick`), which is where the paths of the
// images it may read come from. It opens only over the window whose page the user just acted on.

import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import type { PluginPickAnswer, PluginPickRequest } from '@shared/plugin-files'
import type { MediaRef } from '@shared/plugin-media'
import { t } from './i18n'
import { liveContents } from './live-contents'

const EXTENSIONS: Record<MediaRef['mime'], string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
}

/** The windows with a picker open. Only the user can close one, also after its page is gone. */
const open = new Set<number>()

/** The window, while the user works in it: a picker never comes up over anything else. */
function windowInUse(id: number): BrowserWindow | null {
  const window = BrowserWindow.fromId(id)
  const page = liveContents(window)
  return window && page && window.isFocused() && window.isVisible() && !page.isLoadingMainFrame()
    ? window
    : null
}

/** The chosen file in its folder's real place. A link in place of the file itself stays one. */
async function located(path: string): Promise<string> {
  try {
    return join(await realpath(dirname(path)), basename(path))
  } catch {
    // The agent host refuses what it cannot read.
    return path
  }
}

export async function pickPluginFiles(
  { windowId, title, accept, maxItems }: PluginPickRequest,
  answer: (answer: PluginPickAnswer) => void,
): Promise<void> {
  const window = windowInUse(windowId)
  if (!window) return answer({ state: 'refused', code: 'unavailable' })
  if (open.has(windowId)) return answer({ state: 'refused', code: 'busy' })
  open.add(windowId)
  try {
    const label = t('dialogs.pluginImages', { plugin: title, count: maxItems })
    const choice = dialog.showOpenDialog(window, {
      title: label,
      // macOS shows no title over a window's own picker.
      message: label,
      properties:
        maxItems > 1
          ? ['openFile', 'multiSelections', 'dontAddToRecent']
          : ['openFile', 'dontAddToRecent'],
      filters: [
        {
          name: t('dialogs.imagesFilter'),
          extensions: accept.flatMap((type) => EXTENSIONS[type]),
        },
      ],
    })
    answer({ state: 'opened' })
    const { canceled, filePaths } = await choice
    if (canceled || !filePaths.length) return answer({ state: 'cancelled' })
    // One past the limit is enough to say there are too many.
    const paths = await Promise.all(filePaths.slice(0, maxItems + 1).map(located))
    answer({ state: 'chosen', paths })
  } catch {
    answer({ state: 'refused', code: 'unavailable' })
  } finally {
    open.delete(windowId)
  }
}

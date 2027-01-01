import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  app,
  screen,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type Rectangle,
  type WebContents,
  type WindowOpenHandlerResponse,
} from 'electron'
import { limitBroadcasts } from '../events'
import { JsonFileWriter, readJsonFile } from '../json-file'
import { liveContents } from '../live-contents'
import { createLogger } from '../log'

const WIDTH = 380
const MIN = 240
const GAP = 20
const children = new Set<BrowserWindow>()
export function closeSmallWindows(quitting = false) {
  for (const win of children) {
    if (win.isDestroyed()) continue
    if (quitting) win.destroy()
    else win.close()
  }
}
const pending = new WeakMap<WebContents, { name: string; ratio: number }>()
const unthrottled = new WeakMap<WebContents, number>()
type Placement = Rectangle & { displayId?: number }
let saved: Placement | undefined
let writer: JsonFileWriter | undefined

/** A single named blank child shares the opener's renderer, including its live decoder. */
export async function prepareSmallWindow(
  sender: WebContents,
  ratio: unknown,
): Promise<string | null> {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) return null
  if (!writer) {
    const path = join(app.getPath('userData'), 'small-screen.json')
    const result = await readJsonFile(path)
    if (result.kind === 'ok' && result.value) {
      const rect = result.value as Placement
      if ([rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger)) saved = rect
    }
    if (result.kind !== 'failed') writer = new JsonFileWriter(path, createLogger('small-screen'))
  }
  const name = randomUUID()
  pending.set(sender, { name, ratio })
  return name
}

function place(owner: BrowserWindow, ratio: number, rect?: Placement) {
  const display =
    rect &&
    screen
      .getAllDisplays()
      .find(({ id, workArea: a }) =>
        rect.displayId !== undefined
          ? id === rect.displayId
          : rect.x < a.x + a.width &&
            rect.x + rect.width > a.x &&
            rect.y < a.y + a.height &&
            rect.y + rect.height > a.y,
      )
  const area = (
    display || (rect ? screen.getPrimaryDisplay() : screen.getDisplayMatching(owner.getBounds()))
  ).workArea
  // On a short display a portrait picture can hit the height limit before the minimum width.
  const maxWidth = Math.max(1, Math.floor(Math.min(area.width, area.height * ratio) / 2))
  const minWidth = Math.min(MIN, maxWidth)
  const width = Math.max(minWidth, Math.min(rect?.width ?? WIDTH, maxWidth))
  const height = Math.round(width / ratio)
  const right = area.x + area.width - width
  const bottom = area.y + area.height - height
  return {
    x: Math.max(area.x, Math.min(right, display && rect ? rect.x : right - GAP)),
    y: Math.max(area.y, Math.min(bottom, display && rect ? rect.y : bottom - GAP)),
    width,
    height,
    minWidth,
    minHeight: Math.round(minWidth / ratio),
    maxWidth,
    maxHeight: Math.round(maxWidth / ratio),
  }
}

export function openSmallWindow(
  owner: BrowserWindow,
  details: { url: string; frameName: string },
  create: (options: BrowserWindowConstructorOptions) => BrowserWindow,
  onChange?: (child: BrowserWindow | null) => void,
): WindowOpenHandlerResponse | undefined {
  const source = liveContents(owner)
  const request = source && pending.get(source)
  if (!source || !request || details.url !== 'about:blank' || details.frameName !== request.name)
    return
  pending.delete(source)
  const { ratio } = request
  return {
    action: 'allow',
    createWindow(options) {
      const win = create({
        ...options,
        ...place(owner, ratio, saved),
        ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
        focusable: false,
        acceptFirstMouse: true,
        roundedCorners: true,
        hiddenInMissionControl: true,
        frame: false,
        titleBarStyle: 'default',
        trafficLightPosition: undefined,
        titleBarOverlay: false,
        resizable: true,
        fullscreenable: false,
        maximizable: false,
        skipTaskbar: true,
        show: false,
      })
      children.add(win)
      const contents = win.webContents
      limitBroadcasts(contents, [])
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-navigate', (event) => event.preventDefault())
      win.setAspectRatio(ratio)
      win.setAlwaysOnTop(true, 'floating')
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      })
      let displayId = screen.getDisplayMatching(win.getBounds()).id
      const remember = () => {
        if (win.isDestroyed()) return
        const rect = win.getBounds()
        const id = screen.getDisplayMatching(rect).id
        saved = id === undefined ? rect : { ...rect, displayId: id }
        writer?.schedule(saved)
        if (id !== displayId) {
          displayId = id
          const size = place(owner, ratio, saved)
          win.setMinimumSize(size.minWidth, size.minHeight)
          win.setMaximumSize(size.maxWidth, size.maxHeight)
        }
      }
      const reposition = () => {
        if (win.isDestroyed() || owner.isDestroyed()) return
        const { minWidth, minHeight, maxWidth, maxHeight, ...bounds } = place(owner, ratio, {
          ...win.getBounds(),
          displayId,
        })
        win.setMaximumSize(maxWidth, maxHeight)
        win.setMinimumSize(minWidth, minHeight)
        win.setBounds(bounds)
        remember()
      }
      win.on('move', remember)
      win.on('resize', remember)
      screen.on('display-added', reposition)
      screen.on('display-removed', reposition)
      screen.on('display-metrics-changed', reposition)
      const close = () => {
        if (!win.isDestroyed()) win.close()
      }
      owner.once('closed', close)
      const navigate = (
        event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (event.isMainFrame && !event.isSameDocument) close()
      }
      source.on('did-start-navigation', navigate)
      const active = unthrottled.get(source) ?? 0
      if (active > 0) unthrottled.set(source, active + 1)
      else if (source.getBackgroundThrottling?.()) {
        source.setBackgroundThrottling(false)
        unthrottled.set(source, 1)
      }
      win.once('closed', () => {
        children.delete(win)
        owner.off('closed', close)
        source.off('did-start-navigation', navigate)
        screen.off('display-added', reposition)
        screen.off('display-removed', reposition)
        screen.off('display-metrics-changed', reposition)
        const remaining = (unthrottled.get(source) ?? 0) - 1
        if (remaining > 0) unthrottled.set(source, remaining)
        else if (remaining === 0) {
          unthrottled.delete(source)
          liveContents(owner)?.setBackgroundThrottling(true)
        }
        onChange?.(null)
      })
      onChange?.(win)
      win.showInactive()
      return contents
    },
  }
}

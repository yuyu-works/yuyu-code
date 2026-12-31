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

const WIDTH = 420
const MIN = 280
const MAX = 720
const GAP = 18
const pending = new WeakMap<WebContents, { name: string; ratio: number }>()
let saved: Rectangle | undefined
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
      const rect = result.value as Rectangle
      if ([rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger)) saved = rect
    }
    if (result.kind !== 'failed') writer = new JsonFileWriter(path, createLogger('small-screen'))
  }
  const name = randomUUID()
  pending.set(sender, { name, ratio })
  return name
}

function place(owner: BrowserWindow, ratio: number, rect?: Rectangle) {
  const display =
    rect &&
    screen
      .getAllDisplays()
      .find(
        ({ workArea: a }) =>
          rect.x < a.x + a.width &&
          rect.x + rect.width > a.x &&
          rect.y < a.y + a.height &&
          rect.y + rect.height > a.y,
      )
  const area = (display || screen.getDisplayMatching(owner.getBounds())).workArea
  // On a short display, a portrait picture may not fit at the usual minimum width.
  const available = Math.max(1, Math.min(area.width, Math.floor(area.height * ratio)))
  const minWidth = Math.min(MIN, available)
  const width = Math.max(minWidth, Math.min(rect?.width ?? WIDTH, MAX, available))
  const height = Math.round(width / ratio)
  const right = area.x + area.width - width
  const x = display && rect ? rect.x : right - GAP
  const y = display && rect ? rect.y : area.y + GAP
  return {
    x: Math.max(area.x, Math.min(right, x)),
    y: Math.max(area.y, Math.min(area.y + area.height - height, y)),
    width,
    height,
    minWidth,
    minHeight: Math.round(minWidth / ratio),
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
        maxWidth: MAX,
        maxHeight: Math.round(MAX / ratio),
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
      const remember = () => {
        if (win.isDestroyed()) return
        saved = win.getBounds()
        writer?.schedule(saved)
      }
      const reposition = () => {
        if (win.isDestroyed() || owner.isDestroyed()) return
        const { minWidth, minHeight, ...bounds } = place(owner, ratio, win.getBounds())
        win.setMinimumSize(minWidth, minHeight)
        win.setBounds(bounds)
      }
      win.on('move', remember)
      win.on('resize', remember)
      screen.on('display-added', reposition)
      screen.on('display-removed', reposition)
      screen.on('display-metrics-changed', reposition)
      const close = () => {
        if (!win.isDestroyed()) win.destroy()
      }
      owner.once('closed', close)
      const navigate = (
        event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (event.isMainFrame && !event.isSameDocument) close()
      }
      source.on('did-start-navigation', navigate)
      const throttled = source.getBackgroundThrottling?.()
      if (throttled) source.setBackgroundThrottling(false)
      win.once('closed', () => {
        owner.off('closed', close)
        source.off('did-start-navigation', navigate)
        screen.off('display-added', reposition)
        screen.off('display-removed', reposition)
        screen.off('display-metrics-changed', reposition)
        if (throttled) liveContents(owner)?.setBackgroundThrottling(true)
        onChange?.(null)
      })
      onChange?.(win)
      win.show()
      return contents
    },
  }
}

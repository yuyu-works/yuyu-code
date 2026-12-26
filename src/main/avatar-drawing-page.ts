// The hidden window avatars are drawn in: a sandboxed page in a session of its own that loads
// nothing over the network. It draws to a canvas kept in memory, so the work stays in the page's
// own process and ends with it.

import { BrowserWindow, session, type Session } from 'electron'
import type { DrawingPage } from './avatar-drawings'
import { limitBroadcasts } from './events'
import { restrictPermissions } from './permissions'

/** The longest side of a drawing in pixels: the largest avatar, 64 px, on a 4x display. */
const SIDE = 256
const CSP = "default-src 'none'; img-src data:"
const PAGE = `data:text/html,${encodeURIComponent(
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${CSP}">`,
)}`

let drawingSession: Session | null = null

function ownSession(): Session {
  if (drawingSession) return drawingSession
  const own = session.fromPartition('kettu-avatar-drawings', { cache: false })
  restrictPermissions(
    own,
    () => false,
    () => true,
  )
  own.on('will-download', (_, item) => item.cancel())
  own.webRequest.onBeforeRequest(({ url }, callback) =>
    callback({ cancel: !url.startsWith('data:') }),
  )
  drawingSession = own
  return own
}

const script = (source: string): string => `(async () => {
  const image = new Image()
  image.src = ${JSON.stringify(source)}
  try { await image.decode() } catch { return null }
  const { naturalWidth: width, naturalHeight: height } = image
  if (!width || !height) return null
  const scale = ${SIDE} / Math.max(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
})()`

export function openDrawingPage(): DrawingPage {
  const window = new BrowserWindow({
    show: false,
    width: SIDE,
    height: SIDE,
    webPreferences: {
      // Marks the window as none of the app's own, too.
      offscreen: true,
      session: ownSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })
  const contents = window.webContents
  limitBroadcasts(contents, [])
  contents.setAudioMuted(true)
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  return {
    ready: contents.loadURL(PAGE),
    draw: async (source) => {
      const drawn: unknown = await contents.executeJavaScript(script(source))
      return typeof drawn === 'string' ? drawn : null
    },
    close: () => {
      if (!window.isDestroyed()) window.destroy()
    },
  }
}

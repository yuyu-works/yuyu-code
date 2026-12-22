import { join } from 'node:path'
import { app, BrowserWindow, session, type Session } from 'electron'
import {
  boundedBytes,
  MEDIA_LIMITS,
  processedImage,
  type ProcessedImage,
} from '@shared/plugin-media'
import { limitBroadcasts } from './events'
import { restrictPermissions } from './permissions'

const PAGE =
  'data:text/html,' +
  encodeURIComponent(
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">`,
  )
interface QueuedJob {
  id: string
  bytes: Uint8Array
  resolve: (image: ProcessedImage | null) => void
}

const MAX_WORKING_SET_KIB = 512 * 1024
let partition: Session | undefined
let active: { id: string; controller: AbortController } | null = null
const pending: QueuedJob[] = []

function offlineSession(): Session {
  if (partition) return partition
  const isolated = session.fromPartition('plugin-media-decoder', { cache: false })
  restrictPermissions(
    isolated,
    () => false,
    () => true,
  )
  isolated.on('will-download', (_, item) => item.cancel())
  isolated.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: url !== PAGE }))
  partition = isolated
  return isolated
}

async function decode(bytes: Uint8Array, signal: AbortSignal): Promise<ProcessedImage | null> {
  if (signal.aborted) return null
  const win = new BrowserWindow({
    show: false,
    width: 1,
    height: 1,
    webPreferences: {
      preload: join(__dirname, '../preload/plugin-media.js'),
      offscreen: true,
      session: offlineSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      disableDialogs: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })
  const contents = win.webContents
  const { promise, resolve } = Promise.withResolvers<ProcessedImage | null>()
  const stop = () => resolve(null)
  const deadline = setTimeout(stop, MEDIA_LIMITS.parseMs)
  const monitor = setInterval(() => {
    if (contents.isDestroyed()) return stop()
    const pid = contents.getOSProcessId()
    const metric = app.getAppMetrics().find((item) => item.pid === pid)
    if (metric && metric.memory.workingSetSize > MAX_WORKING_SET_KIB) stop()
  }, 250)
  try {
    limitBroadcasts(contents, [])
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.once('render-process-gone', stop)
    contents.once('preload-error', stop)
    contents.once('destroyed', stop)
    signal.addEventListener('abort', stop, { once: true })
    contents.ipc.once('plugin-media:result', (event, result: unknown) => {
      if (event.senderFrame === contents.mainFrame) resolve(processedImage(result))
    })
    void contents
      .loadURL(PAGE)
      .then(() => {
        if (!signal.aborted && !contents.isDestroyed()) contents.send('plugin-media:parse', bytes)
      })
      .catch(stop)
    return await promise
  } finally {
    clearTimeout(deadline)
    clearInterval(monitor)
    signal.removeEventListener('abort', stop)
    if (!win.isDestroyed()) win.destroy()
  }
}

function pump(): void {
  if (active) return
  const next = pending.shift()
  if (!next) return
  const controller = new AbortController()
  active = { id: next.id, controller }
  void decode(next.bytes, controller.signal)
    .catch(() => null)
    .then((result) => {
      active = null
      next.resolve(result)
      pump()
    })
}

/**
 * One live decoder at a time, each a new sandbox with no app bridge. A busy queue refuses an
 * upload, which can be picked again, and makes the result of a paid job wait.
 */
export async function parsePluginImage(
  id: string,
  bytes: Uint8Array,
  whenBusy: 'refuse' | 'wait' = 'refuse',
): Promise<ProcessedImage | null> {
  if (
    !boundedBytes(bytes, MEDIA_LIMITS.fileBytes) ||
    active?.id === id ||
    pending.some((job) => job.id === id) ||
    (whenBusy === 'refuse' && (active ? 1 : 0) + pending.length >= MEDIA_LIMITS.transfers)
  )
    return null
  const { promise, resolve } = Promise.withResolvers<ProcessedImage | null>()
  pending.push({ id, bytes, resolve })
  pump()
  return promise
}

export function cancelPluginImage(id: string): void {
  if (active?.id === id) {
    active.controller.abort()
    return
  }
  const index = pending.findIndex((job) => job.id === id)
  if (index === -1) return
  const [removed] = pending.splice(index, 1)
  removed?.resolve(null)
}

import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Platform } from '@shared/platform'
import { smallScreens, useScreenWindowsStore } from '@renderer/stores/screen-window-list'
import {
  detachRemoteDesktopViewer,
  disconnectRemoteDesktopSession,
  useRemoteDesktopSessionsStore,
  type RemoteDesktopSessionSnapshot,
} from '@renderer/stores/remote-desktop-sessions'
import type { ViewerSound } from './viewer-sound'
import { SmallPicture } from './small-picture'

export interface SmallScreenOrigin {
  restore: (show: () => boolean) => void
  close: () => void
}

/** Render into a separate native window without creating another viewer or video stream. */
export async function shrinkScreen(
  initial: RemoteDesktopSessionSnapshot,
  source: HTMLCanvasElement,
  platform: Platform | undefined,
  origin: SmallScreenOrigin,
  sound: ViewerSound,
  opus: boolean,
) {
  const { hostId, key } = initial
  const { width, height } = initial.resolution ?? source
  const name = await window.kettu.smallScreen?.(width / height)
  const current = useRemoteDesktopSessionsStore.getState().byKey[key]
  if (
    !name ||
    !source.isConnected ||
    current?.phase !== 'live' ||
    current.viewerId !== initial.viewerId ||
    (hostId && useScreenWindowsStore.getState().opening[hostId]) ||
    smallScreens.getState()[key]
  )
    return
  const child = window.open('about:blank', name)
  if (!child) return
  const doc = child.document
  doc.title = current.hostName
  for (const el of document.head.querySelectorAll('link[rel="stylesheet"],style'))
    doc.head.append(el.cloneNode(true))
  const theme = () => {
    for (const attr of document.documentElement.attributes)
      doc.documentElement.setAttribute(attr.name, attr.value)
  }
  theme()
  const observer = new MutationObserver(theme)
  observer.observe(document.documentElement, { attributes: true })
  const root = createRoot(doc.body)
  let done = false
  function finish(restore: boolean) {
    if (done) return false
    done = true
    observer.disconnect()
    child!.removeEventListener('pagehide', close)
    if (!restore) {
      if (hostId) window.kettu.displayWindows?.send({ type: 'disconnect', hostId })
      disconnectRemoteDesktopSession(hostId)
      detachRemoteDesktopViewer(hostId)
      origin.close()
    }
    smallScreens.setState((s) => {
      const next = { ...s }
      delete next[key]
      return next
    }, true)
    root.unmount()
    if (!child!.closed) child!.close()
    if (restore) window.focus()
    return true
  }
  const restore = () => origin.restore(() => finish(true))
  const close = () => finish(false)
  child.addEventListener('pagehide', close)
  flushSync(() =>
    root.render(
      <SmallPicture
        child={child}
        sound={sound}
        opus={opus}
        initial={current}
        source={source}
        platform={platform}
        restore={restore}
        close={close}
      />,
    ),
  )
  smallScreens.setState({ [key]: { restore, focus: () => child.focus() } })
}

import { syncNativeCursor } from './remote-desktop-canvas'
import {
  pictureSuspended,
  type ManagedSession,
  type RemoteDesktopCanvasSink,
} from './remote-desktop-session-model'

const MIRROR_RETRY_MS = 1_000
const MIRROR_MAX_REQUESTS = 3

/** Attaches a side-pane mirror to a floating viewer and retries keyframes until it paints. */
export function attachMirrorSink(
  entry: ManagedSession,
  sink: RemoteDesktopCanvasSink,
  requestKeyframe: (entry: ManagedSession, force?: boolean) => void,
): void {
  const small = entry.sink?.small
  if (!small) return
  clearMirrorRetry(entry)
  small.mirror = sink
  let painted = false
  let requests = 0
  let ticks = 0
  const ask = () => {
    if (
      entry.snapshot.phase !== 'live' ||
      entry.documentHidden ||
      pictureSuspended(entry) ||
      entry.snapshot.locked === 'dark'
    )
      return
    requests += 1
    requestKeyframe(entry, true)
  }
  small.mirrorPainted = () => {
    if (small.mirror !== sink) return
    painted = true
    clearMirrorRetry(entry)
  }
  const tick = () => {
    entry.mirrorRetry = undefined
    if (painted || entry.sink?.small?.mirror !== sink || entry.snapshot.locked === 'dark') return
    ticks += 1
    ask()
    if (!painted && requests < MIRROR_MAX_REQUESTS && ticks < MIRROR_MAX_REQUESTS) {
      entry.mirrorRetry = setTimeout(tick, MIRROR_RETRY_MS)
    }
  }
  ask()
  if (!painted && entry.snapshot.locked !== 'dark' && requests < MIRROR_MAX_REQUESTS) {
    entry.mirrorRetry = setTimeout(tick, MIRROR_RETRY_MS)
  }
}

export function resumeMirror(
  entry: ManagedSession,
  requestKeyframe: (entry: ManagedSession, force?: boolean) => void,
): void {
  const small = entry.sink?.small
  if (small?.mirror && small.mirrorPainted) attachMirrorSink(entry, small.mirror, requestKeyframe)
}

export function detachMirrorSink(
  entry: ManagedSession,
  expectedSink: RemoteDesktopCanvasSink,
  releaseEntryInputs: (entry: ManagedSession) => void,
): boolean {
  const small = entry.sink?.small
  if (!small || small.mirror !== expectedSink) return false
  clearMirrorRetry(entry)
  if (entry.access.action?.state === 'checking') entry.access.cancelRequest()
  if (expectedSink.interactive) releaseEntryInputs(entry)
  delete small.mirror
  small.setPaneActive(false)
  syncNativeCursor(entry)
  return true
}

export function clearMirrorRetry(entry: ManagedSession): void {
  if (entry.mirrorRetry !== undefined) {
    clearTimeout(entry.mirrorRetry)
    entry.mirrorRetry = undefined
  }
  if (entry.sink?.small) delete entry.sink.small.mirrorPainted
}

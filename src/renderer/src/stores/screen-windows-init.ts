// Lightweight startup subscriber for separate screen windows. Defers loading the full
// `screen-windows.ts` + `remote-desktop-sessions.ts` client pool until a screen window actually
// exists or emits an event.

import type { ScreenHandover, ScreenWindowState } from '@shared/screen-window'
import { useScreenWindowsStore } from './screen-window-list'

type ScreenWindowsModule = typeof import('./screen-windows')

let modulePromise: Promise<ScreenWindowsModule> | null = null
let queue: Promise<void> = Promise.resolve()

function loadScreenWindows(): Promise<ScreenWindowsModule> {
  if (modulePromise) return modulePromise
  const pending = Promise.resolve().then(() => import('./screen-windows'))
  pending.catch(() => {
    if (modulePromise === pending) modulePromise = null
  })
  return (modulePromise = pending)
}

function enqueue(run: (mod: ScreenWindowsModule) => void): void {
  queue = queue
    .then(loadScreenWindows)
    .then(run)
    .catch((error: unknown) => console.error('Could not handle screen window update', error))
}

export function queueScreenHandover(handover: ScreenHandover): void {
  enqueue((mod) => mod.takeScreenBack(handover))
}

// A host list can arrive before the first window or handover. Retain the last confirmed set
// without importing the viewer, then switch to synchronous cancellation and pruning.
let keptHosts: ReadonlySet<string> | undefined

interface ScreenWindowActions {
  cancelMove: (hostId: string) => void
  pruneWindows: (kept: ReadonlySet<string>) => void
}
let bound: ScreenWindowActions | undefined
let initialized = false

export function bindScreenWindowActions(actions: ScreenWindowActions): void {
  bound = actions
  if (!initialized) return
  useScreenWindowsStore.setState(actions)
  if (keptHosts) actions.pruneWindows(keptHosts)
  keptHosts = undefined
}

type ScreenWindowEvents = Pick<
  ScreenWindowsModule,
  | 'receiveScreenWindows'
  | 'receiveScreenWindowOpenFailed'
  | 'receiveScreenWindowLastFrame'
  | 'receiveScreenDisconnect'
>

/** Follows separate screen windows without pulling remote-desktop transport code into startup. */
export function initScreenWindows(loaded?: ScreenWindowEvents): void {
  const dispatch = (run: (handlers: ScreenWindowEvents) => void) =>
    loaded ? run(loaded) : enqueue(run)
  const api = window.kettu.screenWindows
  if (!api) return
  initialized = true
  if (bound) bindScreenWindowActions(bound)
  else if (!useScreenWindowsStore.getState().pruneWindows) {
    useScreenWindowsStore.setState({
      pruneWindows: (kept) => {
        keptHosts = kept
      },
    })
  }
  let changed = false
  api.onDisconnect?.((hostId) => dispatch((mod) => mod.receiveScreenDisconnect(hostId)))
  api.onChanged((windows: readonly ScreenWindowState[]) => {
    changed = true
    dispatch((mod) => mod.receiveScreenWindows(windows))
  })
  api.onOpenFailed((event) => {
    dispatch((mod) => mod.receiveScreenWindowOpenFailed(event))
  })
  api.onLastFrame((event) => {
    dispatch((mod) => mod.receiveScreenWindowLastFrame(event))
  })
  api.list().then(
    (windows) => {
      if (!changed && windows.length > 0) {
        dispatch((mod) => mod.receiveScreenWindows(windows))
      }
    },
    (error: unknown) => console.error('Could not read the windows that show a screen', error),
  )
}

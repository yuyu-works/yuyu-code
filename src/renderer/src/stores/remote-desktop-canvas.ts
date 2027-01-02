import type { ManagedSession, RemoteDesktopCanvasSink } from './remote-desktop-session-model'

/** A pane borrowing a floating viewer can take input only after its own grant and first paint. */
export function inputCanvas({ sink }: ManagedSession) {
  const pane = sink?.small?.mirror
  return pane?.interactive ? pane : sink
}

export function syncNativeCursor(entry: ManagedSession): void {
  const { phase, mode, cursorIncluded, hasFirstFrame } = entry.snapshot
  const target = inputCanvas(entry)
  entry.pointer.attach(
    phase === 'live' &&
      mode === 'control' &&
      target?.interactive !== false &&
      hasFirstFrame &&
      !cursorIncluded
      ? target?.canvas?.style
      : undefined,
  )
}

export function setCanvasInteractive(
  entry: ManagedSession,
  canvas: RemoteDesktopCanvasSink['canvas'],
  interactive: boolean,
): void {
  const { sink } = entry
  if (!canvas || !sink) return
  const small = sink.small
  if (small?.mirror?.canvas === canvas) {
    small.mirror.interactive = interactive
    if (interactive) sink.interactive = false
    small.setPaneActive(interactive)
  } else if (sink.canvas === canvas) {
    sink.interactive = interactive && !small?.mirror?.interactive
  } else return
  if (!interactive) entry.moves.clear()
  syncNativeCursor(entry)
}

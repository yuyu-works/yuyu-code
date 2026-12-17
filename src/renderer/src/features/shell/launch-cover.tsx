import { useEffect, useLayoutEffect, useRef } from 'react'
import { boot } from '@renderer/boot/boot'
import { preloadWhenIdle } from '@renderer/features/session/markdown/preload'
import { useBootPhase, useLaunchCoverShown, useLaunchPending } from './use-launch-cover'

/**
 * Keeps the page's start screen over the window until launch knows what to show. A failed load
 * lifts it for the main area's Retry, and a host that is away for the banner that says so.
 */
export function LaunchCover({ onExitComplete }: { onExitComplete?: () => void }) {
  const pending = useLaunchPending()
  const shown = useLaunchCoverShown()
  const gone = useBootPhase() === 'gone'
  // Before the paint, so the screen leaves on the very frame that has the shell.
  useLayoutEffect(() => (shown ? boot.hold() : undefined), [shown])
  useEffect(() => {
    if (gone) onExitComplete?.()
  }, [gone, onExitComplete])
  useLifted(pending)
  return null
}

/**
 * Once launch ends: tells main, for the launch budget, on the frame that shows the shell, then
 * loads the thread's renderers while the window is idle.
 */
function useLifted(shown: boolean) {
  const lifted = useRef(false)
  useEffect(() => {
    if (shown || lifted.current) return
    lifted.current = true
    requestAnimationFrame(() => requestAnimationFrame(() => window.kettu.app.reportInteractive()))
    preloadWhenIdle()
  }, [shown])
}

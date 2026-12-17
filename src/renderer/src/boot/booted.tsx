import { useLayoutEffect, type ReactNode } from 'react'
import { boot } from './boot'

/** Tells the start screen the app is in the page, be it the window or its error view. */
export function Booted({ children }: { children: ReactNode }) {
  // Before the paint, so the screen leaves on the very frame that has the app.
  useLayoutEffect(() => boot.appRendered(), [])
  return children
}

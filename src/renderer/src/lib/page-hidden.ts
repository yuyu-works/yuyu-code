// Tracks `document.hidden` and main-process window-hidden commands so infinite CSS animations,
// rAF loops, and ticking UI timers pause while a window is hidden or minimized (including macOS
// hide/hideOnClose where Chromium may leave `document.hidden` false) and catch up when shown again.

const listeners = new Set<(hidden: boolean) => void>()
let listening = false
let hostWindowHidden = false
let lastNotifiedHidden: boolean | null = null

export function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true
}

export function isPageHidden(): boolean {
  return isDocumentHidden() || hostWindowHidden
}

function notifyVisibility(): void {
  const hidden = isPageHidden()
  if (lastNotifiedHidden === hidden) return
  lastNotifiedHidden = hidden
  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener(hidden)
  }
}

function handleVisibilityChange(): void {
  notifyVisibility()
}

/**
 * Mirrors main-process surface hide/show (`window-hidden` / `window-shown`) into page visibility
 * so renderers pause rAF/timer loops even when macOS leaves `document.hidden` false.
 */
export function setHostWindowHidden(hidden: boolean): void {
  if (hostWindowHidden === hidden) return
  hostWindowHidden = hidden
  notifyVisibility()
}

function ensureListener(): void {
  if (
    listening ||
    typeof document === 'undefined' ||
    typeof document.addEventListener !== 'function'
  ) {
    return
  }
  document.addEventListener('visibilitychange', handleVisibilityChange)
  listening = true
}

function maybeRemoveListener(): void {
  if (!listening || listeners.size > 0) return
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
  listening = false
}

/** Subscribes to page visibility transitions (`document.hidden` or host window hidden). */
export function subscribePageVisibility(listener: (hidden: boolean) => void): () => void {
  listeners.add(listener)
  lastNotifiedHidden = isPageHidden()
  ensureListener()
  return () => {
    listeners.delete(listener)
    maybeRemoveListener()
  }
}

import { useSyncExternalStore } from 'react'
import {
  isPageHidden,
  isWindowUnfocused,
  subscribePageVisibility,
  subscribeWindowBlurred,
} from '@renderer/lib/page-visibility'
import { useViewStore } from '@renderer/stores/view'

export function canReadOverview(): boolean {
  const view = useViewStore.getState()
  return (
    view.main.kind === 'overview' &&
    !view.settings.open &&
    !isPageHidden() &&
    !isWindowUnfocused() &&
    document.visibilityState !== 'hidden' &&
    document.hasFocus()
  )
}

function subscribe(sync: () => void) {
  // A native window can disappear while Chromium still reports a visible document.
  const stopVisibility = subscribePageVisibility(sync)
  const stopFocus = subscribeWindowBlurred(sync)
  const stopView = useViewStore.subscribe((view, before) => {
    if (view.main.kind !== before.main.kind || view.settings.open !== before.settings.open) sync()
  })
  document.addEventListener('visibilitychange', sync)
  window.addEventListener('focus', sync)
  window.addEventListener('blur', sync)
  return () => {
    stopVisibility()
    stopFocus()
    stopView()
    document.removeEventListener('visibilitychange', sync)
    window.removeEventListener('focus', sync)
    window.removeEventListener('blur', sync)
  }
}

export function useOverviewForeground(): boolean {
  return useSyncExternalStore(subscribe, canReadOverview, () => false)
}

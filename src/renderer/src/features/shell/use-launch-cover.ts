import { useSyncExternalStore } from 'react'
import { boot, type BootPhase } from '@renderer/boot/boot'
import { useConnectionStore } from '@renderer/stores/connection'
import { useProjectsStore } from '@renderer/stores/projects'
import { useViewStore } from '@renderer/stores/view'

/** Where the page's start screen is. */
export function useBootPhase(): BootPhase {
  return useSyncExternalStore(boot.onPhase, boot.phase)
}

/** Whether launch still has nothing to show and nothing to report. */
export function useLaunchPending(): boolean {
  const launching = useViewStore((s) => s.main.kind === 'launch')
  const failed = useProjectsStore((s) => s.error !== null)
  return launching && !failed
}

/** Whether a start screen is still over the shell, which may leave before a slow launch ends. */
export function useLaunchCoverShown(): boolean {
  const pending = useLaunchPending()
  const away = useConnectionStore((s) => s.agentHost !== 'connected')
  const phase = useBootPhase()
  return pending && !away && phase === 'shown'
}

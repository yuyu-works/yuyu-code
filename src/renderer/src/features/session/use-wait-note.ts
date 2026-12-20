import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isWeb } from '@renderer/lib/platform'
import { useHostLabel } from '@renderer/features/sidebar/host-label'
import { useOtherHost } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'

/** How long another computer may take to answer before the wait is put down to the connection. */
const SLOW_MS = 4_000

/** The name of the computer a session is on; in the web client, the one it opened. */
export function useComputerName(hostId: string | null): string {
  const label = useHostLabel(hostId)
  const web = useWebHostStore((s) => (isWeb && hostId === null ? s.host?.name : undefined))
  return web ?? label
}

/**
 * What to say under something asked of a session's computer at `since` and not answered yet: that
 * the computer is being reached again, or after a while that the connection is slow. Null while
 * there is nothing to say, as for this computer.
 */
export function useWaitNote(hostId: string | null, since: number | null): string | null {
  const { t } = useTranslation('yuyu')
  const computer = useComputerName(hostId)
  const other = useOtherHost(hostId)
  const web = useWebHostStore((s) => (isWeb && hostId === null ? s.host : null))
  const [slow, setSlow] = useState<number | null>(null)
  useEffect(() => {
    if (since === null) return
    const timer = setTimeout(() => setSlow(since), since + SLOW_MS - Date.now())
    return () => clearTimeout(timer)
  }, [since])
  const connection = (other ?? web)?.connection
  if (since === null || !connection) return null
  if (connection.state === 'connecting') return t('connection.reconnecting', { computer })
  return slow === since ? t('connection.slow', { computer }) : null
}

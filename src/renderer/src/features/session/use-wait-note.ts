import { useTranslation } from 'react-i18next'
import { isWeb } from '@renderer/lib/platform'
import { useHostLabel } from '@renderer/features/sidebar/host-label'
import { useOtherHost } from '@renderer/stores/hosts'
import { lineKey, useSlowLineStore } from '@renderer/stores/slow-line'
import { useWebHostStore } from '@renderer/stores/web-host'

/** The name of the computer a session is on; in the web client, the one it opened. */
export function useComputerName(hostId: string | null): string {
  const label = useHostLabel(hostId)
  const web = useWebHostStore((s) => (isWeb && hostId === null ? s.host?.name : undefined))
  return web ?? label
}

/**
 * Why a computer has not answered yet, as far as the connection goes: it is being reached again,
 * or is slow. Null while there is nothing to say, as for this computer.
 */
export function useWaitNote(hostId: string | null): string | null {
  const { t } = useTranslation('yuyu')
  const computer = useComputerName(hostId)
  const other = useOtherHost(hostId)
  const web = useWebHostStore((s) => (isWeb && hostId === null ? s.host : null))
  const slow = useSlowLineStore((s) => s.slow.includes(lineKey(hostId)))
  const connection = (other ?? web)?.connection
  if (!connection) return null
  if (connection.state === 'connecting') return t('connection.reconnecting', { computer })
  return slow ? t('connection.slow', { computer }) : null
}

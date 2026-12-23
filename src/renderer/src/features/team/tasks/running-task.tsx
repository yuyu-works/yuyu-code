// A run of a task where the rest of the app lists what quitting would stop.

import type { BusyTeamTask } from '@shared/host-control'
import { useTaskTitle } from './store'
import { useTaskText } from './text'

export function RunningTask({ of }: { of: BusyTeamTask }) {
  const t = useTaskText()
  const title = useTaskTitle(of)
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate">{title ? t('busy.named', { title }) : t('busy.plain')}</span>
      <span className="text-small text-tertiary">{t('busy.stops')}</span>
    </span>
  )
}

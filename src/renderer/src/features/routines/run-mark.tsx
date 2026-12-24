// The small mark a run shows before its time.

import { Cancel01Icon, CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import type { RunStatus } from '@shared/routines'
import { Icon } from '@renderer/components/affect/app-shell'
import { TurnDots } from '@renderer/features/session/turn-dots'

export function RunMark({ status }: { status: RunStatus }) {
  switch (status) {
    case 'succeeded':
      return <Icon icon={CheckmarkCircle02Icon} size={14} />
    case 'failed':
    case 'timed_out':
      return <Icon icon={Cancel01Icon} size={14} />
    case 'waiting':
      return <span aria-hidden data-kettu-slot="status-dot" className="k-rs__dot" />
    case 'running':
      // A turn's 3x3 dot matrix, as the session's own status line shows its agent at work.
      return <TurnDots phase="working" className="text-(--attention)" />
    case 'starting':
      // Native 3x3 TurnDots while the session initializes instead of a circular spinner.
      return <TurnDots phase="thinking" className="text-(--attention)" />
    case 'cancelled':
    case 'interrupted':
    case 'skipped':
      return <span aria-hidden className="k-run__skip" />
    case 'queued':
      return null
  }
}

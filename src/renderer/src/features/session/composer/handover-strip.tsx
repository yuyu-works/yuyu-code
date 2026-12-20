import { motion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { RingSpinner } from '@renderer/components/ui/spinner'
import { fadeExit } from '@renderer/lib/motion'
import type { Handover } from '@renderer/stores/agent-switch'
import { useWaitNote } from '../use-wait-note'

/** In the switch strip's place from the send until the session has the message. */
export function HandoverStrip({ handover, hostId }: { handover: Handover; hostId: string | null }) {
  const { t } = useTranslation('yuyu')
  const { t: tComposer } = useTranslation('composer')
  const note = useWaitNote(hostId, handover.at)
  return (
    <motion.div
      role="status"
      exit={fadeExit}
      className="kettu-switch flex w-full animate-in items-center gap-2.5 fade-in animation-duration-(--duration-fast)"
    >
      <RingSpinner aria-hidden role={undefined} aria-label={undefined} className="size-3.5" />
      <div className="min-w-0 flex-1 text-primary">
        <p>{t('handover.to', { agent: handover.to })}</p>
        <p className="text-xs text-tertiary">{note ?? tComposer('switchAgent.carryoverNote')}</p>
      </div>
    </motion.div>
  )
}

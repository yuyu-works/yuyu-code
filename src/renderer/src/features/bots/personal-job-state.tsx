// The state of a job the Personal Agent handed out, as its receipt and its row in the Tasks view
// draw it.

import { useTranslation } from 'react-i18next'
import type { BotReassignRef } from '@shared/bots'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { Glyph } from '@renderer/features/shell/glyph'
import { useSwapped } from '@renderer/lib/use-swapped'
import { JOB_LOOKS, jobStateWord, useMovedTo, type JobTone } from './job-state'
import '@renderer/features/session/entries/bot-cards.css'
import './personal-agent.css'

export function JobState({
  tone,
  words,
  note,
  reassignedTo,
}: {
  tone: JobTone
  /** What to say instead of the state's own word, such as what the job asks. */
  words?: string
  /** What follows it: how long it runs, how many go first, when it ended. */
  note?: string | null
  reassignedTo?: BotReassignRef
}) {
  const { t } = useTranslation('yuyu')
  const movedTo = useMovedTo(reassignedTo)
  const swapped = useSwapped(tone)
  const look = tone === 'reassigned' ? null : JOB_LOOKS[tone]
  const icon = look && 'icon' in look ? look.icon : null
  return (
    <span
      key={tone}
      className="ks-botst kpa-state kpa-swap"
      data-swapped={swapped ? '' : undefined}
      data-tone={look?.tone ?? 'muted'}
    >
      {tone === 'running' && <TurnDots phase="working" className="text-(--thread-fox)" />}

      {icon && <Glyph icon={icon} size={13} />}
      <span
        className={
          tone === 'needs_you'
            ? 'kpa-state__word rounded-md bg-[color-mix(in_srgb,var(--attention-dot)_12%,transparent)] px-1.5'
            : 'kpa-state__word'
        }
      >
        {words ?? jobStateWord(tone, reassignedTo, movedTo, t)}
      </span>
      {note && <span className="kpa-state__note">· {note}</span>}
    </span>
  )
}

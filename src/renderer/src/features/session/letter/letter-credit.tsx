// The letter's credit in a composer's bar, by the provider that spends it: how much is left, and
// for how long. It goes once there is none.
import { useEffect, useRef, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { subscribeWindowBlurred } from '@renderer/lib/page-visibility'
import { useClock } from '@renderer/lib/use-now'
import { loadLetter, openLetter, ownLetter, useLetterStore } from '@renderer/stores/letter'
import { dayAndTime, left, shortFigure } from './words'
import postUrl from '../../../assets/letter/post.png'
import './post.css'

/** How long after a turn YUYU.API has it on the account. */
const SETTLED_MS = 3000

export function LetterCredit({
  hostId,
  providerId,
  running = false,
}: {
  hostId: string | null
  /** The provider in use; null for an agent's own account. */
  providerId: string | null
  running?: boolean
}) {
  const { t } = useTranslation('yuyu')
  const credit = useLetterStore((s) =>
    providerId ? (s.byHost[hostId ?? '']?.credits[providerId] ?? null) : null,
  )
  const readable = useLetterStore((s) => hostId === null && Boolean(ownLetter(s)?.letter))
  const time = useClock((now) =>
    credit && credit.expiresAt > now ? left(t, credit.expiresAt - now) : null,
  )

  useEffect(() => {
    if (!providerId) return
    const ask = () => void loadLetter(hostId, providerId)
    ask()
    return subscribeWindowBlurred((blurred) => {
      if (!blurred) ask()
    })
  }, [hostId, providerId])
  const ran = useRef(running)
  useEffect(() => {
    const ended = ran.current && !running
    ran.current = running
    if (!ended || !providerId) return
    const timer = setTimeout(() => void loadLetter(hostId, providerId), SETTLED_MS)
    return () => clearTimeout(timer)
  }, [hostId, providerId, running])

  if (!credit || !time) return null
  const name = `${t('letter.credit.name')} `
  const amount = shortFigure(credit.remaining, credit.currency)
  const lasts = t('letter.credit.left', { time })
  return (
    <Tooltip>
      <TooltipTrigger
        render={readable ? <button type="button" /> : <span />}
        className="kettu-letter-credit focus-ring"
        data-letter-credit=""
        {...(readable && {
          'aria-label': name + amount + lasts,
          onClick: (event: MouseEvent) =>
            openLetter(false, event.currentTarget.getBoundingClientRect()),
        })}
      >
        <img src={postUrl} alt="" draggable={false} />
        <span>
          <span className="kettu-letter-credit__name">{name}</span>
          {amount}
          <span className="kettu-letter-credit__time">{lasts}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {t('letter.credit.hint', { time: dayAndTime(credit.expiresAt) })}
      </TooltipContent>
    </Tooltip>
  )
}

// What the letter says: a few words, the year as this computer counted it, the ticket for its
// credit, and what its user can do about it. The amount and every time on it come with the letter.
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { letterYear, type Letter, type LetterOutcome, type LetterYear } from '@shared/yuyu/letter'
import { useClock } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { useCreditPicked } from '@renderer/stores/letter'
import { dayAndTime, figure, longDate, nightTime, period, spoken, total } from './words'

const HOUR = 3_600_000

export interface SheetState {
  letter: Letter
  year: LetterYear | null
  /** Whether a key here can take it. */
  connected: boolean
  busy: 'taking' | 'connecting' | null
  /** Why it could not be taken; null before that, and once it was. */
  trouble: Exclude<LetterOutcome, 'claimed' | 'soldOut'> | null
  /** Taken a moment ago, in this window. */
  fresh: boolean
}

export interface SheetActions {
  take: () => void
  connect: () => void
  enterKey: () => void
  start: () => void
  putAway: () => void
}

export function LetterSheet({
  state,
  actions,
  copy = false,
}: {
  state: SheetState
  actions: SheetActions
  /** The lower half's other side while the letter unfolds: only to look at. */
  copy?: boolean
}) {
  const { t } = useTranslation('yuyu')
  const { letter, year, trouble, fresh } = state
  const amount = spoken(t, letter.amount, letter.currency)
  const claimed = letter.status === 'claimed'
  const missed = letter.status === 'soldOut' ? 'soldOut' : trouble === 'ended' ? 'ended' : null
  // A letter keeps the day it was taken on; before that it is of today.
  const written = useClock((now) =>
    longDate(letter.expiresAt ? letter.expiresAt - letter.validHours * HOUR : now),
  )
  return (
    <article
      className="kettu-letter__paper kettu-letter__sheet"
      data-part={copy ? undefined : 'sheet'}
      inert={copy}
    >
      <div className="kettu-letter__head">
        <span>
          <i className="kettu-letter__fish" />
          {t('letter.title')}
        </span>
        <time>{written}</time>
      </div>
      <h2>{t('letter.heading')}</h2>
      <p>{t('letter.thanks')}</p>
      <p>{t(missed ? `letter.${missed}` : 'letter.gift', { amount })}</p>
      <p>{t('letter.wish')}</p>
      {year && <Year year={year} of={letterYear(letter.id)} />}
      {!missed && (
        <div className="kettu-letter__ticket" data-part={copy ? undefined : 'ticket'}>
          <Ticket letter={letter} />
          <i className="kettu-letter__foil" />
          <b
            className="kettu-letter__stamp"
            data-part={copy ? undefined : 'stamp'}
            data-state={claimed ? (fresh ? 'coming' : 'on') : undefined}
            aria-hidden={!claimed}
          >
            {t('letter.ticket.taken')}
          </b>
          <i className="kettu-letter__sweep" data-part={copy ? undefined : 'sweep'} />
        </div>
      )}
      <div className="kettu-letter__acts">
        <Actions state={state} actions={actions} done={claimed || missed !== null} />
      </div>
    </article>
  )
}

function Year({ year, of }: { year: LetterYear; of: number | null }) {
  const { t } = useTranslation('yuyu')
  const facts = [
    ['sessions', total(year.sessions)],
    ['turns', total(year.turns)],
    ['latest', nightTime(year.latest)],
  ] as const
  return (
    <>
      <dl className="kettu-letter__year">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{t(`letter.year.${name}`)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="kettu-letter__year-note">{t('letter.year.note', { year: of })}</p>
    </>
  )
}

function Ticket({ letter }: { letter: Letter }) {
  const { t } = useTranslation('yuyu')
  const [symbol, digits] = figure(letter.amount, letter.currency)
  const { status, expiresAt } = letter
  const time = expiresAt ? dayAndTime(expiresAt) : ''
  const over = useClock((now) => expiresAt !== null && expiresAt <= now)
  return (
    <>
      <div className="kettu-letter__ticket-main">
        <div className="kettu-letter__ticket-name">{t('letter.ticket.name')}</div>
        <div className="kettu-letter__ticket-sum">
          <small>{symbol}</small>
          {digits}
        </div>
        <div className="kettu-letter__ticket-rule">
          {status !== 'claimed' || !expiresAt
            ? t('letter.ticket.offer', { period: period(t, letter.validHours) })
            : t(over ? 'letter.ticket.over' : 'letter.ticket.until', { time })}
        </div>
      </div>
      <div className="kettu-letter__ticket-stub">
        <i className="kettu-letter__fish" />
        <small>{t('letter.ticket.from')}</small>
      </div>
    </>
  )
}

function Actions({
  state: { connected, busy, trouble, fresh },
  actions,
  done,
}: {
  state: SheetState
  actions: SheetActions
  /** Nothing is left to take. */
  done: boolean
}) {
  const { t } = useTranslation('yuyu')
  const picked = useCreditPicked()
  const note = useId()
  const why =
    trouble && trouble !== 'ended' ? <p role="status">{t(`letter.notes.${trouble}`)}</p> : null
  if (done) {
    return fresh ? (
      <>
        <Main onClick={actions.start} note={note}>
          {t('letter.start')}
        </Main>
        <div id={note}>
          <p>{t('letter.startNote')}</p>
          {!picked && <p>{t('letter.startPick')}</p>}
        </div>
      </>
    ) : (
      <Main onClick={actions.putAway}>{t('letter.keep')}</Main>
    )
  }
  if (!connected || trouble === 'unavailable') {
    return busy === 'connecting' ? (
      <>
        <Main busy onClick={actions.connect}>
          {t('letter.connecting')}
        </Main>
        <button type="button" className="kettu-letter__quiet" onClick={actions.enterKey}>
          {t('letter.enterKey')}
        </button>
      </>
    ) : (
      <>
        <Main onClick={actions.connect}>
          {t(connected ? 'letter.changeKey' : 'letter.connect')}
        </Main>
        {why ?? <p>{t('letter.connectNote')}</p>}
      </>
    )
  }
  return (
    <>
      <Main busy={busy === 'taking'} onClick={actions.take}>
        {t(busy === 'taking' ? 'letter.taking' : trouble ? 'letter.retry' : 'letter.take')}
      </Main>
      {why ?? (
        <button type="button" className="kettu-letter__quiet" onClick={actions.putAway}>
          {t('letter.later')}
        </button>
      )}
    </>
  )
}

function Main({
  busy = false,
  note,
  onClick,
  children,
}: {
  busy?: boolean
  /** The id of what is said beside it. */
  note?: string
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      data-main=""
      className={cn('kettu-letter__button', busy && 'kettu-letter__button--busy')}
      aria-busy={busy || undefined}
      aria-describedby={note}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

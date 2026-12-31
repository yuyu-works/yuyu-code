// A question from a job the Personal Agent handed out (#408): who asks about which job, the question
// and its answers as buttons, so one click lets the job go on. Once answered it folds to a line.

import { useState, type ReactNode, type Ref } from 'react'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import type { BotAvatar as BotAvatarSpec } from '@shared/bots'
import type {
  AnsweredQuestion,
  PendingPermission,
  PendingQuestion,
  QuestionAnswer,
} from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { Glyph } from '@renderer/features/shell/glyph'
import { cn } from '@renderer/lib/utils'
import { respondToQuestions } from './helpers'
import { useAnswering } from './use-answering'
import './bot-cards.css'
import '@renderer/features/bots/personal-agent.css'

/** The Bot whose job asks. */
interface Asker {
  id: string
  name: string
  avatar: BotAvatarSpec | undefined
}

export function PersonalAskCard({
  ref,
  sessionId,
  permission,
  asker,
  job,
  question,
  className,
}: {
  ref: Ref<HTMLDivElement>
  sessionId: string
  permission: PendingPermission
  asker: Asker
  /** The job's name, which leads to its session. */
  job: ReactNode
  question: PendingQuestion
  className?: string
}) {
  const { t } = useTranslation('yuyu')
  const { answering, error, away, send } = useAnswering(sessionId)
  const [writing, setWriting] = useState(false)
  const [text, setText] = useState('')
  const busy = away || answering !== null
  const explained = question.options.some((option) => option.description)

  const answer = async (given: Omit<QuestionAnswer, 'question'>) => {
    if (busy) return
    const sent = await send('submit', () =>
      respondToQuestions(sessionId, permission, [{ question: 0, ...given }]),
    )
    // The button pressed goes with the card, which would leave the focus on nothing.
    if (sent) emitAppEvent({ kind: 'focus-composer' })
  }

  return (
    <div
      ref={ref}
      className={cn('ks-botcard kpa-ask', className)}
      data-attn=""
      data-personal-ask=""
      data-search-body=""
    >
      {asker.avatar && (
        <BotAvatar avatar={asker.avatar} name={asker.name} botId={asker.id} size={26} />
      )}
      <div className="kpa-ask__main">
        <div className="kpa-ask__head">
          <b>
            {asker.name} {t('personalAgent.asksYou')}
          </b>
          {job}
        </div>
        <p className="kpa-ask__words" data-selectable="" dir="auto">
          {question.question}
        </p>
        {writing ? (
          <form
            className="kpa-ask__own"
            onSubmit={(e) => {
              e.preventDefault()
              if (text.trim()) void answer({ choices: [], text: text.trim() })
            }}
          >
            <Input
              autoFocus
              value={text}
              disabled={busy}
              placeholder={t('personalAgent.ask.ownPlaceholder', { name: asker.name })}
              aria-label={question.question}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  if (e.key === 'Enter') e.preventDefault()
                } else if (e.key === 'Escape') {
                  e.stopPropagation()
                  setWriting(false)
                }
              }}
            />
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>
              {t('personalAgent.ask.send')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setWriting(false)}
            >
              {t('personalAgent.ask.back')}
            </Button>
          </form>
        ) : (
          <div
            className="kpa-ask__answers"
            role="group"
            aria-label={question.question}
            data-explained={explained ? '' : undefined}
          >
            {question.options.map((option, i) => (
              <Button
                key={i}
                type="button"
                variant={i === 0 ? 'default' : 'outline'}
                size="dialog"
                className="kpa-ask__answer"
                disabled={busy}
                onClick={() => void answer({ choices: [i] })}
              >
                <span>{option.label}</span>
                {option.description && <small>{option.description}</small>}
              </Button>
            ))}
            {question.allowsText && (
              <Button
                type="button"
                variant="ghost"
                size="dialog"
                disabled={busy}
                onClick={() => setWriting(true)}
              >
                {t('personalAgent.ask.own')}
              </Button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="kpa-ask__error">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

/** The question once answered: what was asked at the left, what the user said at the right. */
export function PersonalAsked({
  ref,
  asker,
  asked,
  device,
  className,
}: {
  ref: Ref<HTMLDivElement>
  asker: Asker
  asked: AnsweredQuestion
  /** The phone it was answered on; null for this computer. */
  device: string | null
  className?: string
}) {
  const { t } = useTranslation(['yuyu', 'session'])
  return (
    <div
      ref={ref}
      className={cn('kpa-asked', className)}
      data-personal-asked=""
      data-search-body=""
    >
      <span className="kpa-asked__question" data-selectable="" dir="auto">
        {asker.avatar && (
          <BotAvatar avatar={asker.avatar} name={asker.name} botId={asker.id} size={16} />
        )}
        <span>
          {asker.name} {t('yuyu:personalAgent.ask.asked')}
          {asked.question}
        </span>
      </span>
      <span className="kpa-asked__answer" data-selectable="" dir="auto">
        {asked.answered && <Glyph icon={Tick02Icon} size={13} />}
        <span>
          {asked.answered
            ? t('yuyu:personalAgent.ask.answered', {
                answer: asked.answer ?? t('session:question.secret'),
              })
            : t('yuyu:personalAgent.ask.skipped')}
          {device && <span className="kpa-asked__device"> · {markHidden(device)}</span>}
        </span>
      </span>
    </div>
  )
}

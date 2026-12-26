import { useRef, useState } from 'react'
import { BubbleChatIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { reviewableBotMemoryBody } from '@shared/bot-memory-access'
import { botChatOfSession, type BotMemoryProposal, type BotView } from '@shared/bots'
import { markHidden } from '@shared/hidden-text'
import { Button } from '@renderer/components/ui/button'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { toast } from '@renderer/components/ui/toast'
import { markHiddenLines } from '@renderer/features/session/entries/approval-text'
import {
  isVerticallyClipped,
  useMeasuredOverflow,
  useNewRequestFolds,
  useRegisterRequestFold,
  type RequestFolds,
} from '@renderer/features/session/entries/request-folds'
import { Glyph } from '@renderer/features/shell/glyph'
import { hydrateSessionSummary } from '@renderer/stores/archived-sessions'
import { revealMessage } from '@renderer/stores/reveal'
import { openBotChat, openSessionHome } from './open-bot-chat'

interface Props {
  bot: BotView
  home: string | null
  proposal: BotMemoryProposal
  from: string
  busy: boolean
  canWrite: boolean
  canSkip: boolean
  decide: (
    proposal: BotMemoryProposal,
    decision: 'remember' | 'skip',
    folds: RequestFolds,
  ) => Promise<void>
}

export function MemoryProposalCard(props: Props) {
  return (
    <ProtectedSurface surface="permission" scope="plain">
      <ProposalContent {...props} />
    </ProtectedSurface>
  )
}

function ProposalContent({ bot, home, proposal, from, busy, canWrite, canSkip, decide }: Props) {
  const { t } = useTranslation(['bots', 'session', 'common'])
  const { sessionId, entryId, description } = proposal
  const body = reviewableBotMemoryBody(proposal)
  const target = proposal.targetTitle?.trim() ? markHidden(proposal.targetTitle) : null
  const folds = useNewRequestFolds()
  const text = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const clipped = useMeasuredOverflow(text, expanded, body)
  useRegisterRequestFold(!!body && !expanded, () => setExpanded(true), {
    folds,
    element: () => text.current,
    isFolded: () => clipped || isVerticallyClipped(text.current),
    contentKey: body,
  })

  const open = async () => {
    const chat = botChatOfSession(bot, sessionId)
    if (chat && !chat.archived) {
      openBotChat(bot.id, sessionId, entryId)
      return
    }
    const summary = await hydrateSessionSummary(sessionId, home)
    if (!summary) {
      toast(t('common:deepLink.sessionNotFound'), undefined, { tone: 'warning' })
      return
    }
    revealMessage({ sessionId, entryId, pos: null })
    openSessionHome(summary)
  }

  return (
    <div className="kbp-ask">
      <span className="kbp-it__tile" aria-hidden>
        <Glyph icon={BubbleChatIcon} size={15} />
      </span>
      <div className="kbp-it__main">
        {target && (proposal.action === 'update' || proposal.action === 'forget') && (
          <span className="kbp-it__d">
            {t(proposal.action === 'update' ? 'memory.updateTarget' : 'memory.forgetTarget', {
              title: target,
            })}
          </span>
        )}
        <span className="kbp-it__t" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {markHidden(proposal.title)}
        </span>
        <span className="kbp-it__d">
          {description
            ? `${markHidden(description)} ${t('memory.proposalNote')}`
            : t('memory.proposalFromNote', { from: markHidden(from) })}
        </span>
        {body && (
          <>
            <div
              ref={text}
              className="kbp-it__d whitespace-pre-wrap"
              style={expanded ? undefined : { maxHeight: '4lh', overflow: 'hidden' }}
            >
              {markHiddenLines(body)}
            </div>
            {(clipped || expanded) && (
              <button
                type="button"
                className="kbp-mem-more"
                aria-expanded={expanded}
                onClick={() => (expanded ? setExpanded(false) : folds.openAll())}
              >
                {expanded
                  ? t('session:block.showLess')
                  : t('memory.showProposalBody', { count: Array.from(body).length })}
              </button>
            )}
          </>
        )}
        <div className="kbp-ask__acts">
          {body ? (
            <>
              <Button
                type="button"
                size="xs"
                disabled={busy || !canWrite}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.repeat) event.preventDefault()
                }}
                onClick={() => void decide(proposal, 'remember', folds)}
              >
                {t('memory.remember')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy || !canSkip}
                onClick={() => void decide(proposal, 'skip', folds)}
              >
                {t('memory.skip')}
              </Button>
            </>
          ) : (
            <Button type="button" size="xs" onClick={() => void open()}>
              {t('tasks.openSession')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

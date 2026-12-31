import { ArrowLeft01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { SessionSummary } from '@shared/agent-host'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Button } from '@renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { backToSession } from '@renderer/features/bots/open-bot-chat'
import { Glyph } from '@renderer/features/shell/glyph'
import { hostOfSession, sessionTitle } from '@renderer/stores/sessions'

/** A sub-session's parent at the start of the top bar, then a slash: back to the parent. */
export function ParentLink({ parent }: { parent: SessionSummary }) {
  const { t } = useTranslation('session')
  const title = sessionTitle(parent)
  const label = t('subSession.back', { title })
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="quiet"
              size="compact"
              aria-label={label}
              className="ks-crumb h-6.5 min-w-16 shrink-1000 justify-start gap-1.5 pr-2 pl-1 font-normal"
              onClick={() => backToSession(parent)}
            />
          }
        >
          <Glyph icon={ArrowLeft01Icon} size={13} className="shrink-0" />
          <AgentMark
            agent={parent.agentId}
            size={14}
            hostId={hostOfSession(parent)}
            className="shrink-0"
          />
          <span className="ks-crumb__label min-w-0 max-w-24 truncate">{title}</span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <span aria-hidden className="mx-1.5 shrink-0 text-ui text-border-strong">
        /
      </span>
    </>
  )
}

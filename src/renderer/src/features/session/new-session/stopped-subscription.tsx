import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { AgentStatus } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { GlideList } from '@renderer/components/glide-list'
import { Button, buttonVariants } from '@renderer/components/ui/button'
import { Glyph } from '@renderer/features/shell/glyph'
import { clockTime, daysBefore, limitWindowName, monthDayTime } from '@renderer/lib/format'
import { limitPercent, type LimitView } from '@renderer/lib/plan-limit'
import { refreshLimits } from '@renderer/stores/usage'
import type { PickerAlternative } from './picker-subscription'
import './picker-subscription.css'

function renewalPage({ harnessId, account }: AgentStatus): string | null {
  if (harnessId === 'claude-code') return 'https://claude.ai/settings/billing'
  if (harnessId === 'codex') return 'https://chatgpt.com/'
  if (
    (harnessId === 'antigravity' || harnessId === 'gemini') &&
    /^Google AI (Pro|Ultra|Ultra Lite)$/i.test(account?.label.trim() ?? '')
  ) {
    return 'https://one.google.com/settings'
  }
  return null
}

export function StoppedSubscription({
  status,
  hostId,
  now,
  view,
  signIn,
  alternatives,
  onChoose,
  panelRef,
  focusRail,
}: {
  status: AgentStatus
  hostId: string | null
  now: number
  view: LimitView
  signIn: ReactNode
  alternatives: readonly PickerAlternative[]
  onChoose: (id: AgentId) => void
  panelRef: RefObject<HTMLElement | null>
  focusRail: () => void
}) {
  const { t } = useTranslation('agents', { keyPrefix: 'pickerSubscription' })
  const [check, setCheck] = useState<'idle' | 'checking' | 'failed'>('idle')
  const titleId = useId()
  const descriptionId = useId()
  // A live recovery replaces this panel and its focused action with the model list.
  const restoreFocus = useEffectEvent(focusRail)
  useLayoutEffect(() => {
    const panel = panelRef.current
    return () => {
      if (panel?.contains(document.activeElement)) restoreFocus()
    }
  }, [panelRef])
  const stopped = status.subscription?.stopped
  if (!stopped) return null
  const url = renewalPage(status)
  const days = daysBefore(stopped.at, now)
  const when =
    days === 0
      ? t('seenToday', { time: clockTime(stopped.at) })
      : days === 1
        ? t('seenYesterday', { time: clockTime(stopped.at) })
        : monthDayTime(stopped.at)

  async function recheck() {
    if (check === 'checking') return
    setCheck('checking')
    try {
      await refreshLimits(status.id, hostId, { force: true })
      setCheck('idle')
    } catch {
      setCheck('failed')
    }
  }

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="kettu-picker-stop px-4 pt-3.5 pb-3 text-ui focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          focusRail()
        }
      }}
    >
      <h2 id={titleId} className="text-sm font-semibold text-foreground">
        {t('title')}
      </h2>
      <p id={descriptionId} className="mt-1 text-pretty text-muted-foreground">
        {t('reason', { when })}
      </p>
      {signIn}
      <div className="mt-3 flex flex-wrap items-center gap-1">
        {url && (
          <a
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            <Glyph icon={ArrowUpRight01Icon} size={14} />
            {t('renew')}
          </a>
        )}
        {status.capabilities.reports && (
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={check === 'checking'}
            onClick={() => void recheck()}
          >
            {check === 'checking' ? t('checking') : t('recheck')}
          </Button>
        )}
      </div>
      {check === 'failed' && (
        <p role="alert" className="mt-1 text-small text-danger">
          {t('failed')}
        </p>
      )}
      <h3 className="mt-4 mb-1 text-small font-medium text-tertiary">
        {alternatives.length ? t('alternatives') : t('none')}
      </h3>
      <GlideList rows="button" className="-mx-2">
        {alternatives.map(({ status: agent, limit }) => {
          const percent = limit && limitPercent(limit, view)
          return (
            <button
              key={agent.id}
              type="button"
              className="relative flex min-h-9.5 w-full items-center gap-2.5 rounded-md px-2 text-left focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onChoose(agent.id)}
            >
              <AgentMark agent={agent.id} size={18} hostId={hostId} />
              <span dir="auto" className="min-w-0 truncate font-medium" title={agent.name}>
                {agent.name}
              </span>
              {limit && percent !== null && (
                <span className="min-w-0 truncate text-small text-tertiary tabular-nums">
                  {t(view, { window: limitWindowName(limit), percent })}
                </span>
              )}
              <span className="ml-auto shrink-0 font-medium text-link">{t('use')}</span>
            </button>
          )
        })}
      </GlideList>
    </section>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Cancel01Icon, Tick02Icon, TickDouble02Icon } from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import { markHidden } from '@shared/hidden-text'
import type { FromDevice } from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  PermissionRequest,
  type PermissionConfirmKey,
  type PermissionDecision,
  type PermissionPreviewItem,
} from '@renderer/components/affect/permission-request'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { cn } from '@renderer/lib/utils'
import { useOtherHost } from '@renderer/stores/hosts'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useWebHostStore } from '@renderer/stores/web-host'
import { useOverviewAnswerObserver } from './answer-observer'
import { answeredBy, revealWaiting } from './helpers'
import { hasMarkedHidden, hasMarkedHiddenLines, isHostClippedText } from './approval-text'
import { RequestFoldsContext, useCardRequestFolds, useRegisterRequestFold } from './request-folds'
import { HiddenTextNotice, TruncatedInputNotice } from './tool-parts'

/** How long an access the user allows holds: this session, or always. */
export type AccessDecision = 'session' | 'always' | 'deny'

const PREVIEW_LIMIT = 3
const LONG_PREVIEW_LABEL = 160

function foldLabel(label: string): string {
  const chars = Array.from(label)
  return chars.length > LONG_PREVIEW_LABEL
    ? `${chars.slice(0, LONG_PREVIEW_LABEL).join('')}…`
    : label
}

/**
 * A request to open a site, use a device or use an app, on Permission Request like an agent's
 * own: Deny, the allow for this session, then the allow that lasts. Every client that shows the session
 * answers it through the host and the first answer counts; once answered it folds to one line.
 */
export function AccessCard({
  sessionId,
  entryId,
  agentName,
  className,
  action,
  target,
  targetDetail,
  glyph,
  reason,
  preview,
  previewTitle,
  answer,
  device,
  words,
  request,
  trailing,
  title,
  confirmKey,
  hiddenCheck,
  hiddenCheckLines,
}: {
  sessionId: string
  entryId: string
  agentName: string
  className?: string
  /** What the agent wants to do, after "wants to". */
  action: string
  target: string
  /** Optional secondary line under the target that wraps cleanly (e.g. full executable path). */
  targetDetail?: string
  glyph: IconSvgElement
  reason: ReactNode
  /** What an allow starts, listed under the reason. */
  preview?: PermissionPreviewItem[]
  previewTitle?: string
  /** The answer, or null while it waits; anything but an allow reads as denied. */
  answer: string | null
  device: FromDevice | undefined
  words: {
    allow: Record<Exclude<AccessDecision, 'deny'>, string>
    deny: string
    answer: (answer: string) => string
  }
  request: (decision: AccessDecision) => Promise<void>
  /**
   * Another action in place of the lasting allow, which answers nothing by itself; null for none.
   * `mark` draws its own icon in place of `glyph`'s.
   */
  trailing?:
    | ({ label: string; onClick: () => void } & (
        { glyph: IconSvgElement; mark?: never } | { mark: ReactNode; glyph?: never }
      ))
    | null
  /** The card's title in place of "wants to", from the agent's name and the action. */
  title?: (agent: string, action: string) => ReactNode
  confirmKey?: PermissionConfirmKey
  /** Extra raw strings shown in reason that should trigger the hidden-character banner. */
  hiddenCheck?: readonly (string | null | undefined)[]
  /** Extra raw multiline strings shown in reason that should trigger the hidden-character banner. */
  hiddenCheckLines?: readonly (string | null | undefined)[]
}) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  const agentId = useSessionsStore((s) => s.byId[sessionId]?.agentId ?? null)
  const hostId = useSessionsStore((s) => hostOfPath(s.byId[sessionId]?.projectPath ?? ''))
  const other = useOtherHost(hostId)
  const served = useWebHostStore((s) => s.host?.name ?? null)
  const [answering, setAnswering] = useState<AccessDecision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [previewOpenKey, setPreviewOpenKey] = useState<string | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLElement>(null)
  const folds = useCardRequestFolds()
  const overviewAnswer = useOverviewAnswerObserver()
  const waiting = answer === null

  useEffect(() => {
    if (waiting) revealWaiting(card.current)
  }, [waiting])

  const send = async (decision: AccessDecision) => {
    if (answering || pageIsKept(sessionId)) return
    setAnswering(decision)
    setError(null)
    const finish = overviewAnswer?.begin(decision === 'deny' ? 'denied' : 'allowed')
    try {
      await request(decision)
      finish?.('succeeded')
    } catch (caught) {
      const by = answeredBy(caught)
      finish?.(by !== undefined ? 'answered_elsewhere' : 'failed')
      if (by !== undefined) {
        // The card takes the first answer as its patch lands, so the note goes in a toast.
        const where = by?.name ?? (hostId !== null ? (other?.name ?? null) : served)
        toast(
          where
            ? t('permission.answeredOn', { device: markHidden(where) })
            : t('permission.answeredInWindow'),
        )
      } else {
        setError(errorMessage(caught))
      }
    } finally {
      setAnswering(null)
    }
  }

  const stripCut = (value: string) => (isHostClippedText(value) ? value.slice(0, -2) : value)
  const formatText = (value: string) =>
    isHostClippedText(value) ? `${markHidden(value.slice(0, -2))}…` : markHidden(value)
  const displayTarget = formatText(target)
  const displayPreview = preview?.map((item) => ({ ...item, label: formatText(item.label) }))
  const previewKey = displayPreview
    ? `${entryId}:${displayPreview.map((item) => `${item.id}=${item.label}`).join('\0')}`
    : entryId
  const previewOpen = previewOpenKey === previewKey
  const setPreviewOpen = (open: boolean) => setPreviewOpenKey(open ? previewKey : null)
  const hasHiddenRows = (displayPreview?.length ?? 0) > PREVIEW_LIMIT
  const hasLongItem =
    displayPreview?.some((item) => Array.from(item.label).length > LONG_PREVIEW_LABEL) ?? false
  const hasFoldablePreview = hasHiddenRows || hasLongItem
  const shownPreview =
    displayPreview && !previewOpen && hasLongItem
      ? displayPreview.map((item) => ({ ...item, label: foldLabel(item.label) }))
      : displayPreview
  const truncated =
    waiting &&
    (isHostClippedText(target) || (preview?.some((item) => isHostClippedText(item.label)) ?? false))
  const hiddenDetected =
    waiting &&
    (hasMarkedHidden(
      stripCut(target),
      ...(preview?.map((item) => stripCut(item.label)) ?? []),
      ...(hiddenCheck ?? []),
    ) ||
      hasMarkedHiddenLines(...(hiddenCheckLines ?? [])))

  useRegisterRequestFold(
    waiting && hasFoldablePreview && !previewOpen,
    () => setPreviewOpen(true),
    { folds, element: () => previewRef.current, contentKey: previewKey },
  )

  const allowed = answer === 'session' || answer === 'always'
  const decision: PermissionDecision | null =
    answer === null
      ? null
      : { allow: allowed, scope: answer === 'always' ? 'always' : 'once', at: 0 }

  return (
    <div
      ref={card}
      data-entry-id={entryId}
      data-entry-session={sessionId}
      className={cn('min-w-0', className)}
    >
      <ProtectedSurface surface="permission" scope="thread" elevated={waiting}>
        <RequestFoldsContext value={folds}>
          <PermissionRequest
            className="ks-permission ks-access-card"
            agent={{
              name: agentName,
              avatar: agentId ? <AgentMark agent={agentId} size={14} hostId={hostId} /> : undefined,
            }}
            action={action}
            target={displayTarget}
            targetDetail={targetDetail}
            toolIcon={<Icon icon={glyph} size={12} />}
            risk="safe"
            confirmKey={confirmKey}
            reason={reason}
            {...(shownPreview
              ? {
                  preview: shownPreview,
                  previewTitle,
                  previewLimit: PREVIEW_LIMIT,
                  previewOpen,
                  onPreviewOpenChange: setPreviewOpen,
                  previewHasClipped: hasLongItem,
                  previewRef,
                }
              : {})}
            scopes={['once']}
            decision={decision}
            onAllowIntercept={() => folds.interceptAllow(true)}
            onDecisionChange={(next) => {
              if (next) void send(next.allow ? 'session' : 'deny')
            }}
            revocable={false}
            disabled={answering !== null || kept}
            trailingActions={
              trailing === null ? undefined : trailing ? (
                <button
                  type="button"
                  className="ui-prc__btn"
                  disabled={answering !== null || kept}
                  onClick={() => {
                    if (!pageIsKept(sessionId)) trailing.onClick()
                  }}
                >
                  {trailing.glyph ? <Icon icon={trailing.glyph} size={14} /> : trailing.mark}
                  {trailing.label}
                </button>
              ) : truncated ? undefined : (
                <button
                  type="button"
                  className="ui-prc__btn ks-permission__always"
                  disabled={answering !== null || kept}
                  onClick={() => {
                    if (folds.interceptAllow(true)) return
                    void send('always')
                  }}
                >
                  <Icon icon={TickDouble02Icon} size={14} />
                  {words.allow.always}
                </button>
              )
            }
            labels={{
              title: (name, what) =>
                title ? (
                  title(name, what)
                ) : (
                  <Trans
                    t={t}
                    i18nKey="permission.card.title"
                    values={{ agent: name, action: what }}
                    components={{ b: <b dir="auto" /> }}
                  />
                ),
              allow: () => (
                <>
                  <Icon icon={Tick02Icon} size={14} />
                  {words.allow.session}
                </>
              ),
              deny: (
                <>
                  <Icon icon={Cancel01Icon} size={14} />
                  {words.deny}
                </>
              ),
              more: (count) => t('permission.card.more', { count }),
              showMore: t('tool.showAll'),
              showLess: t('permission.card.showLess'),
              result: () => {
                const headline = words.answer(answer ?? '')
                const summary = targetDetail
                  ? displayTarget + ' (' + targetDetail + ')'
                  : displayTarget
                return {
                  headline,
                  note: device
                    ? t('permission.answer.onDevice', {
                        answer: summary,
                        device: markHidden(device.name),
                      })
                    : summary,
                }
              },
            }}
          >
            {truncated || hiddenDetected ? (
              <>
                {truncated && <TruncatedInputNotice />}
                {hiddenDetected && <HiddenTextNotice />}
              </>
            ) : undefined}
          </PermissionRequest>
        </RequestFoldsContext>
        {error && (
          <p role="alert" className="ks-card-error">
            {error}
          </p>
        )}
      </ProtectedSurface>
    </div>
  )
}

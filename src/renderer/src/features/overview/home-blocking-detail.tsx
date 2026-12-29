// Single-layer Decision Desk reading & action views for blocking items (`Needs you`),
// native Permission / Plan confirmations (wrapped in ProtectedSurface, zero card-in-card),
// Bot worktree pending deliveries, and safe-permission batch approval.

import { Badge } from '@renderer/components/ui/badge'
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import {
  Alert02Icon,
  Cancel01Icon,
  ComputerIcon,
  Delete02Icon,
  GitMergeIcon,
  GitPullRequestIcon,
  InformationCircleIcon,
  PlayIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { BotDeliveryAction } from '@shared/bot-delivery'
import { botDeliveryHasSteps, botDeliveryStuck, botDeliveryWaits } from '@shared/bot-delivery'
import type { BotRequest } from '@shared/bots'
import { approvalInputOf } from '@shared/command-input'
import type { OverviewUndoableHold } from '@shared/home-inbox'
import {
  createImeCompositionGuard,
  isRepeatedApprovalEnter,
  resolveOverviewBlockingCardCaptureKey,
  shouldSubmitOnEnterKeyDown,
} from '@shared/ime-guard'
import { harnessOf } from '@shared/agents'
import { markHidden } from '@shared/hidden-text'
import { markHiddenLines } from '@renderer/features/session/entries/approval-text'
import {
  FULL_ACCESS_RANK,
  isRankedHarness,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  KETTU_ALLOW_READ_ONLY_OPTION_ID,
  modeOptionIdFor,
  permissionModeRank,
} from '@shared/permission-modes'
import {
  askedAccessOf,
  previewsCommand,
  type AgentId,
  type ConfigOption,
  type PermissionOption,
  type ToolContent,
} from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { SegmentedControl } from '@renderer/components/segmented-control'
import { Button } from '@renderer/components/ui/button'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { deliveryBaseName } from '@renderer/features/bots/bot-tasks'
import { DeliveryMergeButton } from '@renderer/features/bots/delivery-merge-button'
import { DecisionFullCard } from '@renderer/features/session/decision/decision-card'
import { useOverviewAnswerObserver } from '@renderer/features/session/entries/answer-observer'
import { Entry } from '@renderer/features/session/entries/entry'
import {
  answeredBy,
  plainOptionName,
  respondToPermission,
  toolLabel,
} from '@renderer/features/session/entries/helpers'
import { planDiff } from '@renderer/features/session/entries/plan-diff'
import { isRealCommandInput, unshownRawParams } from '@renderer/features/session/entries/raw-params'
import { isCommandEcho } from '@renderer/features/session/entries/shell'
import { WorkflowSuggestionCard } from '@renderer/features/session/entries/suggestion-card'
import { Clamp } from '@renderer/features/session/clamp'
import { ContentBlock, UnlistedAccess } from '@renderer/features/session/entries/tool-parts'
import { WorkChangesNotice } from '@renderer/features/session/entries/work-changes-notice'
import { hasOmittedWorkChanges } from '@renderer/features/session/entries/work-changes-state'
import { Markdown } from '@renderer/features/session/markdown'
import { basename, shortDuration } from '@renderer/lib/format'
import { errorMessage, resolveRecordTargetHost, sessionKeyForHost } from '@renderer/lib/host'
import { sendErrorMessage } from '@renderer/lib/send-once'
import { messagePreview } from './message-preview'
import { sendNote } from './send-note'
import { hostOfSessionKey } from '@shared/session-keys'
import { hostOfPath, hostPath } from '@renderer/lib/host-paths'
import { descriptionWords, isGenericRejectAlwaysOption, optionName } from '@renderer/lib/host-words'
import { formatShortcut } from '@renderer/lib/platform'
import { agentName } from '@renderer/stores/agents'
import {
  focusSession,
  registerLiveViewer,
  reloadSession,
  useThreadsStore,
} from '@renderer/stores/threads'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { openSession, openTask } from '@renderer/stores/view'
import { useHostName } from '@renderer/stores/window-host'
import { useSuggestionsStore } from '@renderer/stores/workflow-suggestions'
import { answerDelivery } from '@renderer/features/bots/discard-work'
import { HomeFacts } from './home-agent-message'
import { answerOverviewPermission, createOverviewNoteSender } from './session-note-delivery'
import { blockingFactsOf } from './home-helpers'
import {
  isTruncatedRawInput,
  lastAgentMessageBefore,
  type InboxEntryItem,
  type InboxLoadingItem,
  type InboxRequestItem,
  type InboxSuggestionItem,
  type InboxTaskItem,
  type SettledOutcome,
} from './inbox-model'
import {
  RequestFoldsContext,
  useCardRequestFolds,
} from '@renderer/features/session/entries/request-folds'
import { useRowFacts } from './use-row-facts'
import { refreshSessionRequests } from './use-inbox-requests'

export function HomeLoadingRequest({
  item,
  header,
}: {
  item: InboxLoadingItem
  header: ReactNode
}) {
  const { t } = useTranslation('overview')
  return (
    <div className="k-ov-stage-scroll">
      <div className="k-ov-stage-inner">
        {header}
        {item.error ? (
          <div className="k-ov-card-fallback" role="alert">
            <p>{markHidden(item.error)}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => refreshSessionRequests(item.sessionId)}
            >
              {t('inbox.requests.retryLoad')}
            </Button>
          </div>
        ) : (
          <div className="k-ov-card-skeleton" aria-busy="true">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </div>
    </div>
  )
}

export interface AnsweredHold extends OverviewUndoableHold {
  key: string
  item: InboxEntryItem | InboxSuggestionItem | null
  index: number
  outcome: SettledOutcome
  batchCount?: number
  nextKey: string | null
  startedAt: number
}

const BUILD_MODES: Readonly<Record<string, boolean>> = {
  'exit-plan-auto': true,
  'exit-plan-accept-edits': true,
  'exit-plan-default': true,
}

/** Whether Kettu's synthesized session-allow option switches this session to Full Access. */
function sessionAllowSwitchesToFullAccess(
  option: PermissionOption,
  agentId: AgentId,
  config: readonly ConfigOption[] | undefined,
): boolean {
  const harness = harnessOf(agentId)
  if (harness === 'antigravity') return false
  const desc = descriptionWords(option) ?? ''
  if (
    desc &&
    /(auto|accept[\s-]?edits|workspace[\s-]?write|自动|仅编辑|工作区)/i.test(desc) &&
    !/(full[\s-]?access|bypass|完全访问|全部访问)/i.test(desc)
  ) {
    return false
  }
  const modeId = modeOptionIdFor(agentId)
  const modeOpt = config?.find((o) => o.id === modeId && o.type === 'select')
  if (modeOpt && isRankedHarness(harness)) {
    return Boolean(
      modeOpt.choices?.some(
        (choice) => permissionModeRank(harness, choice.value) === FULL_ACCESS_RANK,
      ),
    )
  }
  return true
}

function buttonActionHint(target: EventTarget | null): 'allowed' | 'denied' | undefined {
  const btn = (target as HTMLElement | null)?.closest('button')
  if (!btn) return undefined
  if (btn.matches('.ui-prc__btn--deny, .ui-apc__btn--deny, .ui-apc__deny')) return 'denied'
  if (btn.matches('.ui-prc__btn--primary, .ui-apc__btn--primary')) return 'allowed'
  return undefined
}

/** Shared sticky bottom unified action dock (680px centered). */
export function StageActionDock({
  noteRef,
  noteValue,
  notePlaceholder,
  noteDisabled,
  noteRequireModEnter = false,
  onNoteChange,
  onNoteEnter,
  leftSlot,
  children,
}: {
  noteRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  noteValue?: string
  notePlaceholder?: string
  noteDisabled?: boolean
  noteRequireModEnter?: boolean
  onNoteChange?: (value: string) => void
  onNoteEnter?: () => void
  leftSlot?: ReactNode
  children: ReactNode
}) {
  const [noteIme] = useState(createImeCompositionGuard)
  return (
    <div className="k-ov-dock">
      <div className="k-ov-dock__inner">
        {leftSlot ? (
          <div className="k-ov-dock__left">{leftSlot}</div>
        ) : onNoteChange !== undefined ? (
          <div className="k-ov-note-field">
            <input
              ref={noteRef as RefObject<HTMLInputElement | null>}
              type="text"
              className="k-ov-note-input"
              value={noteValue ?? ''}
              placeholder={notePlaceholder}
              aria-label={notePlaceholder}
              aria-keyshortcuts="R"
              dir="auto"
              disabled={noteDisabled}
              onChange={(e) => onNoteChange(e.target.value)}
              onBlur={() => noteIme.reset()}
              onCompositionStart={() => noteIme.onCompositionStart()}
              onCompositionEnd={() => noteIme.onCompositionEnd()}
              onKeyDown={(e) => {
                if (isRepeatedApprovalEnter(e)) {
                  e.preventDefault()
                  e.stopPropagation()
                  return
                }
                if (!onNoteEnter || !shouldSubmitOnEnterKeyDown(e, { imeGuard: noteIme })) return
                if (noteRequireModEnter && (!(e.metaKey || e.ctrlKey) || e.altKey)) return
                e.preventDefault()
                e.stopPropagation()
                onNoteEnter()
              }}
            />
            <kbd className="k-ov-kbd k-ov-note-kbd" aria-hidden="true">
              R
            </kbd>
          </div>
        ) : (
          <div className="k-ov-dock__spacer" />
        )}
        <div className="k-ov-dock__buttons">{children}</div>
      </div>
    </div>
  )
}

/** Renders a ContentBlock with hidden-text marking and Clamp-owned outside-diff fold gating. */
function FoldableContentBlock({
  sessionId,
  entryId,
  index,
  content,
  projectPath,
  scratch,
}: {
  sessionId: string
  entryId: string
  index: number
  content: ToolContent
  projectPath: string
  scratch: boolean
}) {
  return (
    <div className="min-w-0">
      <ContentBlock
        sessionId={sessionId}
        entryId={entryId}
        index={index}
        content={content}
        projectPath={projectPath}
        markHiddenText
        scratch={scratch}
        gateOutsideDiffs
      />
    </div>
  )
}

/** Shows structured tool arguments (e.g. MCP/fetch rawInput) inside a fold-gated Clamp box. */
function FoldableRawInput({ text, danger }: { text: string; danger: boolean }) {
  const { t: ts } = useTranslation('session')
  return (
    <div className={danger ? 'k-ov-cmd k-ov-cmd--danger' : 'k-ov-cmd'} data-selectable="">
      <Clamp maxHeight={320} more={ts('tool.showAll')} contentKey={text}>
        <pre className="k-ov-mono">{text}</pre>
      </Clamp>
    </div>
  )
}

/** Interactive single-layer body + sticky dock for a blocking thread entry (`sessions.requests`). */
export function HomeBlockingEntryBody({
  item,
  header,
  contextChips,
  replyRef,
  onMarkActed,
  onNoteDeliveryFailed,
  onLater,
  onEnlarge,
}: {
  item: InboxEntryItem
  header: ReactNode
  contextChips?: ReactNode
  replyRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  onMarkActed: (hint?: 'allowed' | 'denied', note?: string) => void
  onNoteDeliveryFailed?: (error: unknown, retryNote: (() => Promise<void>) | null) => void
  onLater: () => void
  onEnlarge?: () => void
}) {
  const { t } = useTranslation('overview')
  const { t: ts } = useTranslation('session')
  const hostName = useHostName()
  const replica = useThreadsStore((s) => s.replicas[item.sessionId])
  const liveEntry = replica?.state?.byId[item.entryId] ?? item.entry
  // The item may display the destination host. The record's host is the one forwarding it.
  const sourceHostId = hostOfSession(item.summary)
  const workHostId =
    liveEntry.kind === 'bot_work_request'
      ? resolveRecordTargetHost(sourceHostId, liveEntry.workHostId)
      : null
  const workSessionId =
    liveEntry.kind === 'bot_work_request'
      ? sessionKeyForHost(liveEntry.workSessionId, workHostId)
      : null
  const workReplica = useThreadsStore((s) =>
    workSessionId ? s.replicas[workSessionId] : undefined,
  )
  const [noteText, setNoteText] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [cardIme] = useState(createImeCompositionGuard)
  const overviewAnswer = useOverviewAnswerObserver()
  const folds = useCardRequestFolds()

  useEffect(() => {
    void focusSession(item.sessionId)
    const stops = [registerLiveViewer(item.sessionId)]
    if (workSessionId) {
      void focusSession(workSessionId)
      stops.push(registerLiveViewer(workSessionId))
    }
    return () => {
      for (const stop of stops) stop()
    }
  }, [item.sessionId, workSessionId])

  const agentDisplay = agentName(item.agentId, item.agentHostId)
  const shortcut = formatShortcut('Mod+Enter')

  // Check if this entry is a native plain Permission or Plan confirmation we render directly
  // without nesting a full thread card inside the reading stage.
  const toolLike =
    liveEntry.kind === 'tool' || liveEntry.kind === 'bot_work_request' ? liveEntry : null
  const permission = toolLike?.permission ?? null
  const isNativePermission =
    item.requestKind === 'permission' &&
    permission !== null &&
    !permission.plan &&
    !permission.elicitation &&
    !permission.questions
  const isNativePlan = item.requestKind === 'plan' && permission?.plan !== undefined

  const rawMessage = item.showLastMessage
    ? (lastAgentMessageBefore(replica?.state, item.entryId) ??
      (item.entry.kind === 'bot_work_request'
        ? lastAgentMessageBefore(workReplica?.state, item.entryId)
        : null))
    : null

  const lastMessage = useMemo(
    () => (rawMessage ? messagePreview(rawMessage, t('inbox.codeBlock')) : ''),
    [rawMessage, t],
  )

  const remoteHostName = item.hostId !== null ? hostName(item.hostId) : null
  const facts = useMemo(
    () =>
      isNativePermission
        ? blockingFactsOf(item, remoteHostName, {
            command: t('home.facts.command'),
            directory: t('home.facts.directory'),
            target: t('home.facts.target'),
            host: t('home.facts.host'),
          })
        : [],
    [isNativePermission, item, remoteHostName, t],
  )

  const planOptions = useMemo(() => {
    if (!isNativePlan || !permission) return null
    const opts = permission.options
    const keepOption =
      opts.find((o) => o.note) ??
      opts.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') ??
      null
    const choices = opts.filter((o) => o !== keepOption)
    const modes = choices.filter((o) => BUILD_MODES[o.id])
    const defaultId = (choices.find((o) => o.preferred) ?? choices[0])?.id ?? ''
    return { keepOption, choices, modes, defaultId }
  }, [isNativePlan, permission])

  const [planChoiceId, setPlanChoiceId] = useState('')
  const effectivePlanChoice = planChoiceId || planOptions?.defaultId || ''

  const noteArrived = (sent: string) => setNoteText((now) => (now.trim() === sent ? '' : now))
  // ---- Native single-layer Permission view (safe / risky / destructive) ----
  if (isNativePermission && toolLike && permission) {
    const options = permission.options
    const isDestructive = item.risk === 'destructive'
    const toolKind = toolLike.toolKind
    const rawInput = approvalInputOf(toolLike)
    const rawContent = toolLike.content ?? []
    const truncatedInput =
      isTruncatedRawInput(rawInput) ||
      rawContent.some((c) => c.type === 'markdown' && isTruncatedRawInput(c.markdown))
    const allowOnce = options.find((o) => o.kind === 'allow_once') ?? null
    const denyOption =
      options.find((o) => o.kind === 'reject_once') ??
      options.find((o) => o.kind === 'reject_always') ??
      null
    const extraAllows =
      !isDestructive && !truncatedInput
        ? options.filter((o) => o !== allowOnce && o !== denyOption && o.kind === 'allow_always')
        : []
    const toolTitle = toolLike.kind === 'tool' ? toolLike.title : toolLike.toolTitle
    const syntheticTool: Parameters<typeof toolLabel>[0] = {
      toolKind,
      title: toolTitle,
      titleTemplate: toolLike.kind === 'tool' ? toolLike.titleTemplate : toolLike.toolTitleTemplate,
      locations: toolLike.locations,
      rawInput,
    }
    const label = toolLabel(syntheticTool, item.projectPath)
    const command =
      label.kind === 'command' && isRealCommandInput({ toolKind, title: toolTitle, rawInput })
        ? label.target
        : null
    const reason =
      permission.reason ?? (toolLike.kind === 'tool' ? toolLike.description : toolLike.reason)
    const extraContent =
      toolLike.kind === 'tool'
        ? toolLike.content.filter((c) => !(command && isCommandEcho(c, command)))
        : (toolLike.content ?? [])

    const rawParams = unshownRawParams({
      toolKind,
      title: toolTitle,
      rawInput,
      locations: toolLike.locations,
      content: toolLike.content,
      projectPath: item.projectPath,
      commandShown: command !== null,
    })

    const respond = async (option: PermissionOption | null, hint: 'allowed' | 'denied') => {
      if (!option || busy) return
      if (folds.interceptAllow(hint === 'allowed')) return
      setBusy(true)
      setActionError(null)
      const note = noteText.trim()
      const finish = overviewAnswer?.begin(hint, note || undefined)
      try {
        const result = await answerOverviewPermission({
          sessionId: item.sessionId,
          option,
          note,
          action: hint,
          respond: async (optionId, responseNote) => {
            try {
              await respondToPermission(
                item.sessionId,
                permission.requestId,
                optionId,
                responseNote,
              )
              finish?.('succeeded')
            } catch (caught) {
              finish?.(answeredBy(caught) !== undefined ? 'answered_elsewhere' : 'failed')
              throw caught
            }
          },
        })
        if (result.noteError !== null && result.retryNote) {
          const noteError = result.noteError
          setActionError(t('workbench.stage.noteSendFailed'))
          onNoteDeliveryFailed?.(noteError, result.retryNote)
        } else {
          setNoteText('')
        }
      } catch (caught) {
        const by = answeredBy(caught)
        finish?.(by !== undefined ? 'answered_elsewhere' : 'failed')
        if (by === undefined) {
          setActionError(errorMessage(caught))
        }
      } finally {
        setBusy(false)
      }
    }

    const sessionConfig = replica?.state?.session.config
    const isSessionFullAccess = (option: PermissionOption): boolean =>
      option.kind === 'allow_always' &&
      option.id === KETTU_ALLOW_SESSION_OPTION_ID &&
      sessionAllowSwitchesToFullAccess(option, item.agentId, sessionConfig)

    const extraAllowLabelOf = (option: PermissionOption): string => {
      if (option.kind === 'allow_always') {
        if (option.id === KETTU_ALLOW_READ_ONLY_OPTION_ID) return optionName(option)
        if (option.id === KETTU_ALLOW_SESSION_OPTION_ID) {
          return isSessionFullAccess(option)
            ? t('workbench.stage.allowSessionFullAccess')
            : t('workbench.stage.allowSession')
        }
        if (option.id === KETTU_ALLOW_BOT_MCP_OPTION_ID) {
          return ts('permission.card.allowBotMcp')
        }
        return extraAllows.length === 1
          ? t('workbench.stage.allowAlways')
          : plainOptionName(optionName(option))
      }
      return plainOptionName(optionName(option))
    }

    const primaryLabel = t('workbench.stage.allowOnce')

    return (
      <RequestFoldsContext value={folds}>
        <div className="k-ov-stage-shell" data-entry-id={item.entryId}>
          <div className="k-ov-stage-scroll">
            <div className="k-ov-stage-inner">
              {header}

              <ProtectedSurface surface="permission" scope="plain" elevated>
                {isDestructive && (
                  <div className="k-ov-callout-danger" role="alert">
                    <Icon icon={Alert02Icon} size={16} />
                    <div>
                      <strong>{t('workbench.stage.destructiveTitle')}</strong>
                      <span>{t('workbench.stage.destructiveBody')}</span>
                    </div>
                  </div>
                )}

                {truncatedInput && (
                  <div className="k-ov-callout-warn" role="status">
                    <Icon icon={Alert02Icon} size={16} />
                    <span>{t('workbench.stage.truncatedInput')}</span>
                  </div>
                )}

                {reason && (
                  <p className="k-ov-detail-lead" dir="auto">
                    {markHiddenLines(reason)}
                  </p>
                )}

                {askedAccessOf(toolLike)?.length === 0 && (
                  <div className="mb-4">
                    <UnlistedAccess />
                  </div>
                )}

                {hasOmittedWorkChanges(toolLike) && (
                  <div className="mb-4">
                    <WorkChangesNotice
                      onOpen={() => {
                        if (!workSessionId || hostOfSessionKey(workSessionId) !== workHostId) return
                        const work = useSessionsStore.getState().byId[workSessionId]
                        // A forwarded card can outlive its work session. Never use the sender's
                        // directory to open a same-named session on another computer.
                        if (!work && workHostId !== sourceHostId) return
                        const path = work?.projectPath ?? item.summary.projectPath
                        if (hostOfPath(path) !== workHostId) return
                        openSession(workSessionId, path)
                      }}
                    />
                  </div>
                )}

                {command && previewsCommand(command) && (
                  <div
                    className={isDestructive ? 'k-ov-cmd k-ov-cmd--danger' : 'k-ov-cmd'}
                    data-selectable=""
                  >
                    <pre className="k-ov-mono">
                      <span className="k-ov-cmd__prompt" aria-hidden="true">
                        $
                      </span>
                      {markHiddenLines(command)}
                    </pre>
                  </div>
                )}

                {rawParams && (
                  <FoldableRawInput text={markHiddenLines(rawParams)} danger={isDestructive} />
                )}

                {facts.length > 0 && <HomeFacts facts={facts} markHiddenText />}

                {extraContent.length > 0 && (
                  <div className="k-ov-extra-content">
                    {extraContent.map((content, idx) => (
                      <FoldableContentBlock
                        key={`content:${idx}`}
                        sessionId={item.sessionId}
                        entryId={item.entryId}
                        index={idx}
                        content={content}
                        projectPath={item.projectPath}
                        scratch={item.summary.scratch}
                      />
                    ))}
                  </div>
                )}

                {extraAllows.length > 0 && (
                  <div className="k-ov-inline-extra">
                    {extraAllows.map((option) => {
                      const escalatesFull = isSessionFullAccess(option)
                      return (
                        <Button
                          key={option.id}
                          variant="ghost"
                          size="xs"
                          className={escalatesFull ? 'k-ov-inline-extra__danger' : undefined}
                          data-danger={escalatesFull || undefined}
                          disabled={busy}
                          title={descriptionWords(option)}
                          onClick={() => void respond(option, 'allowed')}
                        >
                          <Icon icon={Tick02Icon} size={13} />
                          <span>{extraAllowLabelOf(option)}</span>
                        </Button>
                      )
                    })}
                  </div>
                )}

                {actionError && (
                  <p role="alert" className="k-ov-inline-error">
                    {actionError}
                  </p>
                )}
              </ProtectedSurface>

              {lastMessage && (
                <div className="k-ov-quote">
                  <div className="k-ov-quote__label">{t('inbox.itJustSaid')}</div>
                  <p className="k-ov-quote__body" dir="auto">
                    {lastMessage}
                  </p>
                </div>
              )}

              {contextChips}
            </div>
          </div>

          <div className="k-ov-dock-host">
            <ProtectedSurface surface="permission" scope="plain" elevated>
              <StageActionDock
                noteRef={replyRef}
                noteValue={noteText}
                notePlaceholder={t('workbench.stage.notePlaceholder')}
                noteDisabled={busy}
                noteRequireModEnter={isDestructive}
                onNoteChange={setNoteText}
                onNoteEnter={() => void respond(allowOnce, 'allowed')}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  aria-keyshortcuts="L"
                  disabled={busy}
                  onClick={onLater}
                >
                  <span>{t('home.actions.later')}</span>
                  <kbd className="k-ov-kbd">L</kbd>
                </Button>
                {denyOption && (
                  <Button
                    variant="outline"
                    size="sm"
                    data-ov-secondary=""
                    disabled={busy}
                    onClick={() => void respond(denyOption, 'denied')}
                  >
                    <span>
                      {isGenericRejectAlwaysOption(denyOption)
                        ? ts('permission.card.denyAlways')
                        : t('workbench.stage.deny')}
                    </span>
                  </Button>
                )}
                <Button
                  variant={isDestructive ? 'destructive-outline' : 'default'}
                  size="sm"
                  data-ov-primary=""
                  data-confirm-key={isDestructive ? 'mod-enter' : undefined}
                  disabled={busy || !allowOnce}
                  onClick={() => void respond(allowOnce, 'allowed')}
                >
                  <span>{primaryLabel}</span>
                  <kbd className="k-ov-kbd">{isDestructive ? shortcut : '↵'}</kbd>
                </Button>
              </StageActionDock>
            </ProtectedSurface>
          </div>
        </div>
      </RequestFoldsContext>
    )
  }

  // ---- Native single-layer Plan Confirmation view ----
  if (isNativePlan && permission?.plan && planOptions) {
    const plan = permission.plan
    const diffLines = plan.previous ? planDiff(plan.previous, plan.markdown) : null
    const chosenOption =
      planOptions.choices.find((o) => o.id === effectivePlanChoice) ??
      planOptions.choices[0] ??
      null

    const submitPlan = async (option: PermissionOption | null, hint: 'allowed' | 'denied') => {
      if (!option || busy) return
      setBusy(true)
      setActionError(null)
      const note = noteText.trim()
      const finish = overviewAnswer?.begin(hint, note || undefined)
      try {
        const result = await answerOverviewPermission({
          sessionId: item.sessionId,
          option,
          note,
          action: hint,
          respond: async (optionId, responseNote) => {
            try {
              await respondToPermission(
                item.sessionId,
                permission.requestId,
                optionId,
                responseNote,
              )
              finish?.('succeeded')
            } catch (caught) {
              finish?.(answeredBy(caught) !== undefined ? 'answered_elsewhere' : 'failed')
              throw caught
            }
          },
        })
        if (result.noteError !== null && result.retryNote) {
          setActionError(t('workbench.stage.noteSendFailed'))
          onNoteDeliveryFailed?.(result.noteError, result.retryNote)
        } else {
          setNoteText('')
        }
      } catch (caught) {
        const by = answeredBy(caught)
        finish?.(by !== undefined ? 'answered_elsewhere' : 'failed')
        if (by === undefined) {
          setActionError(errorMessage(caught))
        }
      } finally {
        setBusy(false)
      }
    }

    return (
      <div className="k-ov-stage-shell" data-entry-id={item.entryId}>
        <div className="k-ov-stage-scroll">
          <div className="k-ov-stage-inner">
            {header}

            <ProtectedSurface surface="permission" scope="plain" elevated>
              {diffLines && diffLines.length > 0 && (
                <div className="k-ov-plan-diff">
                  <div className="k-ov-plan-diff__head">
                    <span>{ts('planCard.changesSince')}</span>
                  </div>
                  <div className="k-ov-plan-diff__list" data-selectable="">
                    {diffLines.map((line, idx) =>
                      line.kind === 'same' ? (
                        <div key={idx} className="k-ov-plan-step k-ov-plan-step--same">
                          <span className="k-ov-plan-step__sign" aria-hidden="true">
                            ·
                          </span>
                          <span>{ts('planCard.unchanged', { count: line.count })}</span>
                        </div>
                      ) : (
                        <div key={idx} className="k-ov-plan-step" data-kind={line.kind}>
                          <span className="k-ov-plan-step__sign" aria-hidden="true">
                            {line.kind === 'added' ? '+' : '−'}
                          </span>
                          <span dir="auto">{line.text}</span>
                        </div>
                      ),
                    )}
                  </div>
                </div>
              )}

              <div className="k-ov-plan-body" data-selectable="">
                <Markdown markdown={plan.markdown} className="markdown-compact" />
              </div>

              {planOptions.choices.length > 1 && (
                <div className="k-ov-plan-modes">
                  <SegmentedControl
                    size="small"
                    value={effectivePlanChoice}
                    onChange={setPlanChoiceId}
                    segments={planOptions.choices.map((opt) => ({
                      value: opt.id,
                      label: isGenericRejectAlwaysOption(opt)
                        ? ts('permission.card.denyAlways')
                        : plainOptionName(optionName(opt)),
                      tooltip: descriptionWords(opt),
                    }))}
                  />
                </div>
              )}

              {actionError && (
                <p role="alert" className="k-ov-inline-error">
                  {actionError}
                </p>
              )}
            </ProtectedSurface>

            {contextChips}
          </div>
        </div>

        <div className="k-ov-dock-host">
          <ProtectedSurface surface="permission" scope="plain" elevated>
            <StageActionDock
              noteRef={replyRef}
              noteValue={noteText}
              notePlaceholder={t('workbench.stage.notePlaceholderPlan')}
              noteDisabled={busy}
              onNoteChange={setNoteText}
              onNoteEnter={() =>
                void submitPlan(
                  noteText.trim() && planOptions.keepOption ? planOptions.keepOption : chosenOption,
                  noteText.trim() && planOptions.keepOption ? 'denied' : 'allowed',
                )
              }
            >
              <Button
                variant="ghost"
                size="sm"
                aria-keyshortcuts="L"
                disabled={busy}
                onClick={onLater}
              >
                <span>{t('home.actions.later')}</span>
                <kbd className="k-ov-kbd">L</kbd>
              </Button>
              {planOptions.keepOption && (
                <Button
                  variant="outline"
                  size="sm"
                  data-ov-secondary=""
                  disabled={busy}
                  onClick={() => void submitPlan(planOptions.keepOption, 'denied')}
                >
                  <span>{t('workbench.stage.requestChanges')}</span>
                </Button>
              )}
              <Button
                variant="default"
                size="sm"
                data-ov-primary=""
                disabled={busy || !chosenOption}
                onClick={() => void submitPlan(chosenOption, 'allowed')}
              >
                <span>{t('workbench.stage.approvePlan')}</span>
                <kbd className="k-ov-kbd">↵</kbd>
              </Button>
            </StageActionDock>
          </ProtectedSurface>
        </div>
      </div>
    )
  }

  // ---- Embedded specialized interactive entries (Decision / Question / Form / Access / Step) ----
  const isDecision = item.entry.kind === 'decision'
  const decisionEntry =
    isDecision && liveEntry?.kind === 'decision'
      ? liveEntry
      : item.entry.kind === 'decision'
        ? item.entry
        : null

  return (
    <div className="k-ov-stage-shell" data-entry-id={item.entryId}>
      <div className="k-ov-stage-scroll">
        <div className="k-ov-stage-inner">
          {header}

          <div
            data-kettu-slot="overview-card"
            className="ks-thread k-ov-card-host"
            data-inbox-card-host=""
            data-risk={item.risk ?? undefined}
            onCompositionStart={() => cardIme.onCompositionStart()}
            onCompositionEnd={() => cardIme.onCompositionEnd()}
            onBlur={() => cardIme.reset()}
            onClickCapture={(event) => {
              const btn = (event.target as HTMLElement | null)?.closest('button')
              if (!btn) return
              if (isDecision && !btn.closest('.ks-dec__actions')) return
              onMarkActed(buttonActionHint(event.target))
            }}
            onKeyDownCapture={(event) => {
              const action = resolveOverviewBlockingCardCaptureKey(event, {
                isDecision,
                imeGuard: cardIme,
              })
              if (action === 'acted') onMarkActed()
              else if (action === 'denied') onMarkActed('denied')
              else if (action === 'allowed') onMarkActed('allowed')
            }}
          >
            {decisionEntry ? (
              <DecisionFullCard
                sessionId={item.sessionId}
                entry={decisionEntry}
                agentName={agentDisplay}
                embedded
                hideHeaderStatus
                onEnlarge={onEnlarge}
              />
            ) : replica?.state?.byId[item.entryId] ? (
              <Entry
                sessionId={item.sessionId}
                entryId={item.entryId}
                projectPath={item.summary.projectPath}
                agentName={agentDisplay}
              />
            ) : replica?.status === 'error' ? (
              <div className="k-ov-card-fallback" role="alert">
                <p>{replica.error || t('inbox.loadFailed')}</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void reloadSession(item.sessionId)}
                >
                  {t('inbox.retry')}
                </Button>
              </div>
            ) : (
              <div
                className="k-ov-card-skeleton"
                aria-busy="true"
                aria-label={t('inbox.loadingCard')}
              >
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="ml-auto h-7 w-40" />
              </div>
            )}
          </div>

          {lastMessage && (
            <div className="k-ov-quote">
              <div className="k-ov-quote__label">{t('inbox.itJustSaid')}</div>
              <p className="k-ov-quote__body" dir="auto">
                {lastMessage}
              </p>
            </div>
          )}

          {contextChips}
        </div>
      </div>

      <StageActionDock
        noteRef={replyRef}
        noteValue={noteText}
        notePlaceholder={t('workbench.stage.notePlaceholder')}
        noteDisabled={busy}
        onNoteChange={setNoteText}
        onNoteEnter={async () => {
          const trimmed = noteText.trim()
          if (!trimmed || busy) return
          setBusy(true)
          try {
            await sendNote(item.sessionId, trimmed, noteArrived)
            setNoteText('')
            toast(t('home.replySentToast'))
          } catch (caught) {
            toast(sendErrorMessage(caught))
          } finally {
            setBusy(false)
          }
        }}
      >
        <Button variant="ghost" size="sm" aria-keyshortcuts="L" onClick={onLater}>
          <span>{t('home.actions.later')}</span>
          <kbd className="k-ov-kbd">L</kbd>
        </Button>
        {noteText.trim().length > 0 && (
          <Button
            variant="default"
            size="sm"
            disabled={busy}
            onClick={async () => {
              const trimmed = noteText.trim()
              if (!trimmed || busy) return
              setBusy(true)
              try {
                await sendNote(item.sessionId, trimmed, noteArrived)
                setNoteText('')
                toast(t('home.replySentToast'))
              } catch (caught) {
                toast(sendErrorMessage(caught))
              } finally {
                setBusy(false)
              }
            }}
          >
            <span>{t('home.actions.send')}</span>
          </Button>
        )}
      </StageActionDock>
    </div>
  )
}

/** Interactive body + sticky dock for a blocking workflow suggestion (`workflows.suggestion`). */
export function HomeBlockingSuggestionBody({
  item,
  header,
  contextChips,
  onMarkActed,
  onLater,
}: {
  item: InboxSuggestionItem
  header: ReactNode
  contextChips?: ReactNode
  onMarkActed: (hint?: 'allowed' | 'denied') => void
  onLater: () => void
}) {
  const { t } = useTranslation('overview')
  const live = useSuggestionsStore((s) => s.byId[item.suggestion.id] ?? item.suggestion)
  const agentDisplay = agentName(item.agentId, item.agentHostId)

  return (
    <div className="k-ov-stage-shell">
      <div className="k-ov-stage-scroll">
        <div className="k-ov-stage-inner">
          {header}
          <div
            data-kettu-slot="overview-card"
            className="ks-thread k-ov-card-host"
            data-inbox-card-host=""
            onClickCapture={(event) => {
              if ((event.target as HTMLElement | null)?.closest('button')) {
                onMarkActed(buttonActionHint(event.target))
              }
            }}
          >
            <WorkflowSuggestionCard card={live} hostId={item.hostId} agent={agentDisplay} />
          </div>
          {contextChips}
        </div>
      </div>

      <StageActionDock>
        <Button variant="ghost" size="sm" aria-keyshortcuts="L" onClick={onLater}>
          <span>{t('home.actions.later')}</span>
          <kbd className="k-ov-kbd">L</kbd>
        </Button>
      </StageActionDock>
    </div>
  )
}

/** What a stuck workflow's row says below its title: the step it stopped at, and why. */
export function StuckTaskLine({ row }: { row: InboxTaskItem['row'] }) {
  const { now, detail } = useRowFacts(row)
  return detail ? `${now} ${detail}` : now
}

/** Single-layer body + sticky dock for a blocking workflow task waiting directly on the user. */
export function HomeBlockingTaskBody({
  item,
  header,
  contextChips,
  onLater,
}: {
  item: InboxTaskItem
  header: ReactNode
  contextChips?: ReactNode
  onLater: () => void
}) {
  const { t } = useTranslation('overview')
  const facts = useRowFacts(item.row)
  const question = item.task.steps.find((step) => step.question)?.question

  return (
    <div className="k-ov-stage-shell">
      <div className="k-ov-stage-scroll">
        <div className="k-ov-stage-inner">
          {header}
          <p className="k-ov-detail-lead" dir="auto">
            {facts.now}
          </p>
          {question && <Markdown markdown={question} className="markdown-compact" />}
          {facts.detail && (
            <div className="k-ov-cmd" data-selectable="">
              <pre className="k-ov-mono">{facts.detail}</pre>
            </div>
          )}
          {contextChips}
        </div>
      </div>

      <StageActionDock>
        <Button variant="ghost" size="sm" aria-keyshortcuts="L" onClick={onLater}>
          <span>{t('home.actions.later')}</span>
          <kbd className="k-ov-kbd">L</kbd>
        </Button>
        <Button
          variant="default"
          size="sm"
          data-ov-primary=""
          onClick={() => openTask(item.task.id)}
        >
          <span>{t('detail.openTask')}</span>
          <kbd className="k-ov-kbd">↵</kbd>
        </Button>
      </StageActionDock>
    </div>
  )
}

/** Single-layer native view for a pending Bot worktree delivery in Overview's Decision Desk. */
export function NativeBotDeliveryDetail({
  request,
  header,
  contextChips,
  replyRef,
  onLater,
  onActed,
  onNoteDeliveryFailed,
}: {
  request: BotRequest
  header: ReactNode
  contextChips?: ReactNode
  replyRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  onLater: () => void
  onActed: (action: BotDeliveryAction, note?: string) => void
  onNoteDeliveryFailed?: (error: unknown, retryNote: (() => Promise<void>) | null) => void
}) {
  const { t } = useTranslation('overview')
  const { t: tb } = useTranslation('bots')
  const [busy, setBusy] = useState(false)
  const [noteText, setNoteText] = useState('')
  const delivery = request.delivery!
  const stuck = botDeliveryStuck(delivery)
  const waits = botDeliveryWaits(delivery)

  const runAction = async (action: BotDeliveryAction) => {
    if (busy) return
    setBusy(true)
    const note = noteText.trim()
    try {
      if (!(await answerDelivery(request, action))) return
      let noteFailure: {
        error: unknown
        retryNote: (() => Promise<void>) | null
      } | null = null
      if (note) {
        if (request.sessionId) {
          const retryNote = createOverviewNoteSender(request.sessionId, note, 'allowed')
          try {
            await retryNote()
          } catch (error) {
            noteFailure = { error, retryNote }
          }
        } else {
          noteFailure = { error: new Error(t('workbench.stage.noteNoSession')), retryNote: null }
        }
      }
      if (!noteFailure) setNoteText('')
      onActed(action, note || undefined)
      if (noteFailure) onNoteDeliveryFailed?.(noteFailure.error, noteFailure.retryNote)
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      setBusy(false)
    }
  }

  const facts: { label: string; value: string; mono?: boolean }[] = []
  if ((delivery.files ?? 0) > 0) {
    facts.push({
      label: t('workbench.stage.botDeliveryStats'),
      value: `+${delivery.added ?? 0} −${delivery.removed ?? 0} · ${t('workbench.stage.botDeliveryFiles', { count: delivery.files ?? 0 })}`,
      mono: true,
    })
  }
  if (delivery.base) {
    facts.push({
      label: t('workbench.stage.botDeliveryBase'),
      value: delivery.base,
      mono: true,
    })
  }
  if (delivery.rule) {
    facts.push({
      label: tb('delivery.ruleLabel'),
      value: delivery.rule,
    })
  }

  const primaryAction: BotDeliveryAction =
    delivery.held && !waits ? 'continue' : delivery.base ? 'merge' : 'push_pr'
  const primaryLabel =
    primaryAction === 'continue'
      ? t('workbench.stage.botDeliveryContinue')
      : primaryAction === 'merge'
        ? delivery.base
          ? t('workbench.stage.botDeliveryMerge', { base: deliveryBaseName(delivery.base) })
          : t('workbench.stage.botDeliveryMergeAny')
        : t('workbench.stage.botDeliveryPushPr')

  return (
    <div className="k-ov-stage-shell">
      <div className="k-ov-stage-scroll">
        <div className="k-ov-stage-inner">
          {header}

          <ProtectedSurface surface="permission" scope="plain" elevated>
            {stuck && (
              <div className="k-ov-callout-danger" role="alert">
                <Icon icon={Alert02Icon} size={16} />
                <div>
                  <strong>
                    {t('workbench.stage.botDeliveryStuck', {
                      project: markHidden(request.projectName),
                    })}
                  </strong>
                </div>
              </div>
            )}

            <p className="k-ov-detail-lead" dir="auto">
              {markHiddenLines(delivery.summary)}
            </p>

            {delivery.held && !waits ? (
              <p className="k-ov-nonblocking-hint">{t('workbench.stage.botDeliveryHeld')}</p>
            ) : !delivery.rule || !botDeliveryHasSteps(delivery) ? (
              <p className="k-ov-nonblocking-hint">{t('workbench.stage.botDeliveryNoRule')}</p>
            ) : null}

            {delivery.checks.length > 0 && (
              <div className="k-ov-checks-strip">
                {delivery.checks.map((check) => (
                  <Badge
                    key={check.name}
                    variant={check.ok ? 'success' : 'error'}
                    className="h-auto max-w-full whitespace-normal wrap-anywhere"
                  >
                    {check.count !== undefined ? `${check.name} (${check.count})` : check.name}
                  </Badge>
                ))}
                {(delivery.checksMs ?? 0) > 0 && (
                  <span className="k-ov-check-item k-ov-mono">
                    {shortDuration(delivery.checksMs ?? 0)}
                  </span>
                )}
              </div>
            )}

            {facts.length > 0 && <HomeFacts facts={facts} markHiddenText />}

            {waits && delivery.base && (
              <div className="k-ov-inline-extra">
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void runAction('push_pr')}
                >
                  <Icon icon={GitPullRequestIcon} size={13} />
                  <span>{t('workbench.stage.botDeliveryPushPr')}</span>
                </Button>
              </div>
            )}
          </ProtectedSurface>

          {contextChips}
        </div>
      </div>

      <div className="k-ov-dock-host">
        <ProtectedSurface surface="permission" scope="plain" elevated>
          <StageActionDock
            noteRef={replyRef}
            noteValue={noteText}
            notePlaceholder={t('workbench.stage.notePlaceholder')}
            noteDisabled={busy}
            onNoteChange={setNoteText}
            onNoteEnter={() => void runAction(primaryAction)}
          >
            <Button
              variant="ghost"
              size="sm"
              aria-keyshortcuts="L"
              disabled={busy}
              onClick={onLater}
            >
              <span>{t('home.actions.later')}</span>
              <kbd className="k-ov-kbd">L</kbd>
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-ov-secondary=""
              disabled={busy}
              onClick={() => void runAction('discard')}
            >
              <Icon icon={Delete02Icon} size={13} />
              <span>{t('workbench.stage.botDeliveryDiscard')}</span>
            </Button>
            <DeliveryMergeButton
              variant="default"
              size="sm"
              data-ov-primary=""
              disabled={busy}
              onClick={() => void runAction(primaryAction)}
              base={primaryAction === 'merge' ? delivery.base : null}
              icon={
                <Icon
                  icon={
                    primaryAction === 'continue'
                      ? PlayIcon
                      : primaryAction === 'merge'
                        ? GitMergeIcon
                        : GitPullRequestIcon
                  }
                  size={13}
                />
              }
              label={primaryLabel}
            >
              <kbd className="k-ov-kbd">↵</kbd>
            </DeliveryMergeButton>
          </StageActionDock>
        </ProtectedSurface>
      </div>
    </div>
  )
}

/** Batch approval pane strictly for selected safe permissions (`Allow all once` / `Deny all`). */
export function HomeBatchDetail({
  picked,
  allBlocking,
  busy,
  error,
  onRemove,
  onClear,
  onRespond,
}: {
  picked: readonly InboxEntryItem[]
  allBlocking: readonly InboxRequestItem[]
  busy: boolean
  error: string | null
  onRemove: (key: string) => void
  onClear: () => void
  onRespond: (decision: 'allow' | 'deny') => void
}) {
  const { t } = useTranslation('overview')
  const { t: ts } = useTranslation('sidebar')
  const hostName = useHostName()
  const destructive = allBlocking.find(
    (item) => item.requestKind === 'permission' && item.risk === 'destructive',
  )
  const hasSkipped = allBlocking.some((item) => !item.batchEligible)

  return (
    <div className="k-ov-stage-shell" aria-label={t('inbox.batch.title', { count: picked.length })}>
      <div className="k-ov-stage-scroll">
        <div className="k-ov-stage-inner">
          <ProtectedSurface surface="permission" scope="plain" elevated>
            <div className="k-ov-detail-kicker">
              <span className="k-ov-pill" data-tone="wait">
                {t('inbox.batch.label')}
              </span>
            </div>
            <h2 className="k-ov-detail-title">
              {t('inbox.batch.title', { count: picked.length })}
            </h2>
            <p className="k-ov-detail-lead">{t('inbox.batch.why')}</p>

            <div className="k-ov-batch-list">
              {picked.map((item) => {
                const project = item.summary.scratch
                  ? ts('project.noProject')
                  : basename(hostPath(item.projectPath))
                const remoteHost = item.hostId !== null ? hostName(item.hostId) : null
                return (
                  <div key={item.key} className="k-ov-batch-item">
                    <AgentMark agent={item.agentId} size={15} hostId={item.agentHostId} />
                    <div className="k-ov-batch-item__text">
                      <code className="k-ov-mono">{markHidden(item.title)}</code>
                      <div className="k-ov-batch-item__meta">
                        <span>
                          {markHidden(item.subtitleSession)}
                          {project ? `${t('separator')}${markHidden(project)}` : ''}
                        </span>
                        {remoteHost && (
                          <span className="k-ov-host-tag">
                            <Icon icon={ComputerIcon} size={10} />
                            <span>{markHidden(remoteHost)}</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      title={t('inbox.batch.remove')}
                      aria-label={t('inbox.batch.remove')}
                      disabled={busy}
                      onClick={() => onRemove(item.key)}
                    >
                      <Icon icon={Cancel01Icon} size={12} />
                    </Button>
                  </div>
                )
              })}
            </div>

            {hasSkipped && (
              <p className="k-ov-batch-skip">
                <Icon icon={InformationCircleIcon} size={14} />
                <span>
                  {destructive
                    ? t('inbox.batch.skipDestructive', { command: markHidden(destructive.title) })
                    : t('inbox.batch.skipOther')}
                </span>
              </p>
            )}

            {error && (
              <p role="alert" className="k-ov-inline-error">
                {error}
              </p>
            )}
          </ProtectedSurface>
        </div>
      </div>

      <div className="k-ov-dock-host">
        <ProtectedSurface surface="permission" scope="plain" elevated>
          <StageActionDock
            leftSlot={
              <Button variant="ghost" size="sm" disabled={busy} onClick={onClear}>
                <span>{t('inbox.batch.clearSelection')}</span>
              </Button>
            }
          >
            <Button variant="outline" size="sm" disabled={busy} onClick={() => onRespond('deny')}>
              <span>{t('inbox.batch.denyAll')}</span>
            </Button>
            <Button
              variant="default"
              size="sm"
              data-ov-primary=""
              disabled={busy}
              onClick={() => onRespond('allow')}
            >
              <span>{t('inbox.batch.allowAllOnce')}</span>
              <kbd className="k-ov-kbd">↵</kbd>
            </Button>
          </StageActionDock>
        </ProtectedSurface>
      </div>
    </div>
  )
}

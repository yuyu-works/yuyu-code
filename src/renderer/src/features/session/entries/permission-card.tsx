import { templateText } from '@shared/template-text'
import { currentLocale } from '@renderer/lib/i18n'
import { useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  Cancel01Icon,
  File01Icon,
  FileEditIcon,
  SecurityCheckIcon,
  Shield01Icon,
  Tick02Icon,
  TickDouble02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import { approvalInputOf } from '@shared/command-input'
import { markHidden } from '@shared/hidden-text'
import { isMcpToolDisplay } from '@shared/mcp-call'
import { hasBlockedAmbiguousBuiltinTitle } from '@shared/yuyu/tool-labels'
import { isFullAccessMode } from '@shared/agents'
import {
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  KETTU_ALLOW_READ_ONLY_OPTION_ID,
  resolveSessionAlwaysAllowAction,
} from '@shared/permission-modes'
import { routineApprovalContext } from '@shared/routine-hold'
import {
  askedAccessOf,
  previewsCommand,
  type AgentId,
  type PermissionKind,
  type PermissionOption,
  type ToolAutoReview,
  type ToolContent,
  type ToolEntry,
} from '@shared/thread'
import { emitAppEvent } from '@renderer/app/events'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  PermissionRequest,
  type PermissionDecision,
  type PermissionLabels,
  type PermissionPreviewItem,
  type PermissionScope,
} from '@renderer/components/affect/permission-request'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { basename, relativePath } from '@renderer/lib/format'
import { errorMessage, host } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import {
  choiceWords,
  descriptionWords,
  isGenericRejectAlwaysOption,
  optionName,
  toolText,
  toolTitle,
} from '@renderer/lib/host-words'
import { containsActiveElement } from '@renderer/lib/protected-surface'
import { cn } from '@renderer/lib/utils'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { useOptionNames } from '../composer/option-names'
import { Clamp } from '../clamp'
import { labelText, plainOptionName, respondToPermission, toolLabel } from './helpers'
import { isRealCommandInput, unshownRawParams } from './raw-params'
import { useWorkChangesNotice } from './work-changes-state'
import { isCommandEcho } from './shell'
import { StepCard } from './tool-call'
import { KIND_GLYPH, stepFacts, useToolCallLabels } from './tool-call-model'
import { RequestFoldsContext, useCardRequestFolds, useRegisterRequestFold } from './request-folds'
import {
  clippedApprovalDetails,
  hasMarkedHidden,
  hasMarkedHiddenLines,
  isHostClippedText,
  isHostTruncatedInput,
  markHiddenLines,
} from './approval-text'
import {
  ContentBlock,
  HiddenTextNotice,
  ToolMedia,
  TruncatedInputNotice,
  UnlistedAccess,
} from './tool-parts'
import { UntrustedFolderNote } from './untrusted-folder-note'
import { useAnswering } from './use-answering'
import { cachedStats, useDiffStats } from './use-diff-stats'
import { useUntrustedFolder } from './use-untrusted-folder'

const ACTION_KEY = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'execute',
  think: 'other',
  fetch: 'fetch',
  switch_mode: 'switchMode',
  other: 'other',
} as const satisfies Record<ToolEntry['toolKind'], string>

const ANSWER_KEY = {
  allow_once: 'allowOnce',
  allow_always: 'allowAlways',
  reject_once: 'rejectOnce',
  reject_always: 'rejectAlways',
} as const satisfies Record<PermissionKind, string>

type AutoReviewModeKey = 'default' | 'acceptEdits' | 'auto' | 'plan'
type AutoReviewTriggerKey =
  | 'effective_grant'
  | 'default_grant'
  | 'cross_project_isolation'
  | 'secure_mode'
  | 'default_fallback'
  | 'force_ask_hook'

const AUTO_REVIEW_HARD_TRIGGERS = new Set<string>([
  'force_ask_hook',
  'secure_mode',
  'cross_project_isolation',
  'effective_grant',
])

const AUTO_REVIEW_TRIGGER_KEY: Readonly<Record<string, AutoReviewTriggerKey>> = {
  effective_grant: 'effective_grant',
  default_grant: 'default_grant',
  cross_project_isolation: 'cross_project_isolation',
  secure_mode: 'secure_mode',
  default_fallback: 'default_fallback',
  force_ask_hook: 'force_ask_hook',
}

const AUTO_REVIEW_MODE_KEY: Readonly<Record<string, AutoReviewModeKey>> = {
  default: 'default',
  'accept-edits': 'acceptEdits',
  acceptEdits: 'acceptEdits',
  auto: 'auto',
  plan: 'plan',
}

function AutoReviewMeta({ review }: { review: ToolAutoReview }) {
  const { t } = useTranslation('session')
  const triggerType = review.trigger?.type
  const tone =
    review.decision === 'approved'
      ? 'approved'
      : triggerType && AUTO_REVIEW_HARD_TRIGGERS.has(triggerType)
        ? 'escalated-hard'
        : 'escalated'
  const modeKey =
    review.mode && Object.hasOwn(AUTO_REVIEW_MODE_KEY, review.mode)
      ? AUTO_REVIEW_MODE_KEY[review.mode]
      : undefined
  const modeLabel = modeKey ? t(`permission.autoReview.mode.${modeKey}`) : review.mode
  const triggerKey =
    triggerType && Object.hasOwn(AUTO_REVIEW_TRIGGER_KEY, triggerType)
      ? AUTO_REVIEW_TRIGGER_KEY[triggerType]
      : undefined
  const triggerLabel = triggerType
    ? triggerKey
      ? t(`permission.autoReview.trigger.${triggerKey}`)
      : t('permission.autoReview.trigger.unknown', { type: triggerType })
    : undefined
  return (
    <div className="ks-permission__review" data-tone={tone}>
      <div className="ks-permission__review-row">
        <span className="ks-permission__review-badge">
          <Icon
            icon={review.decision === 'approved' ? SecurityCheckIcon : Shield01Icon}
            size={12}
          />
          {t(`permission.autoReview.${review.decision}`)}
        </span>
        {modeLabel && <span className="ks-permission__review-mode">{modeLabel}</span>}
        {triggerLabel && <span className="ks-permission__review-trigger">{triggerLabel}</span>}
      </div>
      {review.trigger?.detail && (
        <div className="ks-permission__review-detail" title={review.trigger.detail}>
          {review.trigger.detail}
        </div>
      )}
    </div>
  )
}

/**
 * The agent's options on the card: its first denial as Deny, its allows as buttons after it, in
 * its order with the one-time allow first, and any other option as a button of its own before Deny.
 */
interface Answers {
  scopes: PermissionScope[]
  allows: Partial<Record<PermissionScope, PermissionOption>>
  deny: PermissionOption | null
  others: PermissionOption[]
}

function answersOf(options: readonly PermissionOption[]): Answers {
  const allows: Partial<Record<PermissionScope, PermissionOption>> = {}
  const scopes: PermissionScope[] = []
  const deny =
    options.find((o) => o.kind === 'reject_once') ??
    options.find((o) => o.kind === 'reject_always') ??
    null
  const others: PermissionOption[] = []
  for (const option of options) {
    if (option === deny) continue
    const order: PermissionScope[] | null =
      option.kind === 'allow_once'
        ? ['once', 'timed', 'always']
        : option.kind === 'allow_always'
          ? ['always', 'timed', 'once']
          : null
    const scope = order?.find((s) => !allows[s])
    if (!scope) {
      others.push(option)
      continue
    }
    allows[scope] = option
    scopes.push(scope)
  }
  return { scopes, allows, deny, others }
}

const plainName = plainOptionName

const isAllow = (option: PermissionOption): boolean =>
  option.kind === 'allow_once' || option.kind === 'allow_always'

const isSessionAllowOption = (option: PermissionOption): boolean =>
  option.kind === 'allow_always' && option.id === KETTU_ALLOW_SESSION_OPTION_ID

const isBotMcpAllowOption = (option: PermissionOption): boolean =>
  option.kind === 'allow_always' && option.id === KETTU_ALLOW_BOT_MCP_OPTION_ID

/** How an answered request reads on the folded card. */
function decisionOf(result: NonNullable<ToolEntry['permissionResult']>): PermissionDecision {
  if (typeof result !== 'object') return { allow: false, scope: 'once', at: 0 }
  return {
    allow: result.kind === 'allow_once' || result.kind === 'allow_always',
    scope: result.kind === 'allow_always' ? 'always' : 'once',
    at: 0,
  }
}

/** What a request would touch: each file it edits with its counts, or reads. */
function previewOf(
  entry: ToolEntry,
  projectPath: string,
  stats: (diff: ToolContent) => { insertions: number; deletions: number } | null,
): PermissionPreviewItem[] {
  const items: PermissionPreviewItem[] = []
  const seen = new Set<string>()
  entry.content.forEach((content, i) => {
    if (content.type !== 'diff') return
    seen.add(content.path)
    const counts = stats(content)
    items.push({
      id: `diff:${i}`,
      label: markHidden(relativePath(content.path, projectPath)),
      icon: <Icon icon={FileEditIcon} size={14} />,
      meta: counts && (
        <span className="tabular">
          <span className="ks-add">+{counts.insertions}</span>{' '}
          <span className="ks-del">−{counts.deletions}</span>
        </span>
      ),
    })
  })
  if (entry.toolKind !== 'execute') {
    entry.locations.forEach((location, i) => {
      if (seen.has(location.path)) return
      seen.add(location.path)
      items.push({
        id: `path:${i}`,
        label: markHidden(relativePath(location.path, projectPath)),
        icon: <Icon icon={entry.toolKind === 'edit' ? FileEditIcon : File01Icon} size={14} />,
      })
    })
  }
  return items
}

/**
 * A tool call that asks for permission, on affectUI's Permission Request: who asks for what, why,
 * and what it touches, then the agent's own answers. Once answered the card folds to one line of
 * what was chosen, which an allowed call's own card follows.
 */
export function PermissionEntry({
  ref,
  sessionId,
  entry: source,
  projectPath,
  agentName,
  media,
  className,
  agentIdOverride,
  hostIdOverride,
  hideStepCard = false,
  respondSessionId,
  configSessionId,
}: {
  ref: Ref<HTMLDivElement>
  sessionId: string
  entry: ToolEntry
  projectPath: string
  agentName: string
  media: string[]
  className?: string
  agentIdOverride?: AgentId | null
  hostIdOverride?: string | null
  hideStepCard?: boolean
  respondSessionId?: string
  configSessionId?: string
}) {
  const { t } = useTranslation(['session', 'routines', 'common', 'yuyu'])
  const [review, setReview] = useState<{
    source: ToolEntry
    sessionId: string
    full?: ToolEntry
    error?: string
  } | null>(null)
  const currentReview = review?.source === source && review.sessionId === sessionId ? review : null
  const entry = currentReview?.full ?? source
  const sessionAgentId = useSessionsStore((s) => s.byId[sessionId]?.agentId ?? null)
  const sessionHostId = useSessionsStore((s) => hostOfPath(s.byId[sessionId]?.projectPath ?? ''))
  const agentId = agentIdOverride !== undefined ? agentIdOverride : sessionAgentId
  const hostId = hostIdOverride !== undefined ? hostIdOverride : sessionHostId
  const routine = useSessionsStore((s) => s.byId[sessionId]?.routine ?? null)
  const targetSessionId = respondSessionId ?? sessionId
  const configTargetSessionId = configSessionId ?? targetSessionId
  const sessionView = useThreadsStore((s) => s.replicas[configTargetSessionId]?.state?.session)
  const routineContext = useRoutinesStore((s) =>
    routine && entry.permission
      ? routineApprovalContext(s.byId[routine.routineId], sessionView, entry.permission)
      : null,
  )
  const isScratch = useSessionsStore((s) => Boolean(s.byId[configTargetSessionId]?.scratch))
  const optionNames = useOptionNames()
  const { answering, error, away, send } = useAnswering(sessionId, targetSessionId)
  const untrusted = useUntrustedFolder(targetSessionId, agentId)
  const toolLabels = useToolCallLabels()
  const root = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLElement>(null)
  const folds = useCardRequestFolds()
  const workChangesNotice = useWorkChangesNotice()
  useDiffStats(entry.content)
  const permission = entry.permission
  const requestId = permission?.requestId ?? null
  const [previewOpen, setPreviewOpen] = useState(false)
  const [seenRequestId, setSeenRequestId] = useState(requestId)
  if (requestId !== seenRequestId) {
    setSeenRequestId(requestId)
    setPreviewOpen(false)
  }
  const result = entry.permissionResult
  // A request stored before the host marked it keeps the old rule: every command and deletion.
  const risky = permission?.risky ?? (entry.toolKind === 'execute' || entry.toolKind === 'delete')
  const risk = permission?.risk ?? (risky ? 'risky' : 'safe')
  const detailsClipped = Boolean(permission && clippedApprovalDetails(entry))
  const answers = useMemo(() => {
    const options = permission?.options ?? []
    return answersOf(detailsClipped ? options.filter((option) => !isAllow(option)) : options)
  }, [permission, detailsClipped])
  const label = toolLabel(entry, projectPath)
  const command = label.kind === 'command' && isRealCommandInput(entry) ? label.target : null
  const displayKind =
    entry.toolKind === 'execute' &&
    !hasBlockedAmbiguousBuiltinTitle(entry) &&
    isMcpToolDisplay(entry)
      ? 'other'
      : entry.toolKind
  const action = t(`permission.card.action.${ACTION_KEY[displayKind]}`)
  const title = toolTitle(entry)
  const target =
    title !== entry.title && !label.target
      ? title
      : command
        ? command.split('\n')[0]!
        : label.kind === 'tool'
          ? labelText(label)
          : label.target
  const preview = previewOf(entry, projectPath, (diff) => cachedStats([diff]))
  const previewFoldKey = `${requestId ?? entry.id}:${preview.map((item) => item.id).join('\0')}`
  useRegisterRequestFold(
    Boolean(permission) && preview.length > 3 && !previewOpen,
    () => setPreviewOpen(true),
    { folds, element: () => previewRef.current, contentKey: previewFoldKey },
  )
  const decision = permission ? null : result ? decisionOf(result) : null
  const busy = away || answering !== null

  const respond = async (option: PermissionOption | null | undefined) => {
    if (!option || !permission || busy) return
    if (isAllow(option) && folds.interceptAllow(true)) return
    // An answer from the card's own buttons would leave the focus on nothing once the card folds;
    // after a denial the user says what to do instead in the composer.
    const focused = containsActiveElement(root.current)
    const sent = await send(option.id, () =>
      respondToPermission(sessionId, permission, option.id, undefined, targetSessionId),
    )
    if (sent && (focused || !isAllow(option))) emitAppEvent({ kind: 'focus-composer' })
  }

  const approvalInput = useMemo(
    () => (permission ? approvalInputOf(entry) : undefined),
    [entry, permission],
  )
  // Clipped command arguments can be a short digest, even for a one-word command.
  const argsTruncated = isHostClippedText(entry.commandInput) || isHostTruncatedInput(approvalInput)
  const inputTruncated = argsTruncated || detailsClipped
  const disallowAlways = risk === 'destructive' || inputTruncated

  const sessionAllowTarget = useMemo(() => {
    if (!permission || !agentId) return null
    const sessionOption = permission.options.find(
      (o) => o.id === KETTU_ALLOW_SESSION_OPTION_ID && o.kind === 'allow_always',
    )
    if (!sessionOption) return null
    const config = sessionView?.config
    if (config && config.length > 0) {
      const baseOptions = permission.options.filter(
        (o) => o.id !== KETTU_ALLOW_SESSION_OPTION_ID && o.id !== KETTU_ALLOW_BOT_MCP_OPTION_ID,
      )
      const resolved = resolveSessionAlwaysAllowAction({
        agentId,
        origin: sessionView.origin ?? 'user',
        config,
        hasRoutineScope: Boolean(routine),
        isPlainToolRequest: true,
        toolKind: entry.toolKind,
        risk,
        heuristicRisky: false,
        options: baseOptions,
        allowFullAccess: true,
      })
      if (!resolved || resolved.kind !== 'mode') return null
      const modeOpt = config.find((o) => o.id === resolved.optionId)
      const rawName = choiceWords(modeOpt, resolved.value) ?? resolved.value
      return {
        buttonLabel: t('permission.card.allowSessionMode', { mode: optionNames.choice(rawName) }),
        fullAccess: isFullAccessMode(resolved.value, agentId),
      }
    }
    // Gate-only Pi task sessions keep the plain label when loaded without mode choices.
    if (agentId === 'pi' && sessionView?.origin === 'task') return null
    // When the work session's config table is not loaded locally, fall back to the host's
    // synthesized description naming the target mode so the user still sees what changes.
    const hostDesc = descriptionWords(sessionOption)?.trim() ?? ''
    if (
      !hostDesc ||
      /^(allow tool requests for the rest of this session|本会话中后续工具请求不再询问)$/i.test(
        hostDesc,
      )
    ) {
      return null
    }
    return {
      buttonLabel: hostDesc,
      fullAccess: /(full[\s-]?access|bypass|完全访问|全部访问)/i.test(hostDesc),
    }
  }, [permission, agentId, sessionView, routine, entry.toolKind, risk, optionNames, t])

  const sessionAllowLabel = sessionAllowTarget
    ? sessionAllowTarget.buttonLabel
    : t('permission.card.allowSession')

  // The primary allow button binds strictly to allow_once; when none is offered it stays disabled
  // so longer-lasting options are never triggered implicitly as Allow once.
  const first = answers.scopes.find((s) => answers.allows[s]?.kind === 'allow_once')
  const rest = answers.scopes.filter(
    (s) => s !== first && (!disallowAlways || answers.allows[s]?.kind !== 'allow_always'),
  )
  const others = disallowAlways
    ? answers.others.filter((option) => option.kind !== 'allow_always')
    : answers.others

  const allowWords = (s: PermissionScope): string => {
    const option = answers.allows[s]
    if (!option) return t('permission.card.allowOnce')
    if (option.kind === 'allow_always' && option.id === KETTU_ALLOW_READ_ONLY_OPTION_ID)
      return optionName(option)
    if (isSessionAllowOption(option)) return sessionAllowLabel
    if (isBotMcpAllowOption(option)) return t('permission.card.allowBotMcp')
    const alike = answers.scopes.filter((x) => answers.allows[x]?.kind === option.kind).length
    if (alike === 1 && option.kind === 'allow_once') return t('permission.card.allowOnce')
    if (alike === 1 && option.kind === 'allow_always') return t('permission.card.allowAlways')
    return plainName(optionName(option))
  }
  // An agent may spell out everything an always answer allows, which the button shows on hover so
  // it keeps one line.
  const allowNote = (s: PermissionScope): string | undefined => {
    const option = answers.allows[s]
    if (!option) return undefined
    if (isSessionAllowOption(option) || isBotMcpAllowOption(option)) {
      return descriptionWords(option)
    }
    const name = plainName(optionName(option))
    return name === allowWords(s) ? descriptionWords(option) : name
  }

  const labels: Partial<PermissionLabels> = {
    title: (name, what) => (
      <Trans
        t={t}
        i18nKey="permission.card.title"
        values={{ agent: name, action: what }}
        components={{ b: <b dir="auto" /> }}
      />
    ),
    risk: (risk) => t(`permission.card.${risk}`),
    allow: (s) => (
      <>
        {answering !== null && answering === answers.allows[s]?.id ? (
          <Spinner aria-hidden role={undefined} aria-label={undefined} className="size-3.5" />
        ) : (
          <Icon icon={Tick02Icon} size={14} />
        )}
        {allowWords(s)}
      </>
    ),
    deny: answers.deny ? (
      <>
        {answering === answers.deny.id ? (
          <Spinner aria-hidden role={undefined} aria-label={undefined} className="size-3.5" />
        ) : (
          <Icon icon={Cancel01Icon} size={14} />
        )}
        {isGenericRejectAlwaysOption(answers.deny)
          ? t('permission.card.denyAlways')
          : t('permission.card.deny')}
      </>
    ) : (
      ''
    ),
    more: (count) => t('permission.card.more', { count }),
    showLess: t('permission.card.showLess'),
    result: () => answeredWords(),
  }

  // The folded card's line: what was answered, and what follows from it.
  const answeredWords = (): { headline: string; note: string } => {
    if (result === 'cancelled') {
      return {
        headline: t('permission.answer.cancelled'),
        note: t('permission.card.note.cancelled'),
      }
    }
    if (result === 'withdrawn' || !result) {
      return {
        headline: t('permission.answer.withdrawn'),
        note: t('permission.card.note.withdrawn', { agent: agentName }),
      }
    }
    if (result.kind === 'allow_always' && result.optionId === KETTU_ALLOW_READ_ONLY_OPTION_ID) {
      return {
        headline: templateText({ key: 'permission.allowReadOnly' }, currentLocale())!,
        note: templateText({ key: 'permission.allowReadOnlyDescription' }, currentLocale())!,
      }
    }
    const isSessionAllow =
      result.kind === 'allow_always' && result.optionId === KETTU_ALLOW_SESSION_OPTION_ID
    const isBotMcpAllow =
      result.kind === 'allow_always' && result.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID
    const key = isSessionAllow
      ? 'allowSession'
      : isBotMcpAllow
        ? 'allowBotMcp'
        : ANSWER_KEY[result.kind]
    const note = t(`permission.card.note.${key}`, { agent: agentName })
    const { relayed } = result
    if (relayed) {
      const allow = result.kind === 'allow_once'
      const way = relayed.from
        ? allow
          ? 'relayedAllowFrom'
          : 'relayedDenyFrom'
        : allow
          ? 'relayedAllow'
          : 'relayedDeny'
      return {
        headline: t(`permission.answer.${key}`),
        note: t(`permission.answer.${way}`, { plugin: relayed.plugin, from: relayed.from }),
      }
    }
    return {
      headline: t(`permission.answer.${key}`),
      note: result.device
        ? t('permission.answer.onDevice', { answer: note, device: markHidden(result.device.name) })
        : note,
    }
  }

  const allowed = typeof result === 'object' && result !== null && decision?.allow === true
  const facts = allowed ? stepFacts(sessionId, entry) : null
  const hiddenDetected = Boolean(
    permission &&
    (hasMarkedHidden(
      target,
      ...entry.locations.map((loc) => loc.path),
      ...entry.content.flatMap((item) => {
        if (item.type === 'diff') return [item.path]
        if (item.type === 'ref' && item.ref.kind === 'link') return [item.ref.name, item.ref.uri]
        return []
      }),
    ) ||
      hasMarkedHiddenLines(
        command,
        approvalInput,
        ...entry.content.flatMap((item) => (item.type === 'markdown' ? [toolText(item)] : [])),
      )),
  )
  const more: ReactNode[] = []
  if (permission) {
    if (hiddenDetected) more.push(<HiddenTextNotice key="hidden-text" />)
    if (command && !entry.commandInput && previewsCommand(command)) {
      more.push(
        <div
          key="command"
          data-selectable=""
          data-search-body=""
          className="ks-permission__command"
        >
          <pre>
            <span aria-hidden className="select-none">
              ${' '}
            </span>
            {markHiddenLines(command)}
          </pre>
          <span className="ks-permission__cwd">{markHidden(basename(projectPath))}</span>
        </div>,
      )
    }
    const rawParams = unshownRawParams({
      toolKind: entry.toolKind,
      title: entry.title,
      rawInput: approvalInput,
      locations: entry.locations,
      content: entry.content,
      projectPath,
      commandShown: Boolean(command) && !entry.commandInput,
    })
    if (rawParams) {
      more.push(
        <div key="raw-input" data-selectable="" data-search-body="" className="min-w-0">
          <Clamp maxHeight={320} more={t('tool.showAll')} contentKey={rawParams}>
            <div className="ks-permission__command">
              <pre>{markHiddenLines(rawParams)}</pre>
            </div>
          </Clamp>
        </div>,
      )
    }
    if (inputTruncated) more.push(<TruncatedInputNotice key="truncated" args={argsTruncated} />)
    if (detailsClipped) {
      const loading =
        currentReview !== null && currentReview.error === undefined && !currentReview.full
      const loadDetails = async () => {
        setReview({ source, sessionId })
        try {
          const full = await host('sessions.entry', { sessionId, entryId: source.id })
          if (
            full.kind !== 'tool' ||
            full.id !== source.id ||
            full.permission?.requestId !== requestId ||
            full.toolKind !== source.toolKind ||
            approvalInputOf(full) !== approvalInput ||
            full.content.length < source.content.length ||
            full.locations.length < source.locations.length ||
            clippedApprovalDetails(full)
          ) {
            setReview({ source, sessionId, error: t('yuyu:approvalStillClipped') })
            return
          }
          setReview({ source, sessionId, full })
        } catch (err) {
          setReview({ source, sessionId, error: errorMessage(err) })
        }
      }
      more.push(
        <div key="load-details">
          <Button
            size="xs"
            variant="outline"
            data-load-approval=""
            disabled={busy || loading}
            onClick={() => void loadDetails()}
          >
            {loading && <Spinner />}
            {currentReview?.error !== undefined ? t('common:actions.retry') : t('tool.showAll')}
          </Button>
          {currentReview?.error && (
            <p role="alert" className="ks-card-error">
              {currentReview.error}
            </p>
          )}
        </div>,
      )
    }
    if (askedAccessOf(entry)?.length === 0) more.push(<UnlistedAccess key="unlisted" />)
    if (workChangesNotice) more.push(workChangesNotice)
    entry.content.forEach((content, i) => {
      if (command && isCommandEcho(content, command)) return
      if (content.type === 'ref' && content.ref.kind === 'link' && content.ref.name) {
        if (isHostClippedText(content.ref.name) && !inputTruncated) {
          more.push(<TruncatedInputNotice key={`name:${i}`} />)
        }
        if (content.ref.name !== content.ref.uri) {
          more.push(
            <div key={`uri:${i}`} data-selectable="" className="text-xs wrap-anywhere">
              {markHidden(content.ref.uri)}
            </div>,
          )
        }
      }
      more.push(
        <ContentBlock
          key={`content:${i}`}
          sessionId={sessionId}
          entryId={entry.id}
          index={i}
          content={content}
          projectPath={projectPath}
          markHiddenText
          scratch={isScratch}
          gateOutsideDiffs
        />,
      )
    })
    if (media.length > 0) {
      more.push(<ToolMedia key="media" sessionId={sessionId} entryId={entry.id} media={media} />)
    }
    if (
      !inputTruncated &&
      untrusted &&
      !permission.options.some((option) => option.kind === 'allow_always')
    ) {
      more.push(
        <UntrustedFolderNote
          key="untrusted"
          sessionId={targetSessionId}
          {...untrusted}
          agentName={agentName}
        />,
      )
    }
    if (routine) {
      more.push(
        <p key="scope" className="ks-permission__note">
          {routineContext === 'no-full-access-mode'
            ? t('permission.routineModeUnavailable')
            : routineContext
              ? t('permission.outsideScope', {
                  level: t(`routines:permission.level.${routineContext}.name`),
                })
              : t('permission.routineNeedsApproval')}
        </p>,
      )
    }
  }

  const reasonText = permission?.reason ?? entry.description
  const autoReview = permission?.autoReview
  const reasonClipped = isHostClippedText(reasonText)
  const reasonNode: ReactNode =
    autoReview || reasonClipped ? (
      <div className="ks-permission__why-stack">
        {reasonText && <div className="ks-permission__reason-text">{reasonText}</div>}
        {reasonClipped && <TruncatedInputNotice />}
        {autoReview && <AutoReviewMeta review={autoReview} />}
      </div>
    ) : (
      reasonText
    )

  return (
    <div
      ref={ref}
      data-entry-id={entry.id}
      data-entry-session={sessionId}
      className={cn('flex min-w-0 flex-col gap-3.5', className)}
    >
      <div ref={root} className="min-w-0">
        <ProtectedSurface surface="permission" scope="thread" elevated={Boolean(permission)}>
          <RequestFoldsContext value={folds}>
            <PermissionRequest
              className="ks-permission"
              agent={{
                name: agentName,
                avatar: agentId ? (
                  <AgentMark agent={agentId} size={14} hostId={hostId} />
                ) : undefined,
              }}
              action={action}
              target={target ? markHidden(target) : undefined}
              toolIcon={<Icon icon={KIND_GLYPH[displayKind]} size={12} />}
              risk={risk}
              reason={reasonNode}
              previewTitle={t('permission.card.touches')}
              preview={preview}
              previewOpen={previewOpen}
              onPreviewOpenChange={setPreviewOpen}
              previewRef={previewRef}
              scopes={[first ?? 'once']}
              decision={decision}
              onAllowIntercept={() => folds.interceptAllow(true)}
              onDecisionChange={(next) => {
                if (!next) return
                void respond(
                  next.allow ? (first ? answers.allows[next.scope] : null) : answers.deny,
                )
              }}
              revocable={false}
              disabled={busy}
              allowDisabled={!first}
              actions={others.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className="ui-prc__btn ks-permission__other"
                  disabled={busy}
                  title={descriptionWords(option)}
                  onClick={() => void respond(option)}
                >
                  {answering === option.id && (
                    <Spinner
                      aria-hidden
                      role={undefined}
                      aria-label={undefined}
                      className="size-3.5"
                    />
                  )}
                  {isBotMcpAllowOption(option)
                    ? t('permission.card.allowBotMcp')
                    : isSessionAllowOption(option)
                      ? sessionAllowLabel
                      : isGenericRejectAlwaysOption(option)
                        ? t('permission.card.denyAlways')
                        : plainName(optionName(option))}
                </button>
              ))}
              trailingActions={rest.map((s) => {
                const option = answers.allows[s]
                const isFullSessionSwitch =
                  option !== undefined &&
                  isSessionAllowOption(option) &&
                  sessionAllowTarget?.fullAccess === true
                return (
                  <button
                    key={s}
                    type="button"
                    data-danger={isFullSessionSwitch ? 'true' : undefined}
                    className={cn(
                      'ui-prc__btn ks-permission__always',
                      isFullSessionSwitch && 'text-(--danger)! hover:bg-(--danger-tint)!',
                    )}
                    disabled={busy}
                    title={allowNote(s)}
                    onClick={() => void respond(option)}
                  >
                    {answering !== null && answering === answers.allows[s]?.id ? (
                      <Spinner
                        aria-hidden
                        role={undefined}
                        aria-label={undefined}
                        className="size-3.5"
                      />
                    ) : (
                      <Icon icon={TickDouble02Icon} size={14} />
                    )}
                    {allowWords(s)}
                  </button>
                )
              })}
              labels={labels}
            >
              {more.length > 0 ? more : undefined}
            </PermissionRequest>
          </RequestFoldsContext>
          {error && permission && (
            <p role="alert" className="ks-card-error">
              {error}
            </p>
          )}
        </ProtectedSurface>
      </div>
      {!hideStepCard && facts && (
        <StepCard
          {...facts}
          icon={<Icon icon={facts.glyph} size={14} />}
          sessionId={sessionId}
          entry={entry}
          projectPath={projectPath}
          labels={toolLabels}
        />
      )}
    </div>
  )
}

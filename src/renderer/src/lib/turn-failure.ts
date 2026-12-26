// Shared display-time localization for built-in turn-failure and persisted host thread notices.

import type {
  AgentInboxAnswer,
  AgentInboxFact,
  AgentInboxItem,
  AgentInboxOption,
} from '@shared/agent-inbox'
import { LOCALES, type Locale } from '@shared/locale'
import { noticeTemplateText } from '@shared/template-text'
import { localizeTurnFailedTitle, type ThreadEntry } from '@shared/thread'
import { brandText } from '@shared/yuyu/brand-text'
import type {
  ProtocolBridgeReasonCode,
  ProviderFailureKind,
  ThreadNoticeAddedTool,
  ThreadNoticeCopy,
  ThreadNoticeExitDetail,
  ThreadNoticeLostValue,
  ThreadNoticeWorkItem,
} from '@shared/yuyu/thread-notices'
import { currentLocale, i18n } from './i18n'

type NoticeEntry = Extract<ThreadEntry, { kind: 'notice' }>

function knownAcrossLocales(
  read: (lng: Locale) => string,
  extra: readonly string[] = [],
): readonly string[] {
  return [...LOCALES.map(read), ...extra]
}

// Match only the built-in headings, including ones saved in a previous language.
const TURN_FAILURE_TITLES = knownAcrossLocales((lng) => i18n.t('yuyu:turnFailure.generic', { lng }))
// Older auto-generated Overview failure items fell back to "Turn failed" before host localization.
const AUTO_FAILURE_INBOX_TITLES = knownAcrossLocales(
  (lng) => i18n.t('yuyu:turnFailure.generic', { lng }),
  ['Turn failed'],
)

const AUTO_FAILURE_ERROR_LABELS = knownAcrossLocales((lng) =>
  i18n.t('yuyu:turnFailure.inbox.errorLabel', { lng }),
)
const AUTO_FAILURE_EXIT_CODE_LABELS = knownAcrossLocales((lng) =>
  i18n.t('yuyu:turnFailure.inbox.exitCodeLabel', { lng }),
)
const AUTO_FAILURE_BRANCH_LABELS = knownAcrossLocales((lng) =>
  i18n.t('yuyu:turnFailure.inbox.branchLabel', { lng }),
)
const AUTO_FAILURE_RETRY_TITLES = knownAcrossLocales((lng) =>
  i18n.t('yuyu:turnFailure.inbox.retryTitle', { lng }),
)
const AUTO_FAILURE_RETRY_SUMMARIES = knownAcrossLocales((lng) =>
  i18n.t('yuyu:turnFailure.inbox.retrySummary', { lng }),
)

type StaticNoticeRender = (lng?: string) => string

interface StaticNoticeMatcher {
  readonly known: readonly string[]
  readonly render: StaticNoticeRender
}

function staticMatcher(
  read: (lng?: string) => string,
  extra: readonly string[] = [],
): StaticNoticeMatcher {
  return {
    known: [...LOCALES.map((lng) => read(lng)), ...extra],
    render: read,
  }
}

function ty(lng?: string) {
  return lng ? i18n.getFixedT(lng, 'yuyu') : i18n.getFixedT(null, 'yuyu')
}

// Parameterless host notice titles persisted before structured `noticeCopy` existed.
// Deliberately excludes `turnFailure.generic` so its stricter `localizeTurnFailedTitle` guard stays authoritative.
const LEGACY_STATIC_TITLES: readonly StaticNoticeMatcher[] = [
  staticMatcher((lng) => ty(lng)('threadNotice.historyUnavailable.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.closedBeforeSent.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.contextOverflow.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolConversionFailed')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeDownloadFailed')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeUpstreamFailed')),
  staticMatcher((lng) => ty(lng)('threadNotice.pendingModelSwitchFailed.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.reportsPaused.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.botReportsPaused.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.diskFull.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.forkCarried.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.lostValues.fork.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.lostValues.session.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.lostValues.start.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.computerStopped.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.fullAccessNotCarried.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.claudeUncInstructionsSkipped.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumed.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumeBlocked.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.continueColdCachePaused.title')),
  staticMatcher((lng) => ty(lng)('threadNotice.antigravityFullAccess.enterFailed')),
  staticMatcher((lng) => ty(lng)('threadNotice.antigravityFullAccess.leaveFailed')),
  staticMatcher((lng) => ty(lng)('threadNotice.codexConfigWarning')),
  staticMatcher((lng) => ty(lng)('threadNotice.piExtensionError')),
]

const LEGACY_STATIC_DESCRIPTIONS: readonly StaticNoticeMatcher[] = [
  staticMatcher((lng) => ty(lng)('threadNotice.signedIn.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.closedBeforeSent.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.contextOverflow.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.contextOverflow.descriptionCompactFailed')),
  staticMatcher((lng) => ty(lng)('threadNotice.contextOverflow.compacting')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.network')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.integrity')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.untrusted')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.not_found')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.invalid')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.io')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeReason.unknown')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolConversionFallback')),
  staticMatcher((lng) => ty(lng)('threadNotice.protocolBridgeUpstreamFallback')),
  staticMatcher((lng) => ty(lng)('threadNotice.notArchivedByAgent.disabledDescription')),
  staticMatcher((lng) => ty(lng)('threadNotice.diskFull.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.stopped.diskFull')),
  staticMatcher((lng) => ty(lng)('threadNotice.stopped.closed')),
  staticMatcher((lng) => ty(lng)('threadNotice.botReportStalled.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.forkCarried.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.computerStopped.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumed.description')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumeBlocked.archived')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumeBlocked.projectArchived')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumeBlocked.awaitingUser')),
  staticMatcher((lng) => ty(lng)('threadNotice.updateResumeBlocked.heldOutside')),
]

function matchStatic(
  text: string,
  matchers: readonly StaticNoticeMatcher[],
  lng?: string,
): string | null {
  const candidates = [text]
  const brandedEn = brandText(text, 'en')
  if (brandedEn !== text) candidates.push(brandedEn)
  const brandedZh = brandText(text, 'zh-CN')
  if (brandedZh !== text && brandedZh !== brandedEn) candidates.push(brandedZh)
  for (const matcher of matchers) {
    if (candidates.some((candidate) => matcher.known.includes(candidate))) {
      return matcher.render(lng)
    }
  }
  return null
}

function formatList(items: readonly string[], lng?: string): string {
  const locale = lng ?? i18n.language ?? 'en'
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(items)
}

function translateProviderFailure(
  failure: ProviderFailureKind,
  names: { provider: string; model: string },
  lng?: string,
): { title: string; steps: string } {
  const t = ty(lng)
  switch (failure) {
    case 'balance':
      return {
        title: t('turnFailure.balance.title', names),
        steps: t('turnFailure.balance.next', names),
      }
    case 'quota':
      return {
        title: t('turnFailure.quota.title', names),
        steps: t('turnFailure.quota.next', names),
      }
    case 'key':
      return { title: t('turnFailure.key.title', names), steps: t('turnFailure.key.next', names) }
    case 'denied':
      return {
        title: t('turnFailure.denied.title', names),
        steps: t('turnFailure.denied.next', names),
      }
    case 'missing':
      return {
        title: t('turnFailure.missing.title', names),
        steps: t('turnFailure.missing.next', names),
      }
    case 'noRoute':
      return {
        title: t('turnFailure.noRoute.title', names),
        steps: t('turnFailure.noRoute.next', names),
      }
    case 'rateLimited':
      return {
        title: t('turnFailure.rateLimited.title', names),
        steps: t('turnFailure.rateLimited.next', names),
      }
    case 'offline':
      return {
        title: t('turnFailure.offline.title', names),
        steps: t('turnFailure.offline.next', names),
      }
    case 'server':
      return {
        title: t('turnFailure.server.title', names),
        steps: t('turnFailure.server.next', names),
      }
  }
}

function translateBridgeReason(code: ProtocolBridgeReasonCode, lng?: string): string {
  const t = ty(lng)
  switch (code) {
    case 'network':
      return t('threadNotice.protocolBridgeReason.network')
    case 'integrity':
      return t('threadNotice.protocolBridgeReason.integrity')
    case 'untrusted':
      return t('threadNotice.protocolBridgeReason.untrusted')
    case 'not_found':
      return t('threadNotice.protocolBridgeReason.not_found')
    case 'invalid':
      return t('threadNotice.protocolBridgeReason.invalid')
    case 'io':
      return t('threadNotice.protocolBridgeReason.io')
    case 'unknown':
      return t('threadNotice.protocolBridgeReason.unknown')
  }
}

function translateExitDetail(exit: ThreadNoticeExitDetail, lng?: string): string | undefined {
  const t = ty(lng)
  let exitLine = ''
  let diskFull = false
  switch (exit.kind) {
    case 'signal':
      diskFull = exit.diskFull === true
      exitLine = exit.detail
        ? t('threadNotice.stopped.signalWithDetail', { signal: exit.signal, detail: exit.detail })
        : t('threadNotice.stopped.signal', { signal: exit.signal })
      break
    case 'code':
      diskFull = exit.diskFull === true
      exitLine = exit.detail
        ? t('threadNotice.stopped.codeWithDetail', {
            code: String(exit.code),
            detail: exit.detail,
          })
        : t('threadNotice.stopped.code', { code: String(exit.code) })
      break
    case 'closed':
      diskFull = exit.diskFull === true
      exitLine = exit.detail
        ? t('threadNotice.stopped.closedWithDetail', { detail: exit.detail })
        : t('threadNotice.stopped.closed')
      break
    case 'detail':
      diskFull = exit.diskFull === true
      exitLine = exit.detail
      break
    case 'disk_full':
      diskFull = true
      break
  }
  if (diskFull) {
    return exitLine
      ? t('threadNotice.stopped.diskFullWithDetail', { detail: exitLine })
      : t('threadNotice.stopped.diskFull')
  }
  return exitLine || undefined
}

function translateLostValueLine(
  item: ThreadNoticeLostValue,
  subject: 'fork' | 'session' | 'start',
  lng?: string,
): string | null {
  const t = ty(lng)
  const { option } = item
  if (item.type === 'boolean') {
    if (item.actual === null) {
      if (!item.wanted) return null
      switch (subject) {
        case 'fork':
          return t('threadNotice.lostValues.fork.cannotTurnOn', { option })
        case 'session':
          return t('threadNotice.lostValues.session.cannotTurnOn', { option })
        case 'start':
          return t('threadNotice.lostValues.start.cannotTurnOn', { option })
      }
    }
    return item.wanted
      ? t('threadNotice.lostValues.isOff', { option })
      : t('threadNotice.lostValues.isOn', { option })
  }
  if (item.actual === null) {
    switch (subject) {
      case 'fork':
        return t('threadNotice.lostValues.fork.missing', { option, wanted: item.wanted })
      case 'session':
        return t('threadNotice.lostValues.session.missing', { option, wanted: item.wanted })
      case 'start':
        return t('threadNotice.lostValues.start.missing', { option, wanted: item.wanted })
    }
  }
  return t('threadNotice.lostValues.differs', {
    option,
    wanted: item.wanted,
    actual: item.actual,
  })
}

function translateAddedTools(items: readonly ThreadNoticeAddedTool[], lng?: string): string {
  const t = ty(lng)
  const labels = items.map((item) =>
    item.kind === 'skill'
      ? t('threadNotice.commandAdded.skill', { name: item.name })
      : t('threadNotice.commandAdded.mcp', { name: item.name }),
  )
  return formatList(labels, lng)
}

function translateWorkItems(items: readonly ThreadNoticeWorkItem[], lng?: string): string {
  const t = ty(lng)
  return items
    .map((item) => {
      switch (item.kind) {
        case 'text':
          return item.text
        case 'untitled':
          return t('threadNotice.untitledSession')
        case 'scheduled':
          return t('threadNotice.scheduledJobs', { count: item.count })
        case 'background':
          return t('threadNotice.backgroundWork')
      }
    })
    .join(t('threadNotice.listSeparator'))
}

function renderStructuredNotice(
  copy: ThreadNoticeCopy,
  fallbackDescription: string | undefined,
  lng?: string,
  turnFailureTitle?: string,
): { title: string; description?: string } {
  const t = ty(lng)
  switch (copy.kind) {
    case 'provider_failure': {
      const names = { provider: copy.provider, model: copy.model }
      const { title, steps } = translateProviderFailure(copy.failure, names, lng)
      const route =
        copy.failure === 'offline' && copy.hasRoutes ? t('turnFailure.offline.route', names) : ''
      const description = [`${steps}${route}`, copy.link, copy.detail].filter(Boolean).join('\n')
      return { title, ...(description ? { description } : {}) }
    }
    case 'turn_failed':
      return {
        title: turnFailureTitle ?? t('turnFailure.generic'),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'agent_stopped': {
      const description = copy.exit ? translateExitDetail(copy.exit, lng) : fallbackDescription
      return {
        title: t('threadNotice.stopped.title', { agent: copy.agent }),
        ...(description !== undefined ? { description } : {}),
      }
    }
    case 'out_of_credit':
      return {
        title: copy.model
          ? t('threadNotice.outOfCredit.title', { model: copy.model })
          : t('threadNotice.outOfCredit.titleNoModel', { agent: copy.agent }),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'context_overflow': {
      const title = t('threadNotice.contextOverflow.title')
      if (copy.variant === 'compacting') {
        return { title, description: t('threadNotice.contextOverflow.compacting') }
      }
      const guidance =
        copy.variant === 'compact_failed'
          ? t('threadNotice.contextOverflow.descriptionCompactFailed')
          : copy.variant === 'no_compact'
            ? t('threadNotice.contextOverflow.descriptionNoCompact', { agent: copy.agent ?? '' })
            : t('threadNotice.contextOverflow.description')
      const description =
        copy.detail && copy.detail !== guidance
          ? t('threadNotice.contextOverflow.descriptionWithDetail', {
              guidance,
              detail: copy.detail,
            })
          : guidance
      return { title, description }
    }
    case 'protocol_conversion_failed': {
      const title =
        copy.stage === 'download'
          ? t('threadNotice.protocolBridgeDownloadFailed')
          : copy.stage === 'upstream'
            ? t('threadNotice.protocolBridgeUpstreamFailed')
            : t('threadNotice.protocolConversionFailed')
      const body = copy.bridgeReason
        ? translateBridgeReason(copy.bridgeReason, lng)
        : copy.detail?.trim() ||
          (copy.stage === 'upstream'
            ? t('threadNotice.protocolBridgeUpstreamFallback')
            : t('threadNotice.protocolConversionFallback'))
      const description =
        copy.statusCode !== undefined && copy.statusCode !== null
          ? t('threadNotice.protocolConversionDetailWithStatus', {
              status: copy.statusCode,
              detail: body,
            })
          : body
      return { title, description }
    }
    case 'reports_paused':
      return copy.scope === 'bot'
        ? {
            title: t('threadNotice.botReportsPaused.title'),
            description: t('threadNotice.botReportsPaused.description', { count: copy.count }),
          }
        : {
            title: t('threadNotice.reportsPaused.title'),
            description: t('threadNotice.reportsPaused.description', { count: copy.count }),
          }
    case 'bot_report_stalled':
      return {
        title: t('threadNotice.botReportStalled.title', { agent: copy.agent }),
        description: t('threadNotice.botReportStalled.description'),
      }
    case 'sign_in_needed':
      return {
        title: t('threadNotice.signInNeeded', { agent: copy.agent }),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'signed_in':
      return {
        title: t('threadNotice.signedIn.title', { agent: copy.agent }),
        description: t('threadNotice.signedIn.description'),
      }
    case 'closed_before_sent':
      return {
        title: t('threadNotice.closedBeforeSent.title'),
        description: t('threadNotice.closedBeforeSent.description'),
      }
    case 'computer_stopped':
      return {
        title: t('threadNotice.computerStopped.title'),
        description: t('threadNotice.computerStopped.description'),
      }
    case 'disk_full':
      return {
        title: t('threadNotice.diskFull.title'),
        description: t('threadNotice.diskFull.description'),
      }
    case 'fork_carried':
      return {
        title: t('threadNotice.forkCarried.title'),
        description: t('threadNotice.forkCarried.description'),
      }
    case 'full_access_not_carried':
      return {
        title: t('threadNotice.fullAccessNotCarried.title'),
        description: t('threadNotice.fullAccessNotCarried.description', { mode: copy.mode }),
      }
    case 'claude_unc_instructions_skipped':
      return {
        title: t('threadNotice.claudeUncInstructionsSkipped.title'),
        description: t('threadNotice.claudeUncInstructionsSkipped.description'),
      }
    case 'history_unavailable':
      return {
        title: t('threadNotice.historyUnavailable.title'),
        description: t('threadNotice.historyUnavailable.description', { agent: copy.agent }),
      }
    case 'pending_model_switch_failed':
      return {
        title: t('threadNotice.pendingModelSwitchFailed.title'),
        description: t('threadNotice.pendingModelSwitchFailed.description', {
          detail: copy.detail,
        }),
      }
    case 'continue_cold_cache_paused':
      return {
        title: t('threadNotice.continueColdCachePaused.title'),
        description: t('threadNotice.continueColdCachePaused.description', {
          tokens: copy.tokens,
        }),
      }
    case 'cancel_unconfirmed':
      return {
        title: t('threadNotice.cancelUnconfirmed.title', { agent: copy.agent }),
        description: t('threadNotice.cancelUnconfirmed.description', { seconds: copy.seconds }),
      }
    case 'archived_by_agent':
      return {
        title: t('threadNotice.archivedByAgent', { agent: copy.agent }),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'not_archived_by_agent':
      return {
        title: t('threadNotice.notArchivedByAgent.title', { agent: copy.agent }),
        description:
          copy.reason === 'disabled'
            ? t('threadNotice.notArchivedByAgent.disabledDescription')
            : copy.work && copy.work.length > 0
              ? t('threadNotice.notArchivedByAgent.description', {
                  work: translateWorkItems(copy.work, lng),
                })
              : fallbackDescription,
      }
    case 'lost_values': {
      const title =
        copy.subject === 'fork'
          ? t('threadNotice.lostValues.fork.title')
          : copy.subject === 'session'
            ? t('threadNotice.lostValues.session.title')
            : t('threadNotice.lostValues.start.title')
      const lines = copy.items
        .map((item) => translateLostValueLine(item, copy.subject, lng))
        .filter((line): line is string => line !== null)
      const description =
        lines.length > 0
          ? [
              ...lines,
              t('threadNotice.lostValues.next'),
              ...(copy.held ? [t('threadNotice.lostValues.held')] : []),
            ].join('\n')
          : fallbackDescription
      return { title, ...(description !== undefined ? { description } : {}) }
    }
    case 'antigravity_full_access_failed':
      return {
        title: copy.full
          ? t('threadNotice.antigravityFullAccess.enterFailed')
          : t('threadNotice.antigravityFullAccess.leaveFailed'),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'codex_config_warning':
      return {
        title: t('threadNotice.codexConfigWarning'),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'codex_rerouted':
      return {
        title: t('threadNotice.codexRerouted', { from: copy.from, to: copy.to }),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'model_retry':
      return {
        title:
          copy.style === 'with_max'
            ? t('threadNotice.modelRetryWithMax', {
                retry: copy.attempt,
                max: String(copy.max ?? '?'),
              })
            : t('threadNotice.modelRetryAttempt', { attempt: copy.attempt }),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'pi_extension_error':
      return {
        title: t('threadNotice.piExtensionError'),
        ...(fallbackDescription !== undefined ? { description: fallbackDescription } : {}),
      }
    case 'command_added':
      return {
        title: t('threadNotice.commandAdded.title', { command: copy.command }),
        description:
          copy.items.length > 0 ? translateAddedTools(copy.items, lng) : fallbackDescription,
      }
    case 'role_started':
      return {
        title: t('threadNotice.roleStarted', { role: copy.role }),
        ...(copy.items && copy.items.length > 0
          ? { description: translateAddedTools(copy.items, lng) }
          : fallbackDescription !== undefined
            ? { description: fallbackDescription }
            : {}),
      }
    case 'update_resumed':
      return {
        title: t('threadNotice.updateResumed.title'),
        description: t('threadNotice.updateResumed.description'),
      }
    case 'update_resume_blocked': {
      const title = t('threadNotice.updateResumeBlocked.title')
      let description: string
      switch (copy.reason) {
        case 'archived':
          description = t('threadNotice.updateResumeBlocked.archived')
          break
        case 'projectArchived':
          description = t('threadNotice.updateResumeBlocked.projectArchived')
          break
        case 'awaitingUser':
          description = t('threadNotice.updateResumeBlocked.awaitingUser')
          break
        case 'projectMissing':
          description = t('threadNotice.updateResumeBlocked.projectMissing', {
            path: copy.path ?? '',
          })
          break
        case 'worktreeMissing':
          description = t('threadNotice.updateResumeBlocked.worktreeMissing', {
            path: copy.path ?? '',
          })
          break
        case 'agentDisabled':
          description = t('threadNotice.updateResumeBlocked.agentDisabled', {
            agent: copy.agent ?? '',
          })
          break
        case 'agentUnavailable':
          description = t('threadNotice.updateResumeBlocked.agentUnavailable', {
            agent: copy.agent ?? '',
          })
          break
        case 'agentSignIn':
          description = t('threadNotice.updateResumeBlocked.agentSignIn', {
            agent: copy.agent ?? '',
          })
          break
        case 'heldOutside':
          description = t('threadNotice.updateResumeBlocked.heldOutside')
          break
        case 'failed':
          description = t('threadNotice.updateResumeBlocked.failed', {
            reason: copy.detail ?? '',
          })
          break
      }
      return { title, description }
    }
  }
}

/**
 * Localizes a thread notice's built-in generic turn-failure heading for the active UI language,
 * leaving provider-specific titles and unrelated notices untouched.
 */
export function localizeTurnFailureNoticeTitle(
  entry: NoticeEntry,
  currentTitle = i18n.t('yuyu:turnFailure.generic'),
): string {
  return localizeTurnFailedTitle(entry, TURN_FAILURE_TITLES, currentTitle)
}

/**
 * Localizes a persisted host thread notice for the active UI language using structured `noticeCopy`
 * when present, or falling back to exact matching of built-in static copy for legacy stored records.
 * Unknown or custom agent text is always returned verbatim without mutating the stored entry.
 */
export function localizeThreadNotice(
  entry: NoticeEntry,
  lng?: string,
  turnFailureTitle?: string,
): { title: string; description?: string } {
  const words = noticeTemplateText(entry, (lng as Locale | undefined) ?? currentLocale())
  if (entry.noticeCopy) {
    // Its copy has the names of the options and their values as the computer wrote them.
    if (entry.noticeCopy.kind === 'lost_values' && words.title && words.description) {
      return { title: words.title, description: words.description }
    }
    return renderStructuredNotice(entry.noticeCopy, entry.description, lng, turnFailureTitle)
  }

  const resolvedTurnFailureTitle = turnFailureTitle ?? ty(lng)('turnFailure.generic')
  const turnFailedHeading = localizeTurnFailureNoticeTitle(entry, resolvedTurnFailureTitle)
  const title =
    words.title ??
    (turnFailedHeading !== entry.title
      ? turnFailedHeading
      : (matchStatic(entry.title, LEGACY_STATIC_TITLES, lng) ?? entry.title))
  const description =
    words.description ??
    (entry.description !== undefined
      ? (matchStatic(entry.description, LEGACY_STATIC_DESCRIPTIONS, lng) ?? entry.description)
      : undefined)
  return {
    title,
    ...(description !== undefined ? { description } : {}),
  }
}

/**
 * Localizes the built-in generic heading of an auto-generated unattended failure inbox item in
 * Overview while keeping provider-specific titles and manual inbox items untouched.
 */
export function localizeAutoFailedInboxTitle(
  item: Pick<AgentInboxItem, 'kind' | 'autoGenerated' | 'title'>,
  currentTitle = i18n.t('yuyu:turnFailure.generic'),
): string {
  if (item.kind !== 'failed' || item.autoGenerated !== true) return item.title
  return AUTO_FAILURE_INBOX_TITLES.includes(item.title) ? currentTitle : item.title
}

function localizeAutoFailureFact(fact: AgentInboxFact, lng?: string): AgentInboxFact {
  const opts = lng ? { lng } : undefined
  if (AUTO_FAILURE_ERROR_LABELS.includes(fact.label)) {
    const label = i18n.t('yuyu:turnFailure.inbox.errorLabel', opts)
    return label === fact.label ? fact : { ...fact, label }
  }
  if (AUTO_FAILURE_EXIT_CODE_LABELS.includes(fact.label)) {
    const label = i18n.t('yuyu:turnFailure.inbox.exitCodeLabel', opts)
    return label === fact.label ? fact : { ...fact, label }
  }
  if (AUTO_FAILURE_BRANCH_LABELS.includes(fact.label)) {
    const label = i18n.t('yuyu:turnFailure.inbox.branchLabel', opts)
    return label === fact.label ? fact : { ...fact, label }
  }
  return fact
}

function localizeAutoFailureOption(option: AgentInboxOption, lng?: string): AgentInboxOption {
  if (option.id !== 'retry') return option
  const opts = lng ? { lng } : undefined
  const title = AUTO_FAILURE_RETRY_TITLES.includes(option.title)
    ? i18n.t('yuyu:turnFailure.inbox.retryTitle', opts)
    : option.title
  const summary =
    option.summary !== undefined && AUTO_FAILURE_RETRY_SUMMARIES.includes(option.summary)
      ? i18n.t('yuyu:turnFailure.inbox.retrySummary', opts)
      : option.summary
  if (title === option.title && summary === option.summary) return option
  return {
    ...option,
    title,
    ...(summary !== undefined ? { summary } : {}),
  }
}

function isAutoFailureRetryAnswer(answer: AgentInboxAnswer | undefined): boolean {
  return typeof answer === 'object' && answer !== null && answer.option === 'retry'
}

/**
 * Localizes built-in copy on an auto-generated unattended failure inbox item at display time
 * without mutating the stored record or altering custom/provider-specific text.
 */
export function localizeAutoFailedInboxItem(item: AgentInboxItem, lng?: string): AgentInboxItem {
  if (item.kind !== 'failed' || item.autoGenerated !== true) return item
  const opts = lng ? { lng } : undefined
  const title = localizeAutoFailedInboxTitle(item, i18n.t('yuyu:turnFailure.generic', opts))

  let factsChanged = false
  const facts = item.facts?.map((fact) => {
    const next = localizeAutoFailureFact(fact, lng)
    if (next !== fact) factsChanged = true
    return next
  })

  let optionsChanged = false
  const options = item.options?.map((opt) => {
    const next = localizeAutoFailureOption(opt, lng)
    if (next !== opt) optionsChanged = true
    return next
  })

  let done = item.done
  if (
    done?.label &&
    isAutoFailureRetryAnswer(done.answer) &&
    AUTO_FAILURE_RETRY_TITLES.includes(done.label)
  ) {
    const label = i18n.t('yuyu:turnFailure.inbox.retryTitle', opts)
    if (label !== done.label) done = { ...done, label }
  }

  if (title === item.title && !factsChanged && !optionsChanged && done === item.done) {
    return item
  }
  return {
    ...item,
    title,
    ...(facts !== undefined ? { facts } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(done !== undefined ? { done } : {}),
  }
}

// Extra and Needs-you rows in a Bot's Tasks section: Workflow tasks, pending grant requests,
// waiting open chats, and paused calls.

import { useState, type ReactNode } from 'react'
import {
  ArrowUpRight01Icon,
  BubbleChatIcon,
  InformationCircleIcon,
  ServerStack01Icon,
  Shield01Icon,
  WebhookIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { SessionSummary } from '@shared/agent-host'
import {
  botChats,
  type BotChat,
  type BotGrantAsk,
  type BotPausedCall,
  type BotRequest,
  type BotTargetAccessDecision,
  type BotView,
} from '@shared/bots'
import { botTargetAccessGrantDisplay } from '@shared/bot-grants'
import { hasCompleteHandoffText } from '@shared/bot-handoff-ask'
import { handoffParts } from '@shared/yuyu/shown-parts'
import { EXTERNAL_NAMES } from '@shared/external-bots'
import { markHidden } from '@shared/hidden-text'
import type { BotSshAccessDecision } from '@shared/thread'
import type { TaskSummary } from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { toast } from '@renderer/components/ui/toast'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { markHiddenLines } from '@renderer/features/session/entries/approval-text'
import { useEntry } from '@renderer/features/session/use-thread'
import { Glyph } from '@renderer/features/shell/glyph'
import { TaskRing } from '@renderer/features/tasks/task-ring'
import { basename, clockTime, monthDay, shortAgo } from '@renderer/lib/format'
import { guardModEnterButton } from '@renderer/lib/affect-popover'
import { botHost, errorMessage, host } from '@renderer/lib/host'
import { hostOfPath, onHost } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { agentName } from '@renderer/stores/agents'
import { openBotTask } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { useSshServers } from './bot-page-model'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { revealMessage } from '@renderer/stores/reveal'
import { sessionTitle } from '@renderer/stores/sessions'
import { closeBotManage, openSession, openTask } from '@renderer/stores/view'
import { TaskPart } from './bot-task-part'
import { isInteractiveRowTarget } from './bot-tasks'
import { ChannelMark } from './channel-mark'
import { useChannelName, useChannelView } from './channel-view'
import { useChatWaitingDisplay } from './chat-waiting'

const Sep = () => <span className="kbp-sep-dot">·</span>

const NEEDS_YOU_VARIANT = {
  attn: 'attention',
  warn: 'warning',
  bad: 'error',
} as const

/** Compact source-type pill shown on unified Needs-you rows. */
export function NeedsYouBadge({
  tone = 'attn',
  children,
}: {
  tone?: 'attn' | 'warn' | 'bad'
  children: ReactNode
}) {
  return <Badge variant={NEEDS_YOU_VARIANT[tone]}>{children}</Badge>
}

function ItemRow({
  tile,
  tone,
  title,
  desc,
  meta,
  onOpen,
}: {
  tile: ReactNode
  tone?: 'done' | 'run'
  title: string
  desc?: ReactNode
  meta?: ReactNode
  onOpen?: () => void
}) {
  return (
    <div
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
      className="kbp-it"
      data-clickable={onOpen ? '' : undefined}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (!onOpen || event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen()
        }
      }}
    >
      <span className="kbp-it__tile" data-tone={tone}>
        {tile}
      </span>
      <span className="kbp-it__main">
        <span className="kbp-it__t" title={title}>
          {title}
        </span>
        {desc && <span className="kbp-it__d">{desc}</span>}
        {meta && <span className="kbp-it__m">{meta}</span>}
      </span>
    </div>
  )
}

/** A Workflow task the Bot started: its ring, step progress, and status. */
export function WorkflowRow({ bot, task }: { bot: BotView; task: TaskSummary }) {
  const { t } = useTranslation('bots')
  const now = useNow()
  const current = task.at !== null ? task.steps[task.at - 1] : undefined
  const who = current?.agentId ? agentName(current.agentId, current.hostId ?? null) : null
  const openWorkflow = () => openTask(task.id)
  const openDetail = () => openBotTask(bot.id, 'workflow', task.id)
  const stepDesc =
    task.at !== null
      ? [t('workflow.stepShort', { at: task.at, total: task.steps.length }), current?.name, who]
          .filter(Boolean)
          .join(' · ')
      : current?.name
  const elapsedMinutes = Math.max(1, Math.round((now - task.createdAt) / 60_000))
  const elapsed =
    elapsedMinutes < 60
      ? t('tasks.minutes', { count: elapsedMinutes })
      : t('tasks.hours', { count: Math.floor(elapsedMinutes / 60) })
  const projectName = basename(task.projectPath)

  const ring = <TaskRing task={task} size={16} />

  if (task.needsYou) {
    const acts = (
      <>
        <Button type="button" size="xs" onClick={openWorkflow}>
          {t('workflow.openTask')}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={openDetail}>
          <Glyph icon={InformationCircleIcon} size={12} data-icon="inline-start" />
          <span>{t('tasks.detailShort')}</span>
        </Button>
      </>
    )
    return (
      <TaskPart
        kind="workflow"
        state="needs_you"
        title={task.title}
        detail={stepDesc}
        status={t('needsYou.kinds.workflow')}
        time={shortAgo(task.updatedAt || task.createdAt, now)}
        project={projectName}
        branch={task.branch}
        mark={ring}
        actions={acts}
        onOpen={openWorkflow}
      >
        <div
          role="button"
          tabIndex={0}
          className="kbp-ask kbp-ask--clickable"
          onClick={(event) => {
            if (isInteractiveRowTarget(event.target)) return
            openWorkflow()
          }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              openWorkflow()
            }
          }}
        >
          <span className="kbp-it__tile">{ring}</span>
          <div className="kbp-it__main">
            <span className="kbp-it__t" title={task.title}>
              {task.title}
            </span>
            {stepDesc && <span className="kbp-it__d">{stepDesc}</span>}
            <span className="kbp-it__m">
              <NeedsYouBadge>{t('needsYou.kinds.workflow')}</NeedsYouBadge>
              <span>{task.workflowName}</span>
              <Sep />
              <span>{projectName}</span>
              <Sep />
              <span>{shortAgo(task.updatedAt || task.createdAt, now)}</span>
            </span>
            <div className="kbp-ask__acts">{acts}</div>
          </div>
        </div>
      </TaskPart>
    )
  }

  const metaLead = stepDesc || task.workflowName
  const acts = (
    <button type="button" className="kbp-q2a" onClick={openDetail}>
      <Glyph icon={InformationCircleIcon} size={12} />
      <span>{t('tasks.detailShort')}</span>
    </button>
  )
  return (
    <TaskPart
      kind="workflow"
      state="running"
      title={task.title}
      detail={metaLead}
      working
      time={elapsed}
      project={projectName}
      branch={task.branch}
      mark={ring}
      actions={acts}
      onOpen={openWorkflow}
    >
      <div
        role="button"
        tabIndex={0}
        className="kbp-trow"
        data-has-acts=""
        onClick={(event) => {
          if (isInteractiveRowTarget(event.target)) return
          openWorkflow()
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openWorkflow()
          }
        }}
      >
        <span className="kbp-trow__tile">{ring}</span>
        <div className="kbp-trow__main">
          <div className="kbp-trow__top">
            <span className="kbp-trow__title" title={task.title}>
              {task.title}
            </span>
            <span className="kbp-trow__end">
              <TurnDots phase="working" className="text-(--thread-fox)" />
              <span>{elapsed}</span>
              <span className="kbp-trow__jump" aria-hidden="true">
                <Glyph icon={ArrowUpRight01Icon} size={12} />
              </span>
            </span>
          </div>
          <div className="kbp-trow__slot">
            <div className="kbp-trow__meta">
              <span className="kbp-trow__lead" title={metaLead}>
                {metaLead}
              </span>
              {projectName && (
                <>
                  <Sep />
                  <span className="kbp-trow__project" title={projectName}>
                    {projectName}
                  </span>
                </>
              )}
            </div>
            <div className="kbp-trow__acts" aria-label={t('tasks.quickActions')}>
              {acts}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="kbp-trow__touch-detail"
          aria-label={t('tasks.detailShort')}
          onClick={openDetail}
        >
          <Glyph icon={InformationCircleIcon} size={15} />
        </button>
      </div>
    </TaskPart>
  )
}

/** An open Bot chat currently waiting on a user permission or question card (#4325). */
export function ChatWaitingRow({
  bot,
  chat,
  summary,
  waitingCount,
  now,
  offline,
}: {
  bot: BotView
  chat: BotChat
  summary: SessionSummary
  waitingCount: number
  now: number
  offline?: string | null
}) {
  const { t } = useTranslation('bots')
  const showChat = useBotsStore((s) => s.showChat)
  const chatTitle =
    chat.title ||
    sessionTitle(summary) ||
    (chat.kind === 'main' ? t('chats.main') : t('chats.untitled'))
  const display = useChatWaitingDisplay(bot, summary, chatTitle, offline)
  const desc = !display.hasContent
    ? t('needsYou.chatWaitingDesc', { count: waitingCount })
    : display.moreCount > 0
      ? t('needsYou.chatWaitingMore', { count: display.moreCount })
      : chatTitle !== display.title
        ? chatTitle
        : t('needsYou.chatWaitingDesc', { count: 1 })
  const at = summary.updatedAt || chat.updatedAt
  const open = () => {
    closeBotManage()
    showChat(bot.id, chat.id)
    if (display.entryId) {
      revealMessage({ sessionId: summary.id, entryId: display.entryId, pos: null })
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className="kbp-ask kbp-ask--clickable"
      onClick={(event) => {
        if (isInteractiveRowTarget(event.target)) return
        open()
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open()
        }
      }}
    >
      <span className="kbp-it__tile">
        <Glyph icon={BubbleChatIcon} size={15} />
      </span>
      <div className="kbp-it__main">
        <span className="kbp-it__t" title={display.tooltip}>
          {display.title}
        </span>
        <span className="kbp-it__d">{desc}</span>
        <span className="kbp-it__m">
          <NeedsYouBadge>{t('needsYou.kinds.chat')}</NeedsYouBadge>
          {display.hasContent && display.moreCount > 0 && (
            <span className="min-w-0 max-w-full truncate" title={chatTitle}>
              {chatTitle}
            </span>
          )}
          {display.hasContent && display.moreCount > 0 && at > 0 && <Sep />}
          {at > 0 && <span>{shortAgo(at, now)}</span>}
        </span>
        <div className="kbp-ask__acts">
          <Button type="button" size="xs" onClick={open}>
            {t('tasks.handleInChat')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** A pending grant request rendered as an attention card with in-place actions when possible. */
export function GrantAskRow({
  bot,
  ask,
  request,
}: {
  bot: BotView
  ask: BotGrantAsk
  request: BotRequest | undefined
}) {
  const { t } = useTranslation('bots')
  const now = useNow()
  const showChat = useBotsStore((s) => s.showChat)
  const targetEntry = useEntry(ask.sessionId, ask.entryId, 'bot_target_access')
  const sshEntry = useEntry(ask.sessionId, ask.entryId, 'bot_ssh_access')
  const [busy, setBusy] = useState(false)
  const botHome = useBotsStore((s) => s.homes[bot.id] ?? null) ?? botHost(bot.id)
  const sshServers = useSshServers(botHome)
  const askHostId = ask.ssh
    ? undefined
    : ask.hostId !== undefined
      ? ask.hostId
      : targetEntry?.hostId
  const hostName = useResolvedHostLabel(askHostId, ask.hostName, botHome)
  const chat = botChats(bot).find((item) => item.sessionId === ask.sessionId)
  const name = ask.ssh?.alias ?? ask.projectName ?? hostName
  const minutesLeft = Math.max(0, Math.ceil((ask.expiresAt - now) / 60_000))

  const openSource = () => {
    if (chat) showChat(bot.id, chat.id)
    else if (request?.sessionId) {
      openSession(request.sessionId, onHost(request.targetHostId, request.projectPath))
    }
  }

  const incomplete = ask.handoff && !hasCompleteHandoffText(ask.handoff)
  const blockHandoff = incomplete || Boolean(ask.handoff?.external)
  const canAnswerSsh = Boolean(ask.ssh)
  const requestedPath = targetEntry?.requestedProjectPath ?? null
  const canAnswerTarget =
    !ask.ssh && Boolean(requestedPath) && ask.grantRevision === targetEntry?.grantRevision

  const answerSsh = async (decision: BotSshAccessDecision) => {
    if (busy || !ask.ssh) return
    setBusy(true)
    try {
      await host('sessions.answerBotSshAccess', {
        sessionId: ask.sessionId,
        entryId: ask.entryId,
        decision,
        ...(decision === 'decline' ? {} : { level: ask.ssh.level }),
      })
    } catch (error) {
      toast(errorMessage(error), undefined, { tone: 'warning' })
    } finally {
      setBusy(false)
    }
  }

  const answerTarget = async (
    decision: BotTargetAccessDecision,
    options?: { registerProject?: boolean; unregisterProject?: boolean },
  ) => {
    if (busy || (blockHandoff && decision !== 'decline')) return
    const registerProject = options?.registerProject === true
    const unregisterProject = options?.unregisterProject === true
    setBusy(true)
    try {
      await host('sessions.answerBotTargetAccess', {
        sessionId: ask.sessionId,
        entryId: ask.entryId,
        ...(ask.grantRevision !== undefined ? { grantRevision: ask.grantRevision } : {}),
        decision,
        ...(decision === 'decline' || !requestedPath
          ? ask.handoff &&
            decision !== 'decline' && {
              projectMode: 'all_projects' as const,
              projectPaths: [],
              shown: handoffParts(ask.handoff),
            }
          : {
              projectMode: 'selected_projects' as const,
              projectPaths: [requestedPath],
              ...(unregisterProject ? { unregisterProject: true } : { level: ask.level }),
              ...(registerProject ? { registerProject: true } : {}),
              ...(decision === 'allow_permanent' &&
              !unregisterProject &&
              (registerProject || isFolderMigration) &&
              showsTargetLevel &&
              higherProjectLevel &&
              canAnswerTarget
                ? { shown: ['grantOutcome' as const] }
                : {}),
            }),
      })
    } catch (error) {
      toast(errorMessage(error), undefined, { tone: 'warning' })
    } finally {
      setBusy(false)
    }
  }

  const {
    isFolderMigration,
    higherProjectLevel,
    pathGrant,
    effectiveLevel,
    inheritedByComputer,
    unchecked,
  } = botTargetAccessGrantDisplay(
    {
      ...ask,
      hostId: askHostId,
      requestedFolder: ask.requestedFolder ?? targetEntry?.requestedFolder,
    },
    ask.level,
  )
  const showsTargetLevel = !ask.ssh && !ask.handoff && !ask.unregisterProjectOnly && !unchecked
  const confirmProps = unchecked
    ? { 'data-confirm-key': 'mod-enter', onKeyDownCapture: guardModEnterButton }
    : {}
  const isFullAccess = showsTargetLevel && effectiveLevel === 'full'
  const sshServer = ask.ssh
    ? sshServers.find((server) =>
        sshEntry ? server.id === sshEntry.serverId : server.alias === ask.ssh?.alias,
      )
    : undefined
  const sshEndpoint = ask.ssh
    ? (sshEntry?.endpoint ??
      (ask.hostName ||
        (sshServer
          ? `${sshServer.username}@${sshServer.host}${sshServer.port && sshServer.port !== 22 ? `:${sshServer.port}` : ''}`
          : null)))
    : null
  const sshProduction = sshEntry?.production === true || sshServer?.tier === 'production'
  const shownName = markHidden(name)
  const shownBotName = markHidden(bot.name)
  const shownHostName = markHidden(hostName)
  const shownRequestedPath = requestedPath ? markHidden(requestedPath) : null
  const shownSshEndpoint = sshEndpoint ? markHidden(sshEndpoint) : null
  const levelLabel = t(`grants.levels.${effectiveLevel}`)
  const grantDescKey =
    ask.level === 'read'
      ? 'profile.grantRead'
      : ask.level === 'write'
        ? 'profile.grantWrite'
        : ask.level === 'commands'
          ? 'profile.grantCommands'
          : 'profile.grantFull'
  const title = request?.title
    ? markHidden(request.title)
    : ask.ssh
      ? t(ask.ssh.level === 'exec' ? 'sshAccess.askRowExec' : 'sshAccess.askRowRead', {
          name: shownName,
        })
      : ask.handoff
        ? t('targetAccess.handoffTitle', { handle: markHidden(ask.handoff.handle) })
        : ask.unregisterProjectOnly
          ? ask.projectName
            ? t('targetAccess.askRowUnregisterProject', { name: shownName })
            : t('targetAccess.askRowUnregisterProjects', {
                count: ask.unregisterProjectCount ?? 1,
              })
          : ask.registerProjectOnly
            ? t('targetAccess.askRowRegisterProject', { name: shownName })
            : isFolderMigration
              ? t('targetAccess.askRowMigrateProject', { name: shownName })
              : t(`targetAccess.askRowLevel.${ask.level}`, { name: shownName })
  const desc = ask.ssh
    ? [
        t(ask.ssh.level === 'exec' ? 'profile.grantSshExec' : 'profile.grantSshRead', {
          name: shownName,
          bot: shownBotName,
        }),
        shownSshEndpoint,
      ]
        .filter(Boolean)
        .join(' · ')
    : ask.handoff
      ? [
          ask.handoff.external &&
            t('targetAccess.handoffLeaves', {
              name: EXTERNAL_NAMES[ask.handoff.external.provider],
            }),
          t('profile.grantHandoff', {
            handle: markHidden(ask.handoff.handle),
            text: incomplete
              ? t('targetAccess.handoffIncomplete')
              : markHiddenLines(ask.handoff.text),
            bot: shownBotName,
          }),
        ]
          .filter(Boolean)
          .join('\n')
      : ask.unregisterProjectOnly
        ? [
            ask.projectName
              ? t('profile.grantUnregisterProject', { name: shownName, bot: shownBotName })
              : t('profile.grantUnregisterProjects', {
                  count: ask.unregisterProjectCount ?? 1,
                  bot: shownBotName,
                }),
            shownRequestedPath,
          ]
            .filter(Boolean)
            .join(' · ')
        : ask.registerProjectOnly || inheritedByComputer
          ? [
              ask.registerProjectOnly
                ? t('profile.grantRegisterProject', { name: shownName, bot: shownBotName })
                : t('targetAccess.wantsMigrateProject'),
              pathGrant && t('targetAccess.registerPathSource'),
              !unchecked &&
                t(
                  inheritedByComputer
                    ? 'targetAccess.registerInheritedNote'
                    : 'targetAccess.registerPermanentNote',
                  { level: levelLabel },
                ),
              shownRequestedPath,
            ]
              .filter(Boolean)
              .join(' · ')
          : isFolderMigration && ask.existingFolderGrantLevel
            ? [
                t('profile.grantMigrateProject', {
                  name: shownName,
                  bot: shownBotName,
                  level: t(`grants.levels.${ask.existingFolderGrantLevel}`),
                }),
                t('targetAccess.migratePermanentNote', { level: levelLabel }),
                shownRequestedPath,
              ]
                .filter(Boolean)
                .join(' · ')
            : [
                ask.projectName
                  ? t(grantDescKey, {
                      name: markHidden(ask.projectName),
                      bot: shownBotName,
                    })
                  : t('profile.grantHostLevel', {
                      name: shownHostName,
                      level: levelLabel,
                      bot: shownBotName,
                    }),
                shownRequestedPath,
              ]
                .filter(Boolean)
                .join(' · ')

  const tile = request ? (
    <AgentMark
      agent={request.agentId}
      size={16}
      hostId={hostOfPath(onHost(request.targetHostId, request.projectPath))}
    />
  ) : (
    <Glyph icon={ask.ssh ? ServerStack01Icon : Shield01Icon} size={16} />
  )

  return (
    <ProtectedSurface surface="permission" scope="plain">
      <div
        role="button"
        tabIndex={0}
        className="kbp-ask kbp-ask--clickable kbp-ask--grant"
        onClick={(event) => {
          if (isInteractiveRowTarget(event.target)) return
          openSource()
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openSource()
          }
        }}
      >
        <span className="kbp-it__tile">{tile}</span>
        <div className="kbp-it__main">
          <span className="kbp-it__t inline-flex flex-wrap items-center gap-1.5" title={title}>
            <span
              className={isFullAccess ? 'text-danger' : undefined}
              data-danger={isFullAccess || undefined}
            >
              {title}
            </span>
            {showsTargetLevel && (
              <span
                className={
                  isFullAccess
                    ? 'inline-flex items-center rounded-[5px] bg-(--danger-tint) px-1.5 py-0.5 text-[calc(11px*var(--ui-scale))] font-medium leading-[1.45] text-danger'
                    : 'inline-flex items-center rounded-[5px] bg-subtle px-1.5 py-0.5 text-[calc(11px*var(--ui-scale))] font-medium leading-[1.45] text-secondary'
                }
                data-danger={isFullAccess || undefined}
              >
                {levelLabel}
              </span>
            )}
            {sshProduction && <span className="ss-prod">{t('grants.production')}</span>}
          </span>
          <span className="kbp-it__d">{desc}</span>
          {unchecked && (
            <span className="kbp-it__d text-danger!" data-danger="true">
              {t('targetAccess.registerUncheckedNote')}
            </span>
          )}
          <span className="kbp-it__m">
            <NeedsYouBadge>{t('needsYou.kinds.grant')}</NeedsYouBadge>
            {minutesLeft > 0 && <span>{t('profile.expiresIn', { count: minutesLeft })}</span>}
          </span>
          <div key={canAnswerTarget ? ask.grantRevision : 'unavailable'} className="kbp-ask__acts">
            {canAnswerSsh ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerSsh('allow_once')}
                >
                  {t('profile.allowOnce')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerSsh('allow_permanent')}
                >
                  {t('profile.alwaysAllow')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerSsh('decline')}
                >
                  {t('targetAccess.decline')}
                </Button>
              </>
            ) : ask.handoff ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy || blockHandoff}
                  onClick={() => void answerTarget('allow_once')}
                >
                  {t('targetAccess.handoffAllow')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('decline')}
                >
                  {t('targetAccess.handoffDecline')}
                </Button>
              </>
            ) : canAnswerTarget && ask.unregisterProjectOnly ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('allow_permanent', { unregisterProject: true })}
                >
                  {t('targetAccess.removeFromSidebar')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('decline')}
                >
                  {t('targetAccess.decline')}
                </Button>
              </>
            ) : canAnswerTarget && ask.registerProjectOnly ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy}
                  {...confirmProps}
                  onClick={() => void answerTarget('allow_permanent', { registerProject: true })}
                >
                  {t('targetAccess.addAsProjectAndAllow')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('decline')}
                >
                  {t('targetAccess.decline')}
                </Button>
              </>
            ) : canAnswerTarget && isFolderMigration ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('allow_permanent')}
                >
                  {t('targetAccess.migrateToProject')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('allow_once')}
                >
                  {t('profile.allowOnce')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('decline')}
                >
                  {t('targetAccess.decline')}
                </Button>
              </>
            ) : canAnswerTarget ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy}
                  {...confirmProps}
                  onClick={() => void answerTarget('allow_once')}
                >
                  {t('profile.allowOnce')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  {...confirmProps}
                  onClick={() => void answerTarget('allow_permanent')}
                >
                  {t('profile.alwaysAllow')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('decline')}
                >
                  {t('targetAccess.decline')}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" size="xs" disabled={busy} onClick={openSource}>
                  {t('tasks.handleInChat')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => void answerTarget('decline')}
                >
                  {t('targetAccess.decline')}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </ProtectedSurface>
  )
}

/** A message or webhook call that came while the Bot was paused. */
export function PausedCallRow({
  bot,
  call,
  now,
}: {
  bot: BotView
  call: BotPausedCall
  now: number
}) {
  const { t } = useTranslation('bots')
  const channel = useChannelView(bot.id, call.channelKey)
  const channelName = useChannelName(channel, call.title)
  const reply = t('tasks.pausedReply', { name: bot.name })
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  const time = call.at >= day.getTime() ? clockTime(call.at) : monthDay(call.at)
  if (call.source === 'webhook') {
    return (
      <ItemRow
        tile={<Glyph icon={WebhookIcon} size={15} />}
        title={t('tasks.pausedWebhook', { name: call.title })}
        desc={t('tasks.pausedReturned', { reply })}
        meta={
          <>
            <span>{call.title}</span>
            <Sep />
            <span>{time}</span>
          </>
        }
      />
    )
  }
  const where = call.chatTitle ?? t('tasks.pausedDirect')
  return (
    <ItemRow
      tile={<ChannelMark channel={channel} size={15} />}
      title={call.text ? `${where}${t('tasks.pausedSep')}${call.text}` : where}
      desc={t('tasks.pausedReplied', { reply })}
      meta={
        <>
          <span>{[channelName, call.chatTitle].filter(Boolean).join(' · ')}</span>
          <Sep />
          <span>{time}</span>
        </>
      }
    />
  )
}

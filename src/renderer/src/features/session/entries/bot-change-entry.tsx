// Mandatory confirmation card for controlled Bot MCP self-management (create_bot / update_bot / delete_bot).
// Always waits for explicit user confirmation regardless of permission mode; an update shows only
// what it changes, and a delete keeps the work sessions the Bot opened in projects.

import { KETTU_SERVER } from '@shared/mcp-call'
import { botToolKey, partsOf, toolKeys } from '@shared/yuyu/shown-parts'
import { builtinToolTitle } from '@shared/yuyu/tool-labels'
import { currentLocale } from '@renderer/lib/i18n'
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Delete02Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import {
  BOT_NAME_CHARS,
  DEFAULT_BOT_LIMITS,
  botAvatarPreset,
  botProjectBasename,
  normalizeBotProjectPath,
  type BotAvatar as BotAvatarSpec,
  type BotGrant,
  type BotLimits,
} from '@shared/bots'
import { formatModelAndEffortLabels } from '@shared/model-choice-label'
import { markHidden } from '@shared/hidden-text'
import { botToolTitle, findBotTool, mayUninstallBotTool, type BotToolItem } from '@shared/bot-tools'
import { sshServerDisplayName, type ManagedSshServer } from '@shared/ssh-vault'
import type { BotChangeEntry as Entry } from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { PermissionRequest } from '@renderer/components/affect/permission-request'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { containsActiveElement } from '@renderer/lib/protected-surface'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { emitAppEvent } from '@renderer/app/events'
import { sameAvatar } from '@renderer/features/bots/avatar-picks'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { host } from '@renderer/lib/host'
import { hostOfPath, hostPath, onHost } from '@renderer/lib/host-paths'
import { cn } from '@renderer/lib/utils'
import { optionsOn, useAgentOptionsStore } from '@renderer/stores/agent-options'
import { useHostModelProviders } from '@renderer/stores/agent-providers'
import { agentName } from '@renderer/stores/agents'
import { useBotsStore } from '@renderer/stores/bots'
import { scopeOfHost } from '@renderer/stores/host-scope'
import { useHostsStore, useResolveHostLabel } from '@renderer/stores/hosts'
import { useProjectsStore } from '@renderer/stores/projects'
import { refreshSshVault, useHostSshState, useSshServerName } from '@renderer/stores/ssh-vault'
import { openBot, openBotEditor } from '@renderer/stores/view'
import { useLevelName } from '@renderer/features/session/composer/level-name'
import { useEntry, useEntryAnimation } from '../use-thread'
import { revealWaiting } from './helpers'
import {
  isVerticallyClipped,
  RequestFoldsContext,
  useCardRequestFolds,
  useMeasuredOverflow,
  useRegisterRequestFold,
} from './request-folds'
import { useSessionHost } from './session-host'
import { hasMarkedHidden, hasMarkedHiddenLines, markHiddenLines } from './approval-text'
import { HiddenTextNotice } from './tool-parts'
import { useAnswering } from './use-answering'

export const BotChangeEntry = memo(function BotChangeEntry({
  sessionId,
  entryId,
  agentName: asker,
}: {
  sessionId: string
  entryId: string
  agentName: string
}) {
  const entry = useEntry(sessionId, entryId, 'bot_change')
  const animation = useEntryAnimation(sessionId, entryId)
  if (!entry) return null
  return entry.outcome === null ? (
    <BotChangeCard sessionId={sessionId} entry={entry} agentName={asker} className={animation} />
  ) : (
    <BotChangeLine sessionId={sessionId} entry={entry} className={animation} />
  )
})

function BotChangeCard({
  sessionId,
  entry,
  agentName: asker,
  className,
}: {
  sessionId: string
  entry: Entry
  agentName: string
  className?: string
}) {
  const effortName = useLevelName()
  const { t } = useTranslation(['bots', 'session'])
  const { answering, error, away, send } = useAnswering(sessionId)
  const { hostId, name: sessionHostName } = useSessionHost(sessionId)
  const optionsByAgent = useAgentOptionsStore((s) => optionsOn(s, hostId))
  const { providers } = useHostModelProviders(hostId)
  const { useSettingsStore } = scopeOfHost(hostId)
  const library = useSettingsStore((s) => s.settings.marketplace)
  const selfName = useHostsStore((s) => s.status?.self.name?.trim() || null)
  const selfHostId = useHostsStore((s) => s.status?.self.hostId ?? null)
  const resolveHostName = useResolveHostLabel(hostId)
  const resolveSshName = useSshServerName(hostId)
  const { loaded: sshLoaded, loading: sshLoading, snapshot: sshSnapshot } = useHostSshState(hostId)
  const sshById = useMemo(
    () => new Map((sshSnapshot?.servers ?? []).map((server) => [server.id, server])),
    [sshSnapshot?.servers],
  )
  const projects = useProjectsStore((s) => s.projects)
  const proposerBot = useBotsStore((s) =>
    entry.proposer?.botId ? s.byId[entry.proposer.botId] : undefined,
  )
  const card = useRef<HTMLDivElement>(null)
  const folds = useCardRequestFolds()
  const [doing, setDoing] = useState(false)

  const hasSshGrant =
    entry.action !== 'delete' &&
    ((entry.bot.grants?.some((grant) => grant.kind === 'ssh') ?? false) ||
      (entry.before?.grants?.some((grant) => grant.kind === 'ssh') ?? false))

  useEffect(() => {
    revealWaiting(card.current)
  }, [])

  useEffect(() => {
    if (hasSshGrant && !sshLoaded && !sshLoading) {
      void refreshSshVault(scopeOfHost(hostId))
    }
  }, [hasSshGrant, hostId, sshLoaded, sshLoading])

  const answer = async (decision: 'confirm' | 'decline') => {
    if (away || answering !== null || doing) return
    if (decision === 'confirm' && folds.interceptAllow(true)) return
    const focused = containsActiveElement(card.current)
    const shown = decision === 'confirm' ? partsOf(entry) : []
    const sent = await send(decision, () =>
      host('bots.answerChange', {
        sessionId,
        entryId: entry.id,
        decision,
        // The work sessions a deleted Bot opened in projects stay with the user.
        ...(entry.action === 'delete' ? { keepSessions: true } : {}),
        ...(shown.length > 0 ? { shown } : {}),
      }),
    )
    if (sent && decision === 'confirm') setDoing(true)
    if (sent && focused) emitAppEvent({ kind: 'focus-composer' })
  }

  const isCreate = entry.action === 'create'
  const isDelete = entry.action === 'delete'
  const title = t(`bots:changeCard.title_${entry.action}`)
  const confirmLabel = t(`bots:changeCard.confirm_${entry.action}`)
  // A Bot's chat or work session asks as the Bot, any other session as its agent.
  const proposerName = proposerBot?.name ?? entry.proposer?.botName ?? asker
  const homeHostLabel =
    hostId !== null
      ? (sessionHostName ?? hostId)
      : (sessionHostName ?? selfName ?? t('bots:thisComputer'))
  const limits = entry.bot.limits ?? DEFAULT_BOT_LIMITS
  const agentLabel = (fields: Pick<Entry['bot'], 'agentId' | 'model' | 'effort'>): string => {
    const labels = formatModelAndEffortLabels({
      agentId: fields.agentId,
      model: fields.model,
      effort: fields.effort,
      options: optionsByAgent[fields.agentId],
      providers,
    })
    return [
      agentName(fields.agentId, hostId),
      labels.model,
      fields.effort && effortName(fields.effort, labels.effort),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const resolveGrantHost = (grantHostId: string | null): string => {
    if (grantHostId === null) return resolveHostName(null, homeHostLabel)
    if (selfHostId && grantHostId === selfHostId && selfName) return selfName
    return resolveHostName(grantHostId, '') || grantHostId
  }

  const resolveProjectDisplayName = (
    grant: Extract<BotGrant, { kind: 'project' | 'folder' }>,
  ): string => {
    const targetHostId =
      grant.hostId === null
        ? hostId
        : selfHostId && grant.hostId === selfHostId
          ? null
          : grant.hostId
    const exactKey = onHost(targetHostId, grant.path)
    const direct = projects.find((p) => p.path === exactKey)
    if (direct?.name?.trim()) return direct.name.trim()
    const platform = grant.path.includes('\\') ? 'win32' : 'linux'
    const want = normalizeBotProjectPath(grant.path, platform)
    const normalized = projects.find(
      (p) =>
        hostOfPath(p.path) === targetHostId &&
        normalizeBotProjectPath(hostPath(p.path), platform) === want,
    )
    if (normalized?.name?.trim()) return normalized.name.trim()
    return botProjectBasename(grant.path, platform)
  }

  const grantTarget = (grant: BotGrant): ReactNode => {
    const info = resolveGrantDisplay(grant, {
      resolveGrantHost,
      resolveProjectDisplayName,
      resolveSshName,
      sshById,
    })
    return (
      <span className="kbh-grant__target">
        <span className="kbh-grant__name">{info.name}</span>
        {info.wholeComputer && (
          <span className="kbh-grant__host">{t('bots:grants.wholeComputer')}</span>
        )}
        {info.path && (
          <span dir="ltr" className="kbh-grant__path">
            {info.path}
          </span>
        )}
        {info.sshProduction && (
          <span
            data-prod=""
            className="rounded-md bg-(--danger-tint) px-1.5 py-0.5 text-[calc(10px*var(--ui-scale))] font-semibold text-(--danger)"
          >
            {t('bots:grants.production')}
          </span>
        )}
        {info.host && <span className="kbh-grant__host">{info.host}</span>}
      </span>
    )
  }
  const limitsLabel = (value: BotLimits): string => {
    const parts: string[] = []
    if (value.maxConcurrent !== null) {
      parts.push(t('bots:changeCard.limitConcurrent', { count: value.maxConcurrent }))
    }
    if (value.maxDaily !== null) {
      parts.push(t('bots:changeCard.limitDaily', { count: value.maxDaily }))
    }
    if (value.timeLimitMinutes !== null) {
      parts.push(t('bots:changeCard.limitMinutes', { count: value.timeLimitMinutes }))
    }
    if (value.maxUnattendedRounds !== null) {
      parts.push(t('bots:changeCard.limitRounds', { count: value.maxUnattendedRounds }))
    }
    return parts.length > 0 ? parts.join(' · ') : t('bots:changeCard.limitsUnlimited')
  }

  const proposedGrants = entry.bot.grants ?? []
  const allGrants = [...proposedGrants, ...(entry.before?.grants ?? [])]
  const toolCheckStrings = (tools: readonly BotToolItem[] | undefined) =>
    (tools ?? []).flatMap((item) => [botToolTitle(item), item.name])
  const hiddenDetected =
    hasMarkedHiddenLines(
      entry.bot.description,
      entry.bot.roleMarkdown,
      entry.before?.description,
    ) ||
    hasMarkedHidden(
      entry.bot.name,
      entry.bot.handle,
      entry.before?.name,
      entry.before?.handle,
      homeHostLabel,
      ...toolCheckStrings(entry.bot.ownTools),
      ...toolCheckStrings(entry.before?.ownTools),
      ...allGrants.flatMap((grant) => {
        if (grant.kind === 'mcp_tool') return [grant.server, grant.tool]
        if (grant.kind === 'ssh') {
          const server = sshById.get(grant.serverId)
          return [
            grant.name,
            grant.serverId,
            server ? sshServerDisplayName(server) : null,
            server ? sshEndpoint(server) : null,
          ]
        }
        if (grant.kind === 'computer') {
          return [resolveHostName(grant.hostId, grant.hostName ?? homeHostLabel)]
        }
        return [
          grant.name,
          grant.path,
          grant.hostId !== null ? resolveHostName(grant.hostId, grant.hostName) : null,
        ]
      }),
    )
  const widerGrantIndices = new Set(entry.proposer?.widerGrantIndices ?? [])
  const proposerAvatar = proposerBot?.avatar ?? entry.proposer?.avatar

  const openEditFirst = () => {
    openBotEditor(null, {
      hostId,
      prefill: {
        name: entry.bot.name,
        handle: entry.bot.handle,
        avatar: entry.bot.avatar,
        agentId: entry.bot.agentId,
        model: entry.bot.model,
        effort: entry.bot.effort,
        work: entry.bot.work,
        grants: proposedGrants,
        limits,
        description: entry.bot.description,
        roleMarkdown: entry.bot.roleMarkdown ?? '',
        createdBy: entry.proposer?.createdBy,
        proposal: { sessionId, entryId: entry.id, hostId },
      },
    })
  }

  const role = (markdown: string) => <BotRoleRow markdown={markdown} />

  // An update shows only what it changes, each as before -> after.
  const changes: ReactNode[] = []
  const before = entry.before
  if (!isCreate && !isDelete && before) {
    const after = entry.bot
    const row = (key: string, label: string, value: ReactNode) => {
      changes.push(
        <Fragment key={key}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>,
      )
    }
    const diff = (from: ReactNode, to: ReactNode) => (
      <>
        <del>{from}</del>
        <span aria-hidden className="kbh-facts__arrow">
          →
        </span>
        <ins>{to}</ins>
      </>
    )
    const orNone = (text: string) =>
      text.trim() ? (
        markHiddenLines(text)
      ) : (
        <span className="text-tertiary">{t('bots:changeCard.empty')}</span>
      )
    if (before.name !== after.name) {
      row(
        'name',
        t('bots:changeCard.fieldName'),
        diff(markHidden(before.name), markHidden(after.name)),
      )
    }
    if (before.handle !== after.handle) {
      row(
        'handle',
        t('bots:changeCard.fieldHandle'),
        diff(`@${markHidden(before.handle)}`, `@${markHidden(after.handle)}`),
      )
    }
    if (before.description !== after.description) {
      row(
        'description',
        t('bots:changeCard.fieldDescription'),
        diff(orNone(before.description), orNone(after.description)),
      )
    }
    if (!sameAvatar(before.avatar, after.avatar)) {
      const avatarItem = (avatar: BotAvatarSpec, name: string) => (
        <span className="inline-flex items-center gap-1.5">
          <BotAvatar avatar={avatar} name={name} botId={entry.botId ?? undefined} size={18} />
          {avatarLabel(avatar, t)}
        </span>
      )
      row(
        'avatar',
        t('bots:changeCard.fieldAvatar'),
        diff(avatarItem(before.avatar, before.name), avatarItem(after.avatar, after.name)),
      )
    }
    if (agentLabel(before) !== agentLabel(after)) {
      row(
        'agent',
        t('bots:changeCard.fieldAgentShort'),
        diff(
          agentLabel(before),
          <>
            <AgentMark agent={after.agentId} size={14} hostId={hostId} />
            {agentLabel(after)}
          </>,
        ),
      )
    }
    const workLabel = (bot: Entry['bot']) =>
      bot.work ? agentLabel(bot.work) : t('bots:manage.followChat')
    if (workLabel(before) !== workLabel(after)) {
      row('work', t('bots:manage.workModel'), diff(workLabel(before), workLabel(after)))
    }
    const grants = grantChanges(before.grants ?? [], after.grants ?? [])
    if (grants.length > 0) {
      row(
        'grants',
        t('bots:changeCard.fieldResources'),
        <span className="kbh-facts__lines">
          {grants.map((change) => {
            const widerPill =
              Boolean(entry.proposer?.botId) &&
              change.kind !== 'removed' &&
              widerGrantIndices.has(change.afterIndex) ? (
                <span className="kbh-wider">
                  {t('bots:changeCard.proposerLacks', { name: proposerName })}
                </span>
              ) : null
            return (
              <span key={change.key}>
                {change.kind === 'added' ? (
                  <ins className="kbh-grant-row">
                    <span aria-hidden className="kbh-grant__sign">
                      +
                    </span>
                    {grantTarget(change.grant)}
                    <GrantLevelTag grant={change.grant} t={t} />
                    {widerPill}
                  </ins>
                ) : change.kind === 'removed' ? (
                  <del className="kbh-grant-row">
                    {grantTarget(change.grant)}
                    <GrantLevelTag grant={change.grant} t={t} />
                  </del>
                ) : (
                  <span className="kbh-grant-row">
                    {grantTarget(change.grant)}
                    {diff(
                      <GrantLevelTag grant={change.from} t={t} />,
                      <GrantLevelTag grant={change.grant} t={t} />,
                    )}
                    {widerPill}
                  </span>
                )}
              </span>
            )
          })}
        </span>,
      )
    }
    const beforeLimits = before.limits ?? DEFAULT_BOT_LIMITS
    if (limitsLabel(beforeLimits) !== limitsLabel(limits)) {
      row(
        'limits',
        t('bots:changeCard.fieldLimits'),
        diff(limitsLabel(beforeLimits), limitsLabel(limits)),
      )
    }
    const beforeInactivity = beforeLimits.inactivityLimitMinutes ?? null
    const afterInactivity = limits.inactivityLimitMinutes ?? null
    if (beforeInactivity !== afterInactivity) {
      const inactivityLabel = (minutes: number | null) =>
        minutes !== null
          ? t('bots:changeCard.limitInactivity', { count: minutes })
          : t('bots:changeCard.limitsUnlimited')
      row(
        'inactivityLimit',
        t('bots:changeCard.fieldInactivityLimit'),
        diff(inactivityLabel(beforeInactivity), inactivityLabel(afterInactivity)),
      )
    }
    if (
      (before.showWorkInProjects !== undefined || after.showWorkInProjects !== undefined) &&
      Boolean(before.showWorkInProjects) !== Boolean(after.showWorkInProjects)
    ) {
      row(
        'showWorkInProjects',
        t('bots:changeCard.fieldShowWorkInProjects'),
        diff(
          before.showWorkInProjects
            ? t('bots:changeCard.showWorkInProjectsOn')
            : t('bots:changeCard.showWorkInProjectsOff'),
          after.showWorkInProjects
            ? t('bots:changeCard.showWorkInProjectsOn')
            : t('bots:changeCard.showWorkInProjectsOff'),
        ),
      )
    }
    const [had, has] = [new Set(toolKeys(before.ownTools)), new Set(toolKeys(after.ownTools))]
    const added = (after.ownTools ?? []).filter((item) => !had.has(botToolKey(item)))
    const gone = (before.ownTools ?? []).filter((item) => !has.has(botToolKey(item)))
    const toolLine = (item: BotToolItem, counterpart: readonly BotToolItem[]) => {
      const title = botToolTitle(item)
      const source = t(`bots:tools.card.source.${item.source}`)
      const nameChanged = counterpart.some(
        (other) => other.kind === item.kind && other.id === item.id && other.name !== item.name,
      )
      const label =
        nameChanged && item.title && item.title !== item.name ? `${title} (${item.name})` : title
      return `${markHidden(label)} · ${source}`
    }
    if (added.length + gone.length > 0) {
      row(
        'tools',
        t('bots:tools.card.field'),
        <span className="kbh-facts__lines">
          {added.map((item) => (
            <span key={`+${botToolKey(item)}`}>
              <ins>{toolLine(item, gone)}</ins>
            </span>
          ))}
          {gone.map((item) => {
            const retained = after.ownTools?.some(
              (other) => other.kind === item.kind && other.id === item.id,
            )
            const kept =
              item.kind === 'skill'
                ? findBotTool(item, library.skills)
                : findBotTool(item, library.mcp)
            return (
              <span key={`-${botToolKey(item)}`}>
                <del>{toolLine(item, added)}</del>
                {!retained && mayUninstallBotTool(item, { kept }) && (
                  <span className="text-tertiary">{t('bots:tools.card.uninstallNote')}</span>
                )}
              </span>
            )
          })}
        </span>,
      )
    }
    const usedInstalled = before.installedTools !== false
    const usesInstalled = after.installedTools !== false
    if (usedInstalled !== usesInstalled) {
      const words = (on: boolean) =>
        on ? t('bots:tools.card.installedOn') : t('bots:tools.card.installedOff')
      row(
        'installedTools',
        t('bots:tools.card.installed'),
        diff(words(usedInstalled), words(usesInstalled)),
      )
    }
    if ((before.roleMarkdown ?? '') !== (after.roleMarkdown ?? '')) {
      changes.push(<Fragment key="role">{role(after.roleMarkdown ?? '')}</Fragment>)
    }
  }

  return (
    <div
      ref={card}
      data-entry-id={entry.id}
      data-entry-session={sessionId}
      className={cn('min-w-0', className)}
    >
      <ProtectedSurface surface="permission" scope="thread" elevated>
        <RequestFoldsContext value={folds}>
          <PermissionRequest
            className={cn(
              'ks-permission ks-settings-card ks-routine-card',
              isDelete && 'ks-routine-card--danger',
            )}
            agent={{
              name: proposerName,
              avatar:
                entry.proposer?.botId && proposerAvatar ? (
                  <BotAvatar
                    avatar={proposerAvatar}
                    name={proposerName}
                    botId={entry.proposer.botId}
                    size={20}
                  />
                ) : (
                  <BotAvatar avatar={entry.bot.avatar} name={entry.bot.name} size={20} />
                ),
            }}
            action={title}
            target={markHidden(entry.bot.name)}
            risk={isDelete ? 'destructive' : 'risky'}
            scopes={['once']}
            decision={null}
            onAllowIntercept={() => folds.interceptAllow(true)}
            onDecisionChange={(next) => {
              if (next) void answer(next.allow ? 'confirm' : 'decline')
            }}
            revocable={false}
            disabled={answering !== null || doing || away}
            actions={
              isCreate ? (
                <button
                  type="button"
                  className="ui-prc__btn ks-permission__other ks-settings-card__view"
                  disabled={answering !== null || doing || away}
                  onClick={openEditFirst}
                >
                  {t('bots:changeCard.editFirst')}
                  <Icon icon={ArrowRight01Icon} size={12} />
                </button>
              ) : (
                entry.botId !== null && (
                  <button
                    type="button"
                    className="ui-prc__btn ks-permission__other ks-settings-card__view"
                    onClick={() => openBot(entry.botId!)}
                  >
                    {t('bots:changeCard.openBot')}
                    <Icon icon={ArrowRight01Icon} size={12} />
                  </button>
                )
              )
            }
            labels={{
              title: () => (
                <span>
                  <Trans
                    ns="bots"
                    i18nKey={
                      isCreate
                        ? 'changeCard.proposeCreate'
                        : isDelete
                          ? 'changeCard.proposeDelete'
                          : 'changeCard.proposeUpdate'
                    }
                    values={{ proposer: proposerName }}
                    components={{ bold: <b /> }}
                  />
                </span>
              ),
              risk: () => t('session:status.needsApproval'),
              allow: () => (
                <>
                  <Icon icon={isDelete ? Delete02Icon : Tick02Icon} size={14} />
                  {doing ? t('bots:changeCard.doing') : confirmLabel}
                </>
              ),
              deny: (
                <>
                  <Icon icon={Cancel01Icon} size={14} />
                  {t('bots:changeCard.decline')}
                </>
              ),
            }}
          >
            <div className="ks-settings-rows ks-routine-rows" data-selectable="">
              {hiddenDetected && (
                <div className="px-3 pt-2">
                  <HiddenTextNotice />
                </div>
              )}
              <div className="kbh-nb">
                <div className="kbh-nb__id">
                  <BotAvatar
                    avatar={entry.bot.avatar}
                    name={entry.bot.name}
                    botId={entry.botId ?? undefined}
                    size={44}
                  />
                  <div className="kbh-nb__who">
                    <div className="kbh-nb__name">{markHidden(entry.bot.name)}</div>
                    <div className="kbh-nb__handle">
                      @{markHidden(entry.bot.handle)} ·{' '}
                      {t('bots:changeCard.livesOn', { host: markHidden(homeHostLabel) })}
                    </div>
                  </div>
                </div>
                {isCreate ? (
                  <dl className="kbh-facts">
                    <dt>{t('bots:changeCard.fieldAgentShort')}</dt>
                    <dd>
                      <AgentMark agent={entry.bot.agentId} size={14} hostId={hostId} />
                      {agentLabel(entry.bot)}
                    </dd>
                    {entry.bot.work && (
                      <>
                        <dt>{t('bots:manage.workModel')}</dt>
                        <dd>{agentLabel(entry.bot.work)}</dd>
                      </>
                    )}
                    <dt>{t('bots:changeCard.fieldResources')}</dt>
                    <dd>
                      {proposedGrants.length === 0 ? (
                        <span className="text-tertiary">{t('bots:changeCard.noGrants')}</span>
                      ) : (
                        <span className="kbh-facts__lines">
                          {proposedGrants.map((grant, idx) => (
                            <span key={idx} className="kbh-grant-row">
                              {grantTarget(grant)}
                              <GrantLevelTag grant={grant} t={t} />
                              {Boolean(entry.proposer?.botId) && widerGrantIndices.has(idx) && (
                                <span className="kbh-wider">
                                  {t('bots:changeCard.proposerLacks', { name: proposerName })}
                                </span>
                              )}
                            </span>
                          ))}
                        </span>
                      )}
                    </dd>
                    <dt>{t('bots:changeCard.fieldEntries')}</dt>
                    <dd>
                      <span className="text-tertiary">{t('bots:changeCard.noneYet')}</span>
                    </dd>
                    {(entry.bot.ownTools?.length ?? 0) > 0 && (
                      <>
                        <dt>{t('bots:tools.card.field')}</dt>
                        <dd>
                          <span className="kbh-facts__lines">
                            {entry.bot.ownTools!.map((item) => (
                              <span key={`${item.kind}:${item.id}`}>
                                {markHidden(botToolTitle(item))}
                              </span>
                            ))}
                          </span>
                        </dd>
                      </>
                    )}
                    {entry.bot.installedTools === false && (
                      <>
                        <dt>{t('bots:tools.card.installed')}</dt>
                        <dd>{t('bots:tools.card.installedOff')}</dd>
                      </>
                    )}
                    {entry.bot.roleMarkdown ? role(entry.bot.roleMarkdown) : null}
                  </dl>
                ) : isDelete ? (
                  <p className="kbh-note">{t('bots:changeCard.deleteWhat')}</p>
                ) : (
                  changes.length > 0 && <dl className="kbh-facts">{changes}</dl>
                )}
              </div>
            </div>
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

function BotRoleRow({ markdown }: { markdown: string }) {
  const { t } = useTranslation(['bots', 'session'])
  const blockRef = useRef<HTMLElement>(null)
  const preRef = useRef<HTMLPreElement>(null)
  const [expanded, setExpanded] = useState(false)
  const overflows = useMeasuredOverflow(preRef, expanded, markdown)
  useRegisterRequestFold(!expanded, () => setExpanded(true), {
    element: () => blockRef.current,
    isFolded: () => overflows || isVerticallyClipped(preRef.current),
    contentKey: markdown,
  })
  return (
    <>
      <dt>{t('bots:changeCard.fieldRoleShort')}</dt>
      <dd ref={blockRef} className="kbh-facts__block">
        <span className="text-secondary">
          {t('bots:changeCard.roleLines', { count: markdown.split('\n').length })}
        </span>
        <pre
          ref={preRef}
          className="kbh-facts__role"
          style={expanded ? { maxHeight: 'none', overflowY: 'visible' } : undefined}
        >
          {markHiddenLines(markdown)}
        </pre>
        {(overflows || expanded) && (
          <button
            type="button"
            className="ks-routine-rows__more w-fit"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? t('session:routineChange.showLess') : t('session:routineChange.showAll')}
          </button>
        )}
      </dd>
    </>
  )
}

type T = TFunction<['bots', 'session']>

function avatarLabel(avatar: BotAvatarSpec, t: T): string {
  switch (avatar.kind) {
    case 'preset': {
      const preset = botAvatarPreset(avatar.preset) ?? 'fox'
      return `${t(`bots:avatar.shortPresets.${preset}`)} · ${t(`bots:avatar.palettes.${avatar.palette}`)}`
    }
    case 'monogram':
      return `${avatar.text} · ${t(`bots:avatar.palettes.${avatar.palette}`)}`
    case 'image':
      return avatar.file
    case 'pack':
      return avatar.palette
        ? `${avatar.avatarId} · ${t(`bots:avatar.palettes.${avatar.palette}`)}`
        : avatar.avatarId
  }
}

function sshEndpoint(server: Pick<ManagedSshServer, 'username' | 'host' | 'port'>): string {
  const base = `${server.username}@${server.host}`
  return server.port && server.port !== 22 ? `${base}:${server.port}` : base
}

function resolveGrantDisplay(
  grant: BotGrant,
  resolvers: {
    resolveGrantHost: (hostId: string | null) => string
    resolveProjectDisplayName: (grant: Extract<BotGrant, { kind: 'project' | 'folder' }>) => string
    resolveSshName: (id: string, fallback: string) => string
    sshById: ReadonlyMap<string, ManagedSshServer>
  },
): {
  name: string
  path: string | null
  host: string | null
  wholeComputer: boolean
  sshProduction: boolean
} {
  if (grant.kind === 'mcp_tool') {
    const raw =
      grant.server === KETTU_SERVER
        ? builtinToolTitle(grant.tool, currentLocale())
        : `${grant.server} · ${grant.tool}`
    return {
      name: markHidden(raw),
      path: null,
      host: null,
      wholeComputer: false,
      sshProduction: false,
    }
  }
  if (grant.kind === 'ssh') {
    const server = resolvers.sshById.get(grant.serverId)
    return {
      name: markHidden(resolvers.resolveSshName(grant.serverId, grant.serverId)),
      path: server ? markHidden(sshEndpoint(server)) : null,
      host: null,
      wholeComputer: false,
      sshProduction: server?.tier === 'production',
    }
  }
  if (grant.kind === 'computer') {
    return {
      name: markHidden(resolvers.resolveGrantHost(grant.hostId)),
      path: null,
      host: null,
      wholeComputer: true,
      sshProduction: false,
    }
  }
  const rawName =
    grant.kind === 'project'
      ? resolvers.resolveProjectDisplayName(grant)
      : botProjectBasename(grant.path, grant.path.includes('\\') ? 'win32' : 'linux')
  return {
    name: markHidden(rawName),
    path: markHidden(grant.path),
    host: grant.hostId !== null ? markHidden(resolvers.resolveGrantHost(grant.hostId)) : null,
    wholeComputer: false,
    sshProduction: false,
  }
}

function GrantLevelTag({ grant, t }: { grant: BotGrant; t: T }) {
  const isFull = grant.kind !== 'mcp_tool' && grant.kind !== 'ssh' && grant.level === 'full'
  return (
    <span
      className="kbh-grant__level"
      data-grant-level={grant.kind === 'mcp_tool' ? 'always' : grant.level}
      data-danger={isFull ? 'true' : undefined}
    >
      {levelName(grant, t)}
    </span>
  )
}

function levelName(grant: BotGrant, t: T): string {
  if (grant.kind === 'mcp_tool') return t('bots:grants.mcpToolAlways')
  return grant.kind === 'ssh'
    ? t(`bots:grants.sshLevels.${grant.level}`)
    : t(`bots:grants.levels.${grant.level}`)
}

function grantKey(grant: BotGrant): string {
  if (grant.kind === 'mcp_tool') return `mcp_tool:${grant.server}:${grant.tool}`
  if (grant.kind === 'ssh') return `ssh:${grant.serverId}`
  if (grant.kind === 'computer') return `computer:${grant.hostId ?? ''}`
  return `${grant.kind}:${grant.hostId ?? ''}:${grant.path}`
}

type GrantChange =
  | { key: string; kind: 'added'; grant: BotGrant; afterIndex: number }
  | { key: string; kind: 'removed'; grant: BotGrant }
  | { key: string; kind: 'level'; grant: BotGrant; from: BotGrant; afterIndex: number }

/** The grants an update adds, takes away or puts at another level. */
function grantChanges(before: readonly BotGrant[], after: readonly BotGrant[]): GrantChange[] {
  const old = new Map(before.map((grant) => [grantKey(grant), grant]))
  const out: GrantChange[] = []
  after.forEach((grant, afterIndex) => {
    const key = grantKey(grant)
    const was = old.get(key)
    old.delete(key)
    if (!was) out.push({ key, kind: 'added', grant, afterIndex })
    else if (grant.kind !== 'mcp_tool' && was.kind !== 'mcp_tool' && was.level !== grant.level) {
      out.push({ key, kind: 'level', grant, from: was, afterIndex })
    }
  })
  for (const [key, grant] of old) out.push({ key, kind: 'removed', grant })
  return out
}

function BotChangeLine({
  sessionId,
  entry,
  className,
}: {
  sessionId: string
  entry: Entry
  className?: string
}) {
  const { t } = useTranslation(['bots', 'session'])
  const { name: sessionHostName } = useSessionHost(sessionId)
  const outcome = entry.outcome!
  const done = outcome.kind === 'done'
  const failed = outcome.kind === 'failed'
  const botName = done ? (outcome.botName ?? entry.bot.name) : entry.bot.name
  const opens = done && entry.action !== 'delete' ? outcome.botId : null
  const notes = [
    sessionHostName && markHidden(sessionHostName),
    entry.device
      ? t('session:settingsChange.answeredOn', { device: markHidden(entry.device.name) })
      : null,
  ].filter((note): note is string => !!note)

  const body = failed ? (
    outcome.reason ? (
      t(`bots:changeCard.failed_${outcome.reason}`, {
        handle: outcome.handle ?? entry.bot.handle,
        max: BOT_NAME_CHARS,
      })
    ) : (
      t('bots:changeCard.notDone_failed', { message: outcome.message })
    )
  ) : (
    <Trans
      ns="bots"
      i18nKey={done ? `changeCard.done_${entry.action}` : `changeCard.notDone_${outcome.kind}`}
      values={{ name: botName }}
      components={{ b: <b /> }}
    />
  )

  const content = (
    <>
      <HugeiconsIcon
        icon={done ? CheckmarkCircle02Icon : CancelCircleIcon}
        strokeWidth={1.9}
        aria-hidden
        className={cn('size-3.5 shrink-0', done && 'ks-settings-line__done')}
      />
      <span className="min-w-0 truncate">{body}</span>
      {notes.map((note) => (
        <span key={note} className="ks-settings-line__note">
          · {note}
        </span>
      ))}
    </>
  )

  return (
    <div data-entry-id={entry.id} className={cn('min-w-0', className)}>
      {opens !== null ? (
        <button
          type="button"
          className="ks-settings-line ks-settings-line--hit focus-ring"
          onClick={() => openBot(opens)}
        >
          {content}
          <span className="ks-settings-line__trail">
            {t('bots:changeCard.openBot')}
            <Icon icon={ArrowRight01Icon} size={12} />
          </span>
        </button>
      ) : (
        <div className={cn('ks-settings-line', failed && 'ks-settings-line--fail')}>{content}</div>
      )}
    </div>
  )
}

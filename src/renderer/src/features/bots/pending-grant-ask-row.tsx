// Pending target and SSH access request row inside Bot settings.

import { useState } from 'react'
import { ServerStack01Icon, Shield01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { botTargetAccessGrantDisplay } from '@shared/bot-grants'
import {
  botChats,
  type BotGrantAsk,
  type BotTargetAccessDecision,
  type BotView,
} from '@shared/bots'
import { markHidden } from '@shared/hidden-text'
import type { BotSshAccessDecision } from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { toast } from '@renderer/components/ui/toast'
import { useEntry } from '@renderer/features/session/use-thread'
import { SetButton } from '@renderer/features/settings/controls'
import { guardModEnterButton } from '@renderer/lib/affect-popover'
import { botHost, errorMessage, host } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { closeBotManage, openSession } from '@renderer/stores/view'
import { useSshServers } from './bot-page-model'
import { PlainRow } from './entry-rows'

export function PendingGrantAskRow({ bot, ask }: { bot: BotView; ask: BotGrantAsk }) {
  const { t } = useTranslation('bots')
  const now = useNow()
  const showChat = useBotsStore((s) => s.showChat)
  const request = useBotsStore((s) =>
    Object.values(s.requestsById).find(
      (item) => item.botId === bot.id && item.sessionId === ask.sessionId,
    ),
  )
  const targetEntry = useEntry(ask.sessionId, ask.entryId, 'bot_target_access')
  const sshEntry = useEntry(ask.sessionId, ask.entryId, 'bot_ssh_access')
  const [busy, setBusy] = useState(false)

  const botHome = useBotsStore((s) => s.homes[bot.id] ?? null) ?? botHost(bot.id)
  const servers = useSshServers(botHome)
  const askHostId = ask.ssh
    ? undefined
    : ask.hostId !== undefined
      ? ask.hostId
      : targetEntry?.hostId
  const hostName = useResolvedHostLabel(askHostId, ask.hostName, botHome)
  const chat = botChats(bot).find((item) => item.sessionId === ask.sessionId)
  const name = ask.ssh?.alias ?? ask.projectName ?? hostName
  const minutesLeft = Math.max(0, Math.ceil((ask.expiresAt - now) / 60_000))
  const requestedPath = targetEntry?.requestedProjectPath ?? null
  const sshServer = ask.ssh
    ? servers.find((server) =>
        sshEntry
          ? server.id === sshEntry.serverId
          : server.alias === ask.ssh?.alias || `${server.username}@${server.host}` === ask.hostName,
      )
    : undefined
  const sshFallback = sshServer ? `${sshServer.username}@${sshServer.host}` : ask.hostName
  const sshEndpoint = ask.ssh ? sshEntry?.endpoint || sshFallback : null
  const sshProduction = Boolean(
    ask.ssh && (sshEntry?.production || sshServer?.tier === 'production'),
  )
  const canAnswerSsh = Boolean(ask.ssh)
  const canAnswerTarget =
    !ask.ssh && Boolean(requestedPath) && ask.grantRevision === targetEntry?.grantRevision

  const openSource = () => {
    if (!chat && request?.sessionId) {
      openSession(request.sessionId, onHost(request.targetHostId, request.projectPath))
      return
    }
    closeBotManage()
    if (chat) showChat(bot.id, chat.id)
  }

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
    if (busy) return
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
          ? ask.handoff && { projectMode: 'all_projects' as const, projectPaths: [] }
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
  const effectiveLevelLabel = t(`grants.levels.${effectiveLevel}`)
  const shownName = markHidden(name)
  const shownHostName = markHidden(hostName)
  const shownRequestedPath = requestedPath ? markHidden(requestedPath) : null
  const shownSshEndpoint = sshEndpoint ? markHidden(sshEndpoint) : null
  const title = ask.ssh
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
  const meta = [
    ...(ask.ssh
      ? [shownSshEndpoint]
      : [
          ...(ask.projectName === null && !ask.handoff && !ask.unregisterProjectOnly
            ? [t('grants.wholeComputer')]
            : []),
          ...(shownRequestedPath ? [shownRequestedPath] : []),
          ...(ask.registerProjectOnly && pathGrant ? [t('targetAccess.registerPathSource')] : []),
          ...(!unchecked && (ask.registerProjectOnly || inheritedByComputer)
            ? [
                t(
                  inheritedByComputer
                    ? 'targetAccess.registerInheritedNote'
                    : 'targetAccess.registerPermanentNote',
                  { level: effectiveLevelLabel },
                ),
              ]
            : []),
          ...(isFolderMigration && !inheritedByComputer && ask.existingFolderGrantLevel
            ? [
                t('grants.folderKind'),
                t(`grants.levels.${ask.existingFolderGrantLevel}`),
                t('targetAccess.migratePermanentNote', { level: effectiveLevelLabel }),
              ]
            : []),
          shownHostName,
        ]),
    ...(minutesLeft > 0 ? [t('profile.expiresIn', { count: minutesLeft })] : []),
  ]
    .filter(Boolean)
    .join(' · ')

  const titleNode = (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={isFullAccess ? 'kbs-ask-title--danger text-danger' : undefined}
        data-danger={isFullAccess || undefined}
      >
        {title}
      </span>
      {showsTargetLevel && (
        <span
          className={
            isFullAccess
              ? 'kbs-ask-level kbs-ask-level--danger inline-flex items-center rounded-[5px] bg-(--danger-tint) px-1.5 py-0.5 text-[calc(11px*var(--ui-scale))] font-medium leading-[1.45] text-danger'
              : 'kbs-ask-level inline-flex items-center rounded-[5px] bg-subtle px-1.5 py-0.5 text-[calc(11px*var(--ui-scale))] font-medium leading-[1.45] text-secondary'
          }
          data-danger={isFullAccess || undefined}
        >
          {effectiveLevelLabel}
        </span>
      )}
      {sshProduction && <span className="ss-prod">{t('grants.production')}</span>}
    </span>
  )

  return (
    <ProtectedSurface surface="permission" scope="settings" elevated>
      <PlainRow
        className="kbs-ask-row"
        lead={<Icon icon={ask.ssh ? ServerStack01Icon : Shield01Icon} size={16} />}
        name={titleNode}
        line={
          unchecked ? (
            <>
              {meta}
              <span className="block text-danger" data-danger="true">
                {t('targetAccess.registerUncheckedNote')}
              </span>
            </>
          ) : (
            meta
          )
        }
      >
        <div key={canAnswerTarget ? ask.grantRevision : 'unavailable'} className="kbs-ask-acts">
          {canAnswerSsh ? (
            <>
              <SetButton disabled={busy} onClick={() => void answerSsh('allow_once')}>
                {t('profile.allowOnce')}
              </SetButton>
              <SetButton disabled={busy} onClick={() => void answerSsh('allow_permanent')}>
                {t('profile.alwaysAllow')}
              </SetButton>
              <SetButton variant="ghost" disabled={busy} onClick={() => void answerSsh('decline')}>
                {t('targetAccess.decline')}
              </SetButton>
            </>
          ) : ask.handoff ? (
            <>
              <SetButton disabled={busy} onClick={openSource}>
                {t('tasks.handleInChat')}
              </SetButton>
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => void answerTarget('decline')}
              >
                {t('targetAccess.handoffDecline')}
              </SetButton>
            </>
          ) : canAnswerTarget && ask.unregisterProjectOnly ? (
            <>
              <SetButton
                disabled={busy}
                onClick={() => void answerTarget('allow_permanent', { unregisterProject: true })}
              >
                {t('targetAccess.removeFromSidebar')}
              </SetButton>
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => void answerTarget('decline')}
              >
                {t('targetAccess.decline')}
              </SetButton>
            </>
          ) : canAnswerTarget && ask.registerProjectOnly ? (
            <>
              <SetButton
                disabled={busy}
                {...confirmProps}
                onClick={() => void answerTarget('allow_permanent', { registerProject: true })}
              >
                {t('targetAccess.addAsProjectAndAllow')}
              </SetButton>
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => void answerTarget('decline')}
              >
                {t('targetAccess.decline')}
              </SetButton>
            </>
          ) : canAnswerTarget && isFolderMigration ? (
            <>
              <SetButton disabled={busy} onClick={() => void answerTarget('allow_permanent')}>
                {t('targetAccess.migrateToProject')}
              </SetButton>
              <SetButton disabled={busy} onClick={() => void answerTarget('allow_once')}>
                {t('profile.allowOnce')}
              </SetButton>
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => void answerTarget('decline')}
              >
                {t('targetAccess.decline')}
              </SetButton>
            </>
          ) : canAnswerTarget ? (
            <>
              <SetButton
                disabled={busy}
                {...confirmProps}
                onClick={() => void answerTarget('allow_once')}
              >
                {t('profile.allowOnce')}
              </SetButton>
              <SetButton
                disabled={busy}
                {...confirmProps}
                onClick={() => void answerTarget('allow_permanent')}
              >
                {t('profile.alwaysAllow')}
              </SetButton>
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => void answerTarget('decline')}
              >
                {t('targetAccess.decline')}
              </SetButton>
            </>
          ) : (
            <>
              <SetButton disabled={busy} onClick={openSource}>
                {t('tasks.handleInChat')}
              </SetButton>
              <SetButton
                variant="ghost"
                disabled={busy}
                onClick={() => void answerTarget('decline')}
              >
                {t('targetAccess.decline')}
              </SetButton>
            </>
          )}
        </div>
      </PlainRow>
    </ProtectedSurface>
  )
}

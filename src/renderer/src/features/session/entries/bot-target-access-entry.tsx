// The card a Bot sends when it needs a project or computer it has no grant for: Deny, Just this
// once, or Add to grants at the level asked or lower. A computer's projects are listed here for
// the user only; the Bot sees none of them before the answer.

import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  CodeFolderIcon,
  ComputerIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderRemoveIcon,
  Tick02Icon,
  TickDouble02Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import {
  botTargetAccessGrantDisplay,
  botTargetAccessReceipt,
  grantLevelRank,
} from '@shared/bot-grants'
import {
  BOT_GRANT_LEVELS,
  normalizeBotProjectPath,
  type BotGrantLevel,
  type BotHostProjectMode,
  type BotTargetAccessDecision,
} from '@shared/bots'
import { markHidden } from '@shared/hidden-text'
import type { BotTargetAccessEntry as Entry } from '@shared/thread'
import { Dropdown, Icon } from '@renderer/components/affect/app-shell'
import { PermissionRequest } from '@renderer/components/affect/permission-request'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { containsActiveElement } from '@renderer/lib/protected-surface'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { emitAppEvent } from '@renderer/app/events'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { botHost, host } from '@renderer/lib/host'
import { cn } from '@renderer/lib/utils'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { useEntry, useEntryAnimation } from '../use-thread'
import { BotHandoffAskCard, BotHandoffAskLine } from './bot-handoff-ask'
import { revealWaiting } from './helpers'
import { hasMarkedHidden } from './approval-text'
import { HiddenTextNotice } from './tool-parts'
import {
  isVerticallyClipped,
  RequestFoldsContext,
  useCardRequestFolds,
  useMeasuredOverflow,
  useRegisterRequestFold,
} from './request-folds'
import { useAnswering } from './use-answering'

export const BotTargetAccessEntry = memo(function BotTargetAccessEntry({
  sessionId,
  entryId,
}: {
  sessionId: string
  entryId: string
}) {
  const entry = useEntry(sessionId, entryId, 'bot_target_access')
  const animation = useEntryAnimation(sessionId, entryId)
  if (!entry) return null
  if (entry.handoff) {
    return entry.outcome === null ? (
      <BotHandoffAskCard
        sessionId={sessionId}
        entry={entry}
        handoff={entry.handoff}
        className={animation}
      />
    ) : (
      <BotHandoffAskLine entry={entry} handoff={entry.handoff} className={animation} />
    )
  }
  return entry.outcome === null ? (
    <BotTargetAccessCard
      key={entry.grantRevision}
      sessionId={sessionId}
      entry={entry}
      className={animation}
    />
  ) : (
    <BotTargetAccessLine entry={entry} className={animation} />
  )
})

function BotTargetAccessCard({
  sessionId,
  entry,
  className,
}: {
  sessionId: string
  entry: Entry
  className?: string
}) {
  const { t } = useTranslation(['bots', 'session'])
  const { answering, error, away, send } = useAnswering(sessionId)
  const bot = useBotsStore((s) => s.byId[entry.botId])
  const botHome = useBotsStore((s) => s.homes[entry.botId] ?? null) ?? botHost(entry.botId)
  const hostName = useResolvedHostLabel(entry.hostId, entry.hostName, botHome)
  const card = useRef<HTMLDivElement>(null)
  const picksRef = useRef<HTMLDivElement>(null)
  const folds = useCardRequestFolds()
  const [picksExpanded, setPicksExpanded] = useState(false)
  const [hint, setHint] = useState(false)

  // The user may lower the level the Bot asked for, never raise it.
  const askedLevel: BotGrantLevel = entry.level ?? 'read'
  const levels = BOT_GRANT_LEVELS.filter(
    (level) => grantLevelRank(level) <= grantLevelRank(askedLevel),
  )
  const [level, setLevel] = useState<BotGrantLevel>(askedLevel)
  const requested = useMemo(() => {
    if (!entry.requestedProjectPath) return null
    if (entry.requestedFolder) {
      return {
        path: entry.requestedProjectPath,
        name: entry.requestedProjectName ?? entry.requestedProjectPath,
      }
    }
    const wantKey = normalizeBotProjectPath(entry.requestedProjectPath, entry.platform)
    return (
      entry.availableProjects.find(
        (proj) => normalizeBotProjectPath(proj.path, entry.platform) === wantKey,
      ) ?? null
    )
  }, [
    entry.requestedProjectPath,
    entry.requestedProjectName,
    entry.requestedFolder,
    entry.availableProjects,
    entry.platform,
  ])
  // Without a named project, the user picks the whole computer or some of its projects.
  const [whole, setWhole] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState<string[]>(() =>
    entry.unregisterProjectOnly ? entry.availableProjects.map((proj) => proj.path) : [],
  )

  useEffect(() => {
    revealWaiting(card.current)
  }, [])

  const existingKeys = useMemo(
    () => new Set(entry.existingProjects.map((p) => normalizeBotProjectPath(p, entry.platform))),
    [entry.existingProjects, entry.platform],
  )
  const selectedKeys = useMemo(
    () => new Set(selectedPaths.map((p) => normalizeBotProjectPath(p, entry.platform))),
    [selectedPaths, entry.platform],
  )

  const toggleProject = (projPath: string) => {
    setHint(false)
    const key = normalizeBotProjectPath(projPath, entry.platform)
    setSelectedPaths((prev) =>
      prev.some((p) => normalizeBotProjectPath(p, entry.platform) === key)
        ? prev.filter((p) => normalizeBotProjectPath(p, entry.platform) !== key)
        : [...prev, projPath],
    )
  }

  const hasPicksList = !requested && (entry.unregisterProjectOnly === true || !whole)
  const picksOverflow = useMeasuredOverflow(picksRef, picksExpanded, entry.availableProjects.length)
  const picksFoldKey = entry.availableProjects.map((p) => p.path).join('\0')
  useRegisterRequestFold(hasPicksList && !picksExpanded, () => setPicksExpanded(true), {
    folds,
    element: () => picksRef.current,
    isFolded: () => picksOverflow || isVerticallyClipped(picksRef.current),
    contentKey: picksFoldKey,
  })
  const busy = answering !== null || away
  const registerOnly = entry.registerProjectOnly === true
  const unregisterOnly = entry.unregisterProjectOnly === true
  const existingFolderLevel = entry.existingFolderGrantLevel
  const {
    isFolderMigration,
    higherProjectLevel,
    pathGrant,
    registration,
    effectiveLevel,
    inheritedByComputer,
    canPromoteProject,
    unchecked,
  } = botTargetAccessGrantDisplay(entry, level)

  const submit = async (
    decision: BotTargetAccessDecision,
    options?: { registerProject?: boolean; unregisterProject?: boolean },
  ) => {
    if (busy) return
    if (decision !== 'decline' && folds.interceptAllow(true)) return
    const registerProject = options?.registerProject === true
    const unregisterProject = options?.unregisterProject === true
    const projectMode: BotHostProjectMode =
      !unregisterOnly && !requested && whole ? 'all_projects' : 'selected_projects'
    const projectPaths = unregisterOnly
      ? requested
        ? [requested.path]
        : selectedPaths
      : requested
        ? [requested.path]
        : whole
          ? []
          : selectedPaths
    if (decision !== 'decline' && projectMode === 'selected_projects' && !projectPaths.length) {
      setHint(true)
      return
    }
    const focused = containsActiveElement(card.current)
    const sent = await send(decision, () =>
      host('sessions.answerBotTargetAccess', {
        sessionId,
        entryId: entry.id,
        ...(entry.grantRevision !== undefined ? { grantRevision: entry.grantRevision } : {}),
        decision,
        ...(decision === 'decline'
          ? {}
          : {
              projectMode,
              projectPaths,
              ...(unregisterProject ? { unregisterProject: true } : { level }),
              ...(registerProject ? { registerProject: true } : {}),
              ...(decision === 'allow_permanent' &&
              !unregisterProject &&
              (registerProject || isFolderMigration) &&
              higherProjectLevel
                ? { shown: ['grantOutcome' as const] }
                : {}),
            }),
      }),
    )
    if (sent && focused) emitAppEvent({ kind: 'focus-composer' })
  }

  const place = requested
    ? `${requested.name} · ${hostName}`
    : whole
      ? `${hostName} · ${t('bots:grants.wholeComputer')}`
      : hostName
  const isFullLevel = !unregisterOnly && effectiveLevel === 'full'
  const hiddenDetected = hasMarkedHidden(
    hostName,
    requested?.name,
    requested?.path,
    ...entry.availableProjects.flatMap((proj) => [proj.name, proj.path]),
  )
  const levelWord = t(`bots:grants.levels.${level}`)
  const effectiveLevelWord = t(`bots:grants.levels.${effectiveLevel}`)
  const targetLabel = unregisterOnly
    ? requested
      ? place
      : `${t('bots:targetAccess.unregisterCount', {
          selected: selectedPaths.length,
          total: entry.availableProjects.length,
        })} · ${hostName}`
    : levels.length > 1 || (registerOnly && unchecked)
      ? place
      : `${place} · ${effectiveLevelWord}`
  const actionForLevel = (scope: 'project' | 'folder' | 'host', lvl: BotGrantLevel): string => {
    if (scope === 'host') {
      return lvl === 'read'
        ? t('bots:targetAccess.wantsHostRead')
        : lvl === 'write'
          ? t('bots:targetAccess.wantsHostWrite')
          : lvl === 'commands'
            ? t('bots:targetAccess.wantsHostCommands')
            : t('bots:targetAccess.wantsHostFull')
    }
    if (scope === 'folder') {
      return lvl === 'read'
        ? t('bots:targetAccess.wantsReadFolder')
        : lvl === 'write'
          ? t('bots:targetAccess.wantsWriteFolder')
          : lvl === 'commands'
            ? t('bots:targetAccess.wantsCommandsFolder')
            : t('bots:targetAccess.wantsFullFolder')
    }
    return lvl === 'read'
      ? t('bots:targetAccess.wantsRead')
      : lvl === 'write'
        ? t('bots:targetAccess.wantsWrite')
        : lvl === 'commands'
          ? t('bots:targetAccess.wantsCommands')
          : t('bots:targetAccess.wantsFull')
  }
  const action = unregisterOnly
    ? entry.availableProjects.length > 1
      ? t('bots:targetAccess.wantsUnregisterProjects', { count: entry.availableProjects.length })
      : t('bots:targetAccess.wantsUnregisterProject')
    : registerOnly
      ? t('bots:targetAccess.wantsRegisterProject')
      : isFolderMigration
        ? t('bots:targetAccess.wantsMigrateProject')
        : !requested
          ? actionForLevel('host', askedLevel)
          : actionForLevel(entry.requestedFolder ? 'folder' : 'project', askedLevel)

  return (
    <div ref={card} data-entry-id={entry.id} className={cn('min-w-0', className)}>
      <ProtectedSurface surface="permission" scope="thread" elevated>
        <RequestFoldsContext value={folds}>
          <PermissionRequest
            className="ks-permission ks-bot-access"
            agent={{
              name: entry.botName,
              avatar: bot ? (
                <BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={20} />
              ) : undefined,
            }}
            action={action}
            target={markHidden(targetLabel)}
            targetDetail={requested ? markHidden(requested.path) : undefined}
            toolIcon={
              <Icon
                icon={
                  unregisterOnly
                    ? FolderRemoveIcon
                    : registerOnly
                      ? FolderAddIcon
                      : requested
                        ? entry.requestedFolder
                          ? Folder01Icon
                          : CodeFolderIcon
                        : ComputerIcon
                }
                size={12}
              />
            }
            risk="risky"
            confirmKey={unchecked ? 'mod-enter' : undefined}
            reason={entry.reason || undefined}
            scopes={['once']}
            decision={null}
            onAllowIntercept={() => folds.interceptAllow(true)}
            onDecisionChange={(next) => {
              if (!next) return
              if (!next.allow) {
                void submit('decline')
                return
              }
              if (unregisterOnly) {
                void submit('allow_permanent', { unregisterProject: true })
                return
              }
              if (registerOnly) {
                void submit('allow_permanent', { registerProject: true })
                return
              }
              if (isFolderMigration) {
                void submit('allow_permanent')
                return
              }
              void submit('allow_once')
            }}
            revocable={false}
            disabled={busy}
            trailingActions={
              registerOnly || unregisterOnly ? undefined : isFolderMigration ? (
                <button
                  type="button"
                  className="ui-prc__btn ks-permission__always"
                  disabled={busy}
                  onClick={() => void submit('allow_once')}
                >
                  <Icon icon={Tick02Icon} size={14} />
                  {t('bots:targetAccess.allowOnce')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="ui-prc__btn ks-permission__always"
                    disabled={busy}
                    data-confirm-key={unchecked ? 'mod-enter' : undefined}
                    onClick={() => void submit('allow_permanent')}
                  >
                    <Icon icon={TickDouble02Icon} size={14} />
                    {canPromoteProject
                      ? t('bots:targetAccess.allowFolderPermanent')
                      : t('bots:targetAccess.allowPermanent')}
                  </button>
                  {canPromoteProject && (
                    <button
                      type="button"
                      className="ui-prc__btn ks-permission__always"
                      disabled={busy}
                      data-confirm-key={unchecked ? 'mod-enter' : undefined}
                      onClick={() => void submit('allow_permanent', { registerProject: true })}
                    >
                      <Icon icon={FolderAddIcon} size={14} />
                      {t('bots:targetAccess.addAsProjectAndAllow')}
                    </button>
                  )}
                </>
              )
            }
            labels={{
              title: (name, what) => (
                <Trans
                  t={t}
                  i18nKey="session:permission.card.title"
                  values={{ agent: name, action: what }}
                  components={{ b: <b dir="auto" /> }}
                />
              ),
              risk: () =>
                unregisterOnly
                  ? t('bots:targetAccess.needsConfirm')
                  : t('bots:targetAccess.needsGrant'),
              allow: () =>
                unregisterOnly ? (
                  <>
                    <Icon icon={FolderRemoveIcon} size={14} />
                    {t('bots:targetAccess.removeFromSidebar')}
                  </>
                ) : registerOnly ? (
                  <>
                    <Icon icon={FolderAddIcon} size={14} />
                    {t('bots:targetAccess.addAsProjectAndAllow')}
                  </>
                ) : isFolderMigration ? (
                  <>
                    <Icon icon={TickDouble02Icon} size={14} />
                    {t('bots:targetAccess.migrateToProject')}
                  </>
                ) : (
                  <>
                    <Icon icon={Tick02Icon} size={14} />
                    {t('bots:targetAccess.allowOnce')}
                  </>
                ),
              deny: (
                <>
                  <Icon icon={Cancel01Icon} size={14} />
                  {t('bots:targetAccess.decline')}
                </>
              ),
            }}
          >
            {(unregisterOnly ||
              unchecked ||
              registration ||
              levels.length > 1 ||
              !requested ||
              isFolderMigration ||
              isFullLevel ||
              hiddenDetected) && (
              <div className="ks-bot-access__body">
                {hiddenDetected && <HiddenTextNotice />}
                {unregisterOnly && (
                  <p className="ks-bot-access__note">{t('bots:targetAccess.unregisterSafeNote')}</p>
                )}
                {unchecked && (
                  <p
                    className="ks-bot-access__note font-semibold text-(--danger)!"
                    data-danger="true"
                  >
                    {t('bots:targetAccess.registerUncheckedNote')}
                  </p>
                )}
                {registration && (!isFolderMigration || inheritedByComputer) && (
                  <p
                    className={cn(
                      'ks-bot-access__note',
                      registration.targetLevel === 'full' && 'font-semibold text-(--danger)!',
                    )}
                    data-danger={registration.targetLevel === 'full' || undefined}
                  >
                    {!registerOnly && !isFolderMigration && (
                      <b>{t('bots:targetAccess.addAsProjectAndAllow')} · </b>
                    )}
                    {pathGrant && <>{t('bots:targetAccess.registerPathSource')} · </>}
                    {t(
                      registration.inheritedByComputer
                        ? 'bots:targetAccess.registerInheritedNote'
                        : 'bots:targetAccess.registerPermanentNote',
                      { level: t(`bots:grants.levels.${registration.targetLevel}`) },
                    )}
                  </p>
                )}
                {unregisterOnly && !requested && (
                  <div
                    ref={picksRef}
                    className="ks-bot-access__picks"
                    style={picksExpanded ? { maxHeight: 'none', overflowY: 'visible' } : undefined}
                  >
                    {entry.availableProjects.map((proj) => {
                      const key = normalizeBotProjectPath(proj.path, entry.platform)
                      return (
                        <label
                          key={proj.path}
                          className="ks-bot-access__pick flex-wrap"
                          title={markHidden(proj.path)}
                        >
                          <Checkbox
                            checked={selectedKeys.has(key)}
                            disabled={busy}
                            onCheckedChange={() => toggleProject(proj.path)}
                          />
                          <Icon icon={Folder01Icon} size={14} />
                          <span>{markHidden(proj.name)}</span>
                          <small
                            dir="ltr"
                            className="w-full pl-6 font-mono whitespace-normal [overflow-wrap:anywhere]"
                          >
                            {markHidden(proj.path)}
                          </small>
                        </label>
                      )
                    })}
                  </div>
                )}
                {isFolderMigration && !inheritedByComputer && existingFolderLevel && (
                  <p className="ks-bot-access__note">
                    {registration?.raisesLevel
                      ? t('bots:targetAccess.migrateFolderUpgradeNote', {
                          existingLevel: t(`bots:grants.levels.${existingFolderLevel}`),
                          targetLevel: effectiveLevelWord,
                        })
                      : t('bots:targetAccess.migrateFolderSameLevelNote', {
                          existingLevel: t(`bots:grants.levels.${existingFolderLevel}`),
                        })}
                  </p>
                )}
                {!unregisterOnly && !requested && (
                  <div
                    ref={picksRef}
                    className="ks-bot-access__picks"
                    style={picksExpanded ? { maxHeight: 'none', overflowY: 'visible' } : undefined}
                  >
                    <label className="ks-bot-access__pick">
                      <Checkbox
                        checked={whole}
                        disabled={busy}
                        onCheckedChange={(checked) => {
                          setHint(false)
                          setWhole(checked === true)
                        }}
                      />
                      <Icon icon={ComputerIcon} size={14} />
                      <span>{t('bots:grants.wholeComputer')}</span>
                      <small>{t('bots:grants.wholeComputerHint')}</small>
                    </label>
                    {!whole &&
                      entry.availableProjects.map((proj) => {
                        const key = normalizeBotProjectPath(proj.path, entry.platform)
                        const granted = existingKeys.has(key)
                        return (
                          <label
                            key={proj.path}
                            className="ks-bot-access__pick flex-wrap"
                            title={markHidden(proj.path)}
                          >
                            <Checkbox
                              checked={granted || selectedKeys.has(key)}
                              disabled={busy || granted}
                              onCheckedChange={() => toggleProject(proj.path)}
                            />
                            <Icon icon={Folder01Icon} size={14} />
                            <span>{markHidden(proj.name)}</span>
                            {granted && <small>{t('bots:grants.added')}</small>}
                            <small
                              dir="ltr"
                              className="w-full pl-6 font-mono whitespace-normal [overflow-wrap:anywhere]"
                            >
                              {markHidden(proj.path)}
                            </small>
                          </label>
                        )
                      })}
                  </div>
                )}
                {hasPicksList && (picksOverflow || picksExpanded) && (
                  <button
                    type="button"
                    className="ks-routine-rows__more w-fit"
                    aria-expanded={picksExpanded}
                    onClick={() => setPicksExpanded((prev) => !prev)}
                  >
                    {picksExpanded
                      ? t('session:routineChange.showLess')
                      : t('session:routineChange.showAll')}
                  </button>
                )}
                {!unregisterOnly && levels.length > 1 ? (
                  <>
                    <div className="ks-bot-access__level">
                      <span>
                        {t(
                          effectiveLevel !== level
                            ? 'bots:targetAccess.thisChoiceOf'
                            : inheritedByComputer
                              ? 'bots:targetAccess.effectiveLevelOf'
                              : 'bots:targetAccess.levelOf',
                        )}
                      </span>
                      <Dropdown
                        align="start"
                        items={levels.map((option) => ({
                          label: t(`bots:grants.levels.${option}`),
                          checked: option === level,
                          danger: option === 'full',
                          onSelect: () => setLevel(option),
                        }))}
                        trigger={({ open, toggle }) => (
                          <button
                            type="button"
                            data-danger={level === 'full' ? 'true' : undefined}
                            className={cn(
                              'ks-bot-access__levelbtn',
                              level === 'full' && 'font-semibold text-(--danger)!',
                            )}
                            aria-haspopup="menu"
                            aria-expanded={open}
                            aria-label={t(
                              effectiveLevel !== level
                                ? 'bots:targetAccess.thisChoiceOf'
                                : inheritedByComputer
                                  ? 'bots:targetAccess.effectiveLevelOf'
                                  : 'bots:targetAccess.levelOf',
                            )}
                            disabled={busy}
                            onClick={toggle}
                          >
                            {levelWord}
                            <Icon icon={ArrowDown01Icon} size={12} />
                          </button>
                        )}
                      />
                    </div>
                    {effectiveLevel !== level && (
                      <div className="ks-bot-access__level">
                        <span>
                          {t(
                            inheritedByComputer
                              ? 'bots:targetAccess.effectiveLevelOf'
                              : 'bots:targetAccess.levelOf',
                          )}
                        </span>
                        <b
                          data-danger={isFullLevel ? 'true' : undefined}
                          className={cn(isFullLevel && 'font-semibold text-(--danger)!')}
                        >
                          {effectiveLevelWord}
                        </b>
                      </div>
                    )}
                  </>
                ) : (
                  isFullLevel && (
                    <div className="ks-bot-access__level">
                      <b data-danger="true" className="font-semibold text-(--danger)!">
                        {effectiveLevelWord}
                      </b>
                    </div>
                  )
                )}
                {hint && (
                  <p className="ks-bot-access__hint">
                    {t(
                      unregisterOnly
                        ? 'bots:targetAccess.pickUnregisterHint'
                        : 'bots:targetAccess.pickHint',
                    )}
                  </p>
                )}
              </div>
            )}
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

function BotTargetAccessLine({ entry, className }: { entry: Entry; className?: string }) {
  const { t } = useTranslation(['bots', 'yuyu'])
  const botHome = useBotsStore((s) => s.homes[entry.botId] ?? null) ?? botHost(entry.botId)
  const hostName = markHidden(useResolvedHostLabel(entry.hostId, entry.hostName, botHome))
  const outcome = entry.outcome!

  if (outcome.decision === 'allow_once' || outcome.decision === 'allow_permanent') {
    const names =
      outcome.projectMode === 'all_projects'
        ? `${hostName} · ${t('targetAccess.wholeComputer')}`
        : outcome.projectPaths
            .map((path) => {
              const key = normalizeBotProjectPath(path, entry.platform)
              return (
                entry.availableProjects.find(
                  (proj) => normalizeBotProjectPath(proj.path, entry.platform) === key,
                )?.name ??
                (entry.requestedProjectPath === path ? entry.requestedProjectName : null) ??
                path.split(/[\\/]/).filter(Boolean).at(-1) ??
                path
              )
            })
            .join(', ')
    const receipt = botTargetAccessReceipt(entry, outcome)
    const level = receipt.level
      ? t(`grants.levels.${receipt.level}`)
      : t('yuyu:botGrantLevelUnknown')
    if (outcome.registrationIncomplete) {
      const status = outcome.registrationStatus
      const name = markHidden(names)
      const message = status?.archived
        ? t('targetAccess.registrationArchived', { name })
        : status?.availableLevel
          ? t('targetAccess.registrationAvailable', {
              name,
              level: t(`grants.levels.${status.availableLevel}`),
            })
          : status
            ? t('targetAccess.registrationUnavailable', { name, level })
            : t('targetAccess.registrationIncomplete', { name, level })
      return (
        <div
          data-entry-id={entry.id}
          className={cn('ks-settings-line ks-settings-line--fail', className)}
        >
          <HugeiconsIcon
            icon={CancelCircleIcon}
            strokeWidth={1.9}
            aria-hidden
            className="size-3.5 shrink-0"
          />
          <span className="min-w-0 wrap-anywhere">{message}</span>
        </div>
      )
    }
    return (
      <div data-entry-id={entry.id} className={cn('ks-settings-line', className)}>
        <HugeiconsIcon
          icon={Tick02Icon}
          strokeWidth={1.9}
          aria-hidden
          className={cn(
            'size-3.5 shrink-0',
            outcome.decision === 'allow_permanent' && 'ks-settings-line__done',
          )}
        />
        <span className="min-w-0 truncate">
          <Trans
            t={t}
            i18nKey={
              outcome.decision === 'allow_permanent'
                ? outcome.unregisteredProjects
                  ? 'targetAccess.unregisteredLine'
                  : receipt.registered
                    ? 'targetAccess.promotedLine'
                    : receipt.migrated
                      ? 'targetAccess.migratedLine'
                      : 'targetAccess.addedLine'
                : 'targetAccess.onceLine'
            }
            values={{ name: names, level }}
            components={{ b: <b /> }}
          />
        </span>
      </div>
    )
  }

  const text = entry.unregisterProjectOnly
    ? outcome.decision === 'decline'
      ? t('targetAccess.notDoneUnregisterDeclined', { host: hostName })
      : outcome.decision === 'expired'
        ? t('targetAccess.notDoneUnregisterExpired', { host: hostName })
        : t('targetAccess.notDoneUnregisterEnded', { host: hostName })
    : outcome.decision === 'decline'
      ? t('targetAccess.notDoneDeclined', { host: hostName })
      : outcome.decision === 'expired'
        ? t('targetAccess.notDoneExpired', { host: hostName })
        : t('targetAccess.notDoneEnded', { host: hostName })
  return (
    <div data-entry-id={entry.id} className={cn('ks-settings-line', className)}>
      <HugeiconsIcon
        icon={CancelCircleIcon}
        strokeWidth={1.9}
        aria-hidden
        className="size-3.5 shrink-0"
      />
      <span className="min-w-0 truncate">{text}</span>
    </div>
  )
}

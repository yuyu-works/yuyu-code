// What a member reads before a task starts on their computer: what it says, whose usage it takes,
// what it can read, what it loads, and what the project gets to see. Nothing starts by itself.

import { useId, useState, type ReactNode } from 'react'
import {
  Alert02Icon,
  CpuIcon,
  GitBranchIcon,
  LaptopIcon,
  SecurityCheckIcon,
  StackStarIcon,
  Undo02Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import type { TeamIsolationRemedy } from '@shared/team-isolation'
import type { AgentId } from '@shared/thread'
import type {
  TeamTaskDetail,
  TeamTaskPermission,
  TeamTaskRunPreview,
  TeamTaskRunProblem,
} from '@shared/teams'
import { CopyAction, Segmented } from '@renderer/features/settings/controls'
import { useNow } from '@renderer/lib/use-now'
import { agentName } from '@renderer/stores/agents'
import { openSettings, openTeamProject, openTeamTasks } from '@renderer/stores/view'
import {
  Button,
  Head,
  Pill,
  SettingSelect,
  Skel,
  TeamCard,
  TeamIcon,
  TeamMarks,
  TeamPageLayout,
  TeamSideCard,
  Thing,
} from '../team-parts'
import { TaskActions } from './actions'
import { useAsked } from './asked'
import { KeptCopies } from './copies'
import { DeclineDialog } from './dialogs'
import {
  hostOf,
  isViewOnly,
  isWithin,
  lastGiven,
  mayGoOn,
  permissionOf,
  PERMISSIONS,
} from './model'
import {
  Banner,
  DockNote,
  Facts,
  ScopeNotices,
  TaskName,
  TaskNotices,
  TaskSheet,
  TaskWords,
  type TaskScope,
} from './parts'
import { useRunPreview, type RunChoice } from './preview'
import { stateText, taskTitle, viewOnlyText, whenText } from './say'
import { command, putRun, useRuns, useSending, useTaskStore } from './store'
import { failureText, useTaskText, type TaskTranslate } from './text'

/** The row that says what is in the way. Null where something other than a row does. */
const ROW_OF = {
  not_startable: null,
  needs_reconfirm: null,
  manual_only: null,
  computer_busy: null,
  repository_count: 'read',
  repository_unbound: 'read',
  repository_mismatch: 'read',
  base_commit_missing: 'read',
  repository_submodules: 'read',
  resources_unverified: 'load',
  resource_withdrawn: 'load',
  model_missing: 'cost',
  model_not_allowed: 'cost',
  permission_denied: 'allow',
} as const satisfies Record<TeamTaskRunProblem, 'cost' | 'read' | 'load' | 'allow' | null>

const ALLOW_TEXT = {
  read: 'accept.allowRead',
  write: 'accept.allowWrite',
  commands: 'accept.allowCommands',
} as const
const ALLOW_WORD = {
  read: 'accept.levelRead',
  write: 'accept.levelWrite',
  commands: 'accept.levelCommands',
} as const

/** What keeps this computer from running a task: another that runs here, or one that may go on. */
function useOtherRun(taskId: string) {
  const runs = useRuns()
  const runningId = runs?.find((run) => !run.endedAt && run.taskId !== taskId)?.taskId ?? null
  return { runningId, isStuck: runningId === null && !!runs?.some(mayGoOn) }
}

export function AcceptPage({ scope, detail }: { scope: TaskScope; detail: TeamTaskDetail }) {
  const t = useTaskText()
  const now = useNow()
  const { team, project, lead, names } = scope
  const { task, content, allowed } = detail
  const { teamId, projectId } = task
  const { sending, failure, send, clear } = useSending()
  const declining = useAsked<null>()
  // Read only until the member says otherwise, whatever the task asks for.
  const [choice, setChoice] = useState<RunChoice>({ permission: 'read', model: null })
  const [seenVersion] = useState(task.contentVersion)

  const viewOnly = isViewOnly(team.summary, project, detail)
  const isReadable = content !== null && !task.lock
  const isOpen = isReadable && !viewOnly
  const { preview, of, error, checking, check } = useRunPreview(task, isOpen ? choice : null)
  const pick = (next: Partial<RunChoice>) => {
    clear()
    setChoice((prev) => ({ ...prev, ...next }))
  }

  const problems = preview?.problems ?? []
  const byHandOnly = problems.includes('manual_only') || preview?.support.supported === false
  const isBusy = problems.includes('computer_busy')
  const { isStuck } = useOtherRun(task.taskId)
  // What was found on this computer stays on the page while the connection is gone.
  const showsHow = isReadable && (isOpen || preview !== null)
  const canRun = isOpen && !byHandOnly && allowed.includes('run')
  const isReady = preview !== null && problems.length === 0 && error === null && !checking
  const canTakeByHand = isOpen && allowed.includes('start_manual')

  const given = lastGiven(detail)
  const by = given?.by ?? task.creator
  const returned = detail.deliveries.findLast((d) => d.review?.verdict === 'returned')?.review
  const isReturned = task.latestDelivery?.status === 'returned'
  const editor = detail.steps.findLast((step) => step.action === 'update_content')?.by
  const back = () => openTeamTasks(teamId, { projectId })

  const start = async () => {
    if (!preview) return
    const { previewId } = preview
    const result = await send('run', () => command(task, 'startRun', { previewId }))
    if (result.ok) putRun(result.data)
    else if (['preview_outdated', 'run_blocked', 'computer_busy'].includes(result.code)) check()
  }
  const byHand = (
    <Button
      size="md"
      variant={byHandOnly ? 'primary' : 'secondary'}
      disabled={!canTakeByHand}
      loading={sending === 'manual'}
      onClick={() => void send('manual', () => command(task, 'startManual', {}))}
    >
      {t('accept.manual')}
    </Button>
  )

  return (
    <TaskSheet>
      <div className="yy-task-page h-full">
        <TeamPageLayout
          backLabel={t('board.title')}
          onBack={back}
          title={<TaskName task={task} turn="take" />}
          state={stateText(t, task, 'take')}
          actions={<TaskActions scope={scope} detail={detail} />}
          notice={
            <>
              <ScopeNotices team={team} project={project} read={detail} />
              <TaskNotices detail={detail} lead={lead} />
              {isReturned && (
                <Banner
                  icon={Undo02Icon}
                  tone="warn"
                  title={t('accept.returnedTitle', {
                    name: names.startName(returned?.by ?? task.reviewer ?? by),
                  })}
                >
                  {returned?.comment && <q className="yy-task-quote">{returned.comment}</q>}
                  {t('accept.returnedBody')}
                </Banner>
              )}
              {task.contentVersion !== seenVersion && editor && (
                <Banner tone="warn">
                  {t('accept.changedTitle', { name: names.startName(editor) })}
                </Banner>
              )}
            </>
          }
          aside={
            <>
              <TeamSideCard title={t('task.from')}>
                <Facts
                  items={[
                    [t('task.server'), team.summary.instanceName],
                    [t('task.team'), team.summary.name],
                    [t('task.project'), project.name ?? project.code],
                    given?.action === 'claim'
                      ? [t('task.assignedBy'), t('task.claimedOwn')]
                      : [
                          t('task.assignedBy'),
                          t('task.byAt', {
                            name: names.startName(by),
                            time: whenText(given?.at ?? task.createdAt, now),
                          }),
                        ],
                    [
                      t('task.reviewer'),
                      task.reviewer ? names.startName(task.reviewer) : t('task.anyLead'),
                    ],
                  ]}
                />
              </TeamSideCard>
              {showsHow && !byHandOnly && (
                <TeamSideCard title={t('accept.notLoadedTitle')}>
                  <TeamMarks
                    items={[
                      { kind: 'no', text: t('accept.notLoaded1') },
                      { kind: 'no', text: t('accept.notLoaded2') },
                      { kind: 'no', text: t('accept.notLoaded3') },
                    ]}
                  />
                </TeamSideCard>
              )}
            </>
          }
          dock={
            <>
              <DockNote failure={failure}>
                {!canTakeByHand
                  ? viewOnlyText(t, team, detail)
                  : isBusy
                    ? t(isStuck ? 'accept.stuckTitle' : 'accept.busyTitle')
                    : canRun && !checking && (error || problems.length > 0)
                      ? t('errors.run_blocked')
                      : t('accept.privacy', { name: names.startName(by) })}
              </DockNote>
              <span className="yy-team-dock-actions">
                <Button
                  size="md"
                  variant="ghost"
                  disabled={!allowed.includes('reject')}
                  onClick={() => declining.ask(null)}
                >
                  {t('accept.decline')}
                </Button>
                <Button size="md" variant="ghost" onClick={back}>
                  {t('accept.later')}
                </Button>
                {byHand}
                {!byHandOnly && (
                  <Button
                    size="md"
                    disabled={!canRun || !isReady}
                    loading={sending === 'run'}
                    icon={<TeamIcon icon={LaptopIcon} size={14} />}
                    onClick={() => void start()}
                  >
                    {t('accept.run')}
                  </Button>
                )}
              </span>
            </>
          }
        >
          <Head title={t('make.head')} />
          <TeamCard>
            <TaskWords detail={detail} />
          </TeamCard>

          {showsHow && (
            <>
              <Head title={t(byHandOnly ? 'accept.byHandHead' : 'accept.head')} />
              {error && (
                <Banner
                  icon={Alert02Icon}
                  tone="warn"
                  title={t('accept.checkFailed')}
                  action={<Again checking={checking} onClick={check} />}
                >
                  {failureText(t, { code: error })}
                </Banner>
              )}
              {!preview || !of ? (
                !error && (
                  <TeamCard>
                    <Checking label={t('accept.checking')} />
                  </TeamCard>
                )
              ) : byHandOnly ? (
                <ByHand support={preview.support} checking={checking} onCheck={check} />
              ) : (
                <HowItRuns
                  preview={preview}
                  of={of}
                  choice={choice}
                  checking={checking}
                  isOff={viewOnly}
                  creator={names.name(task.creator)}
                  onPick={pick}
                  onCheck={check}
                  onLink={() => openTeamProject(teamId, projectId)}
                />
              )}
            </>
          )}
          <KeptCopies task={task} />
        </TeamPageLayout>
      </div>
      {declining.asked && (
        <DeclineDialog
          key={declining.asked.key}
          task={task}
          from={names.startName(by)}
          open={declining.asked.open}
          onClose={declining.close}
        />
      )}
    </TaskSheet>
  )
}

function Again({
  checking,
  disabled,
  onClick,
}: {
  checking: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const t = useTaskText()
  return (
    <Button size="md" variant="secondary" loading={checking} disabled={disabled} onClick={onClick}>
      {t('accept.checkAgain')}
    </Button>
  )
}

function Checking({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label}>
      {[180, 220, 200, 160].map((width) => (
        <div key={width} className="k-row">
          <div className="ui-sg-row">
            <span className="grid gap-2">
              <Skel width={width} />
              <Skel width={width + 160} />
            </span>
          </div>
        </div>
      ))}
    </div>
  )
}

/** One thing about how it runs here. What stands in its way turns it red and says what to do. */
function FactRow({
  icon,
  bad,
  title,
  note,
  children,
  under,
}: {
  icon: IconSvgElement
  bad?: boolean
  title: string
  note: ReactNode
  children?: ReactNode
  under?: ReactNode
}) {
  return (
    <div className="k-row yy-task-fact-row" data-tone={bad ? 'bad' : undefined}>
      <div className="ui-sg-row">
        <Thing
          mark={<TeamIcon icon={bad ? Alert02Icon : icon} size={18} />}
          name={<span className="k-name">{title}</span>}
        >
          <small data-wrap="">{note}</small>
        </Thing>
        {children && <span className="ui-sg-control">{children}</span>}
      </div>
      {under}
    </div>
  )
}

function byHandReason({
  platform,
  reasonCode,
  sandboxBackend,
  remedy,
}: TeamTaskRunPreview['support']) {
  if (reasonCode === 'policy_denied' || reasonCode === 'model_destination_not_allowed') {
    return 'accept.manualPolicy'
  }
  if (platform !== 'linux') return 'accept.manualBody'
  if (remedy) return 'accept.manualAdmin'
  // With a sandbox that works, it is Pi or Node.js that is missing.
  return reasonCode === 'sandbox_unavailable' && sandboxBackend === 'none'
    ? 'accept.manualBlocked'
    : 'accept.manualLinux'
}

/** This computer cannot keep a task apart from the member's own things, so nothing runs here. */
function ByHand({
  support,
  checking,
  onCheck,
}: {
  support: TeamTaskRunPreview['support']
  checking: boolean
  onCheck: () => void
}) {
  const t = useTaskText()
  const remedyId = useId()
  const [showsRemedy, setShowsRemedy] = useState(false)
  const { remedy } = support
  return (
    <TeamCard>
      <FactRow
        icon={LaptopIcon}
        title={t('accept.manualTitle')}
        note={t(byHandReason(support))}
        under={
          remedy &&
          showsRemedy && (
            <Remedy id={remedyId} remedy={remedy} checking={checking} onCheck={onCheck} />
          )
        }
      >
        {remedy && (
          <Button
            size="md"
            variant="secondary"
            aria-expanded={showsRemedy}
            aria-controls={remedyId}
            onClick={() => setShowsRemedy(!showsRemedy)}
          >
            {t(showsRemedy ? 'accept.loadHide' : 'accept.adminShow')}
          </Button>
        )}
      </FactRow>
      <div className="k-row">
        <div className="yy-team-marks-card">
          <TeamMarks
            items={[
              { kind: 'ok', text: t('accept.manualCost') },
              { kind: 'ok', text: t('accept.manualRead') },
              { kind: 'ok', text: t('accept.manualSend') },
            ]}
          />
        </div>
      </div>
    </TeamCard>
  )
}

/**
 * What an administrator runs, as the host names it. Each is copied by itself: apt asks before it
 * installs, and would take a line that was pasted with it for the answer.
 */
function Remedy({
  id,
  remedy: { commands, affects },
  checking,
  onCheck,
}: {
  id: string
  remedy: TeamIsolationRemedy
  checking: boolean
  onCheck: () => void
}) {
  const t = useTaskText()
  const hasSteps = commands.length > 1
  return (
    <div id={id} className="yy-task-admin">
      <p>{t(hasSteps ? 'accept.adminBodySteps' : 'accept.adminBody')}</p>
      {affects === 'whole_computer' && (
        <p className="yy-task-admin__affects">{t('accept.adminAffects')}</p>
      )}
      <ol>
        {commands.map((line, index) => (
          <li key={line}>
            {hasSteps && (
              <span className="yy-team-steps__num" aria-hidden="true">
                {index + 1}
              </span>
            )}
            <div className="yy-team-code-box">
              <pre data-selectable="">{line}</pre>
              <CopyAction
                text={line}
                label={
                  hasSteps ? t('accept.adminCopyStep', { step: index + 1 }) : t('accept.adminCopy')
                }
              />
            </div>
          </li>
        ))}
      </ol>
      <div className="yy-task-admin__after">
        <p>{t('accept.adminAfter')}</p>
        <Again checking={checking} onClick={onCheck} />
      </div>
    </div>
  )
}

/** `isChecked`: the preview's problems are about the model that is picked now. */
function costRow(
  t: TaskTranslate,
  { problems, models, support }: TeamTaskRunPreview,
  picked: RunChoice['model'],
  isChecked: boolean,
): { title: string; note: string; bad: boolean } {
  const provider = models.find((m) => m.providerId === picked?.providerId)
  const host = provider ? hostOf(provider.origin) : ''
  if (isChecked && problems.includes('model_not_allowed') && provider) {
    return { title: t('accept.modelNotAllowed', { host }), note: t('accept.costPick'), bad: true }
  }
  if (isChecked && problems.includes('model_missing')) {
    return models.some((m) => !m.unavailable)
      ? { title: t('accept.costTitle'), note: t('accept.costPick'), bad: false }
      : { title: t('accept.modelNone'), note: t('accept.modelNoneBody'), bad: true }
  }
  return {
    title: t('accept.costTitle'),
    note: t('accept.costBody', { agent: agentName(support.harnessId as AgentId), host }),
    bad: false,
  }
}

function readRow(
  t: TaskTranslate,
  { problems, repository }: TeamTaskRunPreview,
  creator: string,
): { title: string; note: string; fix: 'link' | 'check' | null } {
  if (problems.includes('repository_count') || !repository) {
    return {
      title: t('accept.repoCount'),
      note: t('accept.repoCountBody', { name: creator }),
      fix: null,
    }
  }
  if (problems.includes('repository_unbound')) {
    return { title: t('accept.repoUnbound'), note: t('accept.repoUnboundBody'), fix: 'link' }
  }
  if (problems.includes('repository_mismatch')) {
    return { title: t('accept.repoMismatch'), note: t('accept.repoUnboundBody'), fix: 'link' }
  }
  const { branch, baseCommit } = repository
  const from = { branch, sha: baseCommit.slice(0, 7) }
  if (problems.includes('base_commit_missing')) {
    return {
      title: t('accept.commitMissing', from),
      note: t('accept.commitMissingBody'),
      fix: 'check',
    }
  }
  if (problems.includes('repository_submodules')) {
    return { title: t('accept.submodules'), note: t('accept.submodulesBody'), fix: null }
  }
  return { title: t('accept.readTitle'), note: t('accept.readBody', from), fix: null }
}

function loadRow(
  t: TaskTranslate,
  { problems, resources, manifest }: TeamTaskRunPreview,
): { title: string; note: string } {
  if (problems.includes('resource_withdrawn')) {
    return { title: t('accept.resourceWithdrawn'), note: t('accept.resourceWithdrawnBody') }
  }
  if (problems.includes('resources_unverified')) {
    return { title: t('accept.resourcesUnverified'), note: t('accept.resourcesUnverifiedBody') }
  }
  const files = manifest?.repository.repoInstructions.length ?? 0
  const note = t('accept.loadBody')
  return {
    title: resources.length
      ? t('accept.loadTitle', { count: resources.length })
      : t('accept.loadNone'),
    note: files
      ? t('task.both', { first: t('accept.loadFiles', { count: files }), second: note })
      : note,
  }
}

function modelKey(model: RunChoice['model']): string {
  return model ? `${model.providerId}\n${model.modelId}` : ''
}

function HowItRuns({
  preview,
  of,
  choice,
  checking,
  isOff,
  creator,
  onPick,
  onCheck,
  onLink,
}: {
  preview: TeamTaskRunPreview
  /** The choice that preview is of. */
  of: RunChoice
  choice: RunChoice
  checking: boolean
  /** Nothing can be asked now, so this is what the last check found. */
  isOff: boolean
  creator: string
  onPick: (next: Partial<RunChoice>) => void
  onCheck: () => void
  onLink: () => void
}) {
  const t = useTaskText()
  const loadsId = useId()
  const [showsLoads, setShowsLoads] = useState(false)
  const { problems, repository, resources, models, manifest, permission } = preview
  const isIn = (row: 'read' | 'load') => problems.some((problem) => ROW_OF[problem] === row)

  // What was found for another choice says nothing about this one.
  const isModelChecked = modelKey(of.model) === modelKey(choice.model)
  const isLevelChecked = of.permission === choice.permission
  const picked = choice.model ?? preview.model
  const cost = costRow(t, preview, picked, isModelChecked)
  const read = readRow(t, preview, creator)
  const load = loadRow(t, preview)
  const files = manifest?.repository.repoInstructions ?? []
  const most = permission.requested
  const left = permissionOf(permission.effective)
  const again = <Again checking={checking} disabled={isOff} onClick={onCheck} />
  const isDenied = isLevelChecked && problems.includes('permission_denied')
  const { runningId, isStuck } = useOtherRun(preview.taskId)
  const busyWith = useTaskStore((s) => {
    if (!runningId) return null
    for (const { data } of Object.values(s.open)) {
      const one = data?.tasks.find((task) => task.taskId === runningId)
      if (one) return taskTitle(t, one)
    }
    return null
  })

  return (
    <>
      {problems.includes('computer_busy') && (
        <Banner
          icon={LaptopIcon}
          tone="warn"
          title={
            isStuck
              ? t('accept.stuckTitle')
              : busyWith
                ? t('accept.busyTitleOf', { title: busyWith })
                : t('accept.busyTitle')
          }
          action={!isStuck && again}
        >
          {t(isStuck ? 'accept.stuckBody' : 'accept.busyBody')}
        </Banner>
      )}
      <TeamCard>
        <FactRow icon={CpuIcon} bad={cost.bad} title={cost.title} note={cost.note}>
          {models.some((m) => !m.unavailable) ? (
            <SettingSelect
              label={t('accept.model')}
              className="yy-task-model"
              disabled={isOff}
              value={modelKey(picked)}
              placeholder={t('accept.model')}
              options={models.flatMap((m, i) =>
                (m.unavailable ? m.modelIds.slice(0, 1) : m.modelIds).map((modelId, j) => ({
                  value: modelKey({ providerId: m.providerId, modelId }),
                  label: m.unavailable ? m.name : modelId,
                  hint: m.unavailable
                    ? t(
                        (
                          {
                            not_allowed: 'accept.modelNotAllowedShort',
                            no_key: 'accept.modelNoKey',
                            unsupported: 'accept.modelUnsupported',
                          } as const
                        )[m.unavailable],
                      )
                    : `${m.name} · ${hostOf(m.origin)}`,
                  disabled: m.unavailable !== null,
                  divider: i > 0 && j === 0,
                })),
              )}
              onChange={(next) => {
                const [providerId = '', modelId = ''] = next.split('\n')
                onPick({ model: { providerId, modelId } })
              }}
            />
          ) : (
            <>
              <Button size="md" variant="secondary" onClick={() => openSettings('providers')}>
                {t('accept.modelSettings')}
              </Button>
              {again}
            </>
          )}
        </FactRow>

        <FactRow
          icon={GitBranchIcon}
          bad={isIn('read')}
          title={read.title}
          note={
            <>
              {read.note}
              {repository?.binding && read.fix !== 'link' && (
                <span className="block">
                  {t('accept.readFolder', { path: repository.binding.localPath })}
                </span>
              )}
            </>
          }
        >
          {read.fix === 'link' ? (
            <Button size="md" variant="secondary" onClick={onLink}>
              {t('accept.repoLink')}
            </Button>
          ) : read.fix === 'check' ? (
            again
          ) : (
            !isIn('read') && <Pill tone="success">{t('accept.readMatches')}</Pill>
          )}
        </FactRow>

        <FactRow
          icon={StackStarIcon}
          bad={isIn('load')}
          title={load.title}
          note={load.note}
          under={
            showsLoads &&
            !isIn('load') && (
              <ul id={loadsId} className="yy-task-loads">
                {resources.map((r) => (
                  <li key={r.resourceId}>
                    {r.name}
                    <small>
                      {t('accept.versionOf', {
                        kind: t(r.kind === 'skill' ? 'accept.skill' : 'accept.prompt'),
                        version: r.version,
                      })}
                      {r.newerVersion !== null &&
                        ` · ${t('accept.newer', { version: r.newerVersion })}`}
                    </small>
                  </li>
                ))}
                {files.map(({ path }) => (
                  <li key={path}>
                    {path}
                    <small>{t('accept.repoFile')}</small>
                  </li>
                ))}
              </ul>
            )
          }
        >
          {isIn('load')
            ? again
            : resources.length + files.length > 0 && (
                <Button
                  size="md"
                  variant="secondary"
                  aria-expanded={showsLoads}
                  aria-controls={loadsId}
                  onClick={() => setShowsLoads(!showsLoads)}
                >
                  {t(showsLoads ? 'accept.loadHide' : 'accept.loadShow')}
                </Button>
              )}
        </FactRow>

        <FactRow
          icon={SecurityCheckIcon}
          bad={isDenied}
          title={t(isDenied ? 'accept.permissionDenied' : 'accept.allowTitle')}
          note={
            <>
              {most === 'commands'
                ? t(ALLOW_TEXT[choice.permission])
                : t('task.both', {
                    first: t(ALLOW_TEXT[choice.permission]),
                    second: t('accept.allowCapped', { level: t(ALLOW_WORD[most]) }),
                  })}
              {isLevelChecked && !isWithin(choice.permission, left) && (
                <span className="block">
                  {t('accept.allowLess', { level: t(ALLOW_WORD[left]) })}
                </span>
              )}
            </>
          }
        >
          <Segmented<TeamTaskPermission>
            label={t('accept.allowTitle')}
            disabled={isOff}
            value={choice.permission}
            options={PERMISSIONS.map((level) => ({
              value: level,
              label: t(ALLOW_WORD[level]),
              disabled: !isWithin(level, most),
            }))}
            onChange={(next) => onPick({ permission: next })}
          />
        </FactRow>

        <FactRow icon={ViewIcon} title={t('accept.sendTitle')} note={t('accept.sendBody')}>
          <Pill>{t('accept.sendBadge')}</Pill>
        </FactRow>
      </TeamCard>
    </>
  )
}

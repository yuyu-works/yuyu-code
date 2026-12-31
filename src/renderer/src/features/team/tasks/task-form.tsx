// Writing a new task, or changing what one says. What was typed stays until it is sent.

import { useEffect, useId, useRef, type ReactNode } from 'react'
import {
  InboxIcon,
  LaptopIcon,
  PencilEdit02Icon,
  Task01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import {
  TEAM_TASK_DEFAULT_PRIORITY,
  TEAM_TASK_LIMITS,
  TEAM_TASK_PRIORITIES,
  type LocalRepoBindingRecord,
  type TeamProjectSummary,
  type TeamTaskContent,
  type TeamTaskDetail,
  type TeamTaskRepository,
  type TeamTaskSummary,
} from '@shared/teams'
import { toast } from '@renderer/components/ui/toast'
import { Segmented } from '@renderer/features/settings/controls'
import { openTeamProject, openTeamResources, openTeamTasks } from '@renderer/stores/view'
import {
  Button,
  Head,
  SetInput,
  SettingSelect,
  TeamCard,
  TeamFace,
  TeamLine,
  TeamMarks,
  TeamPageLayout,
  TeamQuiet,
  TeamSideCard,
} from '../team-parts'
import { isFullCommit, isViewOnly, peopleOf, PERMISSIONS, utf8Bytes } from './model'
import {
  Banner,
  Commit,
  DockNote,
  PeopleList,
  ScopeNotices,
  TaskNotices,
  TaskSheet,
  type TaskScope,
} from './parts'
import { presenceWord, viewOnlyText } from './say'
import {
  command,
  createTask,
  keepTaskDraft,
  useLinkedFolder,
  useOpenTasks,
  usePresence,
  useSending,
  useTaskStore,
  type TaskDraft,
} from './store'
import { watchSubmission } from './submission'
import { useTaskText } from './text'

const NOBODY = ''

const PRIORITY_TEXT = { 1: 'make.p1', 2: 'make.p2', 3: 'make.p3', 4: 'make.p4' } as const

interface Editing {
  task: TeamTaskSummary
  content: TeamTaskContent
}

function draftOf(editing: Editing | null): TaskDraft {
  const content = editing?.content
  return {
    title: content?.title ?? '',
    description: content?.description ?? '',
    acceptance: content?.acceptance ?? '',
    assigneeId: null,
    reviewerId: null,
    permission: content?.permission ?? 'commands',
    priority: editing?.task.priority ?? TEAM_TASK_DEFAULT_PRIORITY,
    base: editing?.task.contentVersion ?? null,
  }
}

/** Where a task starts: at the commit that the project's folder on this computer has. */
function startOf(
  { repo }: TeamProjectSummary,
  folder: LocalRepoBindingRecord | null,
): TeamTaskRepository[] {
  const baseCommit = folder?.status === 'bound' ? folder.baselineCommit : null
  const branch = folder?.detectedBranch ?? repo?.defaultBranch
  if (!repo || !branch || !baseCommit || !isFullCommit(baseCommit)) return []
  return [{ repoId: repo.repoId, branch, baseCommit }]
}

export function TaskForm({
  scope,
  detail,
  recoverFrom,
}: {
  scope: TaskScope
  detail: TeamTaskDetail | null
  recoverFrom?: string
}) {
  const t = useTaskText()
  const { team, project, lead, names } = scope
  const { teamId, projectId } = project
  const editing: Editing | null = detail?.content
    ? { task: detail.task, content: detail.content }
    : null
  const draftId = editing
    ? editing.task.taskId
    : recoverFrom
      ? 'recovery:' + recoverFrom
      : projectId
  const saved = draftOf(editing)
  const stored = useTaskStore((s) => s.taskDrafts[draftId])
  const draft = stored ?? saved
  const set = (change: Partial<TaskDraft>) => keepTaskDraft(draftId, { ...draft, ...change })
  const presence = usePresence(teamId, projectId)
  // What there is no task to tell of yet: whether the project can be changed now.
  const { data: list } = useOpenTasks(teamId, detail ? null : projectId)
  const read = detail ?? list
  const { sending, failure, send, clear } = useSending()
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => nameRef.current?.focus(), [])

  const back = () =>
    openTeamTasks(teamId, { projectId, ...(editing ? { taskId: editing.task.taskId } : {}) })

  const title = draft.title.trim()
  const description = draft.description.trim()
  const acceptance = draft.acceptance.trim()
  const people = peopleOf(team, project)
  // Somebody picked may have left the project since.
  const assignee = lead ? people.find((p) => p.accountId === draft.assigneeId) : undefined
  const reviewer = lead ? people.find((p) => p.accountId === draft.reviewerId) : undefined

  const { repo } = project
  const folder = useLinkedFolder(project, sending !== null || failure?.code === 'unconfirmed')
  // A task that was written before the folder was linked gets its repository with the next change.
  const from = editing?.content.repositories ?? []
  const repositories = draft.repositories ?? (from.length > 0 ? from : startOf(project, folder))

  const tooLong = (
    [
      ['make.name', title, TEAM_TASK_LIMITS.title],
      ['make.ask', description, TEAM_TASK_LIMITS.description],
      ['make.doneWhen', acceptance, TEAM_TASK_LIMITS.acceptance],
    ] as const
  ).find(([, text, most]) => utf8Bytes(text) > most)
  const isUnchanged =
    editing !== null &&
    title === saved.title.trim() &&
    description === saved.description.trim() &&
    acceptance === saved.acceptance.trim() &&
    draft.permission === saved.permission &&
    draft.priority === saved.priority &&
    repositories.length === from.length
  const missing = !title
    ? t('make.needsName')
    : !description
      ? t('make.needsAsk')
      : tooLong
        ? t('make.tooLong', { field: t(tooLong[0]) })
        : isUnchanged
          ? t('make.unchanged')
          : null
  const blocked =
    isViewOnly(team.summary, project, read) ||
    (detail !== null && !detail.allowed.includes('update_content'))
  // Somebody else changed the task since this change of it began, and saving would undo that.
  const rival =
    editing && draft.base !== editing.task.contentVersion
      ? (detail?.steps.findLast((step) => step.action === 'update_content')?.by ??
        editing.task.creator)
      : null

  const submit = async () => {
    const content: TeamTaskContent = {
      title,
      description,
      acceptance: acceptance || null,
      repositories,
      permission: draft.permission,
      resourcesVersion: editing?.content.resourcesVersion ?? null,
      relatedTaskId: editing?.content.relatedTaskId ?? null,
    }
    const pending = watchSubmission(team.summary, {
      page: editing ? 'edit' : 'new',
      projectId,
      taskId: editing?.task.taskId,
      draft: stored,
      draftId,
    })
    try {
      if (!pending.isMine()) return
      const result = await send('save', () =>
        editing
          ? command(editing.task, 'updateContent', { content, priority: draft.priority })
          : createTask({
              teamId,
              projectId,
              content,
              priority: draft.priority,
              ...(lead
                ? {
                    assigneeId: assignee?.accountId ?? null,
                    reviewerId: reviewer?.accountId ?? null,
                  }
                : {}),
            }),
      )
      if (!result.ok || !pending.isMine()) return
      const taskId = result.data.task.taskId
      const open = () => {
        if (pending.isMine()) openTeamTasks(teamId, { projectId, taskId })
      }
      // A reopened form shares the sent draft, but the new visit owns its navigation.
      const unchanged = pending.unchanged
      if (unchanged) keepTaskDraft(draftId, null)
      if (unchanged && pending.stayed) {
        open()
      } else {
        toast(t(editing ? 'make.updated' : 'make.created'), {
          label: t('make.viewTask'),
          onClick: open,
        })
      }
    } finally {
      pending.stop()
    }
  }

  const resources = team.resources.filter(
    (r) =>
      r.active &&
      !r.withdrawn &&
      (r.scope === 'project'
        ? r.projectId === projectId
        : (r.activeProjectIds?.includes(projectId) ?? false)),
  )

  return (
    <TaskSheet>
      <div className="yy-task-page h-full">
        <TeamPageLayout
          backLabel={t(editing ? 'task.facts' : 'board.title')}
          onBack={back}
          glyph={editing ? PencilEdit02Icon : Task01Icon}
          title={t(editing ? 'make.titleEdit' : lead ? 'make.titleNew' : 'make.titleNewMember')}
          state={isUnchanged ? undefined : t(editing ? 'make.draftEdit' : 'make.draft')}
          notice={
            <>
              <ScopeNotices team={team} project={project} read={read} />
              {detail && <TaskNotices detail={detail} lead={lead} />}
              {rival && !blocked && (
                <Banner
                  tone="warn"
                  title={t('make.changedTitle', { name: names.startName(rival) })}
                  action={
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        clear()
                        keepTaskDraft(draftId, null)
                        nameRef.current?.focus()
                      }}
                    >
                      {t('make.changedTake')}
                    </Button>
                  }
                >
                  {t('make.changedBody')}
                </Banner>
              )}
              {detail && blocked && !isViewOnly(team.summary, project, detail) && (
                <Banner title={t(lead ? 'make.startedTitle' : 'make.leadOnlyTitle')}>
                  {lead && t('make.startedBody')}
                </Banner>
              )}
            </>
          }
          aside={
            <>
              {!editing && (
                <TeamSideCard title={t(assignee ? 'make.afterTitle' : 'make.afterTitleOpen')}>
                  <TeamMarks
                    items={[
                      {
                        kind: 'info',
                        glyph: InboxIcon,
                        text: t(assignee ? 'make.afterAssigned' : 'make.afterOpen'),
                        note: t(assignee ? 'make.afterAssignedNote' : 'make.afterOpenNote'),
                      },
                      {
                        kind: 'info',
                        glyph: LaptopIcon,
                        text: t('make.afterCheck'),
                        note: t('make.afterCheckNote'),
                      },
                      {
                        kind: 'info',
                        glyph: Tick02Icon,
                        text: t('make.afterReview'),
                        note: t('make.afterReviewNote'),
                      },
                    ]}
                  />
                </TeamSideCard>
              )}
              <TeamSideCard title={t('make.people')} note={t('make.peopleNote')}>
                <PeopleList
                  items={people.map((person) => {
                    const { text, tone } = presenceWord(t, presence, person.accountId)
                    return { id: person.accountId, name: names.startName(person), word: text, tone }
                  })}
                />
              </TeamSideCard>
            </>
          }
          dock={
            <>
              <DockNote
                failure={failure}
                // What was typed here is still here, unlike on a page that shows the new version.
                reason={failure?.code === 'task_changed' ? t('make.changedSave') : undefined}
              >
                {blocked
                  ? viewOnlyText(t, team, read)
                  : (missing ??
                    t(
                      editing ? 'make.readyEdit' : assignee ? 'make.ready' : 'make.readyUnclaimed',
                    ))}
              </DockNote>
              <span className="yy-team-dock-actions">
                <Button size="md" variant="secondary" onClick={back}>
                  {t('make.cancel')}
                </Button>
                <Button
                  size="md"
                  loading={sending !== null}
                  disabled={blocked || missing !== null}
                  onClick={() => void submit()}
                >
                  {editing
                    ? t('make.save')
                    : assignee
                      ? t('make.assignTo', { name: names.name(assignee) })
                      : t('make.addUnclaimed')}
                </Button>
              </span>
            </>
          }
        >
          <Head title={t('make.head')} />
          <TeamCard className="yy-task-form">
            <Field label={t('make.name')}>
              {(id) => (
                <SetInput
                  ref={nameRef}
                  id={id}
                  type="text"
                  className="yy-task-wide"
                  placeholder={t('make.nameHint')}
                  value={draft.title}
                  onChange={(event) => set({ title: event.target.value })}
                />
              )}
            </Field>
            <Field label={t('make.ask')} hint={t('make.askHint')}>
              {(id) => (
                <textarea
                  id={id}
                  className="k-prompt__textarea"
                  value={draft.description}
                  onChange={(event) => set({ description: event.target.value })}
                />
              )}
            </Field>
            <Field label={t('make.doneWhen')} hint={t('make.doneWhenHint')}>
              {(id) => (
                <textarea
                  id={id}
                  className="k-prompt__textarea yy-task-wide-text"
                  value={draft.acceptance}
                  onChange={(event) => set({ acceptance: event.target.value })}
                />
              )}
            </Field>
          </TeamCard>

          {!editing && (
            <>
              <Head title={t('make.whoHead')} />
              <TeamCard>
                {lead ? (
                  <>
                    <TeamLine title={t('make.assignee')} note={t('make.assigneeHint')}>
                      <SettingSelect
                        label={t('make.assignee')}
                        value={assignee?.accountId ?? NOBODY}
                        options={[
                          ...people.map((person) => ({
                            value: person.accountId,
                            label: names.startName(person),
                            icon: <TeamFace name={names.startName(person)} size={16} />,
                            hint: presenceWord(t, presence, person.accountId).text,
                          })),
                          { value: NOBODY, label: t('make.nobody'), divider: true },
                        ]}
                        onChange={(next) => set({ assigneeId: next || null })}
                      />
                    </TeamLine>
                    <TeamLine title={t('make.reviewer')}>
                      <SettingSelect
                        label={t('make.reviewer')}
                        value={reviewer?.accountId ?? NOBODY}
                        options={[
                          { value: NOBODY, label: t('make.anyLead') },
                          ...people.map((person) => ({
                            value: person.accountId,
                            label: names.startName(person),
                            icon: <TeamFace name={names.startName(person)} size={16} />,
                          })),
                        ]}
                        onChange={(next) => set({ reviewerId: next || null })}
                      />
                    </TeamLine>
                  </>
                ) : (
                  <TeamQuiet text={t('make.memberNote')} />
                )}
              </TeamCard>
            </>
          )}

          <Head title={t('make.withHead')} />
          <TeamCard>
            <TeamLine
              title={t('make.repo')}
              note={
                repositories[0]
                  ? (repo?.displayName ?? project.code)
                  : repo
                    ? t('make.repoUnlinked')
                    : t('make.repoNone')
              }
            >
              {repositories[0] ? (
                <Commit branch={repositories[0].branch} sha={repositories[0].baseCommit} />
              ) : (
                repo && (
                  <Button
                    size="md"
                    variant="secondary"
                    onClick={() => openTeamProject(teamId, projectId)}
                  >
                    {t('make.repoLink')}
                  </Button>
                )
              )}
            </TeamLine>
            <TeamLine
              title={t('make.resources')}
              note={
                resources.length > 0
                  ? resources
                      .map((r) => t('make.version', { name: r.name, version: r.version }))
                      .join(' · ')
                  : t(
                      project.activeResourcesCount > 0
                        ? 'make.resourcesUnread'
                        : 'make.resourcesNone',
                    )
              }
            >
              {lead && (
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => openTeamResources(teamId, projectId)}
                >
                  {t('make.resourcesChange')}
                </Button>
              )}
            </TeamLine>
            <TeamLine title={t('make.limit')} note={t('make.limitHint')}>
              <SettingSelect
                label={t('make.limit')}
                value={draft.permission}
                options={PERMISSIONS.map((level) => ({ value: level, label: t(`make.${level}`) }))}
                onChange={(permission) => set({ permission })}
              />
            </TeamLine>
            <TeamLine title={t('make.priority')}>
              <Segmented
                label={t('make.priority')}
                value={draft.priority}
                options={TEAM_TASK_PRIORITIES.map((value) => ({
                  value,
                  label: t(PRIORITY_TEXT[value]),
                }))}
                onChange={(priority) => set({ priority })}
              />
            </TeamLine>
          </TeamCard>
        </TeamPageLayout>
      </div>
    </TaskSheet>
  )
}

function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className="k-prompt">
      <label htmlFor={id} className="ui-sg-label">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </label>
      {children(id)}
    </div>
  )
}

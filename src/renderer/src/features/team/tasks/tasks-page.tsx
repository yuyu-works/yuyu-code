// The tasks of a team: the list of a project, one task, or a new one.

import type { ReactNode } from 'react'
import { Task01Icon } from '@hugeicons/core-free-icons'
import { useTeamDetail, useTeamsStore } from '@renderer/stores/teams'
import { openTeamTasks, type TeamTasksPlace } from '@renderer/stores/view'
import { OwnDeviceGate } from '../own-device-card'
import { TeamConnectionNotice } from '../team-connection'
import { TeamCardSkeleton, TeamIcon, TeamPageLayout } from '../team-parts'
import { needsTeamDevice } from '../team-ui-model'
import { TaskBoard } from './board'
import { taskClient } from './client'
import { TaskSheet, type TaskScope } from './parts'
import { namesIn } from './people'
import { TaskForm } from './task-form'
import { Gone, TaskPage } from './task-page'
import { useTaskText } from './text'

interface Props {
  place: TeamTasksPlace & { teamId: string }
}

/** Somebody else who signs in starts anew: what was typed or opened here was not theirs. */
export default function TeamTasksPage({ place }: Props) {
  const account = useTeamDetail(place.teamId)?.summary.myAccountId
  return <Pages key={account} place={place} />
}

function Pages({ place }: Props) {
  const t = useTaskText()
  const { teamId, projectId, taskId, page } = place
  const isLoaded = useTeamsStore((s) => s.loaded)
  const team = useTeamDetail(teamId)
  const project = team?.projects.find((p) => p.projectId === projectId && p.myRole !== null)

  if (!team) {
    return (
      <Shell>
        {isLoaded ? (
          <Gone onBack={() => openTeamTasks(teamId)} />
        ) : (
          <div role="status" aria-label={t('board.reading')} className="grid gap-4 pt-4">
            <TeamCardSkeleton rows={2} />
            <TeamCardSkeleton rows={3} />
          </div>
        )}
      </Shell>
    )
  }
  if (needsTeamDevice(team.summary)) {
    return (
      <Shell>
        <TeamConnectionNotice summary={team.summary} showsSaved={false} />
        <OwnDeviceGate detail={team} />
      </Shell>
    )
  }
  if (!taskClient()) {
    return (
      <Shell>
        <div className="yy-task-empty">
          <TeamIcon icon={Task01Icon} size={22} />
          <b>{t('board.webNoneTitle')}</b>
          <span>{t('board.webNoneBody')}</span>
        </div>
      </Shell>
    )
  }
  if (!taskId && page !== 'new') return <TaskBoard team={team} projectId={projectId} />
  if (!project) {
    return (
      <Shell>
        <Gone onBack={() => openTeamTasks(teamId)} />
      </Shell>
    )
  }

  const scope: TaskScope = {
    team,
    project,
    lead: project.myRole === 'lead',
    names: namesIn(t, team, project),
  }
  return taskId ? (
    <TaskPage key={taskId} scope={scope} taskId={taskId} page={page} />
  ) : (
    <TaskForm
      key={place.recoverFrom ?? project.projectId}
      scope={scope}
      detail={null}
      recoverFrom={place.recoverFrom}
    />
  )
}

function Shell({ children }: { children: ReactNode }) {
  const t = useTaskText()
  return (
    <TaskSheet>
      <TeamPageLayout glyph={Task01Icon} title={t('board.title')}>
        {children}
      </TeamPageLayout>
    </TaskSheet>
  )
}

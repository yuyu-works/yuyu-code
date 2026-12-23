// Reviewing a result: what counts as done right above what was sent, and the two answers.

import { useNow } from '@renderer/lib/use-now'
import { openTeamTasks } from '@renderer/stores/view'
import type { TeamTaskDetail } from '@shared/teams'
import { Button, Head, TeamCard, TeamPageLayout } from '../team-parts'
import { TaskActions } from './actions'
import { useAsked } from './asked'
import { DeliveryCard, EarlierDeliveries } from './delivery'
import { ReturnDialog } from './dialogs'
import { TaskHistory } from './history'
import { isViewOnly } from './model'
import {
  DockNote,
  LongText,
  ScopeNotices,
  TaskFacts,
  TaskName,
  TaskNotices,
  TaskSheet,
  type TaskScope,
} from './parts'
import { deliveryNote, stateText, viewOnlyText } from './say'
import { command, useSending } from './store'
import { useTaskText } from './text'

export function ReviewPage({ scope, detail }: { scope: TaskScope; detail: TeamTaskDetail }) {
  const t = useTaskText()
  const now = useNow()
  const { team, project, lead, names } = scope
  const { task, content, deliveries, allowed } = detail
  const { sending, failure, send } = useSending()
  const returning = useAsked<null>()
  const delivery = deliveries.at(-1)
  const earlier = deliveries.slice(0, -1)
  const viewOnly = isViewOnly(team.summary, project, detail) || !allowed.includes('review')
  // Nobody answers for something they have not seen.
  const isUnread = !delivery?.content
  const isBlocked = isUnread || viewOnly

  return (
    <TaskSheet>
      <div className="yy-task-page h-full">
        <TeamPageLayout
          backLabel={t('board.title')}
          onBack={() => openTeamTasks(task.teamId, { projectId: task.projectId })}
          title={<TaskName task={task} turn="review" />}
          state={stateText(t, task, 'review')}
          actions={<TaskActions scope={scope} detail={detail} />}
          notice={
            <>
              <ScopeNotices team={team} project={project} read={detail} />
              <TaskNotices detail={detail} lead={lead} />
            </>
          }
          aside={<TaskFacts scope={scope} detail={detail} />}
          dock={
            <>
              <DockNote failure={failure}>
                {viewOnly
                  ? viewOnlyText(t, team, detail)
                  : t(isUnread ? 'review.unreadBody' : 'review.note')}
              </DockNote>
              <span className="yy-team-dock-actions">
                <Button
                  size="md"
                  variant="secondary"
                  disabled={isBlocked}
                  onClick={() => returning.ask(null)}
                >
                  {t('review.return')}
                </Button>
                <Button
                  size="md"
                  disabled={isBlocked}
                  loading={sending === 'accept'}
                  onClick={() =>
                    delivery &&
                    void send('accept', () =>
                      command(task, 'review', {
                        deliveryId: delivery.deliveryId,
                        verdict: 'accepted',
                      }),
                    )
                  }
                >
                  {t('review.accept')}
                </Button>
              </span>
            </>
          }
        >
          <Head title={t('task.doneWhen')} />
          <TeamCard>
            <div className="yy-task-words">
              {content?.acceptance ? (
                <LongText text={content.acceptance} />
              ) : (
                <span className="text-(--muted)">
                  {t(content ? 'task.noDoneWhen' : 'row.unreadable')}
                </span>
              )}
            </div>
          </TeamCard>
          {delivery && (
            <>
              <Head title={t('review.result')} note={deliveryNote(t, names, delivery, now)} />
              <DeliveryCard delivery={delivery} />
            </>
          )}
          {content && (
            <>
              <Head title={t('task.ask')} />
              <TeamCard>
                <div className="yy-task-words">
                  <LongText text={content.description} />
                </div>
              </TeamCard>
            </>
          )}
          {earlier.length > 0 && (
            <>
              <Head title={t('review.earlier')} />
              <EarlierDeliveries deliveries={earlier.toReversed()} names={names} now={now} />
            </>
          )}
          <Head title={t('task.history')} />
          <TaskHistory detail={detail} names={names} now={now} />
        </TeamPageLayout>
      </div>
      {returning.asked && delivery && (
        <ReturnDialog
          key={returning.asked.key}
          task={task}
          delivery={delivery}
          names={names}
          open={returning.asked.open}
          onClose={returning.close}
        />
      )}
    </TaskSheet>
  )
}

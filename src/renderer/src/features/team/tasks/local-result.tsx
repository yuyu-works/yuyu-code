// Only the member who ran this attempt reads its result. Nothing is shared automatically.

import type { TeamTaskLocalStep } from '@shared/teams'
import { clockTime } from '@renderer/lib/format'
import { Head, TeamCard, TeamCardSkeleton } from '../team-parts'
import { LongText, ReadFailed } from './parts'
import { ANSWERED, type useLocalResult } from './store'
import { useTaskText } from './text'

export function LocalResult({ run, attemptNo, result, again }: ReturnType<typeof useLocalResult>) {
  const t = useTaskText()
  if (!attemptNo || run?.endedAt === null) return null
  if (!result) return <TeamCardSkeleton rows={1} />
  if (!result.ok) {
    if (['unsupported', 'not_found', 'account_changed'].includes(result.code)) return null
    return <ReadFailed title={t('run.resultUnread')} failure={result} onRetry={again} />
  }
  if (!result.data) return null
  if (result.data.saveFailed) {
    if (result.data.canRetrySave === false) return <ReadFailed title={t('run.resultUnavailable')} />
    return <ReadFailed title={t('run.resultUnsaved')} onRetry={again} />
  }
  const { reply, changedFiles, steps } = result.data
  const stepText = ({ at, action, description }: TeamTaskLocalStep) =>
    `${t(ANSWERED[action].text, { time: clockTime(at) })}\n${description}`
  return (
    <>
      <Head title={t('run.result')} note={t('run.resultNote', { n: attemptNo })} />
      <TeamCard>
        <div className="yy-task-words">
          {reply && <LongText text={reply} />}
          <div className="yy-task-words__part">
            <b>{t('run.changedFiles')}</b>
            {changedFiles?.length ? (
              <LongText text={changedFiles.join('\n')} />
            ) : (
              <span className="text-(--muted)">
                {t(changedFiles ? 'run.noChanges' : 'run.filesUnread')}
              </span>
            )}
          </div>
          {steps && steps.length > 0 && (
            <div className="yy-task-words__part">
              <b>{t('run.tabAsked')}</b>
              <LongText text={steps.map(stepText).join('\n\n')} />
            </div>
          )}
        </div>
      </TeamCard>
    </>
  )
}

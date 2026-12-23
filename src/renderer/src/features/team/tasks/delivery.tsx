// A result as the project got it: what was done, what was tested, and where the code is.

import { LinkSquare02Icon } from '@hugeicons/core-free-icons'
import type { TeamTaskDelivery } from '@shared/teams'
import { LinkButton } from '@renderer/features/settings/controls'
import { pageGlide } from '@renderer/lib/row-glide'
import { Pill, TeamCard, TeamIcon, TeamLine } from '../team-parts'
import { hostOf } from './model'
import { Banner, Commit, LongText } from './parts'
import type { Names } from './people'
import { deliveryNote } from './say'
import { useTaskText } from './text'

export function DeliveryCard({ delivery }: { delivery: TeamTaskDelivery }) {
  const t = useTaskText()
  const { content } = delivery
  if (!content) {
    return (
      <Banner tone="warn" title={t('review.unreadTitle')}>
        {t('review.unreadBody')}
      </Banner>
    )
  }
  return (
    <TeamCard>
      <div className="yy-task-words">
        <LongText text={content.summary} />
        <Part title={t('deliver.tests')} text={content.tests} />
        <Part title={t('deliver.unfinished')} text={content.unfinished} />
      </div>
      {content.repositories.map(({ repoId, branch, commit, pullRequestUrl }) => (
        <TeamLine
          key={`${repoId}:${branch}`}
          title={t('deliver.branch')}
          note={
            <>
              <Commit branch={branch} sha={commit} />
              {pullRequestUrl && <span className="block">{hostOf(pullRequestUrl)}</span>}
            </>
          }
        >
          {pullRequestUrl && (
            <LinkButton href={pullRequestUrl} icon={<TeamIcon icon={LinkSquare02Icon} size={14} />}>
              {t('review.openPr')}
            </LinkButton>
          )}
        </TeamLine>
      ))}
    </TeamCard>
  )
}

function Part({ title, text }: { title: string; text: string | null }) {
  const t = useTaskText()
  return (
    <div className="yy-task-words__part">
      <b>{title}</b>
      {text ? <LongText text={text} /> : <span className="text-(--muted)">{t('review.none')}</span>}
    </div>
  )
}

export function ReviewWord({ delivery, names }: { delivery: TeamTaskDelivery; names: Names }) {
  const t = useTaskText()
  const { review } = delivery
  if (!review) return null
  const isAccepted = review.verdict === 'accepted'
  return (
    <Pill tone={isAccepted ? 'success' : 'warning'}>
      {t(isAccepted ? 'review.accepted' : 'review.sentBack', { name: names.name(review.by) })}
    </Pill>
  )
}

const glideEarlier = pageGlide('.yy-task-earlier > summary')

/** The results before the last one, each folded to who sent it and what became of it. */
export function EarlierDeliveries({
  deliveries,
  names,
  now,
}: {
  deliveries: readonly TeamTaskDelivery[]
  names: Names
  now: number
}) {
  const t = useTaskText()
  return (
    <TeamCard ref={glideEarlier} className="yy-task-folds">
      {deliveries.map((delivery) => (
        <details key={delivery.deliveryId} className="yy-task-earlier">
          <summary>
            <b>{t('review.attempt', { n: delivery.deliveryNo })}</b>
            <span>{deliveryNote(t, names, delivery, now)}</span>
            <ReviewWord delivery={delivery} names={names} />
          </summary>
          {delivery.review?.comment && <q className="yy-task-quote">{delivery.review.comment}</q>}
          <DeliveryCard delivery={delivery} />
        </details>
      ))}
    </TeamCard>
  )
}

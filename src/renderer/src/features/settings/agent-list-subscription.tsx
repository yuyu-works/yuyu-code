import type { ExpiryEvent } from '@shared/subscription-expiry'
import { cn } from '@renderer/lib/utils'
import { Pill } from './controls'

export interface ListNotice {
  subscription: ExpiryEvent['level']
  text: string
  since?: string
}

export function AgentSubscriptionPill({ notice }: { notice: ListNotice }) {
  return (
    <Pill
      tone={notice.subscription === 'stopped' ? 'error' : 'attention'}
      className={cn(
        'k-num max-w-full px-2! text-small! whitespace-normal!',
        notice.subscription === 'stopped' && 'k-badge-error',
      )}
    >
      {notice.text}
    </Pill>
  )
}

export function StoppedSubscriptionInfo({
  since,
  signInHint,
}: {
  since?: string
  signInHint: string | null
}) {
  return (
    <>
      {since && <span className="k-num text-ui text-secondary">{since}</span>}
      {signInHint && <span className="text-ui text-attention">{signInHint}</span>}
    </>
  )
}

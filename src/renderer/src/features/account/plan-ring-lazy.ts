import { lazySoon } from '@renderer/components/lazy-part'

export const PlanLimitCardDetails = lazySoon(() =>
  import('./plan-limit-card').then((module) => ({ default: module.PlanLimitCardDetails })),
)
export const PlanPopover = lazySoon(() =>
  import('./plan-limit-card').then((module) => ({ default: module.PlanPopover })),
)

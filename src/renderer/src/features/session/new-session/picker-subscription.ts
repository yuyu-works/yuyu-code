import type { TFunction } from 'i18next'
import { useLayoutEffect, useRef, type FocusEvent } from 'react'
import type { AgentStatus, PlanLimit } from '@shared/agent-host'
import { resolveAgentDefaultProviderView, type AgentProvidersConfig } from '@shared/agent-providers'
import { endsSoon } from '@shared/agent-subscription'
import { planAccountKeys } from '@shared/plan-accounts'
import { holdingLimit, limitsHoldingModel } from '@shared/plan-limits'
import type { ModelProvider } from '@shared/providers'
import { localDay } from '@shared/remote/relay-report'
import { tightestLimit } from '@shared/session-groups'
import { eligibleForExpiry } from '@shared/subscription-expiry'
import type { AgentId, ConfigOption } from '@shared/thread'
import { daysBefore } from '@renderer/lib/format'
import { newestLimits, type PlanReading } from '@renderer/lib/plan-readings'
import type { AgentTag } from './agent-tag'
import { agentNeed } from './start-options'

export type PickerTag = AgentTag & { subscription?: 'stopped' | 'soon' }

/** Keep Escape on the picker when a live stop removes the focused list. */
export function useStoppedListFocus(stopped: boolean, focusRail: () => void) {
  const held = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return
    held.current = null
    const active = document.activeElement
    if (stopped && (!active || active === document.body)) focusRail()
  })
  return {
    onFocus({ target }: FocusEvent<HTMLElement>) {
      held.current = target.matches('[role="listbox"]') ? target : null
    },
    onBlur({ target }: FocusEvent<HTMLElement>) {
      if (held.current !== target) return
      // Chromium can blur a control as it is removed. Let the commit finish first.
      queueMicrotask(() => {
        if (held.current === target && target.isConnected && document.activeElement !== target) {
          held.current = null
        }
      })
    },
  }
}

export function pickerSubscriptionTag(
  status: AgentStatus,
  now: number,
  t: TFunction<'agents'>,
): PickerTag | null {
  const plan = status.subscription
  if (!plan || !eligibleForExpiry(status)) return null
  const base = { title: null, scope: null, compact: null }
  // A confirmed stop still rules out the role's suggestion while the account needs sign-in.
  if (plan.stopped) {
    return {
      ...base,
      subscription: 'stopped',
      text: t('pickerSubscription.stopped'),
      tone: 'danger',
    }
  }
  if (status.credentialExpired || status.signIn === 'required') return null
  const { date } = plan
  if (!date || !endsSoon(plan, localDay(now)) || agentNeed(status)) return null
  // The host sends a calendar day. Parsing midnight UTC would move it back a day west of UTC.
  const count = daysBefore(now, Date.parse(`${date.day}T12:00:00`))
  const estimated = date.source === 'estimated'
  const text =
    count === 0
      ? t(estimated ? 'pickerSubscription.aboutToday' : 'pickerSubscription.today')
      : count === 1
        ? t(estimated ? 'pickerSubscription.aboutTomorrow' : 'pickerSubscription.tomorrow')
        : t(estimated ? 'pickerSubscription.aboutDays' : 'pickerSubscription.days', { count })
  return { ...base, subscription: 'soon', text, tone: 'attention' }
}

export interface PickerAlternative {
  status: AgentStatus
  limit: PlanLimit | null
}

/** Only profiles already offered by this picker, on this host, using their own subscription. */
export function pickerAlternatives(
  stopped: AgentStatus,
  agents: readonly AgentStatus[],
  now: number,
  models: ReadonlyMap<AgentId, ConfigOption | undefined>,
  readings: ReadonlyMap<string, PlanReading>,
  configs: Partial<Record<AgentId, AgentProvidersConfig>>,
  providers: readonly ModelProvider[],
): PickerAlternative[] {
  const peers = agents.filter((agent) => agent.harnessId === stopped.harnessId)
  const keys = planAccountKeys(peers)
  const seen = new Set(peers.filter((a) => a.subscription?.stopped).map(keys.of))
  const choices: PickerAlternative[] = []
  for (const status of peers) {
    const { id, harnessId } = status
    const providerConfig = configs[id]
    if (
      id === stopped.id ||
      !eligibleForExpiry(status) ||
      status.subscription?.stopped ||
      status.hidden ||
      status.credentialExpired ||
      status.signIn !== 'signed-in' ||
      (status.state !== 'ready' && status.state !== 'available') ||
      agentNeed(status) ||
      providerConfig?.officialDisabled ||
      resolveAgentDefaultProviderView({ harnessId, providerConfig, providers })
    ) {
      continue
    }
    const key = keys.of(status)
    if (key && seen.has(key)) continue
    const model = models.get(id)
    const limits = newestLimits(readings, status)
    if (holdingLimit(limits, model, now)?.reached) continue
    if (key) seen.add(key)
    choices.push({ status, limit: tightestLimit(limitsHoldingModel(limits, model), now) })
  }
  return choices
}

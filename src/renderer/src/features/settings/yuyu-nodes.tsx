// Relay nodes the project runs and ones other people share: the badge that tells them apart, the
// switch that leaves shared ones out, and where a Pro plan given for a shared node shows.

import { ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountPlan } from '@shared/account'
import { Icon } from '@renderer/components/affect/app-shell'
import { currentLocale } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'
import { PlanName } from './account-section'
import { ControlError, LinkButton, Pill, SettingSwitch } from './controls'
import { useApply } from './use-apply'
import { useSponsorNodes } from './use-sponsor-nodes'

export function OperatorBadge({
  operator,
  fallback = null,
}: {
  operator?: 'sponsor'
  /** Shown while there are no shared nodes to tell apart. */
  fallback?: ReactNode
}) {
  const { t } = useTranslation('yuyu')
  const sponsorNodes = useSponsorNodes()
  if (!sponsorNodes && operator !== 'sponsor') return fallback
  return <Pill>{t(operator === 'sponsor' ? 'nodes.sponsor' : 'nodes.official')}</Pill>
}

export function OfficialNodesOnlySwitch({ label }: { label: string }) {
  const checked = useSettingsStore((s) => s.settings.remote.officialNodesOnly === true)
  const [apply, error] = useApply()
  return (
    <>
      <ControlError error={error} />
      <SettingSwitch
        label={label}
        checked={checked}
        onChange={(next) => apply({ remote: { officialNodesOnly: next } })}
      />
    </>
  )
}

/** The plan, why the account has it and until when, and the website's page on sharing a node. */
export function PlanDetails({ plan, manageUrl }: { plan: AccountPlan; manageUrl: string }) {
  const { t } = useTranslation('yuyu')
  const { source, until } = plan
  const sponsorNodes = useSponsorNodes()
  const date = until
    ? new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium' }).format(new Date(until))
    : null
  return (
    <>
      {source && <span className="k-muted">{t(`nodes.plan.${source}`)}</span>}
      {date && <span className="k-muted">{t('nodes.plan.until', { date })}</span>}
      <PlanName plan={plan} />
      {(sponsorNodes || source === 'node') && (
        <LinkButton
          href={new URL('../sponsor/', manageUrl).href}
          icon={<Icon icon={ArrowUpRight01Icon} size={14} />}
        >
          {t('nodes.plan.link')}
        </LinkButton>
      )}
    </>
  )
}

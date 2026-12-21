// Relay nodes the project runs and ones other people share: the badge that tells them apart, the
// switch that leaves shared ones out, and where a Pro plan given for a shared node shows.

import { ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { AccountPlan } from '@shared/account'
import type { ClientRelayOfficialNode } from '@shared/remote/hosts'
import { regionGroupOf } from '@shared/remote/relay-regions'
import { Icon } from '@renderer/components/affect/app-shell'
import { currentLocale } from '@renderer/lib/i18n'
import { isWeb } from '@renderer/lib/platform'
import { useSettingsStore } from '@renderer/stores/settings'
import { PlanName } from './account-section'
import { ControlError, LinkButton, Pill, SettingSwitch } from './controls'
import { useApply } from './use-apply'
import { useSponsorNodes } from './use-sponsor-nodes'

export function RelayNodeLabel({
  node,
  name,
  showProBadge = false,
}: {
  node: Pick<ClientRelayOfficialNode, 'id' | 'group' | 'operator' | 'remoteDesktop'>
  name: string
  showProBadge?: boolean
}) {
  const { t } = useTranslation(['yuyu', 'settings'])
  const group = regionGroupOf(node)
  const desktop =
    !isWeb && group === 'community' && node.operator === 'sponsor' && node.remoteDesktop
  const title = (
    <span className="k-list__name k-relay-node__title">
      <span className="truncate">{name}</span>
      {group === 'official' ? (
        showProBadge && (
          <Pill className="ks-badge-pro">{t('settings:remote.relay.combo.officialShort')}</Pill>
        )
      ) : desktop ? (
        <Pill>{t('nodes.remoteDesktop')}</Pill>
      ) : (
        <Pill>{t(node.operator === 'sponsor' ? 'nodes.sponsor' : 'nodes.official')}</Pill>
      )}
    </span>
  )
  if (!desktop) return title
  return (
    <span className="k-relay-node__text">
      {title}
      <span className="k-relay-node__sub whitespace-normal!">{t('nodes.remoteDesktopHint')}</span>
    </span>
  )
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

// The service a run goes to, picked from the host's menu: those that can be used, then those that
// cannot with why. Picking one here changes this run alone; Manage services opens the host's own
// settings, never a form of the plugin's.

import { ArrowDown01Icon, Settings02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageProfilePicker, PageSubmitSummary } from '@shared/plugin-pages'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { usePage } from './page-context'

type Profiles = Omit<PageProfilePicker, 'type'>
type Summary = Omit<PageSubmitSummary, 'type'>

/** What a run will use and whether it may cost money; it approves nothing. */
export function SummaryText({ summary }: { summary: Summary }) {
  const { t } = useTranslation('plugin-pages')
  const parts = [
    summary.service,
    summary.model,
    summary.count !== undefined ? t('summary.count', { count: summary.count }) : null,
    summary.refs ? t('summary.refs', { count: summary.refs }) : null,
  ].filter(Boolean)
  return (
    <span className="kpp-summary">
      <span>{parts.join(' · ')}</span>
      {summary.cost === 'maybe' && (
        <span className="kpp-summary__cost">{t('summary.maybeCost')}</span>
      )}
    </span>
  )
}

export function ProfileMenu({ profile, summary }: { profile: Profiles; summary?: Summary }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const value = String(page.values[profile.id] ?? '')
  const current = profile.items.find((item) => item.id === value)
  const usable = profile.items.filter((item) => item.available)
  const unusable = profile.items.filter((item) => !item.available)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="kpp-service"
            aria-label={t('profile.open', { service: current?.label ?? t('profile.none') })}
          />
        }
      >
        {summary ? (
          <SummaryText summary={summary} />
        ) : (
          <span className="kpp-summary">
            {current
              ? [current.label, current.model].filter(Boolean).join(' · ')
              : t('profile.none')}
          </span>
        )}
        <Glyph icon={ArrowDown01Icon} size={12} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="kpp-service-menu">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next: unknown) => {
            if (typeof next === 'string') page.setValue(profile.id, next)
          }}
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('profile.usable')}</DropdownMenuLabel>
            {usable.length === 0 && (
              <DropdownMenuItem disabled>{t('profile.noneUsable')}</DropdownMenuItem>
            )}
            {usable.map((item) => (
              <DropdownMenuRadioItem key={item.id} value={item.id}>
                <span className="kpp-service-menu__item">
                  <span>{item.label}</span>
                  {(item.model || item.isDefault) && (
                    <small>
                      {[item.model, item.isDefault ? t('profile.default') : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  )}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuGroup>
          {unusable.length > 0 && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('profile.unusable')}</DropdownMenuLabel>
              {unusable.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id} disabled>
                  <span className="kpp-service-menu__item">
                    <span>{item.label}</span>
                    {item.reason && <small>{item.reason}</small>}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuGroup>
          )}
        </DropdownMenuRadioGroup>
        {profile.manage && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={page.manage}>
              <MenuGlyph icon={Settings02Icon} />
              {t('profile.manage')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

import './marketplace-item.css'
import type { ReactNode } from 'react'
import {
  Alert02Icon,
  ClipboardIcon,
  Clock01Icon,
  Download01Icon,
  FlashIcon,
  Folder01Icon,
  GlobeIcon,
  Image01Icon,
  InformationCircleIcon,
  KeyboardIcon,
  LinkSquare02Icon,
  Message01Icon,
  Notification01Icon,
  PuzzleIcon,
  Shield01Icon,
  SidebarLeftIcon,
  ViewIcon,
  Wrench01Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { PLATFORM_PERMISSION_RISK } from '@shared/plugin-platform'
import { describePermission, type PluginContents } from '@shared/plugins'
import { Icon } from '@renderer/components/affect/app-shell'
import { languageText } from '@renderer/features/plugin-views/plugin-text'
import { currentLocale } from '@renderer/lib/i18n'
import { permissionRows, type PermissionRow } from './plugin-model'
import { declarationChanges, pluginAccess } from './plugin-consent-model'

/** One line of a card or page: its glyph, what it is and a sentence under it. */
export function Line({
  icon,
  title,
  note,
  risk,
  alarming = risk === 'high',
  tag,
  end,
}: {
  icon: IconSvgElement
  title: ReactNode
  note?: ReactNode
  risk?: 'high' | 'caution'
  /** Draws the sentence itself as a warning. */
  alarming?: boolean
  tag?: ReactNode
  end?: ReactNode
}) {
  return (
    <div className="mx-sheet-li" data-risk={risk}>
      <span className="mx-sheet-li__ic" aria-hidden="true">
        <Icon icon={icon} size={15} />
      </span>
      <div>
        <div className="mx-sheet-li__t">
          <span>{title}</span>
          {tag}
        </div>
        {note && (
          <div className="mx-sheet-li__s" data-alarming={alarming || undefined}>
            {note}
          </div>
        )}
      </div>
      {end && <span className="k-plug-line__end">{end}</span>}
    </div>
  )
}

/** A titled list of lines on the sheet's soft panel. */
export function Group({
  heading,
  icon,
  children,
}: {
  heading?: ReactNode
  icon?: IconSvgElement
  children: ReactNode
}) {
  return (
    <section className="mx-sheet-sec">
      {heading && (
        <div className="mx-sheet-lbl">
          <span>
            {icon && <Icon icon={icon} size={13} />}
            {heading}
          </span>
        </div>
      )}
      <div className="mx-sheet-list">{children}</div>
    </section>
  )
}

const PERMISSION_ICON: Partial<Record<string, IconSvgElement>> = {
  background: Clock01Icon,
  'system.notify': Notification01Icon,
  'system.open': LinkSquare02Icon,
  'system.clipboard': ClipboardIcon,
  'system.shortcuts': KeyboardIcon,
  'plugins.call': PuzzleIcon,
}

/** A permission as the consent sheet lists it; caution and high risk carry inline risk labels. */
export function PermissionLine({ row }: { row: PermissionRow }) {
  const { t } = useTranslation('marketplace')
  const high = row.risk === 'high'
  const caution = row.risk === 'caution'
  const icon = row.domain
    ? GlobeIcon
    : (PERMISSION_ICON[row.permission] ??
      (row.permission.includes('session') || row.permission.includes('read')
        ? ViewIcon
        : high
          ? Shield01Icon
          : InformationCircleIcon))
  return (
    <Line
      icon={icon}
      risk={high ? 'high' : caution ? 'caution' : undefined}
      alarming={high}
      title={
        row.domain
          ? t('installSheet.plugin.connectDomainTitle', { domain: row.domain })
          : row.nameKey
            ? t(row.nameKey as 'plugin.permission.tools.name')
            : row.permission
      }
      tag={
        high ? (
          <span className="mx-risk">
            <Icon icon={Alert02Icon} size={12} />
            <span>{t('plugin.risk.high')}</span>
          </span>
        ) : caution ? (
          <span className="mx-risk" data-tone="warn">
            <Icon icon={Alert02Icon} size={12} />
            <span>{t('plugin.risk.caution')}</span>
          </span>
        ) : undefined
      }
      note={
        row.domain
          ? t('installSheet.plugin.connectDomainDetail')
          : row.descriptionKey
            ? t(row.descriptionKey as 'plugin.permission.tools.description', {
                domain: row.domain ?? undefined,
              })
            : undefined
      }
    />
  )
}

type PlatformPermissionName = keyof typeof PLATFORM_PERMISSION_RISK
type PlatformPermissionCopyKey =
  | 'pages'
  | 'filesPick'
  | 'library'
  | 'profilesUse'
  | 'jobsSubmit'
  | 'mediaExport'
  | 'sessionsAttach'

const PLATFORM_PERMISSION_UI: Record<
  PlatformPermissionName,
  { key: PlatformPermissionCopyKey; icon: IconSvgElement }
> = {
  'yuyu.pages': { key: 'pages', icon: SidebarLeftIcon },
  'yuyu.files.pick': { key: 'filesPick', icon: Folder01Icon },
  'yuyu.library': { key: 'library', icon: Image01Icon },
  'yuyu.profiles.use': { key: 'profilesUse', icon: GlobeIcon },
  'yuyu.jobs.submit': { key: 'jobsSubmit', icon: FlashIcon },
  'yuyu.media.export': { key: 'mediaExport', icon: Download01Icon },
  'yuyu.sessions.attach': { key: 'sessionsAttach', icon: Message01Icon },
}

export function PermissionList({ names }: { names: string[] }) {
  const { t } = useTranslation(['marketplace', 'plugin-pages'])
  if (!names.length) return <Line icon={InformationCircleIcon} title={t('pluginConsent.none')} />
  return (
    <>
      {permissionRows(names).map((row) => (
        <PermissionLine key={row.permission} row={row} />
      ))}
      {names
        .filter(
          (name) => !describePermission(name) && Object.hasOwn(PLATFORM_PERMISSION_RISK, name),
        )
        .map((name) => {
          const risk = PLATFORM_PERMISSION_RISK[name as PlatformPermissionName] ?? 'high'
          const ui = Object.hasOwn(PLATFORM_PERMISSION_UI, name)
            ? PLATFORM_PERMISSION_UI[name as PlatformPermissionName]
            : undefined
          return (
            <Line
              key={name}
              title={ui ? t(`plugin-pages:permissions.${ui.key}.name`) : name}
              note={ui ? t(`plugin-pages:permissions.${ui.key}.description`) : undefined}
              icon={ui ? ui.icon : Shield01Icon}
              risk={risk === 'normal' ? undefined : risk}
              alarming={risk === 'high'}
              tag={
                risk !== 'normal' && (
                  <span className="mx-risk" data-tone={risk === 'high' ? undefined : 'warn'}>
                    <Icon icon={Alert02Icon} size={12} />
                    {t(`plugin.risk.${risk}`)}
                  </span>
                )
              }
            />
          )
        })}
    </>
  )
}

export function PluginAccess({
  contents,
  promptPermissions,
}: {
  contents: PluginContents
  promptPermissions?: string[]
}) {
  const { t } = useTranslation('marketplace')
  const { platform } = contents
  const access = pluginAccess(contents, promptPermissions)
  const none = t('pluginConsent.none')
  const downloads = [...new Set(access.profiles.flatMap((profile) => profile.downloadDomains))]
  const hasServices = access.custom || access.profiles.length > 0
  const secrets = [
    ...(platform?.settings ?? []),
    ...access.profiles.flatMap((profile) => profile.secret ?? []),
  ]
  return (
    <>
      {platform && (
        <Group heading={t('pluginConsent.access')}>
          <Line
            icon={InformationCircleIcon}
            title={t('pluginConsent.host', { app: platform.app, platform: platform.platform })}
            note={
              <>
                <div>
                  {t('pluginConsent.requiredCapabilities')} · {platform.requires.join(', ') || none}
                </div>
                {platform.optional.length > 0 && (
                  <div>
                    {t('pluginConsent.optionalCapabilities')} · {platform.optional.join(', ')}
                  </div>
                )}
              </>
            }
          />
          <Line
            icon={access.billable ? Alert02Icon : Shield01Icon}
            risk={access.billable ? 'caution' : undefined}
            title={t(access.billable ? 'pluginConsent.charges' : 'pluginConsent.noCharges')}
            note={t(`pluginConsent.${access.history}`)}
          />
        </Group>
      )}
      {platform && (
        <Group heading={t('pluginConsent.services')}>
          {access.domains.map((domain) => (
            <Line
              key={domain}
              icon={GlobeIcon}
              title={domain}
              risk={access.hasPages ? 'caution' : undefined}
              note={access.hasPages && t('pluginConsent.inputWarning', { domain })}
            />
          ))}
          {access.custom && (
            <Line icon={GlobeIcon} title={t('plugin.permission.networkCustom.name')} />
          )}
          {access.profiles.map((profile) => (
            <Line
              key={profile.id}
              icon={GlobeIcon}
              title={t('pluginConsent.service', { profile: profile.id, auth: profile.auth })}
              note={profile.operations.map((op) => (
                <div key={op.id}>
                  {op.id} · {op.method} {op.path}
                </div>
              ))}
            />
          ))}
          {hasServices && access.hasPages && (
            <Line icon={Alert02Icon} risk="caution" title={t('pluginConsent.customWarning')} />
          )}
          {!hasServices && !access.domains.length && <Line icon={GlobeIcon} title={none} />}
          <Line
            icon={GlobeIcon}
            title={t('pluginConsent.downloads')}
            note={downloads.join(', ') || none}
          />
        </Group>
      )}
      {access.tools.length > 0 && (
        <Group heading={t('plugin.holds.tools', { count: access.tools.length })}>
          {access.tools.map((tool) => (
            <Line key={tool.name} icon={Wrench01Icon} title={tool.name} note={tool.description} />
          ))}
        </Group>
      )}
      {secrets.length > 0 && (
        <Group heading={t('pluginConsent.keys')}>
          {secrets.map((secret, index) => (
            <Line
              key={`${index}:${secret.key}`}
              icon={Shield01Icon}
              title={languageText(secret.title, currentLocale()) || secret.key}
              risk={secret.access === 'read' ? 'high' : undefined}
              alarming={secret.access === 'read'}
              note={
                secret.access === 'read' ? (
                  <>
                    {t('pluginConsent.read')}{' '}
                    {t(secret.sync ? 'pluginConsent.sync' : 'pluginConsent.local')}
                  </>
                ) : (
                  t('pluginConsent.inject')
                )
              }
            />
          ))}
        </Group>
      )}
      {(platform || contents.script) && (
        <Group
          heading={t(platform ? 'pluginConsent.required' : 'installSheet.plugin.itsScriptCan')}
        >
          {!platform && !access.required.length ? (
            <Line icon={InformationCircleIcon} title={t('plugin.script.noPermissions')} />
          ) : (
            <PermissionList names={access.required} />
          )}
        </Group>
      )}
      {access.deferred.length > 0 && (
        <Group heading={t('pluginConsent.optional')}>
          <PermissionList names={access.deferred} />
        </Group>
      )}
      {access.unavailable.length > 0 && (
        <Group heading={t('pluginConsent.unavailable')}>
          <PermissionList names={access.unavailable} />
        </Group>
      )}
    </>
  )
}

export function DeclarationChanges({
  current,
  next,
}: {
  current: PluginContents
  next: PluginContents
}) {
  const { t } = useTranslation('marketplace')
  const changes = declarationChanges(current, next)
  return (
    <Group heading={t('pluginConsent.changes')}>
      <Line
        icon={Shield01Icon}
        title={t('pluginConsent.changedPackage')}
        note={changes.map(({ name, before, after }) => (
          <details key={name} className="mx-consent-diff">
            <summary>{name}</summary>
            {t('pluginConsent.previous')}
            <pre data-selectable="">{before ?? t('pluginConsent.absent')}</pre>
            {t('pluginConsent.next')}
            <pre data-selectable="">{after ?? t('pluginConsent.absent')}</pre>
          </details>
        ))}
      />
    </Group>
  )
}

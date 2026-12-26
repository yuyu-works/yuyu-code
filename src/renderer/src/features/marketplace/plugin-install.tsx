// Installing a Kettu plugin: the one consent card that lists what the package adds, where it
// connects and what its script may do; updates that need review; and the dialog
// that adds a plugin from a GitHub address. Nothing is installed or run before the user agrees.

import { CLOUD_SYNC } from '@shared/yuyu/features'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  AtIcon,
  Cancel01Icon,
  CloudUploadIcon,
  ComputerTerminal01Icon,
  DashboardSpeed02Icon,
  InformationCircleIcon,
  LayoutLeftIcon,
  Link01Icon,
  Message01Icon,
  Notification01Icon,
  PlugSocketIcon,
  PuzzleIcon,
  Search01Icon,
  Settings01Icon,
  Shield01Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import { isFolderProgram, NATIVE_PERMISSION, programName } from '@shared/plugin-native'
import { parseLinkPattern } from '@shared/plugin-refs'
import {
  shouldLandAfterPluginInstall,
  type PluginInstallMeta,
  type PluginInstallStay,
} from '@shared/marketplace-computers'
import {
  declaredSettings,
  settingTitle,
  type InstalledYuyuPlugin,
  type PluginContents,
  type PluginPlan,
  type PluginRequiredPlan,
  type PluginServer,
  type PluginSource,
} from '@shared/plugins'
import { PLUGIN_SLOT_IDS } from '@shared/plugin-slots'
import { Icon } from '@renderer/components/affect/app-shell'
import { Dialog, DialogClose, DialogTitle } from '@renderer/components/ui/dialog'
import { languageText } from '@renderer/features/plugin-views/plugin-text'
import { slotIcon } from '@renderer/features/slots/plugin-icon'
import {
  RequestFoldsContext,
  useCardRequestFolds,
} from '@renderer/features/session/entries/request-folds'
import { MEMORY_GLYPH } from '@renderer/features/session/entries/tool-call-model'
import { openFleetUpdatesSettings } from '@renderer/features/settings/host-sections'
import { SetButton } from '@renderer/features/settings/controls'
import { formatMemoryLayerNames } from '@renderer/features/settings/memory-providers'
import {
  DIALOG_MONO_FIELD,
  SettingsDialogBody,
  SettingsDialogContent,
  SettingsDialogFooter,
  SettingsDialogHeader,
  SettingsField,
} from '@renderer/features/settings/settings-dialog'
import { storageBytes } from '@renderer/lib/format'
import { errorMessage } from '@renderer/lib/host'
import { currentLocale } from '@renderer/lib/i18n'
import { useHostScope, type HostScope } from '@renderer/stores/host-scope'
import { resolveHostLabel } from '@renderer/stores/hosts'
import { setMarketplaceTab } from '@renderer/stores/view'
import { useInstallFailures } from './computer-failures'
import { pluginKeyOf } from './computer-things'
import {
  applyHeldUpdate,
  declineHeldUpdate,
  discardPlan,
  installPlan,
  uninstallPlugin,
} from './plugin-actions'
import { useMarketplaceScopeInfo } from './multi-host'
import { DeclarationChanges, Group, Line, PermissionLine, PluginAccess } from './plugin-consent'
import { pluginSourceLabel } from './plugin-consent-model'
import { AllowanceGroup, AllowanceLines, ConsentText } from './plugin-allowances'
import { landOnPlugin } from './plugin-landing'
import { RecallWarning } from './plugin-recall'
import { pluginReady } from './ready'
import {
  ITEM_ICON,
  RUNS_PROGRAMS,
  SCRIPT_ICON,
  holdsProgram,
  holdsProgramOnly,
  isGithubAddress,
  permissionRows,
  pluginTitle,
  scriptPermissions,
  type PluginItemKind,
} from './plugin-model'
import { programRows, type ProgramRow } from './plugin-program-rows'
import { kettuPluginSubject } from './tile-art'
import { ItemTile } from './tiles'

export { Group, Line, PermissionLine } from './plugin-consent'

/** What a caller knows of a plugin that its package does not say. */
export type PluginMeta = PluginInstallMeta

/** The install in progress that the consent card draws, and what it asks of its owner. */
export interface PluginInstall {
  start: (
    source: PluginSource,
    options?: {
      scope?: HostScope
      meta?: PluginMeta
      /** Keeps the current page open instead of opening the plugin's page after installing. */
      stay?: PluginInstallStay
      onInstalled?: (plugin: InstalledYuyuPlugin) => void
      onClose?: () => void
    },
  ) => Promise<boolean>
  dialogs: ReactNode
}

/** What is told of a plugin's own program; one built where its author could change it is marked. */
export function ProgramLine({ row }: { row: ProgramRow }) {
  const { t } = useTranslation('marketplace')
  return (
    <Line
      icon={row.icon}
      title={row.title}
      note={row.note}
      end={row.end}
      tag={
        row.caution && (
          <span className="mx-risk" data-tone="warn">
            <Icon icon={Alert02Icon} size={12} />
            <span>{t('plugin.risk.caution')}</span>
          </span>
        )
      }
    />
  )
}
/** The names of a few items, then how many more. */
function names(list: readonly { name: string }[], prefix = ''): string {
  const shown = list.slice(0, 4).map((item) => `${prefix}${item.name}`)
  const more = list.length - shown.length
  return more > 0 ? `${shown.join(', ')} +${more}` : shown.join(', ')
}

const ADD_ROWS = [
  ['skills', 'skill', ''],
  ['commands', 'command', '/'],
  ['roles', 'role', ''],
  ['workflows', 'workflow', ''],
  ['themes', 'theme', ''],
  ['templates', 'template', ''],
] as const satisfies readonly [keyof PluginContents, PluginItemKind, string][]

/** What the package adds beside its MCP servers, which the card lists under where it connects. */
function AddsLines({ contents }: { contents: PluginContents }) {
  const { t } = useTranslation('marketplace')
  const lines: ReactNode[] = []
  for (const [field, kind, prefix] of ADD_ROWS) {
    const list = contents[field] as { name: string }[]
    if (list.length === 0) continue
    lines.push(
      <Line
        key={field}
        icon={ITEM_ICON[kind]}
        title={t(`plugin.holds.${field}`, { count: list.length })}
        note={
          kind === 'workflow'
            ? `${names(list)} · ${t('plugin.holds.workflowNote')}`
            : names(list, prefix)
        }
      />,
    )
  }
  const settings = declaredSettings(contents)
  if (settings.length > 0) {
    const locale = currentLocale()
    lines.push(
      <Line
        key="settings"
        icon={Settings01Icon}
        title={t('plugin.holds.settings')}
        note={settings
          .slice(0, 4)
          .map((setting) => settingTitle(setting, locale))
          .join(', ')}
      />,
    )
  }
  const channels = contents.channels ?? []
  if (channels.length > 0) {
    const locale = currentLocale()
    lines.push(
      <Line
        key="channels"
        icon={Notification01Icon}
        title={t('plugin.holds.channels', { count: channels.length })}
        note={`${names(channels.map((channel) => ({ name: languageText(channel.title, locale) })))} · ${t('plugin.holds.channelsNote')}`}
      />,
    )
  }
  const botChannels = contents.botChannels ?? []
  if (botChannels.length > 0) {
    const locale = currentLocale()
    lines.push(
      <Line
        key="botChannels"
        icon={Message01Icon}
        title={t('plugin.holds.botChannels', { count: botChannels.length })}
        note={`${names(botChannels.map((channel) => ({ name: languageText(channel.title, locale) })))} · ${t('plugin.holds.botChannelsNote')}`}
      />,
    )
  }
  if (contents.views.length > 0) {
    const locale = currentLocale()
    lines.push(
      <Line
        key="views"
        icon={LayoutLeftIcon}
        title={t('plugin.holds.views', { count: contents.views.length })}
        note={`${names(contents.views.map((view) => ({ name: languageText(view.title, locale) })))} · ${t('plugin.holds.viewsNote')}`}
      />,
    )
  }
  if (contents.mentions.length > 0) {
    const locale = currentLocale()
    lines.push(
      <Line
        key="mentions"
        icon={AtIcon}
        title={t('plugin.holds.mentions', { count: contents.mentions.length })}
        note={`${names(contents.mentions.map((source) => ({ name: languageText(source.title, locale) })))} · ${t('plugin.holds.mentionsNote')}`}
      />,
    )
  }
  if (contents.links.length > 0) {
    const hosts = [
      ...new Set(
        contents.links.flatMap((link) =>
          link.patterns.flatMap((pattern) => parseLinkPattern(pattern)?.host ?? []),
        ),
      ),
    ]
    lines.push(
      <Line
        key="links"
        icon={Link01Icon}
        title={t('plugin.holds.links', { count: contents.links.length })}
        note={`${names(hosts.map((host) => ({ name: host })))} · ${t('plugin.holds.linksNote')}`}
      />,
    )
  }
  const actions = contents.actions ?? []
  if (actions.length > 0) {
    const locale = currentLocale()
    lines.push(
      <Line
        key="actions"
        icon={Search01Icon}
        title={t('plugin.holds.actions', { count: actions.length })}
        note={`${names(actions.map((action) => ({ name: languageText(action.title, locale) })))} · ${t('plugin.holds.actionsNote')}`}
      />,
    )
  }
  for (const slot of PLUGIN_SLOT_IDS) {
    const entries = (contents.slots ?? []).filter((entry) => entry.slot === slot)
    if (entries.length === 0) continue
    const locale = currentLocale()
    const takes = [
      ...new Set(
        entries.flatMap(({ when = {} }) => [
          ...(when.extensions ?? []).map((extension) => `.${extension}`),
          ...(when.languages ?? []),
          ...(when.hosts ?? []),
        ]),
      ),
    ]
    lines.push(
      <Line
        key={`slot:${slot}`}
        icon={slotIcon(entries[0]!)}
        title={t(`plugin.holds.slot.${slot}`, { count: entries.length })}
        note={[
          names(entries.map((entry) => ({ name: languageText(entry.title, locale) }))),
          ...(takes.length > 0 ? [names(takes.map((name) => ({ name })))] : []),
          t(`plugin.holds.slotNote.${slot}`),
        ].join(' · ')}
      />,
    )
  }
  if (CLOUD_SYNC && contents.syncBackend) {
    const locale = currentLocale()
    const sb = contents.syncBackend
    const title = languageText(sb.title, locale) || sb.id
    lines.push(
      <Line
        key="syncBackend"
        icon={CloudUploadIcon}
        title={t('plugin.holds.syncBackend', { title })}
        note={t('plugin.holds.syncBackendNote')}
      />,
    )
  }
  if (contents.quotaSource) {
    const locale = currentLocale()
    const qs = contents.quotaSource
    const title = languageText(qs.title, locale) || qs.id
    lines.push(
      <Line
        key="quotaSource"
        icon={DashboardSpeed02Icon}
        title={t('plugin.holds.quotaSource', { title })}
        note={t('plugin.holds.quotaSourceNote')}
      />,
    )
  }
  if (contents.memoryBackend) {
    const locale = currentLocale()
    const mb = contents.memoryBackend
    const title = languageText(mb.title, locale) || mb.id
    const layers = formatMemoryLayerNames(
      mb.layers,
      (layer) => t(`plugin.memoryLayer.${layer}`),
      locale,
    )
    lines.push(
      <Line
        key="memoryBackend"
        icon={MEMORY_GLYPH}
        title={t('plugin.holds.memoryBackend', { title })}
        note={t('plugin.holds.memoryBackendNote', { layers })}
      />,
    )
  }
  return lines.length > 0 ? <Group heading={t('installSheet.plugin.itAdds')}>{lines}</Group> : null
}

function ServerLine({
  server,
  change,
  previousUrl,
}: {
  server: PluginServer
  change?: 'added' | 'changed'
  previousUrl?: string
}) {
  const { t } = useTranslation('marketplace')
  const url = server.type === 'stdio' ? null : URL.parse(server.runs)
  const variables = server.variables?.join(', ')
  const high = !!(variables || server.usesSecrets || server.type === 'stdio')
  const host = url?.host
  const notes = [
    url && previousUrl && previousUrl !== server.runs
      ? `${previousUrl} → ${server.runs}`
      : host
        ? t('plugin.holds.connectsTo', { host })
        : t('plugin.holds.runs', { command: server.runs }),
  ]
  if (variables) {
    notes.push(
      host
        ? t('plugin.holds.sendsVariables', { variables, host })
        : t('plugin.holds.localVariables', { variables }),
    )
  }
  if (server.usesSecrets) {
    notes.push(host ? t('plugin.holds.sendsSecrets', { host }) : t('plugin.holds.localSecrets'))
  }
  return (
    <Line
      icon={PlugSocketIcon}
      risk={high ? 'high' : undefined}
      tag={high && <span className="k-plug-high">{t('plugin.risk.high')}</span>}
      title={t(
        change === 'changed'
          ? 'plugin.update.changedServer'
          : change === 'added'
            ? 'plugin.update.addedServer'
            : 'plugin.holds.server',
        { name: markHidden(server.name) },
      )}
      note={notes.map((text) => (
        <div key={text}>
          <ConsentText text={text} />
        </div>
      ))}
    />
  )
}

/** Where its MCP servers connect, or what they run. */
function ConnectsLines({ contents }: { contents: PluginContents }) {
  const { t } = useTranslation('marketplace')
  if (contents.servers.length === 0) return null
  return (
    <Group heading={t('plugin.holds.connects')}>
      {contents.servers.map((server) => (
        <ServerLine key={server.name} server={server} />
      ))}
    </Group>
  )
}

/** The program of its own the package brings, which no permission of the script holds back. */
function ProgramLines({ plan }: { plan: PluginPlan }) {
  const { t } = useTranslation('marketplace')
  const native = plan.contents.programs
  if (!native || !plan.program) return null
  return (
    <Group heading={t('plugin.program.heading')}>
      {permissionRows([NATIVE_PERMISSION]).map((row) => (
        <PermissionLine key={row.permission} row={row} />
      ))}
      {programRows(t, { ...plan.program, native, firstStart: 'both' }).map((row) => (
        <ProgramLine key={row.key} row={row} />
      ))}
    </Group>
  )
}

/** Everything a package brings: what it adds, where it connects and what its script may do. */
function PackageLines({ plan }: { plan: PluginPlan }) {
  const { t } = useTranslation('marketplace')
  const { contents } = plan
  return (
    <>
      <PluginAccess
        contents={{ ...contents, permissions: scriptPermissions(contents) }}
        promptPermissions={plan.promptPermissions}
      />
      <AddsLines contents={contents} />
      {plan.skipped?.map((skill) => (
        <p key={skill.name} className="k-plug-quiet" data-selectable="">
          <Icon icon={Alert02Icon} size={13} />
          {t('plugin.install.skipsSkill', { name: skill.name, from: skill.from })}
        </p>
      ))}
      <AllowanceGroup allows={contents.allows} />
      <ConnectsLines contents={contents} />
      <ProgramLines plan={plan} />
      {contents.hooks && (
        <p className="k-plug-quiet">
          <Icon icon={InformationCircleIcon} size={13} />
          {t('plugin.note.hooks')}
        </p>
      )}
      {contents.warnings.length > 0 && (
        <p className="k-plug-quiet" data-selectable="">
          <Icon icon={InformationCircleIcon} size={13} />
          {t('plugin.note.warnings', { list: contents.warnings.slice(0, 3).join('; ') })}
        </p>
      )}
    </>
  )
}

const NEEDED_NOTE = {
  installed: 'plugin.needs.installed',
  off: 'plugin.needs.off',
  missing: 'plugin.needs.unavailable',
  unavailable: 'plugin.needs.unavailable',
} as const

/** The plugins the package needs: those here already, then each one it installs, in full. */
function NeededPlugins({ requires }: { requires: readonly PluginRequiredPlan[] }) {
  const { t } = useTranslation('marketplace')
  const locale = currentLocale()
  const { useMarketplaceStore } = useHostScope()
  const installed = useMarketplaceStore((s) => s.plugins)
  const nameOf = ({ plugin, pluginId, title }: PluginRequiredPlan): string => {
    const here = installed?.find((item) => item.id === pluginId)
    return here ? pluginTitle(here.contents, locale) : (title ?? plugin)
  }
  const rest = requires.filter((needed) => needed.plan === null)
  return (
    <>
      {rest.length > 0 && (
        <Group heading={t('plugin.needs.heading')}>
          {rest.map((needed) => (
            <Line
              key={needed.plugin}
              icon={PuzzleIcon}
              risk={needed.state === 'installed' ? undefined : 'caution'}
              title={nameOf(needed)}
              note={t(NEEDED_NOTE[needed.state])}
            />
          ))}
        </Group>
      )}
      {requires.map(
        ({ plugin, plan }) =>
          plan && (
            <section key={plugin} className="k-plug-needed">
              <header className="k-plug-needed__head">
                <ItemTile
                  subject={kettuPluginSubject({
                    name: plan.contents.name,
                    icon: plan.contents.icon,
                  })}
                />
                <span className="k-plug-needed__text">
                  <b>
                    {t('plugin.needs.alsoInstalls', { name: pluginTitle(plan.contents, locale) })}
                  </b>
                  <small>{[plugin, plan.contents.version].filter(Boolean).join(' · ')}</small>
                </span>
              </header>
              <PackageLines plan={plan} />
            </section>
          ),
      )}
    </>
  )
}

/** The words the card's header gives under the plugin's name. */
function useByline(plan: PluginPlan, meta: PluginMeta, where: string | null): string {
  const { t } = useTranslation('marketplace')
  const { source, contents } = plan
  return [
    source.kind === 'kettu' ? (meta.publisher ?? t('community.source')) : null,
    pluginSourceLabel(source),
    contents.version ?? t('pluginConsent.unknownVersion'),
    source.kind === 'local' && !source.zip ? t('plugin.install.dev') : null,
    where,
  ]
    .filter(Boolean)
    .join(' · ')
}

function ConsentHeader({
  contents,
  meta,
  title,
  line,
  onClose,
}: {
  contents: PluginContents
  meta: PluginMeta
  title: string
  line: string
  onClose: () => void
}) {
  const { t } = useTranslation('common')
  return (
    <header className="mx-sheet-head">
      <ItemTile
        subject={kettuPluginSubject({
          name: contents.name,
          official: meta.official,
          icon: contents.icon,
        })}
      />
      <div className="mx-sheet-head__text">
        <DialogTitle className="mx-sheet-head__title">{title}</DialogTitle>
        {line && (
          <p className="mx-sheet-head__sub" data-selectable="">
            {line}
          </p>
        )}
      </div>
      <button
        type="button"
        className="mx-sheet-head__close"
        aria-label={t('actions.close')}
        onClick={onClose}
      >
        <Icon icon={Cancel01Icon} size={16} />
      </button>
    </header>
  )
}

/** Shows why an install failed on a card longer than its window, where that is below the fold. */
const intoView = (box: HTMLElement | null): void => box?.scrollIntoView({ block: 'nearest' })

/** The one card an install asks for: what it adds, where it connects, what its script may do. */
export function PluginConsent({
  plan,
  meta,
  stay,
  onInstalled,
  onSettled,
  onInFlightChange,
  onClose,
  queued,
  onCancelRest,
}: {
  plan: PluginPlan
  meta: PluginMeta
  /** Keeps the current page open instead of opening the plugin's page after installing. */
  stay?: PluginInstallStay
  /** Where this card is in a queue of several added at once. */
  queued?: { index: number; total: number }
  /** Drops the cards waiting behind this one. */
  onCancelRest?: () => void
  onInstalled?: (plugin: InstalledYuyuPlugin) => void
  /** Called once the initial inspected plan token is consumed or discarded. */
  onSettled?: () => void
  /** Reports whether an install request on this consent card is currently in flight. */
  onInFlightChange?: (inFlight: boolean) => void
  onClose: () => void
}) {
  const { t } = useTranslation(['marketplace', 'common'])
  const scope = useHostScope()
  const { hasMultipleComputers } = useMarketplaceScopeInfo()
  const { contents } = plan
  const name = pluginTitle(contents, currentLocale())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const done = useRef(false)
  const folds = useCardRequestFolds()
  const needsUpgrade = !!plan.platformIssues?.length
  // Past the plugin's newest supported version, updating Kettu cannot help: the plugin must update.
  const tooNew = needsUpgrade && plan.hostTooNew === true
  const mountedRef = useRef(true)
  const stayRef = useRef(stay)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    stayRef.current = stay
  }, [stay])
  const packages = [plan, ...(plan.requires ?? []).map((needed) => needed.plan)]
  const runsPrograms = packages.some(
    (each) =>
      each &&
      (each.contents.programs ||
        each.contents.permissions.includes(RUNS_PROGRAMS) ||
        each.contents.servers.some((server) => server.type === 'stdio')),
  )
  const runsScript = packages.some((each) => each?.contents.script)
  // What is downloaded once Install is clicked.
  const downloads = packages.flatMap((each) =>
    each?.program?.bar === null && each.program.own && !isFolderProgram(each.program.own)
      ? [each.program.own]
      : [],
  )
  const targetHostLabel =
    hasMultipleComputers || scope.hostId !== null ? resolveHostLabel(scope.hostId) : null
  const ownByline = useByline(plan, meta, targetHostLabel)
  const byline = queued
    ? `${ownByline} · ${t('get.queue.position', { index: queued.index, total: queued.total })}`
    : ownByline

  const releaseInitialPlan = () => {
    if (done.current) return
    done.current = true
    onSettled?.()
    discardPlan(scope, plan.token)
  }

  const close = () => {
    // A card closed without installing gives the held package back.
    releaseInitialPlan()
    onClose()
  }
  const install = async () => {
    if (busy || needsUpgrade || plan.blocked !== null) return
    if (folds.interceptAllow(true)) return
    setBusy(true)
    onInFlightChange?.(true)
    setError(null)
    try {
      const plugin = await installPlan(scope, plan)
      done.current = true
      onSettled?.()
      useInstallFailures.getState().clear(scope.hostId, pluginKeyOf(plan.source))
      // In a queue the next card follows, so the page stays where it is.
      const land = !queued && shouldLandAfterPluginInstall(stayRef.current)
      onInstalled?.(plugin)
      onClose()
      pluginReady(
        scope,
        plugin,
        land ? undefined : () => landOnPlugin(plugin, scope.hostId),
        () => void uninstallPlugin(scope, plugin).catch(() => {}),
      )
      if (land) landOnPlugin(plugin, scope.hostId)
    } catch (e) {
      if (!mountedRef.current) {
        releaseInitialPlan()
      } else {
        setError(errorMessage(e))
      }
    } finally {
      onInFlightChange?.(false)
      if (mountedRef.current) setBusy(false)
    }
  }
  // Those it needs may stand below the fold, so the button says that it installs more than one.
  const count = 1 + (plan.requires?.filter((needed) => needed.plan).length ?? 0)
  return (
    <Dialog
      protected
      surface="plugin-consent"
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <SettingsDialogContent className="mx-sheet-dialog mx-plugin-consent">
        <RequestFoldsContext value={folds}>
          <ConsentHeader
            contents={contents}
            meta={meta}
            title={t(plan.replaces ? 'plugin.install.replaceTitle' : 'plugin.install.title', {
              name,
            })}
            line={byline}
            onClose={() => !busy && close()}
          />
          <div className="mx-sheet-body">
            {needsUpgrade && (
              <div className="mx-errbox" role="alert">
                <span className="mx-errbox__ic" aria-hidden="true">
                  <Icon icon={Alert02Icon} size={16} />
                </span>
                <div className="mx-errbox__body">
                  <b>{t(tooNew ? 'pluginConsent.hostTooNew' : 'pluginConsent.needsUpgrade')}</b>
                  {tooNew && <p>{t('pluginConsent.hostTooNewHint')}</p>}
                  {plan.platformIssues?.map((issue) => (
                    <p key={issue} data-selectable="">
                      {issue}
                    </p>
                  ))}
                </div>
              </div>
            )}
            {plan.blocked && !needsUpgrade && (
              <div className="mx-errbox" role="alert">
                <span className="mx-errbox__ic" aria-hidden="true">
                  <Icon icon={Alert02Icon} size={16} />
                </span>
                <div className="mx-errbox__body">
                  <b>{t('installSheet.plugin.blockedTitle', { name })}</b>
                  <p data-selectable="">{plan.blocked}</p>
                </div>
              </div>
            )}
            {plan.recall && <RecallWarning recall={plan.recall} />}
            <PackageLines plan={plan} />
            {plan.requires && <NeededPlugins requires={plan.requires} />}
            {error && (
              <div ref={intoView} className="mx-errbox" role="alert">
                <span className="mx-errbox__ic" aria-hidden="true">
                  <Icon icon={Alert02Icon} size={16} />
                </span>
                <div className="mx-errbox__body">
                  <b>{t('installSheet.plugin.failedTitle', { name })}</b>
                  <p data-selectable="">{error}</p>
                </div>
              </div>
            )}
          </div>
          <div className="mx-sheet-foot">
            <span className="mx-sheet-foot__note">
              <Icon
                icon={runsScript || runsPrograms ? Shield01Icon : InformationCircleIcon}
                size={14}
              />
              <span>
                {busy && downloads.length > 0
                  ? t('plugin.program.downloading', {
                      name: new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(
                        downloads.map(programName),
                      ),
                      size: storageBytes(downloads.reduce((sum, { size }) => sum + size, 0)),
                    })
                  : count > 1 && (plan.recall || queued)
                    ? t('plugin.needs.install', { count })
                    : t(
                        runsPrograms
                          ? 'installSheet.plugin.programsOutsideSandbox'
                          : runsScript
                            ? 'installSheet.plugin.runsInSandbox'
                            : 'installSheet.plugin.noScriptRuns',
                      )}
              </span>
            </span>
            <div className="mx-sheet-foot__acts">
              {queued && onCancelRest && (
                <SetButton
                  size="md"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    onCancelRest()
                    close()
                  }}
                >
                  {t('get.queue.cancelRest')}
                </SetButton>
              )}
              <SetButton size="md" variant="ghost" disabled={busy} onClick={close}>
                {queued ? t('get.queue.skip') : t('common:actions.cancel')}
              </SetButton>
              {needsUpgrade && !tooNew ? (
                <SetButton
                  size="md"
                  variant="primary"
                  onClick={() => {
                    close()
                    openFleetUpdatesSettings({ hostId: scope.hostId })
                  }}
                >
                  {t('pluginConsent.upgrade')}
                </SetButton>
              ) : (
                <SetButton
                  size="md"
                  variant={plan.recall ? 'destructive' : 'primary'}
                  loading={busy}
                  disabled={plan.blocked !== null}
                  onClick={() => void install()}
                >
                  {plan.recall
                    ? t('recall.installAnyway')
                    : queued
                      ? t('get.queue.installNext')
                      : count > 1
                        ? t('plugin.needs.install', { count })
                        : t('get.verb.install')}
                </SetButton>
              )}
            </div>
          </div>
        </RequestFoldsContext>
      </SettingsDialogContent>
    </Dialog>
  )
}

/** The permissions an update would have that the installed version does not, and the rest. */
function updateSplit(plugin: InstalledYuyuPlugin): { added: string[]; unchanged: string[] } {
  const held = plugin.held
  const added = held?.permissions ?? []
  const declared = held?.declared ?? [...plugin.contents.permissions, ...added]
  return { added, unchanged: declared.filter((permission) => !added.includes(permission)) }
}

interface UpdateReviewProps {
  plugin: InstalledYuyuPlugin
  onOpenChange: (open: boolean) => void
}

/** Mount once per review so a background refresh cannot replace the user's choice. */
export function PluginUpdateDialog({ open, ...props }: UpdateReviewProps & { open: boolean }) {
  return open ? <UpdateReview {...props} /> : null
}

function UpdateReview({ plugin, onOpenChange }: UpdateReviewProps) {
  const { t } = useTranslation(['marketplace', 'common'])
  const scope = useHostScope()
  const held = plugin.held
  const [shown] = useState(() => ({
    hostId: scope.hostId,
    pluginId: plugin.id,
    revision: held?.revision,
    token: held?.updateToken,
  }))
  const [busy, setBusy] = useState<'apply' | 'skip' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showUnchanged, setShowUnchanged] = useState(false)
  const folds = useCardRequestFolds()
  const id = useId()
  if (!held) return null
  const stale =
    shown.hostId !== scope.hostId ||
    shown.pluginId !== plugin.id ||
    shown.revision !== held.revision ||
    shown.token !== held.updateToken
  const name = pluginTitle(plugin.contents, currentLocale())
  const current = plugin.contents.version
  const next = held.version
  const preview = held.contents
  const host = scope.hostId !== null ? resolveHostLabel(scope.hostId) : null
  const { added, unchanged } = updateSplit(plugin)
  const addedRows = permissionRows(added)
  const unchangedRows = permissionRows(unchanged)
  const nowScript = held.script && plugin.contents.script === null
  const addedServers = held.servers ?? []
  const unchangedServers = (preview ?? plugin.contents).servers.filter(
    (server) =>
      (server.variables?.length || server.usesSecrets) &&
      !addedServers.some((added) => added.name === server.name),
  )
  // The other form of `native` is one of Kettu's own plugins.
  const newProgram = holdsProgram(plugin)
  const addedNative = held.native === true && !newProgram
  const hasAddedDetails =
    addedRows.length > 0 ||
    nowScript ||
    addedServers.length > 0 ||
    addedNative ||
    newProgram ||
    (held.allows ?? []).length > 0
  const onlyProgram = holdsProgramOnly(plugin)
  const run = async (which: 'apply' | 'skip') => {
    if (stale || busy) return
    if (which === 'apply' && folds.interceptAllow(true)) return
    setBusy(which)
    setError(null)
    try {
      if (which === 'apply') await applyHeldUpdate(scope, plugin)
      else await declineHeldUpdate(scope, plugin)
      onOpenChange(false)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Dialog
      protected
      surface="plugin-consent"
      open
      onOpenChange={(value) => {
        if (!busy) onOpenChange(value)
      }}
    >
      <SettingsDialogContent className="mx-sheet-dialog mx-plugin-consent">
        <RequestFoldsContext value={folds}>
          <ConsentHeader
            contents={plugin.contents}
            meta={{}}
            title={
              next
                ? t('plugin.update.title', { name, version: next })
                : t('plugin.update.titleNoVersion', { name })
            }
            line={[
              pluginSourceLabel(plugin.source),
              onlyProgram
                ? current
                  ? t('plugin.update.lineProgram', { version: current })
                  : t('plugin.update.lineProgramNoVersion')
                : current,
              host,
            ]
              .filter(Boolean)
              .join(' · ')}
            onClose={() => !busy && onOpenChange(false)}
          />
          <div className="mx-sheet-body">
            {stale && (
              <div className="mx-errbox" role="alert">
                {t('pluginConsent.stale')}
              </div>
            )}
            {unchangedServers.length > 0 && (
              <Group heading={t('plugin.holds.connects')}>
                {unchangedServers.map((server) => (
                  <ServerLine key={server.name} server={server} />
                ))}
              </Group>
            )}
            {preview && <DeclarationChanges current={plugin.contents} next={preview} />}
            {(!preview || hasAddedDetails) && (
              <Group
                heading={
                  next
                    ? t('plugin.update.newIn', { version: next })
                    : t('plugin.update.newInNoVersion')
                }
              >
                {nowScript && (
                  <Line
                    icon={SCRIPT_ICON}
                    title={t('plugin.update.nowScript')}
                    note={t('plugin.script.heading')}
                  />
                )}
                {addedServers.map((server) => (
                  <ServerLine
                    key={`server:${server.name}`}
                    server={server}
                    change={server.change}
                    previousUrl={
                      server.previousUrl ??
                      (server.change === 'changed'
                        ? plugin.contents.servers.find(
                            (item) => item.name === server.name && item.type !== 'stdio',
                          )?.runs
                        : undefined)
                    }
                  />
                ))}
                {addedNative && (
                  <Line
                    icon={Shield01Icon}
                    risk="high"
                    alarming
                    tag={<span className="k-plug-high">{t('plugin.risk.high')}</span>}
                    title={t('plugin.update.native')}
                    note={t('plugin.update.nativeNote')}
                  />
                )}
                {newProgram && (
                  <Line
                    icon={ComputerTerminal01Icon}
                    risk="high"
                    alarming
                    tag={<span className="k-plug-high">{t('plugin.risk.high')}</span>}
                    title={t('plugin.update.program')}
                    note={t('plugin.update.programNote')}
                  />
                )}
                <AllowanceLines allows={held.allows} added />
                {addedRows.map((row) => (
                  <PermissionLine key={row.permission} row={row} />
                ))}
                {!hasAddedDetails && (
                  <Line icon={InformationCircleIcon} title={t('plugin.script.noPermissions')} />
                )}
              </Group>
            )}
            {preview && (
              <PluginAccess
                contents={{ ...preview, permissions: scriptPermissions(preview) }}
                promptPermissions={held.promptPermissions}
              />
            )}
            {!preview && unchangedRows.length > 0 && (
              <section className="k-plug-group">
                <button
                  type="button"
                  className="k-plug-fold"
                  aria-expanded={showUnchanged}
                  aria-controls={`${id}-unchanged`}
                  onClick={() => setShowUnchanged((v) => !v)}
                >
                  <span>{t('plugin.update.unchanged')}</span>
                  <span className="k-plug-fold__count">
                    {t('plugin.update.unchangedCount', { count: unchangedRows.length })}
                    <Icon icon={ArrowDown01Icon} size={12} />
                  </span>
                </button>
                {showUnchanged && (
                  <div id={`${id}-unchanged`} className="k-mkt-list">
                    {unchangedRows.map((row) => (
                      <PermissionLine key={row.permission} row={row} />
                    ))}
                  </div>
                )}
              </section>
            )}
            {error && (
              <p className="k-plug-problem" role="alert" data-selectable="">
                <Icon icon={Alert02Icon} size={14} />
                {error}
              </p>
            )}
            <p className="k-plug-quiet">
              <Icon icon={InformationCircleIcon} size={13} />
              {next
                ? t('get.update.skipNote', { version: next })
                : t('get.update.skipNoteNoVersion')}
            </p>
          </div>
          <div className="mx-sheet-foot justify-end">
            <SetButton
              size="md"
              variant="ghost"
              loading={busy === 'skip'}
              disabled={stale || busy !== null}
              onClick={() => void run('skip')}
            >
              {t('get.update.skip')}
            </SetButton>
            <SetButton
              size="md"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => onOpenChange(false)}
            >
              {t('get.update.later')}
            </SetButton>
            <SetButton
              size="md"
              variant="primary"
              loading={busy === 'apply'}
              disabled={stale || busy !== null}
              onClick={() => void run('apply')}
            >
              {t('plugin.update.apply')}
            </SetButton>
          </div>
        </RequestFoldsContext>
      </SettingsDialogContent>
    </Dialog>
  )
}

/** Add a plugin from a GitHub address: a repository, or a folder in one. */
export function AddPluginGithubDialog({
  open,
  onOpenChange,
  install,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  install: PluginInstall
}) {
  return (
    <Dialog protected surface="plugin-consent" open={open} onOpenChange={onOpenChange}>
      <SettingsDialogContent>
        {open && <AddPluginGithubForm install={install} onDone={() => onOpenChange(false)} />}
      </SettingsDialogContent>
    </Dialog>
  )
}

function AddPluginGithubForm({ install, onDone }: { install: PluginInstall; onDone: () => void }) {
  const { t } = useTranslation(['marketplace', 'common'])
  const id = useId()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const trimmed = url.trim()
  const ready = isGithubAddress(trimmed)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    // A failure shows as a toast, so the dialog closes only once the consent card is up.
    const shown = await install.start(
      { kind: 'github', url: trimmed },
      { onInstalled: () => setMarketplaceTab('installed') },
    )
    setBusy(false)
    if (shown) onDone()
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <SettingsDialogHeader title={t('plugin.add.githubTitle')}>
        {t('plugin.add.githubDescription')}
      </SettingsDialogHeader>
      <SettingsDialogBody>
        <SettingsField
          label={t('plugin.add.url')}
          htmlFor={`${id}-url`}
          hint={trimmed && !ready ? t('plugin.add.urlInvalid') : t('plugin.add.urlHint')}
        >
          <input
            id={`${id}-url`}
            className={DIALOG_MONO_FIELD}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            inputMode="url"
            aria-invalid={trimmed && !ready ? true : undefined}
            placeholder={t('plugin.add.urlPlaceholder')}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </SettingsField>
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <DialogClose render={<SetButton size="md" variant="ghost" />}>
          {t('common:actions.cancel')}
        </DialogClose>
        <SetButton size="md" variant="primary" type="submit" loading={busy} disabled={!ready}>
          {t('plugin.add.githubSubmit')}
        </SetButton>
      </SettingsDialogFooter>
    </form>
  )
}

import { useEffect, useId, useRef, useState } from 'react'
import { Key01Icon, MoreHorizontalIcon, SquareLock02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  profileTargets,
  validProfileModel,
  type ProfileChange,
  type ProfileManage,
  type ProfileView,
  type SecretState,
} from '@shared/plugin-profiles'
import { PLATFORM_LIMITS, type PlatformProfile } from '@shared/plugin-platform'
import { PLUGIN_SECRET_BYTES } from '@shared/plugins'
import { Icon } from '@renderer/components/affect/app-shell'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Dialog } from '@renderer/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { usePluginLabel } from '@renderer/features/plugin-pages/entries'
import { pluginPageInvalidated } from '@renderer/features/plugin-pages/page-events'
import { languageText } from '@renderer/features/plugin-views/plugin-text'
import { ControlError, Pill, SetButton, SettingSwitch } from '@renderer/features/settings/controls'
import {
  EmptyRow,
  Group,
  PendingCard,
  RowFrame,
  RowGroup,
  RowText,
} from '@renderer/features/settings/rows'
import {
  DIALOG_FIELD,
  DIALOG_MONO_FIELD,
  SettingsDialogBody,
  SettingsDialogContent,
  SettingsDialogFooter,
  SettingsDialogHeader,
  SettingsField,
} from '@renderer/features/settings/settings-dialog'
import { SETTINGS_CORE_STYLES } from '@renderer/features/settings/settings-styles'
import { currentLocale } from '@renderer/lib/i18n'
import { isMac, isWindows } from '@renderer/lib/platform'
import { usePersistentStyles } from '@renderer/lib/persistent-styles'
import { guardMainNavigation, useUnsavedGuard } from '@renderer/stores/unsaved-guard'

type Row = ProfileView['rows'][number]
type Field = ProfileView['settings'][number]
type Selection = Omit<ProfileManage, 'type'> | { action: 'secret'; key: string }
type Commit = (change: ProfileChange) => Promise<boolean>

type Edit =
  | { action: 'secret'; field: Field }
  | { action: 'add' | 'edit' | 'copy'; template: PlatformProfile; row?: Row }

function resolveSelection(
  view?: ProfileView,
  selection?: Selection,
): Edit | { action: 'delete' | 'disable' | 'setDefault'; row: Row } | undefined {
  if (!view || view.locked || !selection) return
  if (selection.action === 'secret') {
    const field = view.settings.find((item) => item.key === selection.key)
    if (field?.access === 'read' && field.secretState !== 'locked')
      return { action: 'secret', field }
    return
  }
  const template = view.templates.find((item) => item.id === selection.template)
  if (!template) return
  const { action } = selection
  if (action === 'add') return { action, template }
  const row = view.rows.find((item) => item.id === selection.id && item.template === template.id)
  if (!row || row.secretState === 'locked') return
  if (action === 'copy' || action === 'edit') return { action, template, row }
  return { action, row }
}

function KeyStatus({ state }: { state: SecretState }) {
  const { t } = useTranslation('marketplace')
  return (
    <span className="inline-flex items-center gap-1">
      <Icon icon={state === 'locked' ? SquareLock02Icon : Key01Icon} size={12} />
      {t(`plugin.profiles.${state}`)}
    </span>
  )
}

function ProfileList({ view, choose }: { view: ProfileView; choose: (action: Selection) => void }) {
  const { t } = useTranslation('marketplace')
  return (
    <>
      {view.templates.map((template) => {
        const rows = view.rows.filter((row) => row.template === template.id)
        const full =
          view.rows.length >= PLATFORM_LIMITS.profileInstances ||
          Boolean(template.secretKey && rows.length)
        const locked = view.locked
        return (
          <Group
            key={template.id}
            label={t('plugin.profiles.endpoint', { template: template.id })}
            count={rows.length}
            actions={
              <SetButton
                disabled={locked || full}
                onClick={() => choose({ action: 'add', template: template.id })}
              >
                {t('plugin.profiles.add')}
              </SetButton>
            }
          >
            {!rows.length && (
              <EmptyRow title={t(locked ? 'plugin.profiles.locked' : 'plugin.profiles.empty')} />
            )}
            {rows.map((row) => {
              const select = (action: ProfileManage['action']) => () =>
                choose({ action, template: row.template, id: row.id })
              return (
                <RowFrame
                  key={row.id}
                  text={
                    <RowText
                      name={
                        <span className="flex flex-wrap items-center gap-1.5">
                          <bdi className="wrap-anywhere">{row.label}</bdi>
                          {row.isDefault && (
                            <Pill tone="primary">{t('plugin.profiles.default')}</Pill>
                          )}
                          {!row.enabled && <Pill>{t('plugin.profiles.disabled')}</Pill>}
                        </span>
                      }
                      description={
                        <span className="flex flex-wrap items-center gap-x-2">
                          <span className="wrap-anywhere">{row.model}</span>
                          <KeyStatus state={locked ? 'locked' : row.secretState} />
                        </span>
                      }
                    />
                  }
                >
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      disabled={locked || row.secretState === 'locked'}
                      render={
                        <SetButton
                          variant="ghost"
                          icon={<Icon icon={MoreHorizontalIcon} size={16} />}
                          aria-label={t('listing.more', { name: row.label })}
                        />
                      }
                    />
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={select('edit')}>
                        {t('plugin.profiles.edit')}
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={full} onClick={select('copy')}>
                        {t('plugin.profiles.copy')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!row.enabled || row.isDefault}
                        onClick={select('setDefault')}
                      >
                        {t('plugin.profiles.setDefault')}
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={!row.enabled} onClick={select('disable')}>
                        {t('plugin.profiles.disable')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={select('delete')}>
                        {t('plugin.profiles.delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </RowFrame>
              )
            })}
          </Group>
        )
      })}
      {view.settings.length > 0 && (
        <Group label={t('plugin.profiles.readable')}>
          {view.settings.map((field) => (
            <RowFrame
              key={field.key}
              text={
                <RowText
                  name={<bdi>{languageText(field.title, currentLocale()) || field.key}</bdi>}
                  description={<KeyStatus state={view.locked ? 'locked' : field.secretState} />}
                />
              }
            >
              <SetButton
                disabled={view.locked || field.secretState === 'locked'}
                onClick={() => choose({ action: 'secret', key: field.key })}
              >
                {t(
                  field.secretState === 'set' ? 'plugin.secret.change' : 'plugin.secret.setAction',
                )}
              </SetButton>
            </RowFrame>
          ))}
        </Group>
      )}
    </>
  )
}

function Editor({
  edit,
  save,
  cancel,
  busy,
}: {
  edit: Edit
  save: Commit
  cancel: () => void
  busy: boolean
}) {
  const { t } = useTranslation(['marketplace', 'common'])
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const field = edit.action === 'secret' ? edit.field : undefined
  const row = edit.action !== 'secret' ? edit.row : undefined
  const [address, setAddress] = useState(row?.address ?? '')
  const [model, setModel] = useState(row?.model ?? '')
  const initialLabel = edit.action === 'copy' ? '' : (row?.label ?? '')
  const [label, setLabel] = useState(initialLabel)
  const [enabled, setEnabled] = useState(row?.enabled ?? true)
  const [keyState, setKeyState] = useState<'empty' | 'valid' | 'invalid'>('empty')
  const [consent, setConsent] = useState(false)
  const [proxyCheck, setProxyCheck] = useState<{ address: string; restricted: boolean } | null>(
    null,
  )
  const entered = keyState !== 'empty'
  const changed = address !== (row?.address ?? '') || model !== (row?.model ?? '')
  const mustEnter = edit.action !== 'edit' || changed || row?.secretState !== 'set'
  const dirty =
    entered || consent || changed || label !== initialLabel || enabled !== (row?.enabled ?? true)
  const validModel = validProfileModel(model)
  const targets =
    edit.action === 'secret' || !validModel ? null : profileTargets(edit.template, address, model)
  const hasTargets = targets !== null
  useEffect(() => {
    if (edit.action === 'secret' || !hasTargets || !address) return
    const check = window.kettu.pluginProfiles?.checkAddress
    if (!check) return
    let active = true
    const timer = setTimeout(() => {
      void check(address)
        .then((res) => {
          if (active) setProxyCheck({ address, restricted: res.restricted })
        })
        .catch(() => {
          if (active) setProxyCheck({ address, restricted: false })
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [edit.action, address, hasTargets])
  const proxyRestricted = Boolean(
    edit.action !== 'secret' &&
    hasTargets &&
    address &&
    proxyCheck?.address === address &&
    proxyCheck.restricted,
  )
  const invalidAddress = Boolean(address && validModel && (!targets || proxyRestricted))
  const canEnter = field ? !field.sync || consent : Boolean(targets && !proxyRestricted)
  const valid =
    canEnter && (!mustEnter || entered) && keyState !== 'invalid' && Boolean(field || label.trim())
  const clearInput = () => {
    if (input.current) input.current.value = ''
    setKeyState('empty')
  }
  useEffect(() => {
    const node = input.current
    return () => {
      if (node) node.value = ''
    }
  }, [])
  const submit = () => {
    if (!valid || busy || !input.current) return false
    const value = input.current.value
    clearInput()
    if (edit.action === 'secret') {
      return save({ action: 'secret', key: edit.field.key, value, ...(consent && { consent }) })
    }
    return save({
      action: edit.action,
      template: edit.template.id,
      ...(row && { id: row.id }),
      address,
      model,
      label: label.trim(),
      enabled,
      ...(value && { value }),
    })
  }
  useUnsavedGuard({
    scope: 'main',
    dirty,
    name: t('plugin.profiles.title'),
    validationError: valid ? null : t('plugin.profiles.incomplete'),
    onSave: submit,
  })
  return (
    <>
      <SettingsDialogBody className="overflow-y-auto">
        {edit.action === 'secret' ? (
          <>
            <p>{t('pluginConsent.read')}</p>
            {edit.field.sync ? (
              <label className="flex items-start gap-2">
                <Checkbox
                  className="mt-0.5"
                  checked={consent}
                  disabled={busy}
                  onCheckedChange={(checked) => {
                    clearInput()
                    setConsent(checked)
                  }}
                />
                {t('plugin.profiles.consent')}
              </label>
            ) : (
              <p>{t('pluginConsent.local')}</p>
            )}
          </>
        ) : (
          <>
            <SettingsField label={t('plugin.profiles.name')} htmlFor={id + '-name'}>
              <input
                id={id + '-name'}
                className={DIALOG_FIELD}
                autoFocus
                autoComplete="off"
                maxLength={80}
                disabled={busy}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </SettingsField>
            <SettingsField label={t('plugin.profiles.model')} htmlFor={id + '-model'}>
              <input
                id={id + '-model'}
                className={DIALOG_MONO_FIELD}
                spellCheck={false}
                autoComplete="off"
                maxLength={128}
                disabled={busy}
                aria-invalid={Boolean(model && !validModel)}
                value={model}
                onChange={(event) => {
                  clearInput()
                  setModel(event.target.value)
                }}
              />
              {model && !validModel && (
                <ControlError error={t('plugin.profiles.invalidModel')} wrap />
              )}
            </SettingsField>
            <SettingsField label={t('plugin.profiles.address')} htmlFor={id + '-address'}>
              <input
                id={id + '-address'}
                dir="ltr"
                className={DIALOG_MONO_FIELD}
                spellCheck={false}
                autoComplete="off"
                placeholder="https://api.example.com/v1"
                maxLength={2048}
                disabled={busy}
                aria-invalid={invalidAddress}
                value={address}
                onChange={(event) => {
                  clearInput()
                  setAddress(event.target.value)
                }}
              />
              {invalidAddress && <ControlError error={t('plugin.profiles.restricted')} wrap />}
              {targets && !proxyRestricted && (
                <div className="kettu-sd__hint">
                  {t('plugin.profiles.targets', { auth: edit.template.auth })}
                  {targets.map((url, index) => (
                    <div key={index} className="wrap-anywhere font-mono" dir="ltr">
                      {url}
                    </div>
                  ))}
                </div>
              )}
            </SettingsField>
            <RowGroup>
              <RowFrame text={<RowText name={t('plugin.profiles.enabled')} />}>
                <SettingSwitch
                  label={t('plugin.profiles.enabled')}
                  checked={enabled}
                  disabled={busy}
                  onChange={setEnabled}
                />
              </RowFrame>
            </RowGroup>
          </>
        )}
        <SettingsField
          label={
            field
              ? languageText(field.title, currentLocale()) || field.key
              : t('plugin.profiles.key')
          }
          htmlFor={id + '-secret'}
          hint={field ? undefined : t('pluginConsent.inject')}
        >
          <input
            id={id + '-secret'}
            type="password"
            autoFocus={Boolean(field && !field.sync)}
            ref={input}
            className={DIALOG_MONO_FIELD}
            autoComplete="new-password"
            spellCheck={false}
            placeholder={t(mustEnter ? 'plugin.secret.placeholder' : 'plugin.profiles.keep')}
            disabled={busy || !canEnter}
            onChange={(event) => {
              const value = event.target.value
              const fits =
                value.length <= PLUGIN_SECRET_BYTES &&
                new TextEncoder().encode(value).length <= PLUGIN_SECRET_BYTES
              setKeyState(!value ? 'empty' : fits && value.trim() ? 'valid' : 'invalid')
            }}
          />
          {keyState === 'invalid' && <ControlError error={t('plugin.profiles.tooLong')} wrap />}
          {row && !entered && (changed || edit.action === 'copy') && <KeyStatus state="reenter" />}
        </SettingsField>
      </SettingsDialogBody>
      <SettingsDialogFooter>
        <SetButton disabled={busy} onClick={cancel}>
          {t('common:actions.cancel')}
        </SetButton>
        <SetButton variant="primary" disabled={!valid} loading={busy} onClick={() => void submit()}>
          {t('plugin.secret.save')}
        </SetButton>
      </SettingsDialogFooter>
    </>
  )
}

export default function PluginProfilesDialog({
  pluginId,
  request,
  onClose,
}: {
  pluginId: string
  request?: ProfileManage
  onClose: () => void
}) {
  const { t } = useTranslation(['marketplace', 'common'])
  usePersistentStyles(SETTINGS_CORE_STYLES)
  const [view, setView] = useState<ProfileView>()
  const [selection, choose] = useState<Selection | undefined>(request)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'readError' | 'saveError'>()
  const [revision, setRevision] = useState(0)
  const label = usePluginLabel(pluginId)
  const plugin = view && label(view.title, view.source)
  useEffect(() => {
    let active = true
    void window.kettu.pluginProfiles.read(pluginId).then(
      (next) => {
        if (active) setView(next)
      },
      () => {
        if (active) setError('readError')
      },
    )
    return () => {
      active = false
    }
  }, [pluginId, revision])

  const reload = (failed = false) => {
    choose(undefined)
    setView(undefined)
    setError(failed ? 'saveError' : undefined)
    setRevision((current) => current + 1)
  }
  // Opened for one change, the window goes with it; opened to manage, it returns to the list.
  const finish = () => {
    if (request) onClose()
    else choose(undefined)
  }
  const save: Commit = async (change) => {
    if (!view || view.locked || busy) return false
    setBusy(true)
    try {
      setView(await window.kettu.pluginProfiles.save(pluginId, view.version, change))
      finish()
      return true
    } catch {
      reload(true)
      return false
    } finally {
      setBusy(false)
      // Its pages show what is saved here, and nothing else tells them that it changed.
      pluginPageInvalidated(null, pluginId)
    }
  }
  const screen = resolveSelection(view, selection)
  const leave = (next: () => void) => {
    if (busy) return
    if (screen && ('template' in screen || 'field' in screen)) guardMainNavigation(next)
    else next()
  }
  const cancel = () => leave(finish)
  const content = () => {
    if (screen) {
      if ('template' in screen || 'field' in screen) {
        return <Editor edit={screen} save={save} busy={busy} cancel={cancel} />
      }
      const { action, row } = screen
      return (
        <>
          <SettingsDialogBody className="overflow-y-auto">
            <RowText name={<bdi>{row.label}</bdi>} description={row.model} />
            {action === 'delete' && <p>{t('plugin.profiles.keepArtwork')}</p>}
          </SettingsDialogBody>
          <SettingsDialogFooter>
            <SetButton autoFocus disabled={busy} onClick={cancel}>
              {t('common:actions.cancel')}
            </SetButton>
            <SetButton
              loading={busy}
              variant={action === 'delete' ? 'destructive' : 'primary'}
              onClick={() => void save({ action, id: row.id })}
            >
              {t(`plugin.profiles.${action}`)}
            </SetButton>
          </SettingsDialogFooter>
        </>
      )
    }
    return (
      <>
        <SettingsDialogBody className="overflow-y-auto">
          {error && <ControlError error={t(`plugin.profiles.${error}`)} wrap />}
          {!view && error !== 'readError' && <PendingCard label={t('common:loading')} />}
          {view?.locked && (
            <ControlError
              error={t(
                isMac
                  ? 'plugin.profiles.unlock'
                  : isWindows
                    ? 'plugin.profiles.windowsStorage'
                    : 'plugin.profiles.linuxStorage',
              )}
              wrap
            />
          )}
          {view && (
            <ProfileList
              view={view}
              choose={(action) => {
                setError(undefined)
                choose(action)
              }}
            />
          )}
        </SettingsDialogBody>
        <SettingsDialogFooter>
          {(error === 'readError' || view?.locked) && (
            <SetButton onClick={() => reload()}>{t('common:actions.retry')}</SetButton>
          )}
          <SetButton onClick={onClose}>{t('common:actions.close')}</SetButton>
        </SettingsDialogFooter>
      </>
    )
  }
  return (
    <Dialog
      protected
      surface="secret-entry"
      open
      onOpenChange={(open) => {
        if (!open) leave(onClose)
      }}
    >
      <SettingsDialogContent className="grid-rows-[auto_minmax(0,1fr)_auto] overflow-y-hidden">
        <SettingsDialogHeader
          title={screen ? t(`plugin.profiles.${screen.action}`) : t('plugin.profiles.title')}
        >
          {plugin && (
            <span className="block max-h-20 overflow-y-auto wrap-anywhere">
              <bdi>{plugin.name}</bdi> · <bdi>{plugin.source}</bdi>
              {screen &&
                selection &&
                selection.action !== 'secret' &&
                view.templates.length > 1 && (
                  <>
                    {' '}
                    · <bdi>{selection.template}</bdi>
                  </>
                )}
            </span>
          )}
        </SettingsDialogHeader>
        {content()}
      </SettingsDialogContent>
    </Dialog>
  )
}

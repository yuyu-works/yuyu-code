// One provider's page: its name and master switch, what is wrong with it, its models and how it is
// reached.

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { pluginProvider } from '@shared/plugin-additions'
import {
  needsHeldKey,
  sameProviderName,
  testSavedProvider,
  type ModelProvider,
  type ProviderPreset,
  type ProviderPresetRoute,
} from '@shared/providers'
import { Icon } from '@renderer/components/affect/app-shell'
import { ProviderMark } from '@renderer/components/providers/provider-mark'
import { useRefresh } from '@renderer/components/refresh'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { isWeb } from '@renderer/lib/platform'
import { useConnectionStore } from '@renderer/stores/connection'
import { useHostScope } from '@renderer/stores/host-scope'
import {
  loadHostProviders,
  useHostProviders,
  useProvidersActions,
  type ProvidersScopeActions,
} from '@renderer/stores/providers'
import { openProviderSettings } from '@renderer/stores/view'
import { ControlError, SetButton, SettingSwitch, WindowRevokedNotice } from '../controls'
import { InlineHostName } from '../hosts-section'
import { EmptyCard, PendingCard } from '../rows'
import { hostOfEndpoints, presetConsoleName, providerErrorKindOf } from './helpers'
import { ProviderErrorAlert, ProviderKeyHeldAlert, UnconfirmedKeyAlert } from './provider-alert'
import { ProviderConnectionSection } from './provider-connection-section'
import {
  CopyProviderLinkDialog,
  EditEndpointsDialog,
  RemoveProviderConfirmDialog,
  UpdateKeyDialog,
} from './provider-detail-dialogs'
import { ProviderAgentsSection } from './provider-agents-section'
import { ProviderModelsSection } from './provider-models-section'
import { openProviderPlugin } from './provider-owner'
import { ProviderPluginLine } from './provider-plugin'

export function ProviderDetailPage({ providerId }: { providerId: string }) {
  const { t } = useTranslation('settings')
  const { hostId, request } = useHostScope()
  const state = useHostProviders(hostId)
  const connectionRevoked = useConnectionStore((s) => s.agentHost === 'revoked')
  const windowRevoked = state.windowRevoked || connectionRevoked
  const actions = useProvidersActions()

  useEffect(() => {
    if (!state.loaded && !state.loading) {
      void loadHostProviders({ hostId, request })
    }
  }, [hostId, request, state.loaded, state.loading])

  useEffect(() => {
    void actions.refreshModels({ providerIds: [providerId] }).catch(() => {})
  }, [actions, providerId])

  const provider = state.providers.find((item) => item.id === providerId) ?? null

  if (!state.loaded && state.loading) return <PendingCard label={t('sections.providers')} />

  if (!provider) {
    return (
      <div>
        <BackLink />
        {windowRevoked ? (
          <WindowRevokedNotice className="kmp-detail-alert" />
        ) : (
          <EmptyCard title={t('providers.list.empty')} />
        )}
      </div>
    )
  }

  return (
    <ProviderDetailBody
      key={provider.id}
      provider={provider}
      others={state.providers}
      presets={state.presets?.presets}
      actions={actions}
      windowRevoked={windowRevoked}
    />
  )
}

function BackLink() {
  const { t } = useTranslation('settings')
  return (
    <button type="button" className="k-back" onClick={() => openProviderSettings(null)}>
      <Icon icon={ArrowLeft01Icon} size={14} />
      {t('providers.detail.back')}
    </button>
  )
}

function HeroStatus({ provider, testing }: { provider: ModelProvider; testing: boolean }) {
  const { t } = useTranslation('settings')
  if (provider.disabled) {
    return <span className="kmp-st kmp-faint">{t('providers.detail.offEverywhere')}</span>
  }
  if (testing) return <span className="kmp-st kmp-faint">{t('providers.detail.testing')}</span>
  // What is wrong is told by the alert under the header.
  if (
    provider.status.state !== 'connected' ||
    provider.key.unconfirmed ||
    needsHeldKey(provider) ||
    provider.key.headersHeld
  ) {
    return null
  }
  return <span className="kmp-st">{t('providers.list.statusConnected')}</span>
}

function MoreMenu({
  provider,
  onTest,
  onCopyLink,
  onFollowPreset,
  onRemove,
}: {
  provider: ModelProvider
  onTest: () => void
  onCopyLink?: () => void
  onFollowPreset: (follow: boolean) => void
  onRemove: () => void
}) {
  const { t } = useTranslation('settings')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <SetButton
            variant="ghost"
            aria-label={t('providers.detail.moreActions')}
            icon={<Icon icon={MoreHorizontalIcon} size={16} />}
          />
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={provider.key.unconfirmed || needsHeldKey(provider)}
          onClick={onTest}
        >
          {t('providers.detail.testConnection')}
        </DropdownMenuItem>
        {onCopyLink && (
          <DropdownMenuItem onClick={onCopyLink}>
            {t('providers.detail.copyLink.action')}
          </DropdownMenuItem>
        )}
        {provider.presetId !== null && (
          <DropdownMenuCheckboxItem
            checked={provider.followPresetUpdates}
            onCheckedChange={(checked) => onFollowPreset(checked === true)}
          >
            {t('providers.detail.connection.followPreset')}
          </DropdownMenuCheckboxItem>
        )}
        {pluginProvider(provider.id) === null && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onRemove}>
              {t('providers.detail.remove.namedButton', { name: provider.name })}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ProviderDetailBody({
  provider,
  others,
  presets,
  actions,
  windowRevoked,
}: {
  provider: ModelProvider
  others: readonly ModelProvider[]
  presets: readonly ProviderPreset[] | undefined
  actions: ProvidersScopeActions
  windowRevoked: boolean
}) {
  const { t } = useTranslation('settings')
  const preset = presets?.find((p) => p.id === provider.presetId) ?? null
  const { run: runTest, phase: testPhase } = useRefresh()
  const [error, setError] = useState<string | null>(null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [connectionOpen, setConnectionOpen] = useState(false)
  const [copyOpen, setCopyOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  // A plugin sets its own provider's name, key and address, so its page is where they change.
  const { hostId } = useHostScope()
  const ofPlugin = pluginProvider(provider.id) !== null
  const canCopyLink = !isWeb && !windowRevoked && !ofPlugin && provider.kind !== 'plugin'
  const changeKey = () => {
    if (!openProviderPlugin(provider.id, hostId)) setKeyOpen(true)
  }
  const editAddress = () => {
    if (!openProviderPlugin(provider.id, hostId)) setConnectionOpen(true)
  }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const testing = testPhase === 'turning'
  const needsKey = needsHeldKey(provider)
  const headersHeld = provider.key.headersHeld === true
  const errorKind = providerErrorKindOf(provider)
  const hostLabel = hostOfEndpoints(provider.endpoints)

  const guard = (action: Promise<unknown>) => {
    setError(null)
    void action.catch((e: unknown) => {
      if (mounted.current) setError(errorMessage(e))
    })
  }
  const test = () => guard(runTest(() => testSavedProvider(actions, provider)))
  const testQuietly = (input: Parameters<ProvidersScopeActions['test']>[0]) =>
    void actions
      .test(input)
      .then(() => actions.refresh())
      .catch(() => {})

  const selectRoute = (route: ProviderPresetRoute) =>
    guard(
      runTest(async () => {
        const updated = await actions.updateProvider(provider.id, {
          routeId: route.id,
          endpoints: { ...route.endpoints },
        })
        if (
          !updated.key.unconfirmed &&
          !needsHeldKey(updated) &&
          !updated.key.headersHeld &&
          (updated.key.set || updated.isLocal)
        ) {
          await actions.test({ providerId: provider.id })
        }
        await actions.refresh()
      }),
    )

  const rename = async (draft: string): Promise<string | null> => {
    const name = draft.trim()
    if (!name || name === provider.name) return null
    const taken = others.find((o) => o.id !== provider.id && sameProviderName(o.name, name))
    if (taken) return t('providers.add.nameTaken', { name: taken.name })
    try {
      await actions.updateProvider(provider.id, { name })
      return null
    } catch (e) {
      return errorMessage(e)
    }
  }

  return (
    <div className="kmp-detail">
      <BackLink />
      {windowRevoked && <WindowRevokedNotice className="kmp-detail-alert" />}

      <header className="kmp-hero">
        <ProviderMark
          id={provider.icon || provider.presetId || provider.id}
          name={provider.name}
          isLocal={provider.isLocal}
          size={40}
          boxSize={40}
        />
        <div className="kmp-hero__t">
          <h1>
            {ofPlugin ? (
              <span className="k-title-edit">
                <span className="k-name">{provider.name}</span>
              </span>
            ) : (
              <InlineHostName
                value={provider.name}
                label={t('providers.detail.rename')}
                onSave={rename}
              />
            )}
          </h1>
          {hostLabel && (
            <p className="kmp-host-line">
              <span className="k-mono kmp-host-line__text">{hostLabel}</span>
            </p>
          )}
        </div>
        <span className="kmp-hero__end">
          <HeroStatus provider={provider} testing={testing} />
          <MoreMenu
            provider={provider}
            onTest={test}
            onCopyLink={canCopyLink ? () => setCopyOpen(true) : undefined}
            onFollowPreset={(followPresetUpdates) =>
              guard(actions.updateProvider(provider.id, { followPresetUpdates }))
            }
            onRemove={() => setRemoveOpen(true)}
          />
          <SettingSwitch
            label={provider.name}
            checked={!provider.disabled}
            onChange={(on) => guard(actions.updateProvider(provider.id, { disabled: !on }))}
          />
        </span>
      </header>

      <ControlError error={error} wrap />
      <ProviderPluginLine providerId={provider.id} />

      {needsKey && (
        <div className="kmp-detail-alert">
          <ProviderKeyHeldAlert onEdit={changeKey} />
        </div>
      )}
      {headersHeld && (
        <div className="kmp-detail-alert">
          <ProviderKeyHeldAlert headers onEdit={editAddress} />
        </div>
      )}
      {provider.key.unconfirmed && !needsKey && !headersHeld ? (
        <div className="kmp-detail-alert">
          <UnconfirmedKeyAlert
            endpoints={provider.endpoints}
            onConfirm={async () => {
              setError(null)
              try {
                await actions.confirmKey(provider)
                if (mounted.current) test()
              } catch (e) {
                if (mounted.current) setError(errorMessage(e))
              }
            }}
            onReplace={changeKey}
          />
        </div>
      ) : (
        errorKind &&
        !provider.disabled &&
        !needsKey && (
          <div className="kmp-detail-alert">
            <ProviderErrorAlert
              errorKind={errorKind}
              httpStatus={provider.status.httpStatus}
              rawMessage={provider.status.error}
              providerName={provider.name}
              consoleName={preset ? presetConsoleName(preset) : provider.name}
              consoleUrl={preset?.keyUrl}
              dashboardUrl={preset?.dashboardUrl || preset?.keyUrl || null}
              isLocal={provider.isLocal}
              retrying={testing}
              onRetry={test}
              onChangeKey={changeKey}
              onEditAddress={editAddress}
            />
          </div>
        )
      )}

      <ProviderAgentsSection provider={provider} onError={setError} />

      <ProviderModelsSection
        provider={provider}
        preset={preset}
        currency={
          provider.currency ?? provider.balance?.currency ?? provider.budget?.currency ?? 'USD'
        }
        actions={actions}
        onError={setError}
      />

      <ProviderConnectionSection
        provider={provider}
        preset={preset}
        testing={testing}
        actions={actions}
        onError={setError}
        onChangeKey={changeKey}
        onEdit={ofPlugin ? null : editAddress}
        onSelectRoute={selectRoute}
      />

      <UpdateKeyDialog
        open={keyOpen}
        provider={provider}
        onOpenChange={setKeyOpen}
        onSetKey={async (apiKey) => {
          await actions.setKey(provider.id, apiKey)
          testQuietly({ providerId: provider.id })
        }}
        onClearKey={async () => {
          await actions.clearKey(provider.id)
        }}
      />

      <EditEndpointsDialog
        open={connectionOpen}
        provider={provider}
        presetBalanceReader={preset?.balance?.reader ?? null}
        onOpenChange={setConnectionOpen}
        onSave={async (patch) => {
          const updated = await actions.updateProvider(provider.id, patch)
          if (!needsHeldKey(updated) && !updated.key.headersHeld && !updated.key.unconfirmed) {
            void testSavedProvider(actions, updated).catch(() => {})
          }
        }}
      />

      {canCopyLink && (
        <CopyProviderLinkDialog
          provider={provider}
          presets={presets}
          open={copyOpen}
          onOpenChange={setCopyOpen}
        />
      )}

      <RemoveProviderConfirmDialog
        provider={provider}
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        onConfirm={async () => {
          await actions.removeProvider(provider.id)
          if (!mounted.current) return
          toast(t('providers.toast.providerRemoved', { name: provider.name }))
          openProviderSettings(null)
        }}
      />
    </div>
  )
}

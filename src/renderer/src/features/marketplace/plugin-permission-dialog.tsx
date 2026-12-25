import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PluginPermissionAsk } from '@shared/plugins'
import { Dialog, DialogTitle } from '@renderer/components/ui/dialog'
import { SetButton } from '@renderer/features/settings/controls'
import { SettingsDialogContent } from '@renderer/features/settings/settings-dialog'
import { countdown } from '@renderer/lib/format'
import { errorCode, errorMessage, hostAt } from '@renderer/lib/host'
import { useSeconds } from '@renderer/lib/use-now'
import { useSourceText } from '@renderer/features/plugin-pages/entries'
import { useResolvedHostLabel } from '@renderer/stores/hosts'
import { dismissPermission, usePluginPermissions } from '@renderer/stores/plugin-permissions'
import { usePluginSurfacesStore } from '@renderer/stores/plugin-surfaces'
import { Group, PermissionLine } from './plugin-consent'
import { permissionRows } from './plugin-model'
import './marketplace-item.css'

export function PluginPermissionDialog() {
  const ask = usePluginPermissions((state) => state.pending[0])
  return ask ? <PermissionCard key={ask.requestId} ask={ask} /> : null
}

const PERMISSION_ARM_MS = 500

function PermissionCard({ ask }: { ask: PluginPermissionAsk }) {
  const { t } = useTranslation('marketplace')
  const sourceText = useSourceText()
  const host = useResolvedHostLabel(null)
  const surfaceOrigin = usePluginSurfacesStore(
    (state) =>
      state.byHost['']?.pages.find((item) => item.pluginId === ask.pluginId)?.origin ?? null,
  )
  const source = sourceText({ source: ask.source, origin: ask.origin ?? surfaceOrigin }).full
  const [row] = permissionRows([ask.permission]).filter((item) => item.nameKey !== null)
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState(false)
  const [error, setError] = useState<string>()
  const sending = useRef(false)
  const denyRef = useRef<HTMLButtonElement>(null)
  const remaining = ask.expiresAt - useSeconds()
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), PERMISSION_ARM_MS)
    return () => clearTimeout(timer)
  }, [ask.requestId])
  useEffect(() => {
    denyRef.current?.focus()
  }, [ask.requestId])
  useEffect(() => {
    if (remaining <= 0) dismissPermission(ask.requestId)
  }, [ask, remaining])

  const answer = async (allow: boolean) => {
    if (sending.current || (allow && (!row || !armed))) return
    if (ask.expiresAt <= Date.now()) {
      dismissPermission(ask.requestId)
      return
    }
    sending.current = true
    setBusy(true)
    setError(undefined)
    try {
      await hostAt(null, 'plugins.answerPermission', { requestId: ask.requestId, allow })
      dismissPermission(ask.requestId)
    } catch (reason) {
      if (errorCode(reason) === 'not_found') dismissPermission(ask.requestId)
      else setError(errorMessage(reason))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog
      protected
      surface="plugin-consent"
      open
      onOpenChange={(open) => {
        if (!open) void answer(false)
      }}
    >
      <SettingsDialogContent className="mx-sheet-dialog mx-plugin-consent">
        <header className="mx-sheet-head">
          <div className="mx-sheet-head__text col-span-full">
            <DialogTitle className="mx-sheet-head__title">
              {t('pluginConsent.confirm', { plugin: ask.title })}
            </DialogTitle>
            <p className="mx-sheet-head__sub" data-selectable="">
              {source} · {host}
            </p>
          </div>
        </header>
        <div className="mx-sheet-body">
          <Group>
            {row ? (
              <PermissionLine row={row} />
            ) : (
              <div className="mx-sheet-li">{t('pluginConsent.unavailable')}</div>
            )}
          </Group>
          <p className="text-muted-foreground text-sm">{t('pluginConsent.duration')}</p>
          {error && (
            <div className="mx-errbox" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="mx-sheet-foot">
          <span className="mx-sheet-foot__note">
            {t('pluginConsent.expires', { time: countdown(remaining) })}
          </span>
          <div className="mx-sheet-foot__acts">
            <SetButton
              ref={denyRef}
              autoFocus
              variant="ghost"
              disabled={busy}
              onClick={() => void answer(false)}
            >
              {t('pluginConsent.deny')}
            </SetButton>
            <SetButton
              variant="primary"
              disabled={busy || !armed || !row || remaining <= 0}
              onClick={() => void answer(true)}
            >
              {t('pluginConsent.allow')}
            </SetButton>
          </div>
        </div>
      </SettingsDialogContent>
    </Dialog>
  )
}

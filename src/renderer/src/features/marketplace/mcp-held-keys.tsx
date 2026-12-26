import { useState } from 'react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { specInputs, type HeldMarketKeys, type MarketServer } from '@shared/marketplace'
import { Icon } from '@renderer/components/affect/app-shell'
import { toast } from '@renderer/components/ui/toast'
import { SetButton } from '@renderer/features/settings/controls'
import { errorMessage } from '@renderer/lib/host'
import { useHostContext, useHostHas } from '@renderer/lib/host-features'
import { useHostScope } from '@renderer/stores/host-scope'
import { currentLocale } from '@renderer/lib/i18n'

/**
 * Shown while a server's saved keys are not confirmed for its address or command and wait for the
 * user. A daemon may offer a connected desktop confirmation for a plugin server.
 */
export function McpHeldKeys({
  server,
  held,
  editInputs,
  editServer,
}: {
  server: MarketServer
  held: HeldMarketKeys
  editInputs: () => void
  editServer: () => void
}) {
  const { t } = useTranslation('marketplace')
  const scope = useHostScope()
  const onHost = useHostContext()
  const isDaemon = useHostHas('remoteSwitch') === false
  const [busy, setBusy] = useState(false)
  const { spec } = server
  const isHere = onHost.context === undefined
  const remote = !isHere && held.confirmOnHost === true && server.source === 'plugin'
  const canConfirm = isHere || remote
  const kind = spec.type === 'http' ? 'address' : 'command'
  const values = spec.type === 'http' ? spec.headers : spec.env
  const isHeld = ({ name }: { name: string }) => held.names.includes(name)
  const hasInputs = specInputs(spec).some(isHeld)
  // The page edits the headers of a server added by hand, and a command with its arguments.
  const canEdit =
    spec.type === 'http'
      ? server.source === 'manual'
      : server.source !== 'plugin' &&
        held.names.some((name) => !values.some((value) => value.name === name))
  const change = hasInputs ? editInputs : canEdit ? editServer : null
  const list = (texts: readonly string[]) =>
    new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(texts)
  const names = list(held.names)

  const confirm = async () => {
    setBusy(true)
    try {
      if (remote)
        await scope.request('market.confirmPluginKeys', { serverId: server.id, now: held.now })
      else await window.kettu.marketplace.confirmKeys(server.id, held.now)
    } catch (error) {
      toast(
        t('toast.changeFailed', { name: server.title, error: errorMessage(error) }),
        undefined,
        { tone: 'warning' },
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="k-alert" data-tone="amber" role="status">
      <Icon icon={Alert02Icon} size={18} />
      <span className="k-alert__body">
        <b>{t(`mcp.heldKeys.title.${held.given.length > 0 ? kind : 'unknown'}`)}</b>
        <small>
          {isDaemon && !remote
            ? t(`mcp.heldKeys.${kind}Daemon`, { names })
            : t(`mcp.heldKeys.${kind}`, {
                ...(remote ? {} : onHost),
                names,
                otherwise: t(`mcp.heldKeys.${change ? 'change' : 'uninstall'}`),
              })}
        </small>
        {isDaemon && !hasInputs && canEdit && <small>{t('mcp.heldKeys.ownDaemon')}</small>}
        {held.now.map((line) => (
          <small key={line} className="mx-mono" data-selectable="">
            {line}
          </small>
        ))}
        {held.given.length > 0 && (
          <small>{t('mcp.heldKeys.given', { given: list(held.given) })}</small>
        )}
      </span>
      {canConfirm && (
        <SetButton size="sm" className="shrink-0" loading={busy} onClick={() => void confirm()}>
          {t('mcp.heldKeys.confirm')}
        </SetButton>
      )}
      {change && (
        <SetButton
          size="sm"
          className="shrink-0"
          variant={canConfirm ? 'ghost' : undefined}
          onClick={change}
        >
          {t('redesign.mcpPage.changeKeys')}
        </SetButton>
      )}
    </div>
  )
}

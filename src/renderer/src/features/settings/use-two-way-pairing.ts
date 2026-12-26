import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import type { HostStatus } from '@shared/remote/hosts'
import {
  twoWayDefault,
  twoWayHostSupport,
  type TwoWayResult,
  type TwoWayTarget,
} from '@shared/remote/two-way'
import { isWeb } from '@renderer/lib/platform'
import { useAccountStore } from '@renderer/stores/account'
import { useHostsStore } from '@renderer/stores/hosts'
import { useRemoteStore } from '@renderer/stores/remote'
import { useSettingsStore } from '@renderer/stores/settings'

export function useComputerName() {
  const { t } = useTranslation('settings')
  const custom = useSettingsStore((s) => s.settings.remote.name)
  const name = useHostsStore((s) => custom ?? s.status?.self.name)
  return name ? markHidden(name) : t('hosts.self.label')
}

export function useTwoWayRequest(target: TwoWayTarget) {
  const [result, setResult] = useState<TwoWayResult | 'waiting' | null>(null)
  const send = async (): Promise<void> => {
    setResult('waiting')
    try {
      setResult(await window.kettu.hosts.requestTwoWay(target))
    } catch {
      setResult('failed')
    }
  }
  return { result, send, waiting: result === 'waiting' }
}

/** The original pairing has already succeeded. Its approval never covers the other direction. */
export function useHostAccess(host: HostStatus, updated = false, discoveredAccount?: string) {
  const account = useAccountStore((s) =>
    s.status?.state === 'signed-in' ? s.status.account.id : null,
  )
  const ready = useRemoteStore((s) => s.status?.state === 'on')
  const [choice, setChoice] = useState<boolean | null>(null)
  const support = twoWayHostSupport(host)
  const eligible = !isWeb && !updated && support !== 'ineligible'
  const request = useTwoWayRequest({ kind: 'host', id: host.id })
  const result =
    request.result ??
    (eligible && (support === 'offline' || support === 'unsupported') ? support : null)
  const checked = eligible && !result && (choice ?? twoWayDefault(host, account, discoveredAccount))
  return {
    ...request,
    host,
    result,
    requested: request.result !== null,
    eligible,
    checked,
    setChoice,
    ready,
  }
}

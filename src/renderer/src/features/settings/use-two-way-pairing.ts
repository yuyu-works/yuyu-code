import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HostStatus } from '@shared/remote/hosts'
import { ACCOUNT_ATTACH_FEATURE } from '@shared/remote/protocol'
import {
  TWO_WAY_FEATURE,
  canPairTwoWay,
  twoWayDefault,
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
  return useHostsStore((s) => custom ?? s.status?.self.name) || t('hosts.self.label')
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
  const { connection } = host
  const features = connection.state === 'online' ? connection.features : undefined
  const kind = features?.includes(ACCOUNT_ATTACH_FEATURE) ? 'daemon' : 'desktop'
  const eligible = !isWeb && !updated && canPairTwoWay({ kind, ssh: host.ssh })
  const request = useTwoWayRequest({ kind: 'host', id: host.id })
  const supported = features?.includes(TWO_WAY_FEATURE) === true
  const result =
    request.result ??
    (eligible && !supported
      ? connection.state === 'online'
        ? ('unsupported' as const)
        : ('offline' as const)
      : null)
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

// Keep the protocol shape for older callers without constructing any account clients.
// registerHostMethods removes these entries from the live table.
import type { ExternalBotContract } from '@shared/external-bots'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { Handlers } from '../rpc'

function unavailable(): never {
  throw new HostError('unavailable', t('hostError.agentNoRequest'))
}

export const closedExternalBots: Pick<Handlers, keyof ExternalBotContract> = {
  'bots.externalOptions': unavailable,
  'bots.externalConnect': unavailable,
  'bots.externalConnectState': unavailable,
  'bots.externalConnectCancel': unavailable,
  'bots.externalConversations': unavailable,
  'bots.externalOpen': unavailable,
  'bots.externalUpdate': unavailable,
  'bots.externalRetry': unavailable,
}

import type { BotHandoffView, BotRequest } from './bots'

export interface BotDismissalCall {
  params: { requestIds?: string[]; handoffIds?: string[] }
  result: { requests: BotRequest[]; handoffs?: BotHandoffView[] }
}

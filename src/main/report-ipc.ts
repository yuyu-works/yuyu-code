import type { Account } from './account'
import { createLogger } from './log'
import type { SafeIpcHandle } from './native-plugins/ipc'
import type { Reports } from './report'

const actionLog = createLogger('action')

export function registerReportSubmissionIpc(
  handle: SafeIpcHandle,
  account: Pick<Account, 'reportAssistantOffer'>,
  reports: Pick<Reports, 'submit'>,
): void {
  handle('report:assistant-offer', 1, (_, id) =>
    typeof id === 'string' ? account.reportAssistantOffer(id) : null,
  )
  handle('report:submit', 2, async (_, id, offer) => {
    if (offer !== null && typeof offer !== 'string') throw new Error('Invalid report offer')
    actionLog.info('report.submit')
    return reports.submit(id, offer)
  })
}

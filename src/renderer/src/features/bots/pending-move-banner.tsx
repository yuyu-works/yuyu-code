import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isPortError } from '@shared/port-rpc'
import type { BotView } from '@shared/bots'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@renderer/components/ui/alert-dialog'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { useBotsStore } from '@renderer/stores/bots'
import { canManageBot, useBotHostOnline } from './bot-page-model'

export default function PendingMoveBanner({
  bot,
  move,
  homeId,
}: {
  bot: BotView
  move: NonNullable<BotView['pendingMove']>
  homeId: string | null
}) {
  const { t } = useTranslation(['yuyu', 'bots'])
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const online = useBotHostOnline(homeId)
  const host = move.hostName
  const decide = async (action: 'retry' | 'keep' | 'confirm') => {
    const store = useBotsStore.getState()
    if (
      busy ||
      !canManageBot(bot, homeId) ||
      store.byId[bot.id]?.pendingMove?.moveId !== move.moveId
    )
      return
    setBusy(true)
    setError('')
    try {
      if (action === 'retry') await store.moveHome(bot.id, move.hostId)
      else {
        const result = await store.keepHere(bot.id, move.moveId, action === 'confirm')
        setConfirm(result)
      }
    } catch (err) {
      // The banner disappears with the local Bot on a completed transfer.
      const data = isPortError(err) ? err.data : null
      if (data && typeof data === 'object' && 'moveKept' in data && data.moveKept === true) {
        toast(errorMessage(err), undefined, { tone: 'warning' })
      } else setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div role="status" className="kbb-banner flex-wrap" data-tone="warn">
        <span className="kbb-banner__text">{t('botMoveBanner', { host })}</span>
        <Button size="sm" disabled={busy || !online} onClick={() => void decide('retry')}>
          {t('botMoveRetry')}
        </Button>
        {homeId === null && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void decide('keep')}>
            {t('botMoveKeep')}
          </Button>
        )}
        {error && (
          <span className="basis-full wrap-anywhere" role="alert">
            {error}
          </span>
        )}
      </div>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('botMoveKeepTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('botMoveKeepBody', { host })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('bots:create.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void decide('confirm')}>
              {t('botMoveKeep')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

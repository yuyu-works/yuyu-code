import { back } from '@renderer/app/history'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { closeBotMemoryDoc, setBotRecord } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { guardNavigation } from '@renderer/stores/unsaved-guard'
import { openBot, useViewStore } from '@renderer/stores/view'

/** Starts a new chat on a Bot's page, which waits for the chat in place of the one it showed. */
export function startNewBotChat(botId: string): void {
  guardNavigation(['settings', 'main'], () => {
    const { startingChat, waitForChat, newChat } = useBotsStore.getState()
    const lastStep = () => useViewStore.getState().history.back.at(-1)
    const before = lastStep()
    closeBotMemoryDoc()
    setBotRecord(botId, false)
    waitForChat(botId, true)
    openBot(botId)
    // The chat an earlier click asked for is still on its way.
    if (botId in startingChat) return
    const opened = lastStep()
    newChat(botId, { awaited: true }).catch((error: unknown) => {
      toast(errorMessage(error), undefined, { tone: 'warning' })
      const waits = botId in useBotsStore.getState().startingChat
      waitForChat(botId, false)
      // A user still on the page this click opened goes back to where it was made.
      if (waits && opened !== before && lastStep() === opened) back()
    })
  })
}

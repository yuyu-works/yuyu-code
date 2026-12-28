import { useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { emitAppEvent } from '@renderer/app/events'
import { usePane } from '@renderer/features/split/pane-context'
import { useSidesStore } from '@renderer/stores/sides'
import { cancelSideQuestion, sideQuestion, type SideQuestion } from './side-actions'
import { useSideChat } from './side-context'

/** Only the mounted composer in the intended pane can accept a side question. */
export function useSideArrival(sessionId: string, receive: (question: SideQuestion) => void): void {
  const chat = useSideChat()
  const paneId = usePane()?.paneId
  useLayoutEffect(() => {
    if (chat) return
    return () => cancelSideQuestion(sessionId, `${paneId ?? ''}:side`)
  }, [chat, sessionId, paneId])
  const arriving = useSidesStore((s) =>
    chat?.sideId === sessionId && s.arriving?.id === sessionId ? s.arriving : null,
  )
  const accept = useEffectEvent(receive)
  useEffect(() => {
    if (!chat || !arriving) return
    const question = arriving.send ? sideQuestion(chat.mainId) : undefined
    if (arriving.send && question?.arrival !== arriving) return
    if (question?.paneId !== undefined && question.paneId !== paneId) return
    const frame = requestAnimationFrame(() => {
      if (useSidesStore.getState().arriving !== arriving) return
      useSidesStore.setState({ arriving: null })
      if (question && !question.current(sessionId)) return question.release()
      emitAppEvent({ kind: 'focus-composer', sessionId, paneId })
      if (question) accept(question)
    })
    return () => cancelAnimationFrame(frame)
  }, [arriving, chat, paneId, sessionId])
}

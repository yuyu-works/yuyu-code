// Bot chats and older hosts keep their questions on the main session.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SIDE_QUOTE_CHARS } from '@shared/attachments'
import { matchesShortcutEvent } from '@shared/shortcuts'
import type { SideChatEntry, SideChatQueuedItem } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import { QueueButton } from '@renderer/features/session/composer/send-button'
import { isQueueSendNowShortcut } from '@renderer/features/session/queue-send'
import {
  attachReturnAnchor,
  attachScaleHold,
  leaveThread,
  placeAtTop,
  readingPosition,
} from '@renderer/features/session/reading-position'
import { errorMessage, host } from '@renderer/lib/host'
import { isMac, platform } from '@renderer/lib/platform'
import { resolveAttachmentError, resolveAttachmentName } from '@renderer/stores/attachments'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useSettingsStore } from '@renderer/stores/settings'
import { setSideWindow, useBotSideQuestions, useSideWindow } from '@renderer/stores/sides'
import {
  askSide,
  attachSideImages,
  captureSideDraft,
  clearSubmittedSideDraft,
  editQueuedSide,
  FOLLOW_SESSION_OVERRIDE,
  queuedSideBlock,
  removeSideImage,
  restoreQueuedSide,
  setSideDraft,
  steerSide,
  storedImageInputs,
  takeSideChatFocus,
  unqueueSide,
  useSideChatStore,
} from '@renderer/stores/side-chat'
import { sideChatPlace, useThreadsStore } from '@renderer/stores/threads'
import { useAnswerAgent } from './legacy-agents'
import { LegacySideControls } from './legacy-side-controls'
import { legacySideMode, legacySideSend } from './legacy-side-send'

const FOLLOW_PX = 80

export default function LegacySideChat({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation(['session', 'common', 'composer'])
  const side = useThreadsStore((s) => s.replicas[sessionId]?.state?.session.sideChat)
  const agentId = useThreadsStore((s) => s.replicas[sessionId]?.state?.session.agentId)
  const kept = useKeptPage(sessionId)
  const draft = useSideChatStore((s) => s.drafts[sessionId])
  const override = useSideChatStore((s) => s.overrides[sessionId] ?? FOLLOW_SESSION_OVERRIDE)
  const sendKey = useSettingsStore((s) => s.settings.general.sendKey)
  const runningSend = useSettingsStore((s) => legacySideMode(s.settings.general.runningSend))
  const [sending, setSending] = useState(false)
  const [steering, setSteering] = useState(false)
  const error = useSideWindow(sessionId, (window) => window.error)
  const setError = (error: string | null) => setSideWindow(sessionId, { error })
  const tell = (reason: unknown) => setError(errorMessage(reason))
  const running = side?.entries.some((entry) => entry.status === 'answering')
  const botQuestions = useBotSideQuestions(sessionId)
  const needsAgent = !botQuestions && side?.route === 'none'
  const { answerAgent, chooser } = useAnswerAgent(
    sessionId,
    needsAgent && !kept,
    side?.answerAgent ?? null,
    sending,
  )
  const unavailable = !side || (needsAgent && !answerAgent)
  const blocked = kept || sending || unavailable
  const modelAgent = needsAgent ? answerAgent : agentId
  const hasContent = Boolean(draft?.text.trim() || draft?.images.length)
  const canSubmit =
    !blocked && hasContent && !draft?.images.some((image) => image.status !== 'ready')
  const canSteer = !botQuestions && !!running && side?.canSteer === true
  const steerDefault = canSteer && runningSend === 'steer'
  const primaryKey = sendKey === 'enter' ? 'Enter' : 'Mod+Enter'
  const secondaryKey = sendKey === 'enter' ? 'Mod+Enter' : 'Mod+Shift+Enter'
  const queueKey = steerDefault ? secondaryKey : primaryKey
  const steerKey = steerDefault ? primaryKey : secondaryKey

  const input = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const focusAsked = useSideChatStore((s) => s.focus[sessionId] ?? 0)
  const entries = side?.entries ?? []
  useEffect(() => {
    if (focusAsked > 0 && takeSideChatFocus(sessionId)) input.current?.focus()
  }, [focusAsked, sessionId])

  // Follows the newest answer while the reader is at the bottom, and always to a new question.
  const count = entries.length
  const last = entries[entries.length - 1]
  const lastLength = last?.answer.length ?? 0
  const lastSteers = last?.steers?.length ?? 0
  // From 0, so the column opens at its newest answer unless it was left further up.
  const lastCount = useRef(0)
  const stopReturn = useRef<(() => void) | null>(null)
  const listed = count > 0
  useLayoutEffect(() => {
    const box = scroller.current
    const column = list.current
    if (!listed || !box || !column) return
    const key = sideChatPlace(sessionId)
    const place = readingPosition(key)
    const entryIds = [...column.children].map((child) => (child as HTMLElement).dataset.messageId)
    if (place && entryIds.includes(place.item)) {
      lastCount.current = entryIds.length
      stopReturn.current = attachReturnAnchor({
        viewport: box,
        content: column,
        itemKey: place.item,
        offset: place.offset,
        block: place.block,
        onPositioned: () => {},
        onFallbackEnd: () => {},
        onDone: () => {},
      })
    }
    const hold = attachScaleHold({
      viewport: box,
      content: column,
      toEnd: () => {
        box.scrollTop = box.scrollHeight
      },
    })
    const onScroll = (): void => void hold.scrolled()
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      box.removeEventListener('scroll', onScroll)
      hold.dispose()
      stopReturn.current?.()
      stopReturn.current = null
      // A deleted session leaves the list before its pane closes, and keeps no place.
      if (!useSessionsStore.getState().byId[sessionId]) return
      const top = placeAtTop(box, column, { edgeThreshold: FOLLOW_PX, detached: true })
      leaveThread(key, top && { ...top, entry: top.item, from: null, older: null })
    }
  }, [sessionId, listed])
  useLayoutEffect(() => {
    const box = scroller.current
    if (!box) return
    const added = count > lastCount.current
    lastCount.current = count
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_PX
    if (added) {
      stopReturn.current?.()
      stopReturn.current = null
    }
    if (added || near) box.scrollTop = box.scrollHeight
  }, [count, lastLength, last?.status, lastSteers])

  async function send(retry?: SideChatEntry, mode?: 'queue' | 'steer'): Promise<void> {
    if (blocked || pageIsKept(sessionId)) return
    setSending(true)
    setError(null)
    try {
      if (retry) {
        await askSide(
          sessionId,
          retry.question,
          retry.quote,
          retry.agentId,
          'queue',
          storedImageInputs(retry.images),
          {
            ...(retry.model ? { model: retry.model } : {}),
            ...(retry.effort ? { effort: retry.effort } : {}),
            ...(retry.fast != null ? { fast: retry.fast } : {}),
          },
        )
      } else {
        const { draft, images, submitted } = captureSideDraft(sessionId)
        if (draft.quote && draft.quote.length > SIDE_QUOTE_CHARS) {
          setError(t('elicitation.tooLong', { count: SIDE_QUOTE_CHARS }))
          return
        }
        if (draft.images.length !== images.length || (!draft.text.trim() && !images.length)) return
        const arrived = () => clearSubmittedSideDraft(sessionId, submitted)
        const picks = botQuestions ? null : legacySideSend(sessionId, side, answerAgent, mode)
        await askSide(
          sessionId,
          draft.text,
          draft.quote,
          picks?.agentId,
          picks?.mode ?? 'queue',
          images,
          picks?.overrides,
          arrived,
        )
        arrived()
      }
    } catch (reason) {
      tell(reason)
    } finally {
      setSending(false)
    }
  }

  function steerQueued(item: SideChatQueuedItem) {
    if (steering || pageIsKept(sessionId)) return
    setSteering(true)
    void steerSide(sessionId, item.id)
      .catch(tell)
      .finally(() => setSteering(false))
  }

  // A new quote may have filled the draft while the host was removing the question.
  // Keep the whole item available for another attempt, without resending it.
  function offerRestore(item: SideChatQueuedItem, displaced = false): void {
    toast(
      t('queue.removedToast'),
      {
        label: t('queue.undo'),
        onClick: () => {
          const session = useSessionsStore.getState().byId[sessionId]
          if (!session || session.archivedAt) return
          if (pageIsKept(sessionId) || !restoreQueuedSide(sessionId, item)) {
            offerRestore(item, true)
          } else {
            input.current?.focus()
          }
        },
      },
      displaced ? { tone: 'warning', duration: Infinity } : undefined,
    )
  }

  function clear(): void {
    if (pageIsKept(sessionId)) return
    host('sessions.sideClear', { sessionId })
      .then(() => {
        toast(t('side.deleted', { name: t('side.title') }), {
          label: t('common:actions.undo'),
          onClick: () => {
            if (!pageIsKept(sessionId)) {
              void host('sessions.sideClear', { sessionId, undo: true }).catch(tell)
            }
          },
        })
      })
      .catch(tell)
  }

  return (
    <div className="flex min-h-0 flex-col gap-2 p-3 text-sm">
      <div ref={scroller} className="min-h-0 overflow-auto break-words">
        <div ref={list}>
          {entries.map((entry) => (
            <article key={entry.id} data-message-id={entry.id} className="mb-3 whitespace-pre-wrap">
              {entry.quote && <blockquote>{entry.quote}</blockquote>}
              <strong>{entry.question}</strong>
              {entry.images?.map((image) => (
                <div key={image.id}>{image.name}</div>
              ))}
              <p>{entry.answer}</p>
              {entry.error && <p role="alert">{entry.error}</p>}
              {(entry.status === 'failed' || entry.status === 'stopped') && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={blocked}
                  onClick={() => void send(entry)}
                >
                  {t('common:actions.retry')}
                </Button>
              )}
            </article>
          ))}
        </div>
        {side?.queue?.map((item) => (
          <div key={item.id}>
            <p>{item.question}</p>
            <Button
              size="sm"
              disabled={kept || queuedSideBlock(sessionId, item) !== null}
              onClick={() => {
                void editQueuedSide(sessionId, item)
                  .then((result) => {
                    if (result === 'displaced') offerRestore(item, true)
                    if (result === 'restored') input.current?.focus()
                  })
                  .catch(tell)
              }}
            >
              {t('queue.edit')}
            </Button>
            {side.canSteer && (
              <Button size="sm" disabled={kept || steering} onClick={() => steerQueued(item)}>
                {t('queue.steer')}
              </Button>
            )}
            <Button
              size="sm"
              disabled={kept}
              onClick={() => {
                void unqueueSide(sessionId, item.id)
                  .then(({ removed }) => {
                    if (removed) offerRestore(item)
                  })
                  .catch(tell)
              }}
            >
              {t('queue.remove')}
            </Button>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="max-h-24 overflow-auto break-words">
          {error}
        </p>
      )}
      {draft?.quote && (
        <blockquote className="max-h-24 overflow-auto break-words">
          {draft.quote}
          <button type="button" onClick={() => setSideDraft(sessionId, { quote: null })}>
            {t('queue.remove')}
          </button>
        </blockquote>
      )}
      {draft?.images.map((image) => (
        <div key={image.key}>
          {resolveAttachmentName(image)} {resolveAttachmentError(image.error)}
          <button type="button" onClick={() => removeSideImage(sessionId, image.key)}>
            {t('queue.remove')}
          </button>
        </div>
      ))}
      {chooser}
      <textarea
        ref={input}
        data-side-chat-input={sessionId}
        className="w-full resize-none rounded-md border p-2"
        aria-label={t('side.title')}
        value={draft?.text ?? ''}
        onChange={(event) => setSideDraft(sessionId, { text: event.target.value })}
        onKeyDown={(event) => {
          if (botQuestions || blocked || event.key !== 'Enter' || event.altKey) return
          if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return
          const first = side?.queue?.[0]
          if (
            !hasContent &&
            canSteer &&
            first &&
            isQueueSendNowShortcut(event.nativeEvent, { sendKey, runningSend, mac: isMac })
          ) {
            event.preventDefault()
            steerQueued(first)
            return
          }
          const steer = matchesShortcutEvent(event.nativeEvent, steerKey, platform)
          if (!steer && !matchesShortcutEvent(event.nativeEvent, queueKey, platform)) return
          event.preventDefault()
          if (canSubmit) void send(undefined, steer ? 'steer' : 'queue')
        }}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files)
          if (files.length && attachSideImages(sessionId, files, { pasted: true }).added > 0) {
            event.preventDefault()
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative cursor-pointer overflow-hidden">
          {t('composer:attachments.remoteFilePicker.attachEmpty')}
          <input
            className="absolute inset-0 cursor-pointer opacity-0"
            type="file"
            accept="image/*"
            multiple
            onChange={(event) => {
              attachSideImages(sessionId, Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
        </label>
        <Button
          size="sm"
          variant="outline"
          aria-label={t('common:actions.clear')}
          disabled={kept}
          onClick={clear}
        >
          {t('common:actions.clear')}
        </Button>
        {!botQuestions && !kept && side && modelAgent && (
          <LegacySideControls
            key={sessionId}
            sessionId={sessionId}
            agentId={modelAgent}
            own={!needsAgent}
            override={override}
            disabled={sending}
          />
        )}
        {running && (
          <Button
            size="sm"
            className="kc-stop"
            disabled={kept}
            onClick={() => {
              if (!pageIsKept(sessionId)) void host('sessions.sideStop', { sessionId }).catch(tell)
            }}
          >
            {t('command.stop')}
          </Button>
        )}
        {!botQuestions && running && canSubmit ? (
          <QueueButton
            steering={canSteer}
            steerDefault={steerDefault}
            queueKey={queueKey}
            steerKey={steerKey}
            onQueue={() => void send(undefined, 'queue')}
            onSteer={() => void send(undefined, 'steer')}
          />
        ) : (
          <Button size="sm" disabled={!canSubmit} onClick={() => void send()}>
            {t('newSession.send')}
          </Button>
        )}
      </div>
    </div>
  )
}

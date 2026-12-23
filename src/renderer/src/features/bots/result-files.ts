// The files of a Bot's result that this computer can hand on as files, and dragging one out.

import { useRef, type DragEvent, type PointerEvent } from 'react'
import { artifactRef } from '@shared/artifacts'
import type { BotDeliverable } from '@shared/bots'
import type { ResultFile } from '@shared/ipc'
import { toast } from '@renderer/components/ui/toast'
import type { DeliverableArtifactActionPlan } from '@renderer/features/artifacts/proxy'
import { artifactRefOf, errorMessage, rawBotId } from '@renderer/lib/host'

/** An artifact as a file to hand on, or null: a canvas makes none, nor what only a proxy reads. */
export function artifactResultFile(
  item: Extract<BotDeliverable, { kind: 'artifact' }>,
  plan: DeliverableArtifactActionPlan,
): ResultFile | null {
  if (!window.kettu.results || item.artifactType === 'canvas') return null
  if (plan.offline || plan.route.proxy) return null
  const hostId = plan.route.directHintHostId
  return {
    kind: 'artifact',
    id: hostId === null ? artifactRefOf(item.artifactId) : artifactRef(hostId, item.artifactId),
    version: item.version,
  }
}

/** A file in a Bot's folder as one to hand on, or null when it lies on another computer. */
export function botResultFile(
  item: Extract<BotDeliverable, { kind: 'file' }>,
  botId: string,
  botHome: string | null,
): ResultFile | null {
  if (!window.kettu.results || botHome !== null || item.hostId) return null
  return { kind: 'file', botId: rawBotId(botId), path: item.relativePath }
}

/**
 * What a row takes for its file to be dragged into another app. The system's drag carries the file
 * itself, so pressing the row already finds or makes it, and the drag starts once it is there, if
 * the button is still down.
 */
export function useDragOut(file: ResultFile | null) {
  const held = useRef(false)
  const ready = useRef<Promise<void> | null>(null)
  const results = window.kettu.results
  if (!file || !results) return {}
  return {
    draggable: true,
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      ready.current = null
      if (event.button !== 0 || (event.target as Element).closest('button')) return
      held.current = true
      window.addEventListener('pointerup', () => (held.current = false), { once: true })
      ready.current = results.readyDrag(file)
      // A press that never becomes a drag asked for nothing, so why it failed is told on the drag.
      ready.current.catch(() => {})
    },
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.preventDefault()
      ready.current
        ?.then(() => (held.current ? results.drag() : undefined))
        .catch((error: unknown) => toast(errorMessage(error), undefined, { tone: 'warning' }))
    },
  }
}

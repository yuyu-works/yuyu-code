// How a viewer's input reaches the computer: in the order it was given, or released at once.

import type { RemoteDesktopInputEvent } from '@shared/remote-desktop'
import { roundedPosition } from '@shared/remote-desktop-moves'
import type { ManagedSession, RemoteDesktopTransportAdapter } from './remote-desktop-session-model'

export function createEntryInput(
  controlled: (hostId: string | null, input: RemoteDesktopInputEvent) => ManagedSession | null,
  request: RemoteDesktopTransportAdapter['request'],
  monotonicMs: () => number,
) {
  /** Sends input in the order it was given, a paste that is not on its way yet included. */
  function sendInputToEntry(entry: ManagedSession, event: RemoteDesktopInputEvent): void {
    const epoch = entry.connectEpoch
    entry.clipboard.noteInput(event)
    const generation = entry.clipboard.generation
    const send = () => {
      if (
        entry.connectEpoch === epoch &&
        generation === entry.clipboard.generation &&
        controlled(entry.hostId, event) === entry &&
        (entry.snapshot.notice?.code !== 'display_asleep' ||
          entry.sleep.takeWake(event, monotonicMs()))
      )
        return sendInputNow(entry, roundedPosition(event))
    }
    const write = () => entry.clipboard.afterPaste(event, send)
    if (event.kind === 'mouseMove') return entry.moves.move(write)
    entry.moves.flush()
    void write()
  }

  function sendInputNow(
    entry: ManagedSession,
    event: RemoteDesktopInputEvent,
  ): void | Promise<unknown> {
    if (entry.binary) {
      entry.binary.send({ type: 'input', event })
      return
    }
    const id = entry.snapshot.viewerId
    if (!id) return
    void request(entry.hostId, 'remoteDesktop.input', { viewerId: id, event }).catch(() => {})
  }

  function sendReleaseAllToEntry(entry: ManagedSession): void {
    if (entry.binary) {
      entry.binary.send({ type: 'input.releaseAll' })
      return
    }
    const id = entry.snapshot.viewerId
    if (!id) return
    void request(entry.hostId, 'remoteDesktop.releaseAll', { viewerId: id }).catch(() => {})
  }

  function releaseEntryInputs(entry: ManagedSession, all = false): void {
    entry.clipboard.cancelInput(all)
    entry.moves.clear()
    entry.wheel?.stop()
    if (entry.snapshot.phase !== 'live' || entry.snapshot.mode !== 'control') {
      entry.keyTracker.clear()
      return
    }
    for (const event of entry.keyTracker.releaseAll()) sendInputNow(entry, event)
    sendReleaseAllToEntry(entry)
  }

  /** Releases the keys behind what was typed before. A drag, a scroll and a paste go on. */
  function releaseEntryKeys(entry: ManagedSession): void {
    const keys = entry.clipboard.releaseKeys(entry.keyTracker)
    if (!keys.length || entry.snapshot.phase !== 'live' || entry.snapshot.mode !== 'control') return
    const { connectEpoch, clipboard } = entry
    const { generation } = clipboard
    entry.moves.flush()
    for (const event of keys)
      void clipboard.afterPaste(event, () => {
        // Whatever ends the wait early has released everything.
        if (entry.connectEpoch === connectEpoch && clipboard.generation === generation)
          return sendInputNow(entry, event)
      })
  }

  return { sendInputNow, sendInputToEntry, releaseEntryInputs, releaseEntryKeys }
}

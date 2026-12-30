import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenUiState } from './genui'
import { createGenUiStateCoordinator, GENUI_STATE_SAVE_DEBOUNCE_MS } from './genui-state-saver'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('GenUI state persistence and echo reconciliation (#6338)', () => {
  it('flushes pending debounced edits on unmount and preserves in-flight state across immediate remount', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saveGate = deferred<void>()
    const saved: GenUiState[] = []

    const first = coordinator.open({
      key: 's1:e1',
      initialState: { text: '' },
      status: 'waiting',
      save: async (state) => {
        saved.push(state)
        await saveGate.promise
      },
    })
    first.attach()

    expect(first.editField('text', 'hello')).toEqual({ text: 'hello' })
    await vi.advanceTimersByTimeAsync(150)
    expect(saved).toHaveLength(0)

    // Unmount within the 400 ms debounce window flushes immediately.
    first.dispose()
    expect(coordinator.hasPendingOrInFlight('s1:e1')).toBe(true)

    // Immediate remount before the host RPC resolves still sees the latest local draft, not stale entry.state.
    const second = coordinator.open({
      key: 's1:e1',
      initialState: { text: '' },
      status: 'waiting',
      save: async (state) => {
        saved.push(state)
      },
    })
    second.attach()
    expect(second.currentDraft()).toEqual({ text: 'hello' })

    // Let the queued flush run and settle.
    await Promise.resolve()
    expect(saved).toEqual([{ text: 'hello' }])
    saveGate.resolve()
    await second.flushIfScheduled()
    expect(coordinator.hasPendingOrInFlight('s1:e1')).toBe(false)

    // Matching host echo is absorbed cleanly without clobbering or re-triggering.
    expect(second.syncRemote({ text: 'hello' }, 'waiting')).toBeNull()
    expect(second.currentDraft()).toEqual({ text: 'hello' })
    second.dispose()
  })

  it('handles React StrictMode double-effects without spurious saves or lost edits', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:strict',
      initialState: { count: 1 },
      status: 'active',
      save: async (state) => {
        saved.push(state)
      },
    })

    // Initial mount -> StrictMode cleanup -> StrictMode remount with no user edits.
    session.attach()
    session.dispose()
    session.attach()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toHaveLength(0)

    // Edit once, then flush via pagehide and unmount: must only persist once.
    session.editField('count', 2)
    await session.flushIfScheduled()
    session.dispose()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toEqual([{ count: 2 }])
  })

  it('ignores stale local save echoes while newer edits are pending or in-flight', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const firstSave = deferred<void>()
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:echo',
      initialState: { text: '' },
      status: 'waiting',
      save: async (state) => {
        saved.push(state)
        if (saved.length === 1) await firstSave.promise
      },
    })
    session.attach()

    // Edit "A", wait 400 ms for save #1 to fire with delayed host response.
    session.editField('text', 'A')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([{ text: 'A' }])

    // Continue typing "AB" while save #1 is still in flight.
    session.editField('text', 'AB')
    expect(session.currentDraft()).toEqual({ text: 'AB' })

    // Delayed echo for "A" arrives: must NOT revert draftState from "AB" back to "A".
    firstSave.resolve()
    await Promise.resolve()
    expect(session.syncRemote({ text: 'A' }, 'waiting')).toBeNull()
    expect(session.currentDraft()).toEqual({ text: 'AB' })

    // Save #2 fires after debounce and its echo settles cleanly.
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([{ text: 'A' }, { text: 'AB' }])
    expect(session.syncRemote({ text: 'AB' }, 'waiting')).toBeNull()
    expect(session.currentDraft()).toEqual({ text: 'AB' })
    session.dispose()
  })

  it('handles A -> AB -> A revert without reverting to stale AB echo', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:revert',
      initialState: { text: '' },
      status: 'active',
      save: async (state) => {
        saved.push(state)
      },
    })
    session.attach()

    session.editField('text', 'A')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)

    session.editField('text', 'AB')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)

    // User deletes 'B' back to 'A' before either echo reaches the renderer.
    session.editField('text', 'A')
    expect(saved).toEqual([{ text: 'A' }, { text: 'AB' }])

    // FIFO echoes for save #1 ("A") and save #2 ("AB") arrive while save #3 ("A") is pending.
    expect(session.syncRemote({ text: 'A' }, 'active')).toBeNull()
    expect(session.currentDraft()).toEqual({ text: 'A' })
    expect(session.syncRemote({ text: 'AB' }, 'active')).toBeNull()
    expect(session.currentDraft()).toEqual({ text: 'A' })

    // Save #3 fires and converges to "A".
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([{ text: 'A' }, { text: 'AB' }, { text: 'A' }])
    expect(session.syncRemote({ text: 'A' }, 'active')).toBeNull()
    session.dispose()
  })

  it('applies genuine agent patchState updates cleanly both when idle and while local edits are dirty', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saveGate = deferred<void>()
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:patch',
      initialState: { text: '', progress: 0 },
      status: 'active',
      save: async (state) => {
        saved.push(state)
        if (saved.length === 1) await saveGate.promise
      },
    })
    session.attach()

    // 1. Clean card receives genuine agent patchState.
    expect(session.syncRemote({ text: '', progress: 25 }, 'active')).toEqual({
      text: '',
      progress: 25,
    })
    expect(session.currentDraft()).toEqual({ text: '', progress: 25 })

    // 2. User types "A" -> save #1 fires; user types "AB" (pending).
    session.editField('text', 'A')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    session.editField('text', 'AB')

    // Host applies save #1 ("A") AND agent patches progress: 80 before save #2 runs.
    // The merged draft keeps user's "AB" while applying the agent's progress: 80.
    expect(session.syncRemote({ text: 'A', progress: 80 }, 'active')).toEqual({
      text: 'AB',
      progress: 80,
    })
    expect(session.currentDraft()).toEqual({ text: 'AB', progress: 80 })

    // Save #2 must carry the merged state (text: "AB" AND progress: 80) so it does not clobber progress.
    saveGate.resolve()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([
      { text: 'A', progress: 25 },
      { text: 'AB', progress: 80 },
    ])
    session.dispose()
  })

  it('suppresses trailing debounced flushes after submit or dismiss, while recovering if submit fails', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:terminal',
      initialState: { answer: '' },
      status: 'waiting',
      save: async (state) => {
        saved.push(state)
      },
    })
    session.attach()

    // User edits and immediately clicks Submit before the 400 ms debounce fires.
    session.editField('answer', 'yes')
    session.beginTerminalAction()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toHaveLength(0)

    // Simulated transient submit error unlocks future edits and immediately flushes the interrupted draft.
    session.endTerminalAction(false)
    await session.flushIfScheduled()
    expect(saved).toEqual([{ answer: 'yes' }])

    // User edits again and submits successfully: zero trailing saves even on unmount.
    session.editField('answer', 'yes, confirmed')
    session.beginTerminalAction()
    session.endTerminalAction(true)
    expect(session.editField('answer', 'ignored')).toBeNull()
    session.dispose()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toEqual([{ answer: 'yes' }])

    // Settled remote update still applies final authoritative state.
    const reopened = coordinator.open({
      key: 's1:terminal',
      initialState: { answer: 'yes, confirmed' },
      status: 'submitted',
    })
    expect(reopened.currentDraft()).toEqual({ answer: 'yes, confirmed' })
  })

  it('keeps local edits responsive after a transient save failure and accepts later agent patches', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    let calls = 0

    const session = coordinator.open({
      key: 's1:fail',
      initialState: { text: '' },
      status: 'active',
      save: async () => {
        calls++
        if (calls === 1) throw new Error('offline')
      },
    })
    session.attach()

    session.editField('text', 'draft')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(calls).toBe(1)
    expect(session.currentDraft()).toEqual({ text: 'draft' })

    // A genuine agent update after a failed save is not misclassified as an echo.
    expect(session.syncRemote({ text: 'from-agent' }, 'active')).toEqual({ text: 'from-agent' })
    session.dispose()
  })

  it('commits latest draft state inside the debounce window without stale saves or echo clobbering (#6409)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saved: GenUiState[] = []
    const promoted: GenUiState[] = []
    const promoteGate = deferred<{ artifactId: string; version: number }>()

    const session = coordinator.open({
      key: 's1:promote-debounce',
      initialState: { count: 1 },
      status: 'active',
      save: async (state) => {
        saved.push(state)
      },
    })
    session.attach()

    // Edit inside the 400 ms debounce window and immediately promote.
    session.replaceState({ count: 2 })
    await vi.advanceTimersByTimeAsync(150)
    expect(saved).toEqual([])

    const resultPromise = session.commitState(async (state) => {
      promoted.push(state)
      return await promoteGate.promise
    })
    expect(coordinator.hasPendingOrInFlight('s1:promote-debounce')).toBe(true)
    await Promise.resolve()
    expect(promoted).toEqual([{ count: 2 }])

    // The pending 400 ms debounced save must be suppressed while promote carries { count: 2 }.
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toEqual([])

    // User edits again while promote is still in-flight: promote's remote echo must NOT clobber count: 3.
    session.replaceState({ count: 3 })
    promoteGate.resolve({ artifactId: 'art_1', version: 1 })
    await expect(resultPromise).resolves.toEqual({ artifactId: 'art_1', version: 1 })

    expect(session.syncRemote({ count: 2 }, 'active')).toBeNull()
    expect(session.currentDraft()).toEqual({ count: 3 })

    // Only the newer post-promote edit fires after its debounce window.
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([{ count: 3 }])
    session.dispose()
  })

  it('serializes commitState after an in-flight save and restores pending save on transient error (#6409)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const firstSave = deferred<void>()
    const events: string[] = []

    const session = coordinator.open({
      key: 's1:promote-queue',
      initialState: { count: 1 },
      status: 'active',
      save: async (state) => {
        events.push(`save:${String(state.count)}`)
        if (state.count === 2) await firstSave.promise
      },
    })
    session.attach()

    // Trigger save #1 ({ count: 2 }) and hold it in flight.
    session.replaceState({ count: 2 })
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(events).toEqual(['save:2'])

    // Edit to { count: 3 } while save #1 is still in flight, then promote.
    session.replaceState({ count: 3 })
    const failingPromote = session.commitState(async (state) => {
      events.push(`promote:${String(state.count)}`)
      throw new Error('artifact store unavailable')
    })
    const caughtPromote = failingPromote.catch((err) => err)

    // Promote must wait until save #1 finishes so save #1 cannot overtake promote on the host.
    await Promise.resolve()
    expect(events).toEqual(['save:2'])

    firstSave.resolve()
    const err = await caughtPromote
    expect((err as Error).message).toBe('artifact store unavailable')
    expect(events).toEqual(['save:2', 'promote:3'])

    // After promote fails, the unsaved edit { count: 3 } is re-scheduled instead of dropped.
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(events).toEqual(['save:2', 'promote:3', 'save:3'])
    session.dispose()
  })

  it('awaits already-in-flight saves in flushIfScheduled() even after pendingSave was dequeued (#6409)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saveGate = deferred<void>()
    let completed = false

    const session = coordinator.open({
      key: 's1:flush-inflight',
      initialState: { text: '' },
      status: 'active',
      save: async () => {
        await saveGate.promise
        completed = true
      },
    })
    session.attach()

    session.editField('text', 'draft')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)

    let flushed = false
    const flushPromise = session.flushIfScheduled().then(() => {
      flushed = true
    })
    await Promise.resolve()
    expect(flushed).toBe(false)

    saveGate.resolve()
    await flushPromise
    expect(completed).toBe(true)
    expect(flushed).toBe(true)
    session.dispose()
  })

  it('retries owed save once on reconnect with latest draft and skips when clean (#2394)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    let fail = true
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 'h1:s1:retry',
      initialState: { text: '' },
      status: 'waiting',
      save: async (state) => {
        saved.push(state)
        if (fail) throw new Error('offline')
      },
    })
    session.attach()

    // Initial save fails transiently: draft stays intact and is marked owed.
    session.editField('text', 'first')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([{ text: 'first' }])
    expect(session.currentDraft()).toEqual({ text: 'first' })
    expect(coordinator.hasOwedSave('h1:s1:retry')).toBe(true)

    // Going offline and editing further updates the draft without sending doomed saves.
    session.setOnline(false)
    session.editField('text', 'latest')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toEqual([{ text: 'first' }])
    expect(session.currentDraft()).toEqual({ text: 'latest' })

    // Even after unmount, reconnecting flushes only once with the latest draft.
    session.dispose()
    fail = false
    await coordinator.flushIfOwed((key) => key.startsWith('h1:'))
    expect(saved).toEqual([{ text: 'first' }, { text: 'latest' }])
    expect(coordinator.hasOwedSave('h1:s1:retry')).toBe(false)

    // Reconnecting again when nothing is owed does not send another save.
    await coordinator.flushIfOwed((key) => key.startsWith('h1:'))
    expect(saved).toHaveLength(2)
  })

  it('treats save returning false (kept page) as unsaved and flushes once online (#2394)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    let kept = true
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:kept',
      initialState: { text: '' },
      status: 'active',
      save: async (state) => {
        if (kept) return false
        saved.push(state)
      },
    })
    session.attach()

    session.editField('text', 'during-kept')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([])
    expect(session.currentDraft()).toEqual({ text: 'during-kept' })
    expect(coordinator.hasOwedSave('s1:kept')).toBe(true)

    // Once the live snapshot replaces the kept page, returning online flushes once.
    kept = false
    session.setOnline(true)
    await session.flushIfOwed()
    expect(saved).toEqual([{ text: 'during-kept' }])
    expect(coordinator.hasOwedSave('s1:kept')).toBe(false)
    session.dispose()
  })

  it('stops retrying when the host reports the card is not_found or settled (#2394)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    let calls = 0

    const session = coordinator.open({
      key: 's1:gone',
      initialState: { text: '' },
      status: 'waiting',
      save: async () => {
        calls++
        throw Object.assign(new Error('Card no longer exists'), { code: 'not_found' })
      },
    })
    session.attach()

    session.editField('text', 'draft')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(calls).toBe(1)
    expect(coordinator.hasOwedSave('s1:gone')).toBe(false)

    session.setOnline(false)
    session.setOnline(true)
    await session.flushIfOwed()
    expect(calls).toBe(1)
    session.dispose()
  })

  it('ignores late non-terminal echoes after a successful submit (#2394)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saved: GenUiState[] = []

    const session = coordinator.open({
      key: 's1:late-echo',
      initialState: { answer: '' },
      status: 'waiting',
      save: async (state) => {
        saved.push(state)
      },
    })
    session.attach()

    session.editField('answer', 'final')
    session.beginTerminalAction()
    session.endTerminalAction(true)

    // A stale waiting echo must not reopen the card or revert the draft.
    expect(session.syncRemote({ answer: 'stale' }, 'waiting')).toBeNull()
    expect(session.currentDraft()).toEqual({ answer: 'final' })
    expect(session.editField('answer', 'more')).toBeNull()
    session.dispose()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(saved).toEqual([])
  })

  it('caps tracked cards at 64, evicts non-owed cards first, and clears by predicate (#2394)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()

    // One owed card offline must survive eviction while clean/non-owed cards are evicted first.
    const owed = coordinator.open({
      key: 'h1:s-owed:e0',
      initialState: { v: '' },
      status: 'active',
      online: false,
      save: async () => {},
    })
    owed.attach()
    owed.editField('v', 'keep')
    owed.dispose()

    for (let i = 1; i <= 64; i++) {
      const s = coordinator.open({
        key: `h2:s${i}:e${i}`,
        initialState: { v: '' },
        status: 'active',
        save: async () => {},
      })
      s.attach()
      s.editField('v', `v${i}`)
      await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
      s.dispose()
    }

    expect(coordinator.trackedCount()).toBeLessThanOrEqual(64)
    expect(coordinator.hasOwedSave('h1:s-owed:e0')).toBe(true)

    coordinator.clear((key) => key.startsWith('h1:'))
    expect(coordinator.hasOwedSave('h1:s-owed:e0')).toBe(false)
    coordinator.clear()
    expect(coordinator.trackedCount()).toBe(0)
  })

  it('recovers interrupted drafts on failed submit/dismiss online or offline without duplicating active saves (#2394)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()

    // 1. Online: cancelling a pending edit for submit and failing flushes the draft immediately.
    const onlineSaved: GenUiState[] = []
    const onlineSession = coordinator.open({
      key: 's1:failed-submit-online',
      initialState: { answer: '' },
      status: 'waiting',
      save: async (state) => {
        onlineSaved.push(state)
      },
    })
    onlineSession.attach()
    onlineSession.editField('answer', 'online-draft')
    onlineSession.beginTerminalAction()
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(onlineSaved).toEqual([])

    onlineSession.endTerminalAction(false)
    await onlineSession.flushIfScheduled()
    expect(onlineSaved).toEqual([{ answer: 'online-draft' }])
    expect(coordinator.hasOwedSave('s1:failed-submit-online')).toBe(false)
    onlineSession.dispose()

    // 2. Offline: failed submit/dismiss marks the draft owed and flushes once when online returns.
    const offlineSaved: GenUiState[] = []
    const offlineSession = coordinator.open({
      key: 's1:failed-submit-offline',
      initialState: { answer: '' },
      status: 'waiting',
      save: async (state) => {
        offlineSaved.push(state)
      },
    })
    offlineSession.attach()
    offlineSession.editField('answer', 'offline-draft')
    offlineSession.beginTerminalAction()
    offlineSession.setOnline(false)
    offlineSession.endTerminalAction(false)
    expect(coordinator.hasOwedSave('s1:failed-submit-offline')).toBe(true)
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS * 2)
    expect(offlineSaved).toEqual([])

    offlineSession.setOnline(true)
    await offlineSession.flushIfScheduled()
    expect(offlineSaved).toEqual([{ answer: 'offline-draft' }])
    expect(coordinator.hasOwedSave('s1:failed-submit-offline')).toBe(false)
    offlineSession.dispose()

    // 3. Active in-flight save already started covering latest generation is not duplicated.
    const gate = deferred<void>()
    const inFlightSaved: GenUiState[] = []
    const inFlightSession = coordinator.open({
      key: 's1:failed-submit-inflight',
      initialState: { answer: '' },
      status: 'waiting',
      save: async (state) => {
        inFlightSaved.push(state)
        await gate.promise
      },
    })
    inFlightSession.attach()
    inFlightSession.editField('answer', 'in-flight')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    await Promise.resolve()
    expect(inFlightSaved).toEqual([{ answer: 'in-flight' }])

    inFlightSession.beginTerminalAction()
    inFlightSession.endTerminalAction(false)
    gate.resolve()
    await inFlightSession.flushIfScheduled()
    expect(inFlightSaved).toEqual([{ answer: 'in-flight' }])
    inFlightSession.dispose()

    // 4. Queued-but-unstarted save cancelled by beginTerminalAction epoch bump IS re-saved on failure.
    const firstGate = deferred<void>()
    const queuedSaved: GenUiState[] = []
    const queuedSession = coordinator.open({
      key: 's1:failed-submit-queued',
      initialState: { answer: '' },
      status: 'waiting',
      save: async (state) => {
        queuedSaved.push(state)
        if (queuedSaved.length === 1) await firstGate.promise
      },
    })
    queuedSession.attach()
    queuedSession.editField('answer', 'v1')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    await Promise.resolve()
    expect(queuedSaved).toEqual([{ answer: 'v1' }])

    queuedSession.editField('answer', 'v2')
    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    // v2 is queued behind v1 (unstarted); beginTerminalAction bumps epoch and cancels v2.
    queuedSession.beginTerminalAction()
    queuedSession.endTerminalAction(false)
    firstGate.resolve()
    await queuedSession.flushIfScheduled()
    expect(queuedSaved).toEqual([{ answer: 'v1' }, { answer: 'v2' }])
    queuedSession.dispose()
  })

  it('syncs edits and remote patches across two handles without echo loops or extra saves (#2414)', async () => {
    vi.useFakeTimers()
    const coordinator = createGenUiStateCoordinator()
    const saved: GenUiState[] = []
    const save = async (state: GenUiState) => {
      saved.push(state)
    }

    const handleA = coordinator.open({
      key: 's1:split-sync',
      initialState: { title: '', notes: '' },
      status: 'waiting',
      save,
    })
    const handleB = coordinator.open({
      key: 's1:split-sync',
      initialState: { title: '', notes: '' },
      status: 'waiting',
      save,
    })
    handleA.attach()
    handleB.attach()

    const seenByA: GenUiState[] = []
    const seenByB: GenUiState[] = []
    const unsubA = handleA.subscribe((state) => seenByA.push(state))
    const unsubB = handleB.subscribe((state) => seenByB.push(state))

    // Handle A edits title: only handle B is notified; handle A never receives its own echo.
    expect(handleA.editField('title', 'alpha')).toEqual({ title: 'alpha', notes: '' })
    expect(seenByA).toEqual([])
    expect(seenByB).toEqual([{ title: 'alpha', notes: '' }])

    // Within the same debounce window, handle B edits a different field: both fields survive and
    // collapse into a single debounced host save.
    await vi.advanceTimersByTimeAsync(150)
    expect(saved).toEqual([])
    expect(handleB.editField('notes', 'beta')).toEqual({ title: 'alpha', notes: 'beta' })
    expect(seenByA).toEqual([{ title: 'alpha', notes: 'beta' }])
    expect(seenByB).toEqual([{ title: 'alpha', notes: '' }])

    await vi.advanceTimersByTimeAsync(GENUI_STATE_SAVE_DEBOUNCE_MS)
    expect(saved).toEqual([{ title: 'alpha', notes: 'beta' }])

    // Echo of our own save is absorbed with zero subscriber notifications.
    expect(handleA.syncRemote({ title: 'alpha', notes: 'beta' }, 'waiting')).toBeNull()
    expect(seenByA).toHaveLength(1)
    expect(seenByB).toHaveLength(1)

    // Genuine external agent patch notifies the other subscribed handle once.
    expect(
      handleA.syncRemote({ title: 'alpha', notes: 'beta', extra: 'agent' }, 'waiting'),
    ).toEqual({
      title: 'alpha',
      notes: 'beta',
      extra: 'agent',
    })
    expect(seenByA).toHaveLength(1)
    expect(seenByB).toEqual([
      { title: 'alpha', notes: '' },
      { title: 'alpha', notes: 'beta', extra: 'agent' },
    ])

    // Unsubscribing stops further notifications without affecting the remaining handle.
    unsubB()
    handleA.editField('title', 'gamma')
    expect(seenByB).toHaveLength(2)

    unsubA()
    handleB.dispose()
    // Disposing one of two mounted handles does not flush early while handleA is still mounted.
    expect(saved).toEqual([{ title: 'alpha', notes: 'beta' }])
    handleA.dispose()
    await Promise.resolve()
    expect(saved).toEqual([
      { title: 'alpha', notes: 'beta' },
      { title: 'gamma', notes: 'beta', extra: 'agent' },
    ])
  })
})

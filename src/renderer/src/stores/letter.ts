// The letter New session's pet brings: what each computer's host knows of it, and the one that is
// open over this window. A letter comes only from the window's own host; what another computer
// says of its credit shows in the sessions there.
import { create } from 'zustand'
import { supportsModelProviders } from '@shared/agent-providers'
import { harnessOf } from '@shared/agents'
import type { AgentId } from '@shared/thread'
import type {
  Letter,
  LetterClaim,
  LetterMark,
  LetterOutcome,
  LetterState,
  LetterYear,
} from '@shared/yuyu/letter'
import { openProviderForm } from '@renderer/features/settings/providers/open-provider-form'
import { focusedPane } from '@renderer/features/split/layout'
import { errorMessage, host, hostAt } from '@renderer/lib/host'
import { getHostProviderState } from './agent-providers'
import { useProvidersStore } from './providers'
import { useShownProviderStore } from './shown-provider'
import { useViewStore } from './view'
import { wantProvider } from './wanted-provider'

/** YUYU.API's preset, whose key takes the letter. */
const PRESET = 'yuyu'
/** How long after it was asked for a connection may still take the letter by itself. */
const WAIT_MS = 30 * 60_000

export interface OpenLetter {
  /** Another one each time, so that a letter opened again starts anew. */
  nonce: number
  letter: Letter
  connected: boolean
  /** It still has its seal on; otherwise it opens unfolded. */
  sealed: boolean
  /** Taken once it is open, as its user asked before connecting. */
  take: boolean
  /** Where in the window it comes from. */
  from: DOMRect | null
  /** A folded envelope flies in smoothly, without the pixel art transition. */
  fromBoat?: boolean
}

interface LetterStore {
  /** What each computer's host said, by its id; '' is this window's own. */
  byHost: Readonly<Record<string, LetterState>>
  open: OpenLetter | null
  /** Asked to close: the letter goes back to where it belongs before the window is free. */
  closing: boolean
  /** The letter its user went to connect YUYU.API for, and when. */
  waiting: { letter: Letter; since: number } | null
}

export const useLetterStore = create<LetterStore>()(() => ({
  byHost: {},
  open: null,
  closing: false,
  waiting: null,
}))

const { getState: get, setState: set } = useLetterStore
let nonce = 0

export const ownLetter = (s: LetterStore): LetterState | undefined => s.byHost['']

/** Whether New session has YUYU.API picked, the one provider whose requests spend the credit. */
export function useCreditPicked(): boolean {
  const pane = useViewStore((s) => focusedPane(s.layout).id)
  const draft = useShownProviderStore((s) => s.drafts[pane])
  const at = draft?.hostId ?? ''
  const picked = draft?.providerId ?? null
  const credited = useLetterStore((s) => picked !== null && Boolean(s.byHost[at]?.credits[picked]))
  const preset = useProvidersStore(
    (s) => s.byHost[at]?.providers.find(({ id }) => id === picked)?.presetId,
  )
  return credited || preset === PRESET
}

/** Asks a computer's host again; `providerId` is the provider in use there. */
export async function loadLetter(hostId: string | null, providerId: string | null): Promise<void> {
  const params = providerId === null ? {} : { providerId }
  try {
    receiveLetter(
      hostId,
      await (hostId === null
        ? host('letter.state', params)
        : hostAt(hostId, 'letter.state', params)),
    )
  } catch {
    // An older host, or one that is away, brings no letter, and there is nothing to say about it.
  }
}

export function receiveLetter(hostId: string | null, state: LetterState): void {
  set((s) => ({ byHost: { ...s.byHost, [hostId ?? '']: state } }))
  if (hostId === null) goOn()
}

/** Opens the letter that is there: sealed as the pet brought it, or to read it once more. */
export function openLetter(sealed: boolean, from: DOMRect | null, fromBoat = false): void {
  const state = ownLetter(get())
  if (!state?.letter || get().open) return
  const { letter, connected } = state
  nonce += 1
  set({
    open: { nonce, letter, connected, sealed, take: false, from, fromBoat },
    closing: false,
    waiting: null,
  })
}

/** Its user puts it away, and takes it by hand if they connect later on. */
export function closeLetter(): void {
  if (get().open) set({ closing: true, waiting: null })
}

/** Once it is out of sight. */
export function closedLetter(): void {
  set({ open: null, closing: false })
}

/** Takes the letter; an outcome, and never an error. */
export async function takeLetter(id: string): Promise<LetterClaim | { outcome: LetterOutcome }> {
  try {
    const claim = await host('letter.claim', { id })
    receiveLetter(null, claim.state)
    return claim
  } catch (error) {
    console.warn(`Could not take the letter: ${errorMessage(error)}`)
    return { outcome: 'offline' }
  }
}

export function markLetter(id: string, mark: LetterMark): void {
  set((s) => {
    const state = ownLetter(s)
    if (state?.letter?.id !== id) return s
    const marked = mark === 'read' ? { read: true } : { hidden: mark === 'hidden' }
    return { byHost: { ...s.byHost, '': { ...state, ...marked } } }
  })
  void host('letter.mark', { id, mark }).catch((error: unknown) => {
    console.warn(`Could not mark the letter: ${errorMessage(error)}`)
    void loadLetter(null, null)
  })
}

/** The year it looks back on; null when there is little to tell, or nobody could say. */
export async function letterYearOf(id: string): Promise<LetterYear | null> {
  return host('letter.year', { id }).catch(() => null)
}

/** Where YUYU.API hands out its keys, asked for ahead so that a click can open it at once. */
export async function letterKeyPage(): Promise<string | null> {
  const known = await host('providers.presets', undefined).catch(() => null)
  return known?.presets.find(({ id }) => id === PRESET)?.keyUrl ?? null
}

/**
 * Its user goes to connect YUYU.API, and wants the letter taken once that is done, and YUYU.API in
 * the model menu they come back to.
 */
export function awaitKey(letter: Letter): void {
  set({ waiting: { letter, since: Date.now() } })
  const agentId = agentToTurnOn()
  wantProvider(agentId && { presetId: PRESET, agentId })
}

/**
 * New session's agent, if YUYU.API may be turned on for it: not where one is there and off, since
 * its user may have turned it off, nor before that is known.
 */
function agentToTurnOn(): AgentId | null {
  const pane = focusedPane(useViewStore.getState().layout).id
  const draft = useShownProviderStore.getState().drafts[pane]
  const known = getHostProviderState(null)
  if (draft?.hostId !== null || !known?.loaded) return null
  if (!supportsModelProviders(harnessOf(draft.agentId))) return null
  const on = known.configs[draft.agentId]?.bindings.map(({ providerId }) => providerId) ?? []
  const off = known.providers.some(({ id, presetId }) => presetId === PRESET && !on.includes(id))
  return off ? null : draft.agentId
}

/** The form that takes a key for YUYU.API, for one copied by hand. */
export function enterKey(): void {
  openProviderForm({ presetId: PRESET })
}

/** Opens the letter again, and takes it, once the key it waited for is there. */
function goOn(): void {
  const { waiting, byHost, open } = get()
  if (!waiting || open || !byHost['']?.connected) return
  // The form with the key is still up, and closes in a moment.
  if (useProvidersStore.getState().pendingImport) return
  set({ waiting: null })
  if (Date.now() - waiting.since > WAIT_MS) return
  nonce += 1
  set({
    open: {
      nonce,
      letter: waiting.letter,
      connected: true,
      sealed: false,
      take: true,
      from: null,
    },
    closing: false,
  })
}

useProvidersStore.subscribe((now, before) => {
  if (now.pendingImport === before.pendingImport) return
  // The key came back from the browser: its form needs the window, and the letter waits.
  if (now.pendingImport) closedLetter()
  else goOn()
})

// The one place a window answers main's questions about adding a computer. Main asks before it
// looks a code up, dials or logs in for the user, as `hosts.onConfirmAdd` tells, and asks again
// before a computer that was removed from the account signs in to it once more, as a pairing's
// `reapproval_required` state. Each question gets one answer: the user's, or no once its dialog
// closed, its time is up or nothing on screen could show it. Every add starts here, so the
// listeners are there first, and no question is taken for another's.

import type {
  AddConfirmation,
  AddDecision,
  HostPairingState,
  HostPairStart,
  HostReapproval,
  ReapprovalDecision,
} from '../remote/hosts'

/** The calls of `window.kettu.hosts` that questions are heard and answered through. */
export interface PairingBridge {
  onConfirmAdd(listener: (asked: AddConfirmation) => void): () => void
  answerAdd(answer: AddDecision): Promise<boolean>
  onPairing(listener: (event: { pairId: number; pairing: HostPairingState }) => void): () => void
  answerReapproval(answer: ReapprovalDecision): Promise<boolean>
  closePairing(pairId: number): Promise<void>
}

export type PairQuestion = AddConfirmation | HostReapproval

/** Where the question about something being added stands. */
export type Approval =
  | { state: 'asking'; asked: PairQuestion }
  | { state: 'agreed' }
  /** The user said no. */
  | { state: 'declined' }
  /** Nobody answered in time. */
  | { state: 'expired' }

/** How a pairing goes, without the question its `Adding` answers. */
export type PairProgress = Exclude<HostPairingState, HostReapproval>

/** Why main started no pairing. */
export type PairRefusal = Exclude<HostPairStart['kind'], 'pairing'>

/**
 * One thing the user asked to add: a computer, or several under one question. An answer of no, its
 * time running out and `close` each end all of it.
 */
export interface Adding {
  /**
   * Makes a call that main asks about first, naming `target`. Null when it was answered no, which
   * the view heard already.
   */
  call<T>(target: string, start: () => Promise<T>): Promise<T | null>
  /** Makes such a call that starts a pairing, and follows that. Why it did not start, or null. */
  pair(
    target: string,
    start: () => Promise<HostPairStart>,
    follow: (progress: PairProgress, pairId: number) => void,
  ): Promise<PairRefusal | null>
  /** Says yes to the question on screen, if there still is one. */
  agree(): void
  /** Says no to it. */
  decline(): void
  /** What showed it is gone: says no to its question, and ends the pairings under way. */
  close(): void
}

export interface PairApprovals {
  /** Hears main from here on. What it returns ends that and says no to every open question. */
  listen(): () => void
  /** `show` hears where the question stands, until this is over or closed. */
  begin(kind: AddConfirmation['kind'], show: (approval: Approval) => void): Adding
}

interface Question {
  send: (approve: boolean) => Promise<boolean>
  /** Whether main took the answer, once there is one. */
  taken?: Promise<boolean>
  /** The pairing that asked again. */
  pairId?: number
}

interface Call {
  kind: AddConfirmation['kind']
  target: string
  ask: (asked: AddConfirmation) => void
}

/**
 * Kinds whose one question covers every call under it, for the computers its dialog lists. Main
 * never asks these again about an account, and a list has no place for it.
 */
const SEVERAL: ReadonlySet<AddConfirmation['kind']> = new Set(['ssh_batch', 'discovery'])

/** `onStray` hears of questions for calls not made through `begin`, for the window to show. */
export function pairApprovals(
  bridge: PairingBridge,
  onStray: (adding: Adding, approval: Approval) => void,
): PairApprovals {
  // Calls main has not asked about yet. It asks in the order the calls came.
  const calls: Call[] = []
  const live = new Set<Adding>()
  const followed = new Map<number, (state: HostPairingState) => void>()
  // Progress of pairings main has not named yet, as an event may beat the answer to its call.
  const early = new Map<number, HostPairingState[]>()
  let starting = 0
  let stop: (() => void) | null = null

  const answerAgain = (pairId: number, approvalId: string, approve: boolean): Promise<boolean> =>
    bridge.answerReapproval({ pairId, approvalId, approve }).catch(() => false)

  /** Says no to whatever a pairing nobody follows asks. */
  const refuse = (pairId: number, states: HostPairingState[]): void => {
    for (const state of states) {
      if (state.state === 'reapproval_required') void answerAgain(pairId, state.approvalId, false)
    }
  }

  const takeEarly = (pairId: number): HostPairingState[] => {
    const states = early.get(pairId) ?? []
    early.delete(pairId)
    return states
  }

  const closePairing = (pairId: number): void => void bridge.closePairing(pairId).catch(() => {})

  const onPairing = ({ pairId, pairing }: { pairId: number; pairing: HostPairingState }): void => {
    const follow = followed.get(pairId)
    if (follow) follow(pairing)
    else if (starting > 0) early.set(pairId, [...(early.get(pairId) ?? []), pairing])
    else refuse(pairId, [pairing])
  }

  const onConfirmAdd = (asked: AddConfirmation): void => {
    const at = calls.findIndex((c) => c.kind === asked.kind && c.target === asked.targetLabel)
    if (at >= 0) return calls.splice(at, 1)[0]!.ask(asked)
    const stray = make(asked.kind, (approval) => {
      onStray(stray.adding, approval)
      // Whoever made the call follows it from here.
      if (approval.state === 'agreed') stray.adding.close()
    })
    stray.ask(asked)
  }

  const listen = (): (() => void) => {
    if (stop) return stop
    const offs = [bridge.onConfirmAdd(onConfirmAdd), bridge.onPairing(onPairing)]
    const ended = (): void => {
      if (stop !== ended) return
      stop = null
      for (const adding of [...live]) adding.close()
      for (const off of offs) off()
    }
    stop = ended
    return ended
  }

  function make(
    kind: AddConfirmation['kind'],
    show: (approval: Approval) => void,
  ): { adding: Adding; ask: (asked: AddConfirmation) => Question } {
    let open: Question[] = []
    let expiresAt = Infinity
    let timer: ReturnType<typeof setTimeout> | undefined
    let over = false
    // The account the question on screen names, or the one the user agreed for.
    let account: string | null = null
    let agreed = false
    const pairs = new Set<number>()

    const answer = (approve: boolean): void => {
      clearTimeout(timer)
      const asked = open
      open = []
      for (const question of asked) question.taken = question.send(approve)
    }

    const end = (how: 'declined' | 'expired' | null): void => {
      if (over) return
      over = true
      live.delete(adding)
      answer(false)
      for (const pairId of pairs) {
        followed.delete(pairId)
        closePairing(pairId)
      }
      pairs.clear()
      if (how) show({ state: how })
    }

    const put = (asked: PairQuestion, question: Question): void => {
      open.push(question)
      // Several asked about at once are one question, over when the first of them is.
      if (open.length > 1) return
      expiresAt = asked.expiresAt
      timer = setTimeout(() => end('expired'), Math.max(0, expiresAt - Date.now()))
      show({ state: 'asking', asked })
    }

    const ask = (asked: AddConfirmation): Question => {
      const question: Question = {
        send: (approve) =>
          bridge.answerAdd({ approvalId: asked.approvalId, approve }).catch(() => false),
      }
      const same = account === asked.accountLabel
      if (over || (open.length > 0 && !same)) question.taken = question.send(false)
      else if (agreed && same && SEVERAL.has(kind)) question.taken = question.send(true)
      else {
        account = asked.accountLabel
        agreed = false
        put(asked, question)
      }
      return question
    }

    const askAgain = (pairId: number, asked: HostReapproval): void => {
      if (SEVERAL.has(kind)) return refuse(pairId, [asked])
      put(asked, {
        pairId,
        send: async (approve) => {
          const taken = await answerAgain(pairId, asked.approvalId, approve)
          // Main had stopped waiting.
          if (approve && !taken) end('expired')
          return taken
        },
      })
    }

    const follow = (
      pairId: number,
      tell: (progress: PairProgress, pairId: number) => void,
    ): void => {
      const take = (state: HostPairingState): void => {
        if (over) return refuse(pairId, [state])
        if (state.state === 'reapproval_required') return askAgain(pairId, state)
        if (state.state === 'added' || state.state === 'failed') {
          pairs.delete(pairId)
          followed.delete(pairId)
          // It ended by itself, and what it asked with it.
          if (open.some((question) => question.pairId === pairId)) answer(false)
        }
        tell(state, pairId)
      }
      pairs.add(pairId)
      followed.set(pairId, take)
      for (const state of takeEarly(pairId)) take(state)
    }

    const call = async <T>(target: string, start: () => Promise<T>): Promise<T | null> => {
      if (over) return null
      listen()
      let question: Question | null = null
      const waiting: Call = { kind, target, ask: (asked) => void (question = ask(asked)) }
      calls.push(waiting)
      try {
        const result = await start()
        // Main went on without an answer, or did not take the yes: its time was up.
        const asked = question as Question | null
        if (asked && !(await asked.taken)) end('expired')
        return over ? null : result
      } catch (error) {
        if (over) return null
        throw error
      } finally {
        const at = calls.indexOf(waiting)
        if (at >= 0) calls.splice(at, 1)
      }
    }

    const adding: Adding = {
      call,
      pair: async (target, start, tell) => {
        starting++
        try {
          const started = await call(target, async () => {
            const begun = await start()
            if (begun.kind !== 'pairing') return begun.kind
            if (!over) follow(begun.pairId, tell)
            else {
              refuse(begun.pairId, takeEarly(begun.pairId))
              closePairing(begun.pairId)
            }
            return 'pairing'
          })
          return started === 'pairing' ? null : started
        } finally {
          starting--
          // Whatever is left belongs to no call under way.
          if (starting === 0) {
            for (const pairId of [...early.keys()]) refuse(pairId, takeEarly(pairId))
          }
        }
      },
      agree: () => {
        if (over || open.length === 0) return
        if (Date.now() >= expiresAt) return end('expired')
        if (open[0]!.pairId === undefined) agreed = true
        answer(true)
        show({ state: 'agreed' })
      },
      decline: () => {
        if (open.length > 0) end('declined')
      },
      close: () => end(null),
    }
    live.add(adding)
    return { adding, ask }
  }

  return { listen, begin: (kind, show) => make(kind, show).adding }
}

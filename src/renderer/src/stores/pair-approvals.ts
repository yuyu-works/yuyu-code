// The window's answers to main's questions about adding a computer. Every dialog that adds one
// starts through `approvals`; a question none of them asked for shows on its own.

import { create } from 'zustand'
import { pairApprovals, type Adding, type Approval } from '@shared/yuyu/pair-approvals'

/** A question about something no dialog of the window added, until it is answered or put away. */
export interface StrayApproval {
  adding: Adding
  approval: Extract<Approval, { state: 'asking' | 'expired' }>
}

/** Those questions, the oldest first. */
export const useStrayApprovals = create<{ strays: StrayApproval[] }>()(() => ({ strays: [] }))

export function dismissStray(adding: Adding): void {
  useStrayApprovals.setState(({ strays }) => ({
    strays: strays.filter((stray) => stray.adding !== adding),
  }))
}

export const approvals = pairApprovals(
  {
    onConfirmAdd: (listener) => window.kettu.hosts.onConfirmAdd(listener),
    answerAdd: (answer) => window.kettu.hosts.answerAdd(answer),
    onPairing: (listener) => window.kettu.hosts.onPairing(listener),
    answerReapproval: (answer) => window.kettu.hosts.answerReapproval(answer),
    closePairing: (pairId) => window.kettu.hosts.closePairing(pairId),
  },
  (adding, approval) => {
    if (approval.state === 'agreed' || approval.state === 'declined') return dismissStray(adding)
    useStrayApprovals.setState(({ strays }) => ({
      strays: strays.some((stray) => stray.adding === adding)
        ? strays.map((stray) => (stray.adding === adding ? { adding, approval } : stray))
        : [...strays, { adding, approval }],
    }))
  },
)

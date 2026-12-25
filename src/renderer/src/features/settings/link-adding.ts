// The state of adding a computer by a link or a short code, for Add computer and for the dialog
// that gives a known computer a new link.

import { useEffect, useRef, useState } from 'react'
import type { DialogRootChangeEventReason } from '@base-ui/react/dialog'
import { addByLink, pairInput, type LinkRun, type LinkStep } from '@shared/yuyu/pair-link'
import { useCloudOff } from '@renderer/lib/cloud'
import { approvals } from '@renderer/stores/pair-approvals'
import { closeRequest } from './pair-close'

/** What a request to close one of those dialogs meets. */
export interface PairGuard {
  /** Something is under way that a click outside should not end. */
  active: boolean
  /** Says no to the question on screen, if there is one. */
  decline: (() => void) | null
}

export const UNGUARDED: PairGuard = { active: false, decline: null }

/** A question needs an answer: a click outside keeps it, and Esc says no and stays on the form. */
export function closeGuarded(
  { active, decline }: PairGuard,
  reason: DialogRootChangeEventReason,
  close: () => void,
): void {
  if (closeRequest(active || decline !== null, reason) === 'stay') return
  if (decline && reason === 'escape-key') decline()
  else close()
}

/** The steps the dialog's own form shows; `LinkAddingStep` has the others. */
export type LinkForm = Extract<LinkStep, { kind: 'form' | 'added' }>

export interface LinkAdding {
  step: LinkStep
  /** What the form holds, kept while a step stands in its place. */
  draft: string
  setDraft: (text: string) => void
  submit: (text: string) => void
  agree: () => void
  decline: () => void
  /** The same link or code again, which asks again first. */
  again: () => void
  /** Ends it and goes back to the form, emptied with `renew` for another link. */
  back: (renew?: boolean) => void
}

const FORM: LinkStep = { kind: 'form', problem: null }

/** Closing the dialog, or leaving its page, ends what is under way. */
export function useLinkAdding(open: boolean, hostId?: string): LinkAdding {
  const cloudOff = useCloudOff()
  const [step, setStep] = useState<LinkStep>(FORM)
  const [draft, setDraft] = useState('')
  const run = useRef<LinkRun | null>(null)

  const end = (): void => {
    run.current?.close()
    run.current = null
  }
  useEffect(() => {
    if (open) return end
  }, [open])

  const start = (text: string): void => {
    const input = pairInput(text, { allowShortCode: !cloudOff })
    end()
    if (!input) return setStep({ kind: 'form', problem: 'invalid' })
    run.current = addByLink({
      approvals,
      calls: {
        pair: (link, id, redemptionId) => window.kettu.hosts.pair(link, id, redemptionId),
        redeemShortCode: (code) => window.kettu.remote.redeemShortCode(code),
      },
      input,
      hostId,
      show: setStep,
    })
  }

  return {
    step,
    draft,
    setDraft: (text) => {
      setDraft(text)
      if (step.kind === 'form' && step.problem) setStep(FORM)
    },
    submit: start,
    agree: () => run.current?.agree(),
    decline: () => run.current?.decline(),
    again: () => {
      const input = run.current?.input()
      if (input) start('link' in input ? input.link : input.code)
    },
    back: (renew = false) => {
      end()
      if (renew) setDraft('')
      setStep(FORM)
    },
  }
}

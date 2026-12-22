// Main's questions about a computer no dialog of this window is adding, each in a dialog of its
// own. Mounted once for the window, so there is someone to hear every question from the start.

import { useEffect, useRef, useState } from 'react'
import type { AddConfirmation } from '@shared/remote/hosts'
import type { PairQuestion } from '@shared/yuyu/pair-approvals'
import { css as generalCss } from '@renderer/components/affect/settings-general'
import { css as securityCss } from '@renderer/components/affect/settings-security'
import { Dialog } from '@renderer/components/ui/dialog'
import { usePersistentStyles, type PersistentStyleSheet } from '@renderer/lib/persistent-styles'
import { useHostsStore } from '@renderer/stores/hosts'
import { approvals, dismissStray, useStrayApprovals } from '@renderer/stores/pair-approvals'
import { closeRequest } from './pair-close'
import { PairExpiredStep, PairQuestionStep, type QuestionAbout } from './pair-steps'
import { SettingsDialogContent } from './settings-dialog'

export function AddApprovalDialog() {
  const stray = useStrayApprovals((s) => s.strays[0] ?? null)
  // The dialog itself takes focus, so no button shows a ring nor is pressed by a stray Enter.
  const popup = useRef<HTMLDivElement>(null)
  // The last one stays drawn while the dialog closes.
  const [shown, setShown] = useState(stray)
  if (stray !== null && stray !== shown) setShown(stray)
  useEffect(() => approvals.listen(), [])
  return (
    <Dialog
      protected
      surface="permission"
      open={stray !== null}
      onOpenChange={(next, details) => {
        if (next || stray === null) return
        const asking = stray.approval.state === 'asking'
        if (closeRequest(asking, details.reason) === 'stay') return
        if (asking) stray.adding.decline()
        else dismissStray(stray.adding)
      }}
    >
      <SettingsDialogContent ref={popup} initialFocus={popup} className="sm:max-w-110">
        {shown && <ApprovalStyles />}
        {shown?.approval.state === 'asking' ? (
          <StrayQuestion
            key={shown.approval.asked.approvalId}
            asked={shown.approval.asked}
            onAgree={shown.adding.agree}
            onDecline={shown.adding.decline}
          />
        ) : (
          shown && <PairExpiredStep onClose={() => dismissStray(shown.adding)} />
        )}
      </SettingsDialogContent>
    </Dialog>
  )
}

/** Asked over any screen, so it brings the settings sheets its parts are drawn with. */
const STYLES: readonly PersistentStyleSheet[] = [
  { id: 'ui-settings-general', css: generalCss },
  { id: 'ui-settings-security', css: securityCss },
]

function ApprovalStyles() {
  usePersistentStyles(STYLES)
  return null
}

function StrayQuestion({
  asked,
  onAgree,
  onDecline,
}: {
  asked: PairQuestion
  onAgree: () => void
  onDecline: () => void
}) {
  const about = useStrayAbout(asked)
  return <PairQuestionStep asked={asked} about={about} onAgree={onAgree} onDecline={onDecline} />
}

/** What the question itself says it is about, which is all this window knows. */
function useStrayAbout(asked: PairQuestion): QuestionAbout {
  const discovered = useHostsStore((s) => s.discovered)
  if ('reason' in asked) return { kind: 'code' }
  const { kind, targetLabel: label }: AddConfirmation = asked
  switch (kind) {
    case 'short_code':
      return { kind: 'code' }
    case 'wsl':
      return { kind: 'wsl', distro: label }
    case 'ssh':
    case 'ssh_batch':
      return { kind: 'ssh', machines: [{ name: label, address: label }] }
    case 'discovery': {
      const hosts = discovered?.state === 'ok' ? discovered.hosts : []
      return { kind: 'computers', hosts: hosts.filter((host) => host.relayId === label) }
    }
    default: {
      const target = { id: asked.hostFingerprint ?? label, addresses: [], relay: null }
      return kind === 'link' ? { kind, target } : { kind: 'relay', target, name: '' }
    }
  }
}

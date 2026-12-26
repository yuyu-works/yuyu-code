// A server in an SSH card: the name the user gave it, with its address beside it, since a name alone
// can be another server's too.

import { markHidden } from '@shared/hidden-text'
import { sshServerDisplayName } from '@shared/ssh-vault'
import type { SshEntryTarget } from '@shared/thread'

/** Both name and address wrap cleanly so neither is cut off on an approval card. */
export function SshTargetLabel({ target }: { target: Omit<SshEntryTarget, 'id' | 'tier'> }) {
  const name = markHidden(sshServerDisplayName(target))
  const endpoint = markHidden(target.endpoint)
  return (
    <>
      <span
        dir="auto"
        title={name}
        className="min-w-0 font-medium [overflow-wrap:anywhere] text-foreground"
      >
        {name}
      </span>
      <span dir="ltr" className="min-w-0 font-mono [overflow-wrap:anywhere] text-secondary">
        {endpoint}
      </span>
    </>
  )
}

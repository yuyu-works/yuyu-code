import { AccountPicture } from '@renderer/components/avatar-picture'
import type { CSSProperties } from 'react'
import { UserIcon } from '@hugeicons/core-free-icons'
import type { SwarmMemberColorKey } from '@shared/swarm'
import { identityOf } from '@renderer/features/account/model'
import { Glyph } from '@renderer/features/shell/glyph'
import { useAccountStore } from '@renderer/stores/account'
import { useSettingsStore } from '@renderer/stores/settings'
import { swarmMemberColorVar, swarmMemberInitial } from './swarm-model'
import './swarm.css'

/**
 * Shared member mark used across lanes (24px), collaboration board (16px), and sidebar member rows (16px):
 * member initial on a 15% tint of the member's color (24% in dark mode).
 */
export function SwarmMemberAvatar({
  name,
  colorKey,
  size = 24,
}: {
  name: string
  colorKey: SwarmMemberColorKey
  size?: 16 | 24
}) {
  return (
    <span
      className="ksw-av"
      data-size={size}
      style={{ '--ksw-c': swarmMemberColorVar(colorKey) } as CSSProperties}
      aria-hidden
    >
      {swarmMemberInitial(name)}
    </span>
  )
}

/** Account avatar mark for `You` on the Swarm collaboration board. */
export function SwarmYouAvatar() {
  const status = useAccountStore((s) => s.status)
  const hideAccount = useSettingsStore((s) => s.settings.privacy.hideAccount)
  const identity = identityOf(status)

  return (
    <AccountPicture account={hideAccount ? null : identity.account} className="ksw-you-img">
      <span className="ksw-you" aria-hidden>
        {(!hideAccount && identity.initial) || <Glyph icon={UserIcon} size={10} />}
      </span>
    </AccountPicture>
  )
}

import { useEffect } from 'react'
import { InformationCircleIcon, VolumeMute02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { Icon } from '@renderer/components/affect/app-shell'
import { DropdownMenuCheckboxItem } from '@renderer/components/ui/dropdown-menu'
import type { ViewerSound } from './viewer-sound'

const SHOWN_MS = 8_000

interface Props {
  sound: ViewerSound
  speaker: ReturnType<ViewerSound['snapshot']>
}

/** Silences the remote computer's own speakers while its sound plays here. */
export function MuteItem({ sound, speaker }: Props) {
  const { t } = useTranslation('remoteDesktop')
  return (
    <DropdownMenuCheckboxItem
      checked={speaker.mute?.requested === true}
      disabled={speaker.muteAsking}
      onCheckedChange={(on) => sound.mute(on)}
    >
      <Icon icon={VolumeMute02Icon} size={15} />
      {t('viewer.muteRemote')}
    </DropdownMenuCheckboxItem>
  )
}

export function MuteNotice({ sound, speaker: { muteNotice } }: Props) {
  const { t } = useTranslation('remoteDesktop')
  useEffect(() => {
    if (!muteNotice) return
    const timer = setTimeout(sound.dismissMuteNotice, SHOWN_MS)
    return () => clearTimeout(timer)
  }, [sound, muteNotice])

  if (!muteNotice) return null
  return (
    <div className="k-rd-banner" role="status">
      <span className="k-rd-banner__lead">
        <Icon icon={InformationCircleIcon} size={15} />
        <span>{t(`viewer.mute_${muteNotice.reason}`)}</span>
      </span>
    </div>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { ImageUploadIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { privacyTime, type PrivacyLook } from '@shared/remote-desktop'
import { Icon } from '@renderer/components/affect/app-shell'
import { ControlError, SetButton } from '@renderer/features/settings/controls'
import { BlockLine } from '@renderer/features/settings/rows'
import { errorMessage } from '@renderer/lib/host'
import { useSettingsStore } from '@renderer/stores/settings'
import { Toggle as Switch } from './settings-controls'

interface Picture {
  thumbnail: string | null
  picked: (thumbnail: string) => void
}

export function PrivacyControl({ text, ...picture }: Picture & { text: ReactNode }) {
  const { t } = useTranslation('settings')
  const enabled = useSettingsStore((s) => s.settings.remoteDesktop.privacyScreen)
  return (
    <>
      <BlockLine text={text}>
        <Switch setting="privacyScreen" label={t('remote.remoteDesktop.privacy.name')} />
      </BlockLine>
      {enabled && <Looks {...picture} />}
    </>
  )
}

function Clock() {
  const [time, setTime] = useState(() => privacyTime(new Date()))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const now = new Date()
      setTime(privacyTime(now))
      timer = setTimeout(tick, 60000 - (now.getTime() % 60000))
    }
    tick()
    return () => clearTimeout(timer)
  }, [])
  return (
    <span aria-hidden className="k-privacy-tile">
      {time}
    </span>
  )
}

function Looks({ thumbnail, picked }: Picture) {
  const { t } = useTranslation('settings', { keyPrefix: 'remote.remoteDesktop.privacy' })
  const look = useSettingsStore((s) => s.settings.remoteDesktop.privacyLook)
  const selected = look === 'picture' && !thumbnail ? 'clock' : look
  const [error, setError] = useState<'pictureError' | 'previewError' | { save: string } | null>(
    null,
  )
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLButtonElement>(null)
  const save = async (privacyLook: PrivacyLook) => {
    setError(null)
    try {
      await window.kettu.settings.update({ remoteDesktop: { privacyLook } })
    } catch (cause) {
      setError({ save: errorMessage(cause) })
    }
  }
  const run = async (choose: boolean) => {
    if (busy) return
    setError(null)
    setBusy(true)
    try {
      if (choose) {
        const image = await window.kettu.remoteDesktop.request(
          'remoteDesktop.choosePrivacyPicture',
          {},
        )
        if (image) {
          picked(image)
          await save('picture')
        }
      } else {
        await window.kettu.remoteDesktop.request('remoteDesktop.previewPrivacy', {})
      }
    } catch {
      setError(choose ? 'pictureError' : 'previewError')
    } finally {
      setBusy(false)
      const button = choose ? picker : preview
      button.current?.focus()
    }
  }
  return (
    <>
      <div className="k-agent-icons k-privacy-looks">
        <ToggleGroup
          aria-label={t('name')}
          value={[selected]}
          className="k-agent-icons"
          onValueChange={([next]) => {
            if (!busy && (next === 'clock' || next === 'black' || next === 'picture'))
              void save(next)
          }}
        >
          <Toggle value="clock" className="k-agent-icon">
            <Clock />
            <b>{t('clock')}</b>
          </Toggle>
          <Toggle value="black" className="k-agent-icon">
            <span aria-hidden className="k-privacy-tile" />
            <b>{t('black')}</b>
          </Toggle>
          {thumbnail && (
            <Toggle value="picture" className="k-agent-icon">
              <span aria-hidden className="k-privacy-tile">
                <img src={thumbnail} alt="" draggable={false} />
              </span>
              <b>{t('picture')}</b>
            </Toggle>
          )}
        </ToggleGroup>
        <button
          type="button"
          ref={picker}
          className="k-agent-icon"
          aria-disabled={busy || undefined}
          onClick={() => void run(true)}
        >
          <span aria-hidden className="k-privacy-tile k-privacy-pick">
            <Icon icon={ImageUploadIcon} size={20} />
          </span>
          <b>{t(thumbnail ? 'replace' : 'choose')}</b>
        </button>
      </div>
      <div className="k-block-foot k-privacy-foot">
        {error ? (
          <ControlError error={typeof error === 'string' ? t(error) : error.save} wrap />
        ) : (
          <p className="k-block-note">{t('note')}</p>
        )}
        <SetButton ref={preview} aria-disabled={busy || undefined} onClick={() => void run(false)}>
          {t('preview')}
        </SetButton>
      </div>
    </>
  )
}

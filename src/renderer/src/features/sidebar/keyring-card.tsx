import { useRef } from 'react'
import { SquareLock02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@renderer/components/ui/popover'
import { Glyph } from '@renderer/features/shell/glyph'
import { NoticeCard } from '@renderer/features/updates/update-notice'
import { dismissKeyringNotice } from '@renderer/stores/keyring'

/** How far the popover sits from the card, past the sidebar's edge as other notices' do. */
const BESIDE_SIDEBAR = 16

/** On Linux, why saved sign-ins and keys do nothing in this run, and how to get them back. */
export function KeyringCard() {
  const { t } = useTranslation('sidebar')
  const card = useRef<HTMLDivElement>(null)
  return (
    <Popover>
      <NoticeCard
        ref={card}
        icon={<Glyph icon={SquareLock02Icon} size={14} className="text-warning" />}
        text={t('keyring.title')}
        label={t('keyring.title')}
        opener={<PopoverTrigger />}
        onDismiss={dismissKeyringNotice}
      />
      <PopoverContent
        anchor={card}
        side="right"
        align="end"
        sideOffset={BESIDE_SIDEBAR}
        className="w-85 max-w-[calc(100vw-2rem)] gap-2 p-4"
      >
        <PopoverTitle className="font-semibold">{t('keyring.title')}</PopoverTitle>
        <PopoverDescription className="text-ui leading-5">{t('keyring.body')}</PopoverDescription>
      </PopoverContent>
    </Popover>
  )
}

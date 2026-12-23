// The flow layout's composer, drawn like the session's: the reference images in their order, the
// prompt, the settings line, the service and the run button that says what it does. The button
// only asks the plugin to start; any cost is confirmed later on the host's own card.

import { ImageAdd02Icon, MagicWand01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageImageComposer } from '@shared/plugin-pages'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { Textarea } from '@renderer/components/ui/textarea'
import { isMac, isMod } from '@renderer/lib/platform'
import { Glyph } from '@renderer/features/shell/glyph'
import { MediaStrip } from './media-picker'
import { overBy, pickedItems } from './media-picker-model'
import { OptionsButton } from './options-popover'
import { useActionState, usePage } from './page-context'
import { SecretHint } from './page-fields'
import { PAGE_ICONS } from './page-icons'
import { ProfileMenu, SummaryText } from './profile-picker'

export function ImageComposer({ node }: { node: PageImageComposer }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const prompt = String(page.values[node.id] ?? '')
  const { media } = node
  const over = media ? overBy(media, page.values[media.id]) : 0
  const full = media && pickedItems(media, page.values[media.id]).length >= media.maxItems
  const submit = useActionState(
    node.submit.action,
    node.submit.disabled || !prompt.trim() || over > 0,
  )
  const add = useActionState(media?.add ?? '', !media?.add || full)
  const narrow = page.widthClass === 'narrow'
  const submitNote =
    node.submit.hint ??
    (node.submit.cost === 'maybe' && node.summary?.cost !== 'maybe'
      ? t('summary.maybeCost')
      : undefined)
  const submitButton = (
    <Button
      size="sm"
      className="kpp-composer__submit"
      disabled={submit.disabled}
      onClick={submit.press}
    >
      {submit.running ? (
        <Spinner className="size-3.5" />
      ) : (
        <Glyph
          icon={node.submit.icon ? PAGE_ICONS[node.submit.icon] : MagicWand01Icon}
          size={14}
          data-icon="inline-start"
        />
      )}
      {node.submit.label}
    </Button>
  )
  return (
    <div className="kpp-composer" data-narrow={narrow || undefined}>
      {media && <MediaStrip picker={media} compact />}
      <Textarea
        data-kpp-field={node.id}
        className="kpp-composer__prompt"
        value={prompt}
        rows={2}
        maxLength={node.maxLength}
        placeholder={node.placeholder ?? t('composer.placeholder')}
        aria-label={node.placeholder ?? t('composer.placeholder')}
        aria-keyshortcuts={isMac ? 'Meta+Enter' : 'Control+Enter'}
        onChange={(event) => page.setValue(node.id, event.target.value)}
        onKeyDown={(event) => {
          // Half-typed Chinese, Japanese or Korean is not a request to run.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter' && isMod(event) && !submit.disabled) {
            event.preventDefault()
            submit.press()
          }
        }}
      />
      <SecretHint text={prompt} />
      <div className="kpp-composer__bar">
        <span className="kpp-composer__tools">
          {media?.add && (
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label={t('media.add')}
              title={t('media.add')}
              disabled={add.disabled}
              onClick={add.press}
            >
              <Glyph icon={ImageAdd02Icon} size={16} />
            </Button>
          )}
          {node.options && <OptionsButton options={node.options} />}
        </span>
        <span className="kpp-composer__run">
          {node.profile ? (
            <ProfileMenu profile={node.profile} summary={node.summary} />
          ) : (
            node.summary && <SummaryText summary={node.summary} />
          )}
          {submitNote ? (
            <span className="kpp-btn-wrap kpp-composer__submit-wrap">
              {submitButton}
              <span className="kpp-btn-hint" data-cost={node.submit.cost === 'maybe' || undefined}>
                {submitNote}
              </span>
            </span>
          ) : (
            submitButton
          )}
        </span>
      </div>
    </div>
  )
}

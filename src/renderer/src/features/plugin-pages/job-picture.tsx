// A picture a managed job drew. It opens in the media viewer among its batch and saves from its
// corner, since the host keeps it for a short while only.

import { useState } from 'react'
import { Download01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { PageMedia } from '@shared/plugin-pages'
import { Spinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { Glyph } from '@renderer/features/shell/glyph'
import { errorMessage } from '@renderer/lib/host'
import { readPluginJobImage } from '@renderer/stores/plugin-jobs'
import { openViewer } from '@renderer/stores/viewer'
import type { JobPictureItem } from './job-pictures'
import { MediaThumb } from './page-media'

export function JobPicture({
  item,
  batch,
  media,
}: {
  item: JobPictureItem
  batch: JobPictureItem[]
  media: Pick<PageMedia, 'ref' | 'width' | 'height'>
}) {
  const { t } = useTranslation('yuyu')
  const [saving, setSaving] = useState(false)
  const { pluginId, job, index } = item.source

  const save = async () => {
    if (saving) return
    setSaving(true)
    try {
      const { mimeType, bytes } = await readPluginJobImage(pluginId, job, index)
      const saved = await window.kettu.media.saveAs({
        bytes: new Uint8Array(bytes),
        mimeType,
        name: item.name,
      })
      if (saved) toast(t('pluginJobs.image.saved'), undefined, { tone: 'success' })
    } catch (error) {
      toast(t('pluginJobs.image.saveFailed'), undefined, {
        tone: 'warning',
        description: errorMessage(error),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="kpp-cell__open"
        data-viewer-key={item.key}
        aria-label={t('pluginJobs.image.open', { place: index + 1 })}
        onClick={(event) =>
          openViewer({
            sessionId: null,
            projectPath: null,
            draft: null,
            item,
            items: batch,
            from: event.currentTarget,
          })
        }
      >
        <MediaThumb media={media} />
      </button>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="kpp-cell__save"
              aria-label={t('pluginJobs.image.save', { place: index + 1 })}
              aria-busy={saving || undefined}
              onClick={() => void save()}
            />
          }
        >
          {saving ? <Spinner className="size-3.5" /> : <Glyph icon={Download01Icon} size={15} />}
        </TooltipTrigger>
        <TooltipContent>{t('pluginJobs.image.saveAs')}</TooltipContent>
      </Tooltip>
    </>
  )
}

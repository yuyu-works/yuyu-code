// The pictures of a managed job as the media viewer steps through them.

import type { PluginJobCardView } from '@shared/plugin-jobs'
import type { ViewerItem, ViewerSource } from '@renderer/features/session/media/viewer-items'

const NAME_CHARS = 40

export interface JobPictureItem extends ViewerItem {
  source: Extract<ViewerSource, { kind: 'job' }>
  name: string
}

/** The pictures of a batch the host still holds, named after its prompt. */
export function jobPictures(job: PluginJobCardView, prompt: string): JobPictureItem[] {
  const stem = Array.from(prompt.trim().replace(/\s+/g, ' ')).slice(0, NAME_CHARS).join('')
  return job.items
    .filter((item) => item.state === 'ready')
    .sort((a, b) => a.index - b.index)
    .map(({ index }) => {
      const name = job.items.length > 1 ? `${stem} ${index + 1}` : stem
      return {
        key: `${job.job}:${index}`,
        source: { kind: 'job', pluginId: job.pluginId, job: job.job, index },
        name,
        alt: name,
      }
    })
}

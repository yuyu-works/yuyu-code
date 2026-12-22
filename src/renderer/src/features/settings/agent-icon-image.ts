// Turns the file a user picks as an agent's icon into the small PNG that is kept. The file itself is
// not: it may be large, or an SVG with scripts in it.

import {
  AGENT_ICON_FILE_MAX_BYTES,
  AGENT_ICON_FILE_MAX_PX,
  AGENT_ICON_PX,
  isAgentIconImage,
  type AgentPicture,
} from '@shared/agent-icon'
import { sanitizeSvgMarkup } from '@shared/project-icon'
import { loadHtmlImage, sniffSourceMime } from '@renderer/features/sidebar/project-icon-image'

export const AGENT_ICON_FILES = 'image/png,image/jpeg,image/webp,image/svg+xml'

/** Why a file cannot be an icon; `svg`: it is too complex or holds what the app does not draw. */
export type AgentIconFileError = 'tooLarge' | 'unsupported' | 'unreadable' | 'svg'

/** The side a picture is drawn at when it is too detailed to fit the size limit at full size. */
const SMALLER_PX = 96

export async function readAgentIconFile(
  file: File,
): Promise<{ picture: AgentPicture } | { error: AgentIconFileError }> {
  if (file.size === 0) return { error: 'unreadable' }
  if (file.size > AGENT_ICON_FILE_MAX_BYTES) return { error: 'tooLarge' }
  let url: string | null = null
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    const type = jpeg ? 'image/jpeg' : sniffSourceMime(bytes)
    if (type === null || type === 'image/x-icon') return { error: 'unsupported' }
    const svg = type === 'image/svg+xml'
    const source = svg
      ? sanitizeSvgMarkup(new TextDecoder().decode(bytes), {
          maxBytes: AGENT_ICON_FILE_MAX_BYTES,
          maxPx: AGENT_ICON_PX,
        })
      : bytes
    if (source === null) return { error: 'svg' }
    url = URL.createObjectURL(new Blob([source], { type }))
    const image = await loadHtmlImage(url)
    if (!image) return { error: svg ? 'svg' : 'unreadable' }
    if (Math.max(image.naturalWidth, image.naturalHeight) > AGENT_ICON_FILE_MAX_PX) {
      return { error: 'tooLarge' }
    }
    const picture = draw(image, AGENT_ICON_PX) ?? draw(image, SMALLER_PX)
    return picture ? { picture } : { error: svg ? 'svg' : 'unreadable' }
  } catch {
    // Moved or deleted since it was picked, or the browser refuses to hand back what it drew.
    return { error: 'unreadable' }
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

/** The image whole, in the middle of a transparent square; null when it is blank or too detailed. */
function draw(image: HTMLImageElement, px: number): AgentPicture | null {
  const canvas = document.createElement('canvas')
  canvas.width = px
  canvas.height = px
  const context = canvas.getContext('2d')
  if (!context) return null
  const scale = px / Math.max(image.naturalWidth, image.naturalHeight)
  const width = image.naturalWidth * scale
  const height = image.naturalHeight * scale
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, (px - width) / 2, (px - height) / 2, width, height)
  const { data } = context.getImageData(0, 0, px, px)
  if (!data.some((value, at) => at % 4 === 3 && value > 0)) return null
  const picture = canvas.toDataURL('image/png')
  return isAgentIconImage(picture) ? picture : null
}

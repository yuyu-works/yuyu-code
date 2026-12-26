// An avatar's SVG is never drawn in the window: main draws it within a time limit and hands back a
// PNG. Any other image is shown as it is.

import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { AvatarCache, useAvatar } from './use-avatar'

const drawings = new AvatarCache(400)

const isSvg = (src: string): boolean => src.startsWith('data:image/svg+xml')
const draw = (src: string) => () => window.kettu.avatars.draw(src)

/** The image to show: undefined without one or while it is drawn, null when it cannot be. */
export function useDrawnAvatar(src: string | null | undefined): string | null | undefined {
  const svg = src && isSvg(src) ? src : null
  const load = useCallback(async () => (svg ? draw(svg)() : null), [svg])
  const picture = useAvatar(drawings, svg, load)
  if (!src) return undefined
  return svg ? (picture ? picture.src : picture) : src
}

/** The images of a rig by path, without those not drawn, so the rig waits or stays out. */
export function useDrawnAvatars(
  assets: Record<string, string> | undefined,
): Record<string, string> | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      const ends = Object.values(assets ?? {})
        .filter(isSvg)
        .map((src) => drawings.subscribe(src, draw(src), listener))
      return () => ends.forEach((end) => end())
    },
    [assets],
  )
  const snapshot = () =>
    Object.entries(assets ?? {})
      .filter(([, src]) => !isSvg(src) || drawings.read(src))
      .map(([path]) => path)
      .join('\n')
  const drawn = useSyncExternalStore(subscribe, snapshot, snapshot)
  return useMemo(() => {
    if (!assets) return undefined
    const paths = new Set(drawn.split('\n'))
    return Object.fromEntries(
      Object.entries(assets)
        .filter(([path]) => paths.has(path))
        .map(([path, src]) => [path, isSvg(src) ? (drawings.read(src)?.src ?? '') : src]),
    )
  }, [assets, drawn])
}

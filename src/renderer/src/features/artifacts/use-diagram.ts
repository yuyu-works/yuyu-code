// A diagram's version as the window shows it, read from the host and parsed by the format's own
// checks. Kept by version, since a version never changes, with each page's drawing beside it.

import { useEffect, useState } from 'react'
import type { CommentAnchor } from '@shared/artifact-comments'
import { ARTIFACT_ENTRY } from '@shared/artifact-files'
import { snippet } from '@shared/artifact-runtime/page-messages'
import { drawPage, nodeName, type PageDrawing } from '@shared/diagram/drawing'
import { DIAGRAM_FILE, parseDiagram, type Diagram, type DiagramPage } from '@shared/diagram/format'
import { artifactProxyCacheKey, callArtifactFile, type ArtifactReadProxy } from './proxy'

export interface ReadDiagram {
  version: number
  diagram: Diagram
}

const KEPT = 40
const read = new Map<string, Promise<ReadDiagram | null>>()

/** Seeds the version cache right after a user save so the viewer never blinks on the new version. */
export function primeDiagram(id: string, version: number, diagram: Diagram): void {
  const key = `${id}:${version}`
  read.set(key, Promise.resolve({ version, diagram }))
  if (read.size > KEPT) read.delete(read.keys().next().value!)
}

function readDiagram(
  id: string,
  version: number,
  proxy?: ArtifactReadProxy | null,
): Promise<ReadDiagram | null> {
  const key = `${artifactProxyCacheKey(proxy)}${id}:${version}`
  let found = read.get(key)
  if (!found) {
    found = callArtifactFile(id, version, DIAGRAM_FILE, proxy).then(
      ({ bytes }) => {
        const parsed = parseDiagram(new TextDecoder().decode(bytes))
        return 'diagram' in parsed ? { version, diagram: parsed.diagram } : null
      },
      () => {
        read.delete(key)
        return null
      },
    )
    read.set(key, found)
    if (read.size > KEPT) read.delete(read.keys().next().value!)
  }
  return found
}

/**
 * The diagram of `version`, read once it is asked for: the last one read stays while the next
 * loads, so what did not change does not blink; null when it cannot be read.
 */
export function useDiagram(
  id: string,
  version: number | null,
  proxy?: ArtifactReadProxy | null,
): ReadDiagram | null | undefined {
  const [shown, setShown] = useState<ReadDiagram | null | undefined>(undefined)
  const proxyVia = proxy?.viaHostId ?? null
  const proxyTarget = proxy?.hostId ?? null
  const proxySession = proxy?.sessionId ?? null
  useEffect(() => {
    if (version === null) return
    let live = true
    const activeProxy: ArtifactReadProxy | null =
      proxyTarget !== null
        ? {
            viaHostId: proxyVia,
            hostId: proxyTarget,
            ...(proxySession ? { sessionId: proxySession } : {}),
          }
        : null
    void readDiagram(id, version, activeProxy).then((next) => {
      if (live) setShown(next)
    })
    return () => {
      live = false
    }
  }, [id, version, proxyVia, proxyTarget, proxySession])
  return shown
}

const drawings = new WeakMap<DiagramPage, PageDrawing>()

export function drawingOf(page: DiagramPage): PageDrawing {
  let drawing = drawings.get(page)
  if (!drawing) drawings.set(page, (drawing = drawPage(page)))
  return drawing
}

/** The page asked for by its id, or the first; its place from 0. */
export function pageIndexOf(diagram: Diagram, id: string | null): number {
  return Math.max(
    0,
    diagram.pages.findIndex((page) => page.id === id),
  )
}

/** One node's anchor, or that of several an area holds. */
export function nodesAnchor(
  { version, diagram }: ReadDiagram,
  pageIndex: number,
  ids: readonly string[],
): CommentAnchor {
  const page = diagram.pages[pageIndex]!
  const first = page.nodes.find((node) => node.id === ids[0])
  return {
    version,
    path: ARTIFACT_ENTRY,
    page: { number: pageIndex + 1, name: page.name },
    offset: null,
    tag: 'node',
    text: first ? snippet(nodeName(first)) : '',
    missing: false,
    nodes: { page: page.id, ids: [...ids] },
  }
}

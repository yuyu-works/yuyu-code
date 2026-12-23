// Finds the addresses of artifacts written out in prose, with no name of their own.

import { parseArtifactLink } from './artifact-links'

export interface BareArtifactLink {
  from: number
  to: number
  url: string
}

// Only what an address is written with, so Chinese text right after one ends it. None ends in a
// mark, so a full stop, a quote or a bracket there belongs to the sentence.
const ADDRESS =
  /(?<![A-Za-z0-9])(?:kettu|yuyu):\/\/artifact\/[A-Za-z0-9\-._~!*'():%/]*[A-Za-z0-9_-]/g

/** Every address of an artifact, or of a place in one, in plain text. */
export function findBareArtifactLinks(text: string): BareArtifactLink[] {
  return [...text.matchAll(ADDRESS)].flatMap(({ 0: url, index }) =>
    parseArtifactLink(url) ? [{ from: index, to: index + url.length, url }] : [],
  )
}

/** Whether a link's text is no more than an address, so the link shows the artifact's title. */
export function isBareArtifactLabel(label: string): boolean {
  const text = label.trim()
  return text === '' || parseArtifactLink(text) !== null
}

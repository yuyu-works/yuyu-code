// A remark plugin for links to artifacts. An address written out in prose becomes a link, which the
// link component names by the artifact's title. In the text of a link of our own, the brackets a
// title is written with, as in `[Plan \[v2\]](kettu://artifact/...)`, stay brackets, where
// replyMath reads `\[...\]` as a formula.

import { unescapeLinkLabel } from '@shared/artifact-links'
import { findBareArtifactLinks } from '@shared/bare-artifact-links'

interface MdNode {
  type: string
  value?: string
  url?: string
  position?: { start: { offset?: number } }
  children?: MdNode[]
}

const OWN = /^(?:kettu|yuyu):\/\//
// Their text is the link's own words, code or a formula, which stays as written.
const SKIP = new Set([
  'link',
  'linkReference',
  'inlineCode',
  'code',
  'html',
  'definition',
  'inlineMath',
  'math',
])

function split(text: string): MdNode[] | null {
  const found = findBareArtifactLinks(text)
  if (found.length === 0) return null
  const out: MdNode[] = []
  let last = 0
  for (const { from, to, url } of found) {
    if (from > last) out.push({ type: 'text', value: text.slice(last, from) })
    out.push({ type: 'link', url, children: [{ type: 'text', value: url }] })
    last = to
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) })
  return out
}

export function artifactLinks() {
  return (tree: MdNode, file: { toString(): string }): void => {
    const source = String(file)
    const withBrackets = (node: MdNode): MdNode => {
      const at = node.position?.start.offset
      if (node.type === 'inlineMath' && at !== undefined && source.startsWith('\\[', at)) {
        return { type: 'text', value: `[${unescapeLinkLabel(node.value ?? '')}]` }
      }
      return node.children ? { ...node, children: node.children.map(withBrackets) } : node
    }
    const visit = (node: MdNode): void => {
      if (node.type === 'link' && OWN.test(node.url ?? '')) {
        node.children = node.children?.map(withBrackets)
      }
      if (!node.children || SKIP.has(node.type)) return
      node.children = node.children.flatMap((child) => {
        if (child.type === 'text' && child.value) return split(child.value) ?? [child]
        visit(child)
        return [child]
      })
    }
    visit(tree)
  }
}

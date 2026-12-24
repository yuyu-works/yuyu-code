import { describe, expect, it } from 'vitest'
import { findBareArtifactLinks, isBareArtifactLabel } from './bare-artifact-links'

const ID = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'

describe.each(['kettu', 'yuyu'])('a %s:// address of an artifact in prose', (scheme) => {
  const link = `${scheme}://artifact/${ID}`

  it.each([
    [`Done: ${link}`, [link]],
    [`${link}/frame/p_ab12\u3002`, [`${link}/frame/p_ab12`]],
    [`\u89c1${link}\u91cc\u7684\u7b2c\u4e00\u9875`, [link]],
    [`(${link}/slide/3-the-road-ahead), then ${link}.`, [`${link}/slide/3-the-road-ahead`, link]],
    [`"${link}/range/Q3%20plan/B4:D6" or '${link}'?`, [`${link}/range/Q3%20plan/B4:D6`, link]],
    [`${link}/file/docs/a(1).html!`, [`${link}/file/docs/a(1).html`]],
  ])('is found without the text around it: %s', (text, links) => {
    const found = findBareArtifactLinks(text)
    expect(found.map(({ url }) => url)).toEqual(links)
    expect(found.map(({ from, to }) => text.slice(from, to))).toEqual(links)
  })

  it.each([
    `${scheme}://artifact/art_nope`,
    `${scheme}://session/${ID}`,
    `${link}/frame`,
    `${link}/slide/0`,
    `x${link}`,
  ])('is left as text when it names no artifact: %s', (text) => {
    expect(findBareArtifactLinks(text)).toEqual([])
  })

  it('says nothing of its own as the name of a link', () => {
    expect(isBareArtifactLabel(link)).toBe(true)
    expect(isBareArtifactLabel(` ${link}/frame/p1 `)).toBe(true)
    expect(isBareArtifactLabel('')).toBe(true)
    expect(isBareArtifactLabel('Q3 plan')).toBe(false)
    expect(isBareArtifactLabel(`See ${link}`)).toBe(false)
  })
})

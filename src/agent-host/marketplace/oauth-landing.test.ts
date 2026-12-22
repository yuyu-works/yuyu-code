import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { renderOAuthLanding } from './oauth-landing'

it('uses the renderer mark for both the OAuth page and its favicon', async () => {
  const mark = await readFile('src/renderer/src/assets/yuyu-mark.svg', 'utf8')
  const svg = mark
    .replace(/<!--.*?-->/g, '')
    .replace(/<title>.*?<\/title>/, '')
    .replace(/>\s+</g, '><')
    .trim()
  const icon = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  for (const kind of ['success', 'cancelled', 'failed', 'expired'] as const) {
    const { html } = renderOAuthLanding({ kind })
    expect(html).toContain(`<link rel="icon" type="image/svg+xml" href="${icon}">`)
    expect(html).toContain(`<img src="${icon}" alt=""><span>${PRODUCT_NAME}</span>`)
  }
})

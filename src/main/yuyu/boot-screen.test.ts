import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withBootScreen } from '../../../tools/build/boot-screen'

const page = (file: string): string => readFileSync(join(process.cwd(), file), 'utf8')

describe.each([
  ['window', 'src/renderer/index.html'],
  ['web', 'src/renderer/web/index.html'],
] as const)('the start screen of the %s page', (client, file) => {
  const html = withBootScreen(page(file), client)

  it('is in the page itself, before the app, hidden from no reader but its drawing', () => {
    expect(html.indexOf('id="yuyu-boot"')).toBeGreaterThan(html.indexOf('<body>'))
    expect(html.indexOf('id="yuyu-boot"')).toBeLessThan(html.indexOf('id="root"'))
    expect(html).toMatch(/id="yuyu-boot"[^>]*role="status"/)
    expect(html).toMatch(/class="yuyu-boot__art" aria-hidden="true"/)
    expect(html).toContain('<style id="yuyu-boot-style">')
  })

  it('brings no script and leaves the policy as it was', () => {
    const scripts = (text: string): string[] => text.match(/<script[\s\S]*?<\/script>/g) ?? []
    const policy = (text: string): string | undefined =>
      /content="default-src[^"]*"/.exec(text)?.[0]
    expect(scripts(html)).toEqual(scripts(page(file)))
    expect(policy(html)).toBe(policy(page(file)))
  })

  it('cuts the bar short under reduced motion and waits 400 ms with it', () => {
    const reduced = html.slice(html.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/\.yuyu-boot__track b,[^{]*\{\s*transition-duration: 0\.01s;/)
    expect(html).toContain('yuyu-boot-late 0.16s ease-out 0.4s backwards')
  })
})

it('has the web entry put in the style sheets that its page only preloads', () => {
  expect(page('src/renderer/src/web/main.tsx')).toMatch(/await [^\n]*\bbootStyles\(\)/)
})

it('keeps a web style sheet from holding back the first frame, in its place', () => {
  const built = '<head><link rel="stylesheet" crossorigin href="/a.css"></head><!-- yuyu-boot -->'
  expect(withBootScreen(built, 'web')).toContain(
    '<head><link rel="preload" as="style" data-yuyu-boot crossorigin href="/a.css">',
  )
  expect(withBootScreen(built, 'window')).toContain('<link rel="stylesheet" crossorigin')
})

// A Vite plugin that writes the start screen of src/renderer/src/boot into an entry page, in place
// of its `<!-- yuyu-boot -->`, so the page's first frame has it. Both entry pages share it, and
// their policies already allow the inline style; it brings no script.
//
// A style sheet in <head> holds back the first frame until it has come. A web page gets its own
// over the network, so there it is only preloaded, and boot.ts turns it into a style sheet in the
// same place, which keeps the order of the cascade.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const MARKER = '<!-- yuyu-boot -->'
const source = (file: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../src/renderer/src/boot/${file}`, import.meta.url)),
    'utf8',
  )

/** `page` with the start screen, for the desktop app's `window` or for a `web` page. */
export function withBootScreen(page: string, client: 'window' | 'web'): string {
  if (!page.includes(MARKER)) return page
  const css = source('boot.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const markup = source('boot.html').trim()
  const screen =
    client === 'window' ? markup.replace('id="yuyu-boot"', 'id="yuyu-boot" data-window') : markup
  const shown = (client === 'window' ? page.replace('<html', '<html data-yuyu-boot') : page)
    .replace('</head>', () => `<style id="yuyu-boot-style">${css}</style>\n  </head>`)
    .replace(MARKER, () => screen)
  if (client === 'window') return shown
  return shown.replace(/<link rel="stylesheet"/g, '<link rel="preload" as="style" data-yuyu-boot')
}

export function bootScreen(client: 'window' | 'web'): Plugin {
  return {
    name: 'yuyu:boot-screen',
    transformIndexHtml: { order: 'post', handler: (html) => withBootScreen(html, client) },
  }
}

// The native helpers cannot import the desktop app's folder name, so they repeat it: the MCP bridge
// finds the connect file of a terminal's agent started without --data there (mcp-terminal.ts), and
// the browser host the app's socket. A name that drifts from the app's connects them to another app.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_DATA_FOLDER } from './brand'

function source(crate: string): string {
  return readFileSync(new URL(`../../../native/${crate}/src/main.rs`, import.meta.url), 'utf8')
}

describe('the native helpers', () => {
  it.each([
    // macOS, Windows and Linux
    ['mcp-bridge', 3],
    // macOS and Windows
    ['browser-host', 2],
  ])("%s look in the desktop app's data folder", (crate, places) => {
    const text = source(crate)
    expect(text.split(`.join("${APP_DATA_FOLDER}")`).length - 1).toBe(places)
    expect(text).not.toMatch(/\.join\("Kettu"\)/)
  })
})

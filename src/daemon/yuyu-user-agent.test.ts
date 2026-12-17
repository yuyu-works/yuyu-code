// Update and catalog requests from the app and the daemon say they come from Yuyu Code.

import { describe, expect, it } from 'vitest'
import { updaterUserAgent } from '../main/update-sources'
import { daemonUserAgent } from './update'

describe("Yuyu Code's User-Agent", () => {
  it('names the app and the daemon', () => {
    expect(updaterUserAgent('0.2.0', 'darwin', 'arm64')).toBe('Yuyu-Code/0.2.0 (darwin; arm64)')
    expect(daemonUserAgent('0.2.0', 'linux', 'x64')).toBe('Yuyu-Code-daemon/0.2.0 (linux; x64)')
  })
})

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const TOOL = fileURLToPath(new URL('../../../tools/yuyu/release-notes.mjs', import.meta.url))

// Notes are signed into the update files, where they cannot be put right. 0.2.0 went out with the
// second of these forms, which the app shows in English to everyone.
it('lets a release sign only notes the app shows in Chinese too', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'yuyu-release-notes-'))
  const english = "## What's new\n\n- **Sync**: settings follow you.\n\n"
  const chinese = '- **同步**：设置跟着你走。\n'
  const block = (inside: string): string =>
    `<details>\n<summary>中文</summary>\n\n${inside}\n</details>\n`
  const check = (notes: string): number | null => {
    const file = path.join(dir, 'notes.md')
    writeFileSync(file, notes)
    return spawnSync(process.execPath, [TOOL, file]).status
  }
  try {
    expect(check(english + block(chinese))).toBe(0)
    expect(check(`${english}## 中文\n\n${chinese}`)).toBe(1)
    expect(check(english + block(english))).toBe(1)
    expect(check(english)).toBe(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

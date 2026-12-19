// What the Android app is told of a release. Its version code has to be the one the build gave the
// APK, and the app takes the notes apart by their `## 中文` and `## English` headings.

import { describe, expect, it } from 'vitest'
import { androidLatest, highlightOf, versionCode } from '../../../tools/yuyu/android-latest.mjs'

const NOTES = `Intro.

## What changed

### Highlight
**Codex over your own model API**
One key now runs Codex,
with the right lengths.

### New
- **Usage** Several currencies (#62).

## 中文

### 本次重点
**Codex 接自己的模型 API**
一个密钥就能跑 Codex。

### 新功能
- **用量** 几种货币分开列（#62）。
`

const RELEASE = {
  version: '0.2.2',
  size: 62437095,
  sha256: 'c'.repeat(64),
  publishedAt: new Date('2026-12-20T00:31:00Z'),
  notes: NOTES,
  downloads: 'https://downloads.example',
}

describe('the version code', () => {
  it('counts as the Android build does', () => {
    expect(versionCode('0.2.2')).toBe(202)
    expect(versionCode('1.10.3')).toBe(11003)
  })

  it('is refused where two versions would share one', () => {
    expect(() => versionCode('0.100.0')).toThrow('below 100')
    expect(() => versionCode('0.2')).toThrow('not X.Y.Z')
  })
})

describe("the Android app's latest.json", () => {
  it('names the APK on the download service, with the highlight in both languages', () => {
    expect(androidLatest(RELEASE)).toEqual({
      version: '0.2.2',
      versionCode: 202,
      tag: 'v0.2.2',
      url: 'https://downloads.example/download/v0.2.2/Yuyu-Code-0.2.2.apk',
      publishedAt: Date.parse('2026-12-20T00:31:00Z'),
      size: 62437095,
      sha256: 'c'.repeat(64),
      notes:
        '## 中文\n\n- **Codex 接自己的模型 API**：一个密钥就能跑 Codex。\n\n' +
        '## English\n\n- **Codex over your own model API**: One key now runs Codex, with the right lengths.',
    })
  })

  it('is refused without a highlight in either language', () => {
    expect(() => androidLatest({ ...RELEASE, notes: NOTES.replace('### 本次重点', '') })).toThrow(
      'no ### 本次重点',
    )
    expect(() => highlightOf('### Highlight\nNo title.\n', 'Highlight', ': ')).toThrow('bold title')
  })

  it('is refused for an APK that is not one', () => {
    expect(() => androidLatest({ ...RELEASE, sha256: 'xyz' })).toThrow('not a SHA-256')
    expect(() => androidLatest({ ...RELEASE, size: 0 })).toThrow('empty')
  })
})

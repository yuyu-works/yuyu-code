import { describe, expect, it } from 'vitest'
import {
  checkMobileLiterals,
  checkOwnCatalog,
  compareRawNameReads,
  scanRawNameReads,
  shrinkRawNameReadsBaseline,
  sourceMatches,
  type MobileKeys,
  type RawNameReadsBaseline,
} from '../../../tools/yuyu/check-leaks.mjs'

const EMPTY_KEYS: MobileKeys = { swift: new Set(), kotlin: new Set() }

describe('check-leaks own catalogs, mobile literals, and raw-name reads (#2227)', () => {
  it('flags standalone Kettu/kettu in yuyu.json and host message tables while leaving host.json alone', () => {
    const sample = JSON.stringify({
      notice: 'Update Kettu on this computer.',
      lower: 'Open kettu first.',
    })

    const yuyuErrors: string[] = []
    sourceMatches('src/shared/locales/en/yuyu.json', sample, EMPTY_KEYS, yuyuErrors)
    expect(yuyuErrors).toHaveLength(2)
    expect(yuyuErrors[0]).toContain('notice')
    expect(yuyuErrors[1]).toContain('lower')

    const hostErrors: string[] = []
    sourceMatches('src/shared/locales/en/host.json', sample, EMPTY_KEYS, hostErrors)
    expect(hostErrors).toEqual([])

    const hmJsonErrors: string[] = []
    checkOwnCatalog(
      'apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/HostMessages.json',
      JSON.stringify({ 'bot.move': { en: 'Update Kettu first', zh: '请先更新 Kettu' } }),
      hmJsonErrors,
    )
    expect(hmJsonErrors).toHaveLength(2)

    const hmTsErrors: string[] = []
    checkOwnCatalog(
      'apps/harmonyos/yuyu_kit/src/main/ets/yuyu/HostMessageTable.ts',
      '["bot.move", { en: "Update Kettu first", zh: "请先更新 Kettu" }],',
      hmTsErrors,
    )
    expect(hmTsErrors).toHaveLength(2)

    // Non-standalone identifiers and Yuyu Code copy stay clean.
    const cleanErrors: string[] = []
    checkOwnCatalog(
      'src/shared/locales/en/yuyu.json',
      JSON.stringify({ ok: 'Update Yuyu Code; third-party kettu-fork stays intact.' }),
      cleanErrors,
    )
    expect(cleanErrors).toEqual([])
  })

  it('flags HarmonyOS string literals mentioning Kettu while ignoring comments and logs', () => {
    const file = 'apps/harmonyos/entry/src/main/ets/state/x.ts'
    const literalErrors: string[] = []
    checkMobileLiterals(
      file,
      "export function msg() { return '请先更新 Kettu'; }",
      EMPTY_KEYS,
      literalErrors,
    )
    expect(literalErrors).toHaveLength(1)
    expect(literalErrors[0]).toContain('x.ts:1')

    const commentErrors: string[] = []
    checkMobileLiterals(
      file,
      [
        "// return '请先更新 Kettu'",
        '/* 请先更新 Kettu */',
        "console.warn('Kettu debug')",
        'type KettuRow = string',
        "import { KettuClient } from './a'",
      ].join('\n'),
      EMPTY_KEYS,
      commentErrors,
    )
    expect(commentErrors).toEqual([])
  })

  it('allows Android and iOS localization keys with English overrides and flags missing overrides or verbatim draws', () => {
    const keys: MobileKeys = {
      swift: new Set(['Open Kettu', 'Sign in to Kettu on %@']),
      kotlin: new Set(['Open Kettu', 'Unsupported Kettu link.']),
    }

    // Android: overridden key allowed; non-overridden sentence flagged.
    const ktOk: string[] = []
    checkMobileLiterals(
      'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/Page.kt',
      ['val a = YuyuStrings.t("Open Kettu")', 'val b = Notice("Unsupported Kettu link.")'].join(
        '\n',
      ),
      keys,
      ktOk,
    )
    expect(ktOk).toEqual([])

    const ktBad: string[] = []
    checkMobileLiterals(
      'apps/android/app/src/main/kotlin/com/anzhiyu/yuyucode/android/ui/Page.kt',
      'val a = "Please update Kettu now"',
      keys,
      ktBad,
    )
    expect(ktBad).toHaveLength(1)

    // iOS: overridden key (including interpolation) allowed; missing override or verbatim flagged.
    const swiftOk: string[] = []
    checkMobileLiterals(
      'apps/ios/YuyuCode/Hosts/Page.swift',
      ['Text("Open Kettu")', 'Text("Sign in to Kettu on \\(host.displayName)")'].join('\n'),
      keys,
      swiftOk,
    )
    expect(swiftOk).toEqual([])

    const swiftBad: string[] = []
    checkMobileLiterals(
      'apps/ios/YuyuCode/Hosts/Page.swift',
      ['Text("Please update Kettu now")', 'Text(verbatim: "Open Kettu")'].join('\n'),
      keys,
      swiftBad,
    )
    expect(swiftBad).toHaveLength(2)
  })

  it('errors when raw-name reads increase, hints when they shrink, and --update only shrinks', () => {
    const file = 'src/renderer/src/features/session/sample-card.tsx'
    const oneRead = scanRawNameReads(file, 'export const a = (tool: any) => tool.title')
    const twoReads = scanRawNameReads(
      file,
      'export const a = (tool: any) => [tool.title, tool?.title]',
    )
    const zeroReads = scanRawNameReads(file, 'export const a = (item: any) => item.title')
    const afterBacktickRegex = scanRawNameReads(
      file,
      "export const f = (s: string, entry: any) => s.replace(/[`]/g, '') + `${entry.title}`",
    )
    expect(oneRead).toEqual({ 'tool.title': 1 })
    expect(afterBacktickRegex).toEqual({ 'entry.title': 1 })
    expect(twoReads).toEqual({ 'tool.title': 2 })
    expect(zeroReads).toEqual({})

    const baseline: RawNameReadsBaseline = {
      files: {
        [file]: { reason: 'Reviewed in #2227.', reads: { 'tool.title': 1 } },
      },
    }

    // Increase -> error naming file, field, platform helper, and baseline file.
    const increased = compareRawNameReads({ [file]: twoReads }, baseline)
    expect(increased.added).toHaveLength(1)
    expect(increased.added[0]).toContain(file)
    expect(increased.added[0]).toContain('tool.title')
    expect(increased.added[0]).toContain('toolTitle')
    expect(increased.added[0]).toContain('tools/yuyu/raw-name-reads.json')
    expect(() => shrinkRawNameReadsBaseline({ [file]: twoReads }, baseline)).toThrow(
      /Refusing to loosen/,
    )

    // Decrease -> hint only (no error), and shrinkRawNameReadsBaseline tightens cleanly.
    const decreased = compareRawNameReads({}, baseline)
    expect(decreased.added).toEqual([])
    expect(decreased.gone).toEqual([`${file}: tool.title`])
    expect(shrinkRawNameReadsBaseline({}, baseline)).toEqual({ files: {} })
  })
})

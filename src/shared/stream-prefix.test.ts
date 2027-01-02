import { describe, expect, it } from 'vitest'
import { CHUNK_SIZE, splitIntoChunks } from '../renderer/src/features/session/markdown/chunks'
import { compactPrefix } from '../renderer/src/features/session/markdown/compact-prefix'
import { fenceInlineSvgIncremental } from '../renderer/src/features/session/markdown/inline-svg'
import { fenceBracketMathIncremental } from '../renderer/src/features/session/markdown/maths'
import { preprocessMarkdown } from '../renderer/src/features/session/markdown/preprocess'
import { isAppendOnlyTransition, resolveSmoothStreamSync } from './stream-prefix'
import {
  applyPatches,
  entryTextLineage,
  type SessionView,
  type ThreadEntry,
  type ThreadState,
} from './thread'

function makeThread(entry: ThreadEntry): ThreadState {
  const session: SessionView = {
    id: 's1',
    agentId: 'fake-agent',
    projectPath: '/tmp/proj',
    acpSessionId: 'acp-1',
    title: null,
    status: 'running',
    config: [],
    commands: [],
    usage: null,
    error: null,
    turnStartedAt: null,
    turnStartUsed: null,
    createdAt: 1,
    updatedAt: 1,
    parentId: null,
    origin: 'user',
    subagent: null,
    routine: null,
    queue: [],
    queuePaused: false,
  }
  return {
    session,
    order: [entry.id],
    byId: {
      [entry.id]: entry,
    },
  }
}

function makeParagraphs(count: number, bodyLen = 300): string {
  return Array.from({ length: count }, (_, i) => {
    const tag = `Paragraph ${i}: `
    return `${tag}${'x'.repeat(Math.max(1, bodyLen - tag.length))}`
  }).join('\n\n')
}

describe('isAppendOnlyTransition and entryTextLineage', () => {
  it('accepts pure appends and rejects truncations and same-length or longer mid-text rewrites without lineage', () => {
    const base = 'a'.repeat(20_000)
    expect(isAppendOnlyTransition('', 'hello')).toBe(true)
    expect(isAppendOnlyTransition(base, base)).toBe(true)
    expect(isAppendOnlyTransition(base, base + ' tail')).toBe(true)
    expect(isAppendOnlyTransition(base, base.slice(0, -1))).toBe(false)

    // Mid-text mutations outside head/tail/quarter regions must never be treated as appends.
    for (const pos of [333, 1_234, 7_777, 13_579, 18_888]) {
      const sameLen = base.slice(0, pos) + 'Z' + base.slice(pos + 1)
      const longer = sameLen + ' appended suffix'
      expect(isAppendOnlyTransition(base, sameLen)).toBe(false)
      expect(isAppendOnlyTransition(base, longer)).toBe(false)
    }
  })

  it('preserves lineage across entry.appendText and non-text entry.update, and breaks it on mid-text rewrites', () => {
    const initial = makeThread({
      kind: 'agent',
      id: 'e1',
      markdown: 'a'.repeat(20_000),
      attachments: [],
      streaming: true,
    })
    const firstEntry = initial.byId['e1']!
    const l0 = entryTextLineage(firstEntry)

    const appended = applyPatches(initial, [{ op: 'entry.appendText', id: 'e1', text: ' more' }])
    const appendedEntry = appended.byId['e1']! as Extract<ThreadEntry, { kind: 'agent' }>
    const l1 = entryTextLineage(appendedEntry)
    expect(l1).toBe(l0)
    expect(
      isAppendOnlyTransition(
        (firstEntry as Extract<ThreadEntry, { kind: 'agent' }>).markdown,
        appendedEntry.markdown,
        l0,
        l1,
      ),
    ).toBe(true)

    // Ending stream without altering text keeps lineage so the smooth tail finishes naturally.
    const finished = applyPatches(appended, [
      { op: 'entry.update', id: 'e1', changes: { streaming: false } },
    ])
    expect(entryTextLineage(finished.byId['e1']!)).toBe(l0)

    // Same-length and longer mid-text rewrites via entry.update break lineage and force sync.
    const prevText = appendedEntry.markdown
    const sameLenEdit = prevText.slice(0, 7_777) + 'X' + prevText.slice(7_778)
    const editedSameLen = applyPatches(appended, [
      { op: 'entry.update', id: 'e1', changes: { markdown: sameLenEdit } },
    ])
    const lSame = entryTextLineage(editedSameLen.byId['e1']!)
    expect(lSame).not.toBe(l1)
    expect(isAppendOnlyTransition(prevText, sameLenEdit, l1, lSame)).toBe(false)

    const longerEdit = sameLenEdit + ' extra tail'
    const editedLonger = applyPatches(appended, [
      { op: 'entry.update', id: 'e1', changes: { markdown: longerEdit } },
    ])
    const lLonger = entryTextLineage(editedLonger.byId['e1']!)
    expect(lLonger).not.toBe(l1)
    expect(isAppendOnlyTransition(prevText, longerEdit, l1, lLonger)).toBe(false)
  })

  it('tracks lineage for thought and compaction entries across appendText and update', () => {
    const thought = makeThread({
      kind: 'thought',
      id: 't1',
      markdown: 'thinking',
      streaming: true,
    })
    const tl0 = entryTextLineage(thought.byId['t1']!)
    const thoughtAppended = applyPatches(thought, [
      { op: 'entry.appendText', id: 't1', text: ' more' },
    ])
    expect(entryTextLineage(thoughtAppended.byId['t1']!)).toBe(tl0)
    const thoughtDone = applyPatches(thoughtAppended, [
      { op: 'entry.update', id: 't1', changes: { streaming: false } },
    ])
    expect(entryTextLineage(thoughtDone.byId['t1']!)).toBe(tl0)
    const thoughtEdited = applyPatches(thoughtDone, [
      { op: 'entry.update', id: 't1', changes: { markdown: 'rewritten thought' } },
    ])
    expect(entryTextLineage(thoughtEdited.byId['t1']!)).not.toBe(tl0)

    const compaction = makeThread({
      kind: 'compaction',
      id: 'c1',
      status: 'in_progress',
      summary: 'summary',
    })
    const cl0 = entryTextLineage(compaction.byId['c1']!)
    const compactionAppended = applyPatches(compaction, [
      { op: 'entry.appendText', id: 'c1', text: ' continued' },
    ])
    expect(entryTextLineage(compactionAppended.byId['c1']!)).toBe(cl0)
    const compactionDone = applyPatches(compactionAppended, [
      { op: 'entry.update', id: 'c1', changes: { status: 'completed' } },
    ])
    expect(entryTextLineage(compactionDone.byId['c1']!)).toBe(cl0)
    const compactionEdited = applyPatches(compactionDone, [
      { op: 'entry.update', id: 'c1', changes: { summary: 'replaced summary' } },
    ])
    expect(entryTextLineage(compactionEdited.byId['c1']!)).not.toBe(cl0)
  })
})

describe('resolveSmoothStreamSync', () => {
  it('buffers pure appends while streaming and finishes draining when streaming stops', () => {
    const l = Symbol('lineage')
    const res1 = resolveSmoothStreamSync({
      prevTarget: 'hello',
      nextTarget: 'hello world',
      displayedLen: 5,
      streaming: true,
      bypassed: false,
      prevLineage: l,
      nextLineage: l,
    })
    expect(res1).toEqual({ isAppendOnly: true, syncImmediately: false, effectiveLen: 5 })

    // Streaming ends while still draining: keep draining smoothly instead of snapping.
    const res2 = resolveSmoothStreamSync({
      prevTarget: 'hello world',
      nextTarget: 'hello world',
      displayedLen: 8,
      streaming: false,
      bypassed: false,
      prevLineage: l,
      nextLineage: l,
    })
    expect(res2).toEqual({ isAppendOnly: true, syncImmediately: false, effectiveLen: 8 })
  })

  it('syncs immediately on mid-text rewrite, replay, truncation, or bypass', () => {
    const l1 = Symbol('l1')
    const l2 = Symbol('l2')
    const base = 'a'.repeat(10_000)
    const midEdit = base.slice(0, 3_456) + 'B' + base.slice(3_457) + ' extended'

    expect(
      resolveSmoothStreamSync({
        prevTarget: base,
        nextTarget: midEdit,
        displayedLen: 9_000,
        streaming: true,
        bypassed: false,
      }),
    ).toEqual({ isAppendOnly: false, syncImmediately: true, effectiveLen: midEdit.length })

    expect(
      resolveSmoothStreamSync({
        prevTarget: base,
        nextTarget: midEdit,
        displayedLen: 9_000,
        streaming: true,
        bypassed: false,
        prevLineage: l1,
        nextLineage: l2,
      }),
    ).toEqual({ isAppendOnly: false, syncImmediately: true, effectiveLen: midEdit.length })

    expect(
      resolveSmoothStreamSync({
        prevTarget: 'hello world',
        nextTarget: 'hello',
        displayedLen: 5,
        streaming: true,
        bypassed: false,
      }),
    ).toEqual({ isAppendOnly: false, syncImmediately: true, effectiveLen: 5 })

    expect(
      resolveSmoothStreamSync({
        prevTarget: 'hello',
        nextTarget: 'hello world',
        displayedLen: 5,
        streaming: true,
        bypassed: true,
      }),
    ).toEqual({ isAppendOnly: true, syncImmediately: true, effectiveLen: 11 })
  })
})

describe('splitIntoChunks incremental safety', () => {
  it('reuses settled chunks on trusted appends and never reuses a settled chunk whose text changed', () => {
    const initial = makeParagraphs(36, 300)
    expect(initial.length).toBeGreaterThan(CHUNK_SIZE * 3)
    const first = splitIntoChunks(initial)
    expect(first.chunks.length).toBeGreaterThanOrEqual(3)

    // Trusted pure append reuses every settled chunk in place.
    const appended = initial + '\n\nAppended tail paragraph.'
    const afterAppend = splitIntoChunks(appended, first, true)
    expect(afterAppend.chunks[0]).toBe(first.chunks[0])
    expect(afterAppend.chunks[1]).toBe(first.chunks[1])
    expect(afterAppend.chunks.join('')).toBe(appended)

    // Same-length and longer mid-text rewrites inside the first settled chunk (outside head/tail)
    // must discard the stale settled chunk when untrusted.
    const settled0 = first.chunks[0]!
    const editPos = Math.floor(settled0.length * 0.37)
    const sameLenRewrite =
      initial.slice(0, editPos) + 'CHANGED_MID_CHUNK' + initial.slice(editPos + 17)
    const afterSameLen = splitIntoChunks(sameLenRewrite, first, false)
    expect(afterSameLen.chunks.join('')).toBe(sameLenRewrite)
    expect(afterSameLen.chunks[0]).not.toBe(settled0)
    expect(afterSameLen.chunks[0]).toContain('CHANGED_MID_CHUNK')

    const longerRewrite = sameLenRewrite + '\n\nMore trailing text after rewrite.'
    const afterLonger = splitIntoChunks(longerRewrite, first, false)
    expect(afterLonger.chunks.join('')).toBe(longerRewrite)
    expect(afterLonger.chunks[0]).not.toBe(settled0)
    expect(afterLonger.chunks[0]).toContain('CHANGED_MID_CHUNK')

    // Editing only the second settled chunk keeps chunk 0 and replaces chunk 1.
    const chunk1EditPos = settled0.length + Math.floor(first.chunks[1]!.length * 0.41)
    const secondChunkRewrite =
      initial.slice(0, chunk1EditPos) + 'SECOND_CHUNK_EDIT' + initial.slice(chunk1EditPos + 17)
    const afterSecondChunk = splitIntoChunks(secondChunkRewrite, first, false)
    expect(afterSecondChunk.chunks.join('')).toBe(secondChunkRewrite)
    expect(afterSecondChunk.chunks[0]).toBe(settled0)
    expect(afterSecondChunk.chunks[1]).not.toBe(first.chunks[1])
    expect(afterSecondChunk.chunks[1]).toContain('SECOND_CHUNK_EDIT')
  })
})

describe('incremental preprocessors exact untrusted checks', () => {
  it('fenceInlineSvgIncremental rescans on untrusted mid-text rewrite and reuses prefix on trusted append', () => {
    const base = makeParagraphs(30, 300) + '\n'
    const s0 = fenceInlineSvgIncremental(base, true)
    expect(s0.active).toBe(false)

    const s1 = fenceInlineSvgIncremental(base + 'more text\n', true, s0, true)
    expect(s1.active).toBe(false)
    expect(s1.output).toBe(base + 'more text\n')

    const insertAt = base.indexOf('\n\nParagraph 12:') + 2
    const rewritten =
      base.slice(0, insertAt) +
      '<svg width="10" height="10"></svg>\n' +
      base.slice(insertAt) +
      'extra\n'
    const s2 = fenceInlineSvgIncremental(rewritten, true, s0, false)
    expect(s2.active).toBe(true)
    expect(s2.output).toContain('```svg\n<svg width="10" height="10"></svg>\n```')

    // Untrusted mid-text rewrite inside an already-settled active prefix must also rescan.
    const editedSettled = rewritten.replace('Paragraph 2:', 'REWRITTEN_2:') + 'more\n'
    const s3 = fenceInlineSvgIncremental(editedSettled, true, s2, false)
    expect(s3.output).toContain('REWRITTEN_2:')
    expect(s3.output).not.toContain('Paragraph 2:')

    // Settling drops incremental prefix buffers while preserving output and future rescans.
    const settled = fenceInlineSvgIncremental(editedSettled, false, s3, true)
    expect(settled.settledInput).toBe('')
    expect(settled.settledOutput).toBe('')
    expect(settled.output).toBe(s3.output)
    const afterSettle = fenceInlineSvgIncremental(editedSettled + 'tail\n', false, settled, true)
    expect(afterSettle.output).toContain('```svg\n<svg width="10" height="10"></svg>\n```')
    expect(afterSettle.output.endsWith('tail\n')).toBe(true)
  })

  it('fenceBracketMathIncremental rescans on untrusted mid-text rewrite and reuses prefix on trusted append', () => {
    const base = makeParagraphs(30, 300) + '\n'
    const m0 = fenceBracketMathIncremental(base, true)
    expect(m0.active).toBe(false)

    const m1 = fenceBracketMathIncremental(base + 'more text\n', true, m0, true)
    expect(m1.active).toBe(false)
    expect(m1.output).toBe(base + 'more text\n')

    const insertAt = base.indexOf('\n\nParagraph 12:') + 2
    const rewritten =
      base.slice(0, insertAt) + '\\[\nx^2 + y^2 = z^2\n\\]\n' + base.slice(insertAt) + 'extra\n'
    const m2 = fenceBracketMathIncremental(rewritten, true, m0, false)
    expect(m2.active).toBe(true)
    expect(m2.output).toContain('$$\nx^2 + y^2 = z^2\n$$')

    const editedSettled = rewritten.replace('Paragraph 2:', 'REWRITTEN_2:') + 'more\n'
    const m3 = fenceBracketMathIncremental(editedSettled, true, m2, false)
    expect(m3.output).toContain('REWRITTEN_2:')
    expect(m3.output).not.toContain('Paragraph 2:')

    const settled = fenceBracketMathIncremental(editedSettled, false, m3, true)
    expect(settled.settledInput).toBe('')
    expect(settled.settledOutput).toBe('')
    expect(settled.output).toBe(m3.output)
    const afterSettle = fenceBracketMathIncremental(editedSettled + 'tail\n', false, settled, true)
    expect(afterSettle.output).toContain('$$\nx^2 + y^2 = z^2\n$$')
    expect(afterSettle.output.endsWith('tail\n')).toBe(true)
  })
})

describe('compactPrefix', () => {
  it('returns the original state without previous or within the same 2048-char bucket, and compacts across boundaries', () => {
    const large = { settledOutput: 'a'.repeat(5_000), tag: 'keep' }
    expect(compactPrefix(large)).toBe(large)
    expect(compactPrefix(large, undefined)).toBe(large)

    const under = { settledOutput: 'a'.repeat(2_047), tag: 'under' }
    expect(compactPrefix(under, { settledOutput: '', tag: 'under' })).toBe(under)

    // Crossing 2047 -> 2048 compacts and preserves sibling properties.
    const crossed = { settledOutput: 'a'.repeat(2_048), tag: 'crossed' }
    const compacted = compactPrefix(crossed, under)
    expect(compacted).not.toBe(crossed)
    expect(compacted.tag).toBe('crossed')
    expect(compacted.settledOutput).toBe(crossed.settledOutput)

    // Staying in [2048, 4096) returns the same state object without copying.
    const sameBucket = { settledOutput: 'a'.repeat(4_095), tag: 'same' }
    expect(compactPrefix(sameBucket, compacted)).toBe(sameBucket)

    // Crossing 4095 -> 4096 compacts again.
    const secondBoundary = { settledOutput: 'a'.repeat(4_096), tag: 'second' }
    const compactedSecond = compactPrefix(secondBoundary, sameBucket)
    expect(compactedSecond).not.toBe(secondBoundary)
    expect(compactedSecond.settledOutput).toBe(secondBoundary.settledOutput)

    // Shrinking across a boundary also returns verbatim content.
    const shrunk = { settledOutput: 'b'.repeat(2_500), tag: 'shrunk' }
    const compactedShrunk = compactPrefix(shrunk, compactedSecond)
    expect(compactedShrunk).not.toBe(shrunk)
    expect(compactedShrunk.settledOutput).toBe(shrunk.settledOutput)
  })

  it('preserves split surrogate pairs and CRLF verbatim across the 2048 UTF-16 boundary', () => {
    // Emoji (U+1F600 = \uD83D\uDE00) straddling index 2047..2048.
    const prev = { settledOutput: 'x'.repeat(2_047) }
    const straddlingEmoji = { settledOutput: prev.settledOutput + '\uD83D\uDE00' + 'tail' }
    const compactedEmoji = compactPrefix(straddlingEmoji, prev)
    expect(compactedEmoji).not.toBe(straddlingEmoji)
    expect(compactedEmoji.settledOutput).toBe(straddlingEmoji.settledOutput)
    expect(compactedEmoji.settledOutput.charCodeAt(2_047)).toBe(0xd83d)
    expect(compactedEmoji.settledOutput.charCodeAt(2_048)).toBe(0xde00)

    // Isolated high surrogate ending right at 2048, completed by its low surrogate on the next step.
    const loneHigh = { settledOutput: 'y'.repeat(2_047) + '\uD842' }
    const compactedHigh = compactPrefix(loneHigh, { settledOutput: 'y'.repeat(2_000) })
    expect(compactedHigh).not.toBe(loneHigh)
    expect(compactedHigh.settledOutput).toBe(loneHigh.settledOutput)
    expect(compactedHigh.settledOutput.charCodeAt(2_047)).toBe(0xd842)
    expect(compactedHigh.settledOutput + '\uDFB7').toBe('y'.repeat(2_047) + '\uD842\uDFB7')

    // CRLF straddling index 2047..2048 must never normalize to LF.
    const straddlingCrlf = { settledOutput: 'z'.repeat(2_047) + '\r\nline2\r\n' }
    const compactedCrlf = compactPrefix(straddlingCrlf, prev)
    expect(compactedCrlf).not.toBe(straddlingCrlf)
    expect(compactedCrlf.settledOutput).toBe(straddlingCrlf.settledOutput)
    expect(compactedCrlf.settledOutput.charCodeAt(2_047)).toBe(0x0d)
    expect(compactedCrlf.settledOutput.charCodeAt(2_048)).toBe(0x0a)
  })

  it('keeps preprocessMarkdown streaming identical across 2048 boundaries with surrogate pairs, CRLF, and mid-stream replacements', () => {
    const validateBareTex = (tex: string) => tex.includes('\\begin{aligned}')
    const header = [
      '<svg width="8" height="8"></svg>',
      '',
      '\\[',
      'a + b = c',
      '\\]',
      '',
      '\\begin{aligned}',
      'x &= 1',
      '\\end{aligned}',
      '',
      '| expr | val |',
      '|---|---|',
      '| $|x|y$ | 1 |',
      '',
    ].join('\r\n')

    // Pad so the surrogate pair starts at UTF-16 offset 2047 and a CRLF straddles offset 4095..4096.
    const padToSurrogate = 'p'.repeat(Math.max(1, 2_047 - header.length))
    const firstHalf = header + padToSurrogate + '\uD83D\uDE00\r\n\r\n'
    expect(firstHalf.charCodeAt(2_047)).toBe(0xd83d)
    expect(firstHalf.charCodeAt(2_048)).toBe(0xde00)

    const padToCrlf = 'q'.repeat(Math.max(1, 4_095 - firstHalf.length))
    const doc =
      firstHalf + padToCrlf + '\r\n\r\n| $|u|v$ | \uD842\uDFB7 |\r\n|---|---|\r\n| $a|b$ | ok |\r\n'
    expect(doc.charCodeAt(4_095)).toBe(0x0d)
    expect(doc.charCodeAt(4_096)).toBe(0x0a)

    // Cut chunks explicitly at 2048 (splitting the surrogate pair) and 4096 (splitting CRLF),
    // alongside odd step sizes.
    const cuts = new Set<number>([2_048, 4_096, doc.length])
    for (let i = 137; i < doc.length; i += 137) cuts.add(i)
    const sortedCuts = [...cuts].sort((a, b) => a - b)

    let pre = preprocessMarkdown('', true, undefined, false, validateBareTex)
    const crossed = { svg: false, math: false, bareMath: false, tableMath: false }
    for (const end of sortedCuts) {
      const slice = doc.slice(0, end)
      const prevLens = {
        svg: pre.svg.settledOutput.length,
        math: pre.math.settledOutput.length,
        bareMath: pre.bareMath.settledOutput.length,
        tableMath: pre.tableMath.settledOutput.length,
      }
      pre = preprocessMarkdown(slice, true, pre, true, validateBareTex)
      if (prevLens.svg < 2_048 && pre.svg.settledOutput.length >= 2_048) crossed.svg = true
      if (prevLens.math < 2_048 && pre.math.settledOutput.length >= 2_048) crossed.math = true
      if (prevLens.bareMath < 2_048 && pre.bareMath.settledOutput.length >= 2_048) {
        crossed.bareMath = true
      }
      if (prevLens.tableMath < 2_048 && pre.tableMath.settledOutput.length >= 2_048) {
        crossed.tableMath = true
      }
      const oneShot = preprocessMarkdown(slice, true, undefined, false, validateBareTex)
      expect(pre.output).toBe(oneShot.output)
    }
    expect(crossed).toEqual({ svg: true, math: true, bareMath: true, tableMath: true })

    const settled = preprocessMarkdown(doc, false, pre, true, validateBareTex)
    const oneShotFinal = preprocessMarkdown(doc, false, undefined, false, validateBareTex)
    expect(settled.output).toBe(oneShotFinal.output)
    expect(settled.output).toContain('\uD83D\uDE00\r\n')
    expect(settled.output).toContain('\uD842\uDFB7')

    // Mid-stream replacement (untrusted update) after crossing 2048 must discard compacted prefix.
    const replacedMid = doc.replace('a + b = c', 'm + n = k') + 'after\r\n'
    const afterMidReplace = preprocessMarkdown(replacedMid, true, pre, false, validateBareTex)
    const oneShotMid = preprocessMarkdown(replacedMid, true, undefined, false, validateBareTex)
    expect(afterMidReplace.output).toBe(oneShotMid.output)
    expect(afterMidReplace.output).toContain('m + n = k')
    expect(afterMidReplace.output).not.toContain('a + b = c')

    // Replacing with completely different shorter content also matches one-shot verbatim.
    const replacedShort = 'Fresh content\r\n| $|z|$ | 9 |\r\n|---|---|\r\n| 1 | 2 |\r\n'
    const afterShortReplace = preprocessMarkdown(replacedShort, false, pre, false, validateBareTex)
    const oneShotShort = preprocessMarkdown(replacedShort, false, undefined, false, validateBareTex)
    expect(afterShortReplace.output).toBe(oneShotShort.output)
  })
})

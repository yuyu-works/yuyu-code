// Streaming incremental JSON and base64 extractor for platform 2 managed job responses.
// Parses bounded JSON chunks incrementally and decodes base64 directly to sink callbacks
// without ever holding a full base64 string or full response tree in memory.

import type { PlatformOperation } from './plugin-platform'
import { PLUGIN_JOB_LIMITS, type PluginJobFailureCode } from './plugin-jobs'

export type JsonResultRule = Extract<PlatformOperation['result'], { kind: 'json' }>

export interface ExtractedItemSummary {
  index: number
  kind: 'binary' | 'url' | 'error'
  mime?: string
  bytes?: number
  url?: string
  errorCode?: PluginJobFailureCode
}

export interface StreamingJobJsonSink {
  onBinaryStart(index: number, mime?: string): void
  onBinaryChunk(index: number, chunk: Uint8Array): void
  onBinaryDiscard(index: number): void
  onBinaryFinish(index: number): void
}

export interface StreamingJobJsonOptions {
  rule: JsonResultRule
  pollIdField?: string
  statusField?: string
  maxOutputs?: number
  maxOutputFileBytes?: number
  maxOutputTotalBytes?: number
  maxResponseBytes?: number
  maxUrlChars?: number
  sink: StreamingJobJsonSink
}

export interface StreamingJobJsonResult {
  items: ExtractedItemSummary[]
  pollId?: string
  pollStatus?: string
  truncated?: boolean
  errorCode?: PluginJobFailureCode
}

const MAX_DEPTH = 64
const BASE64_BUF_BYTES = 4096
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,/i
const URL_PREFIX_RE = /^https?:\/\//i

// Base64 lookup table: 0..63 valid, -1 whitespace, -2 padding '=', -3 invalid
const B64_TABLE = new Int8Array(128).fill(-3)
for (let i = 0; i < 26; i++) {
  B64_TABLE[65 + i] = i // A-Z
  B64_TABLE[97 + i] = 26 + i // a-z
}
for (let i = 0; i < 10; i++) B64_TABLE[48 + i] = 52 + i // 0-9
B64_TABLE[43] = 62 // +
B64_TABLE[47] = 63 // /
B64_TABLE[45] = 62 // - (base64url fallback)
B64_TABLE[95] = 63 // _ (base64url fallback)
B64_TABLE[61] = -2 // =
B64_TABLE[9] = -1
B64_TABLE[10] = -1
B64_TABLE[13] = -1
B64_TABLE[32] = -1

function splitPath(expr: string): string[] {
  const tokens: string[] = []
  for (const part of expr.split('.')) {
    if (part.endsWith('[]')) {
      tokens.push(part.slice(0, -2), '[]')
    } else {
      tokens.push(part)
    }
  }
  return tokens
}

function sameTokens(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

interface ActiveItem {
  slot: number
  matchedRule: number
  skipped: boolean
  kind: 'none' | 'binary' | 'url' | 'error'
  mime?: string
  bytes: number
  url?: string
  errorCode?: PluginJobFailureCode
  binaryStarted: boolean
}

type Frame =
  | {
      kind: 'object'
      expect: 'key-or-end' | 'colon' | 'value' | 'comma-or-end'
      currentKey: string | null
      item?: ActiveItem
    }
  | {
      kind: 'array'
      expect: 'value-or-end' | 'comma-or-end'
      isEach: boolean
    }

type StringTarget =
  | { mode: 'key'; text: string }
  | { mode: 'skip' }
  | { mode: 'scalar'; target: 'pollId' | 'pollStatus'; text: string }
  | {
      mode: 'field'
      item: ActiveItem
      ruleIndex: number
      as: 'base64' | 'dataUrl' | 'url' | 'auto'
      phase: 'sniff' | 'base64' | 'url' | 'discard'
      prefix: string
      quartet: number[]
      outBuf: Uint8Array
      outLen: number
      padSeen: boolean
    }

export class StreamingJobJsonExtractor {
  private readonly decoder = new TextDecoder('utf-8', { fatal: false })
  private readonly eachTokens: string[]
  private readonly firstOfRules: { tokens: string[]; as: 'base64' | 'dataUrl' | 'url' | 'auto' }[]
  private readonly skipIfKey?: string
  private readonly pollIdTokens?: string[]
  private readonly statusTokens?: string[]
  private readonly maxOutputs: number
  private readonly maxOutputFileBytes: number
  private readonly maxOutputTotalBytes: number
  private readonly maxResponseBytes: number
  private readonly maxUrlChars: number

  private readonly stack: Frame[] = []
  private readonly path: string[] = []
  private readonly items: ExtractedItemSummary[] = []
  private nextSlot = 0
  private totalBinaryBytes = 0
  private totalInputBytes = 0
  private pollId?: string
  private pollStatus?: string
  private errorCode?: PluginJobFailureCode
  private truncated = false
  private finished = false
  private rootDone = false

  // Lexer state
  private inString = false
  private escaping = false
  private unicodeBuf: string | null = null
  private stringTarget: StringTarget | null = null
  private literalBuf: string | null = null
  private literalItem: ActiveItem | null = null
  private literalIsSkipIf = false
  private activeItemDepth = -1

  constructor(private readonly options: StreamingJobJsonOptions) {
    this.eachTokens = splitPath(options.rule.each)
    this.firstOfRules = options.rule.firstOf.map((entry) => ({
      tokens: splitPath(entry.field),
      as: entry.as,
    }))
    this.skipIfKey = options.rule.skipIf
    this.pollIdTokens = options.pollIdField ? splitPath(options.pollIdField) : undefined
    this.statusTokens = options.statusField ? splitPath(options.statusField) : undefined
    this.maxOutputs = options.maxOutputs ?? PLUGIN_JOB_LIMITS.maxOutputs
    this.maxOutputFileBytes = options.maxOutputFileBytes ?? PLUGIN_JOB_LIMITS.maxOutputFileBytes
    this.maxOutputTotalBytes = options.maxOutputTotalBytes ?? PLUGIN_JOB_LIMITS.maxOutputTotalBytes
    this.maxResponseBytes = options.maxResponseBytes ?? PLUGIN_JOB_LIMITS.maxResponseBytes
    this.maxUrlChars = options.maxUrlChars ?? PLUGIN_JOB_LIMITS.maxUrlChars
  }

  push(chunk: Uint8Array): void {
    if (this.finished || this.errorCode) return
    this.totalInputBytes += chunk.byteLength
    if (this.totalInputBytes > this.maxResponseBytes) {
      this.fail('too_large')
      return
    }
    const text = this.decoder.decode(chunk, { stream: true })
    this.processText(text)
  }

  finish(): StreamingJobJsonResult {
    if (!this.finished) {
      this.finished = true
      if (!this.errorCode) {
        const tail = this.decoder.decode(new Uint8Array(0), { stream: false })
        if (tail) this.processText(tail)
        if (this.literalBuf !== null) this.finishLiteral()
        if (!this.errorCode && (this.inString || this.stack.length > 0 || !this.rootDone)) {
          this.fail('parse_failed')
        }
      }
    }
    return {
      items: this.items,
      ...(this.pollId !== undefined ? { pollId: this.pollId } : {}),
      ...(this.pollStatus !== undefined ? { pollStatus: this.pollStatus } : {}),
      ...(this.truncated ? { truncated: true } : {}),
      ...(this.errorCode !== undefined ? { errorCode: this.errorCode } : {}),
    }
  }

  private fail(code: PluginJobFailureCode): void {
    if (this.errorCode) return
    this.errorCode = code
    for (const frame of this.stack) {
      if (frame.kind === 'object' && frame.item?.binaryStarted) {
        this.options.sink.onBinaryDiscard(frame.item.slot)
        frame.item.binaryStarted = false
      }
    }
  }

  private currentItem(): { item: ActiveItem; relPath: string[] } | null {
    if (this.activeItemDepth < 0) return null
    const frame = this.stack[this.activeItemDepth]
    if (!frame || frame.kind !== 'object' || !frame.item) return null
    return {
      item: frame.item,
      relPath: this.path.slice(this.eachTokens.length),
    }
  }

  private processText(text: string): void {
    for (let i = 0; i < text.length; i++) {
      if (this.errorCode) return
      const ch = text[i]!

      if (this.inString) {
        this.feedStringChar(ch)
        continue
      }

      if (this.literalBuf !== null) {
        if (
          ch === ' ' ||
          ch === '\t' ||
          ch === '\r' ||
          ch === '\n' ||
          ch === ',' ||
          ch === '}' ||
          ch === ']'
        ) {
          this.finishLiteral()
          if (this.errorCode) return
          // Fall through to handle the delimiter char.
        } else {
          if (this.literalBuf.length < 32) this.literalBuf += ch
          continue
        }
      }

      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') continue

      const top = this.stack.at(-1)

      if (ch === '{') {
        if (!this.canStartValue(top)) return this.fail('parse_failed')
        if (this.stack.length >= MAX_DEPTH) return this.fail('parse_failed')
        const isEachItem = top?.kind === 'array' && top.isEach && this.activeItemDepth < 0
        const frame: Frame = {
          kind: 'object',
          expect: 'key-or-end',
          currentKey: null,
          ...(isEachItem
            ? {
                item: {
                  slot: this.nextSlot,
                  matchedRule: Infinity,
                  skipped: false,
                  kind: 'none',
                  bytes: 0,
                  binaryStarted: false,
                },
              }
            : {}),
        }
        if (isEachItem) this.activeItemDepth = this.stack.length
        this.stack.push(frame)
        continue
      }

      if (ch === '}') {
        if (
          !top ||
          top.kind !== 'object' ||
          (top.expect !== 'key-or-end' && top.expect !== 'comma-or-end')
        ) {
          return this.fail('parse_failed')
        }
        const closed = this.stack.pop()!
        if (closed.kind === 'object' && closed.item) {
          this.activeItemDepth = -1
          this.commitItem(closed.item)
        }
        this.afterValueEnded()
        continue
      }

      if (ch === '[') {
        if (!this.canStartValue(top)) return this.fail('parse_failed')
        if (this.stack.length >= MAX_DEPTH) return this.fail('parse_failed')
        this.path.push('[]')
        const isEach = sameTokens(this.path, this.eachTokens)
        this.stack.push({ kind: 'array', expect: 'value-or-end', isEach })
        continue
      }

      if (ch === ']') {
        if (
          !top ||
          top.kind !== 'array' ||
          (top.expect !== 'value-or-end' && top.expect !== 'comma-or-end')
        ) {
          return this.fail('parse_failed')
        }
        this.stack.pop()
        this.path.pop() // pop '[]'
        this.afterValueEnded()
        continue
      }

      if (ch === ':') {
        if (!top || top.kind !== 'object' || top.expect !== 'colon')
          return this.fail('parse_failed')
        top.expect = 'value'
        continue
      }

      if (ch === ',') {
        if (!top || top.expect !== 'comma-or-end') return this.fail('parse_failed')
        if (top.kind === 'object') {
          top.expect = 'key-or-end'
        } else {
          top.expect = 'value-or-end'
        }
        continue
      }

      if (ch === '"') {
        if (top && top.kind === 'object' && top.expect === 'key-or-end') {
          this.inString = true
          this.stringTarget = { mode: 'key', text: '' }
          continue
        }
        if (!this.canStartValue(top)) return this.fail('parse_failed')
        this.startValueString()
        continue
      }

      // Primitive literal (true, false, null, number)
      if (!this.canStartValue(top)) return this.fail('parse_failed')
      this.literalBuf = ch
      const active = this.currentItem()
      this.literalIsSkipIf = Boolean(
        active &&
        this.skipIfKey &&
        active.relPath.length === 1 &&
        active.relPath[0] === this.skipIfKey,
      )
      this.literalItem = this.literalIsSkipIf && active ? active.item : null
    }
  }

  private canStartValue(top: Frame | undefined): boolean {
    if (!top) return !this.rootDone
    if (top.kind === 'object') return top.expect === 'value'
    return top.expect === 'value-or-end'
  }

  private afterValueEnded(): void {
    const parent = this.stack.at(-1)
    if (!parent) {
      this.rootDone = true
      return
    }
    if (parent.kind === 'object') {
      if (parent.currentKey !== null) {
        this.path.pop()
        parent.currentKey = null
      }
      parent.expect = 'comma-or-end'
    } else {
      parent.expect = 'comma-or-end'
    }
  }

  private startValueString(): void {
    this.inString = true
    if (
      this.pollIdTokens &&
      this.pollId === undefined &&
      sameTokens(this.path, this.pollIdTokens)
    ) {
      this.stringTarget = { mode: 'scalar', target: 'pollId', text: '' }
      return
    }
    if (
      this.statusTokens &&
      this.pollStatus === undefined &&
      sameTokens(this.path, this.statusTokens)
    ) {
      this.stringTarget = { mode: 'scalar', target: 'pollStatus', text: '' }
      return
    }
    const active = this.currentItem()
    if (!active || active.item.skipped || this.items.length >= this.maxOutputs) {
      if (active && !active.item.skipped && this.items.length >= this.maxOutputs) {
        this.truncated = true
      }
      this.stringTarget = { mode: 'skip' }
      return
    }
    const ruleIndex = this.firstOfRules.findIndex((rule) => sameTokens(active.relPath, rule.tokens))
    if (ruleIndex < 0 || ruleIndex >= active.item.matchedRule) {
      this.stringTarget = { mode: 'skip' }
      return
    }
    const rule = this.firstOfRules[ruleIndex]!
    // Higher priority rule matched; discard any lower-priority binary already streamed for this item.
    if (active.item.binaryStarted) {
      this.totalBinaryBytes = Math.max(0, this.totalBinaryBytes - active.item.bytes)
      this.options.sink.onBinaryDiscard(active.item.slot)
      active.item.binaryStarted = false
    }
    active.item.matchedRule = ruleIndex
    active.item.kind = 'none'
    active.item.bytes = 0
    active.item.url = undefined
    active.item.mime = undefined
    active.item.errorCode = undefined

    const initialPhase = rule.as === 'base64' ? 'base64' : rule.as === 'url' ? 'url' : 'sniff'

    if (initialPhase === 'base64') {
      active.item.kind = 'binary'
      active.item.binaryStarted = true
      this.options.sink.onBinaryStart(active.item.slot)
    } else if (initialPhase === 'url') {
      active.item.kind = 'url'
      active.item.url = ''
    }

    this.stringTarget = {
      mode: 'field',
      item: active.item,
      ruleIndex,
      as: rule.as,
      phase: initialPhase,
      prefix: '',
      quartet: [],
      outBuf: new Uint8Array(BASE64_BUF_BYTES),
      outLen: 0,
      padSeen: false,
    }
  }

  private feedStringChar(ch: string): void {
    if (this.unicodeBuf !== null) {
      if (!/[0-9a-fA-F]/.test(ch)) return this.fail('parse_failed')
      this.unicodeBuf += ch
      if (this.unicodeBuf.length === 4) {
        const code = Number.parseInt(this.unicodeBuf, 16)
        this.unicodeBuf = null
        this.emitStringChar(String.fromCharCode(code))
      }
      return
    }
    if (this.escaping) {
      this.escaping = false
      switch (ch) {
        case '"':
        case '\\':
        case '/':
          this.emitStringChar(ch)
          return
        case 'b':
          this.emitStringChar('\b')
          return
        case 'f':
          this.emitStringChar('\f')
          return
        case 'n':
          this.emitStringChar('\n')
          return
        case 'r':
          this.emitStringChar('\r')
          return
        case 't':
          this.emitStringChar('\t')
          return
        case 'u':
          this.unicodeBuf = ''
          return
        default:
          return this.fail('parse_failed')
      }
    }
    if (ch === '\\') {
      this.escaping = true
      return
    }
    if (ch === '"') {
      this.inString = false
      this.finishString()
      return
    }
    this.emitStringChar(ch)
  }

  private emitStringChar(ch: string): void {
    const target = this.stringTarget
    if (!target || target.mode === 'skip') return
    if (target.mode === 'key') {
      if (target.text.length < 128) target.text += ch
      return
    }
    if (target.mode === 'scalar') {
      if (target.text.length < 256) target.text += ch
      return
    }

    if (target.phase === 'discard') return

    if (target.phase === 'url') {
      if ((target.item.url?.length ?? 0) >= this.maxUrlChars) {
        target.item.kind = 'error'
        target.item.url = undefined
        target.item.errorCode = 'too_large'
        target.phase = 'discard'
        return
      }
      target.item.url = (target.item.url ?? '') + ch
      return
    }

    if (target.phase === 'sniff') {
      target.prefix += ch
      if (target.as === 'dataUrl' || target.as === 'auto') {
        // Check for complete data URL prefix ending in ','
        if (ch === ',' && DATA_URL_RE.test(target.prefix)) {
          const match = DATA_URL_RE.exec(target.prefix)!
          target.item.kind = 'binary'
          target.item.mime = match[1]!.toLowerCase()
          target.item.binaryStarted = true
          this.options.sink.onBinaryStart(target.item.slot, target.item.mime)
          target.prefix = ''
          target.phase = 'base64'
          return
        }
        if (target.as === 'auto' && URL_PREFIX_RE.test(target.prefix)) {
          target.item.kind = 'url'
          target.item.url = target.prefix
          target.prefix = ''
          target.phase = 'url'
          return
        }
        // Once prefix exceeds max data URL header length without matching:
        if (target.prefix.length >= 40) {
          if (target.as === 'dataUrl') {
            target.item.kind = 'error'
            target.item.errorCode = 'parse_failed'
            target.phase = 'discard'
            return
          }
          // Auto fallback to raw base64
          target.item.kind = 'binary'
          target.item.binaryStarted = true
          this.options.sink.onBinaryStart(target.item.slot)
          target.phase = 'base64'
          const buffered = target.prefix
          target.prefix = ''
          for (let j = 0; j < buffered.length; j++) this.feedBase64Char(target, buffered[j]!)
        }
      }
      return
    }

    // base64 streaming phase
    this.feedBase64Char(target, ch)
  }

  private feedBase64Char(target: Extract<StringTarget, { mode: 'field' }>, ch: string): void {
    const code = ch.charCodeAt(0)
    if (code >= 128) {
      this.markItemError(target, 'parse_failed')
      return
    }
    const val = B64_TABLE[code]!
    if (val === -1) return // ignore whitespace
    if (val === -3) {
      this.markItemError(target, 'parse_failed')
      return
    }
    if (val === -2) {
      target.padSeen = true
      target.quartet.push(-2)
    } else {
      if (target.padSeen) {
        this.markItemError(target, 'parse_failed')
        return
      }
      target.quartet.push(val)
    }
    if (target.quartet.length === 4) this.flushQuartet(target)
  }

  private flushQuartet(target: Extract<StringTarget, { mode: 'field' }>): void {
    const [a, b, c, d] = target.quartet as [number, number, number, number]
    target.quartet.length = 0
    if (a < 0 || b < 0) {
      this.markItemError(target, 'parse_failed')
      return
    }
    const byteCount = c === -2 ? 1 : d === -2 ? 2 : 3
    if (
      target.item.bytes + byteCount > this.maxOutputFileBytes ||
      this.totalBinaryBytes + byteCount > this.maxOutputTotalBytes
    ) {
      this.markItemError(target, 'too_large')
      return
    }
    if (target.outLen + 3 > target.outBuf.length) {
      this.options.sink.onBinaryChunk(target.item.slot, target.outBuf.subarray(0, target.outLen))
      target.outLen = 0
    }
    target.outBuf[target.outLen++] = (a << 2) | (b >> 4)
    if (byteCount >= 2) target.outBuf[target.outLen++] = ((b & 0x0f) << 4) | (c >> 2)
    if (byteCount === 3) target.outBuf[target.outLen++] = ((c & 0x03) << 6) | d
    target.item.bytes += byteCount
    this.totalBinaryBytes += byteCount
  }

  private markItemError(
    target: Extract<StringTarget, { mode: 'field' }>,
    code: PluginJobFailureCode,
  ): void {
    if (target.item.binaryStarted) {
      this.totalBinaryBytes = Math.max(0, this.totalBinaryBytes - target.item.bytes)
      this.options.sink.onBinaryDiscard(target.item.slot)
      target.item.binaryStarted = false
    }
    target.item.kind = 'error'
    target.item.bytes = 0
    target.item.url = undefined
    target.item.errorCode = code
    target.phase = 'discard'
  }

  private finishString(): void {
    const target = this.stringTarget
    this.stringTarget = null
    if (!target) return

    if (target.mode === 'key') {
      const top = this.stack.at(-1)
      if (!top || top.kind !== 'object') return this.fail('parse_failed')
      top.currentKey = target.text
      this.path.push(target.text)
      top.expect = 'colon'
      return
    }

    if (target.mode === 'scalar') {
      if (target.target === 'pollId' && target.text) this.pollId = target.text
      else if (target.target === 'pollStatus' && target.text) this.pollStatus = target.text
      this.afterValueEnded()
      return
    }

    if (target.mode === 'field') {
      if (target.phase === 'sniff') {
        // Short string ended while still sniffing
        if (target.as === 'auto' && URL_PREFIX_RE.test(target.prefix)) {
          target.item.kind = 'url'
          target.item.url = target.prefix
        } else if (target.as === 'auto' && target.prefix.length > 0) {
          target.item.kind = 'binary'
          target.item.binaryStarted = true
          this.options.sink.onBinaryStart(target.item.slot)
          target.phase = 'base64'
          for (let j = 0; j < target.prefix.length; j++) {
            this.feedBase64Char(target, target.prefix[j]!)
            const phaseAfter: string = target.phase
            if (phaseAfter === 'discard') break
          }
        } else if (target.prefix.length > 0) {
          this.markItemError(target, 'parse_failed')
        }
      }

      if (target.phase === 'base64') {
        // Handle unpadded tail base64 if valid (2 or 3 chars left)
        if (target.quartet.length === 1) {
          this.markItemError(target, 'parse_failed')
        } else if (target.quartet.length === 2) {
          target.quartet.push(-2, -2)
          this.flushQuartet(target)
        } else if (target.quartet.length === 3) {
          target.quartet.push(-2)
          this.flushQuartet(target)
        }
        if (target.phase === 'base64' && target.outLen > 0) {
          this.options.sink.onBinaryChunk(
            target.item.slot,
            target.outBuf.subarray(0, target.outLen),
          )
          target.outLen = 0
        }
        if (target.phase === 'base64' && target.item.bytes === 0) {
          this.markItemError(target, 'parse_failed')
        }
      }
    }

    this.afterValueEnded()
  }

  private finishLiteral(): void {
    const raw = this.literalBuf!
    this.literalBuf = null
    const isSkipIf = this.literalIsSkipIf
    const item = this.literalItem
    this.literalIsSkipIf = false
    this.literalItem = null

    if (
      raw !== 'true' &&
      raw !== 'false' &&
      raw !== 'null' &&
      !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)
    ) {
      this.fail('parse_failed')
      return
    }
    if (isSkipIf && item && raw === 'true') {
      item.skipped = true
      if (item.binaryStarted) {
        this.totalBinaryBytes = Math.max(0, this.totalBinaryBytes - item.bytes)
        this.options.sink.onBinaryDiscard(item.slot)
        item.binaryStarted = false
      }
      item.kind = 'none'
      item.bytes = 0
      item.url = undefined
    }
    this.afterValueEnded()
  }

  private commitItem(item: ActiveItem): void {
    if (item.skipped || item.kind === 'none') {
      if (item.binaryStarted) {
        this.totalBinaryBytes = Math.max(0, this.totalBinaryBytes - item.bytes)
        this.options.sink.onBinaryDiscard(item.slot)
        item.binaryStarted = false
      }
      return
    }
    if (this.items.length >= this.maxOutputs) {
      this.truncated = true
      if (item.binaryStarted) {
        this.totalBinaryBytes = Math.max(0, this.totalBinaryBytes - item.bytes)
        this.options.sink.onBinaryDiscard(item.slot)
        item.binaryStarted = false
      }
      return
    }
    if (item.kind === 'binary') {
      if (item.binaryStarted) {
        this.options.sink.onBinaryFinish(item.slot)
        item.binaryStarted = false
      }
      this.items.push({
        index: item.slot,
        kind: 'binary',
        ...(item.mime ? { mime: item.mime } : {}),
        bytes: item.bytes,
      })
      this.nextSlot++
      return
    }
    if (item.kind === 'url' && item.url) {
      this.items.push({ index: item.slot, kind: 'url', url: item.url })
      this.nextSlot++
      return
    }
    if (item.kind === 'error') {
      this.items.push({
        index: item.slot,
        kind: 'error',
        errorCode: item.errorCode ?? 'parse_failed',
      })
      this.nextSlot++
    }
  }
}

import { equalBytes } from '@noble/ciphers/utils.js'

export type Value = number | Uint8Array | string | Value[] | Fields
export type Fields = Map<number, Value>
export type Reason =
  | 'invalid_format'
  | 'invalid_signature'
  | 'invalid_commit'
  | 'chain_conflict'
  | 'sync_required'
  | 'commit_forbidden'
  | 'invalid_recipients'
  | 'stale_epoch'
  | 'invalid_object'
  | 'invalid_receipt'
  | 'invalid_envelope'
  | 'offline_only'
export class ProtocolError extends Error {
  constructor(readonly code: Reason) {
    super(code)
  }
}
export function check(test: unknown, code: Reason = 'invalid_format'): asserts test {
  if (!test) throw new ProtocolError(code)
}
export function fields(...values: (Value | undefined)[]): Fields {
  const m: Fields = new Map()
  values.forEach((value, i) => {
    if (value !== undefined) m.set(i, value)
  })
  return m
}
export function bytes(value: Value | undefined, size?: number) {
  check(value instanceof Uint8Array && (size === undefined || value.length === size))
  return value
}
export function uint(value: Value | undefined, min = 0, max = Number.MAX_SAFE_INTEGER) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max)
  return value
}
export function list(value: Value | undefined, min = 0, max = Number.MAX_SAFE_INTEGER) {
  check(Array.isArray(value) && value.length >= min && value.length <= max)
  return value
}
export function map(value: Value | undefined, required: number[], optional: number[] = []) {
  check(value instanceof Map && required.every((k) => value.has(k)))
  for (const k of value.keys()) check(required.includes(k) || optional.includes(k))
  return value
}
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const maxBytes = 2 ** 21
export function encode(value: Value, allowText = false): Uint8Array {
  const out: number[] = []
  function header(type: number, n: number) {
    uint(n)
    if (n < 24) {
      out.push(type * 32 + n)
      return
    }
    const width = n < 256 ? 1 : n < 65536 ? 2 : n < 2 ** 32 ? 4 : 8
    out.push(type * 32 + 24 + Math.log2(width))
    for (let i = width - 1; i >= 0; i--) out.push(Math.floor(n / 256 ** i) & 255)
  }
  function write(v: Value, depth: number) {
    check(out.length < maxBytes)
    if (typeof v === 'number') {
      header(0, v)
      return
    }
    if (typeof v === 'string' || v instanceof Uint8Array) {
      if (typeof v === 'string') check(allowText && v.isWellFormed())
      const data = typeof v === 'string' ? encoder.encode(v) : v
      header(typeof v === 'string' ? 3 : 2, data.length)
      check(out.length + data.length <= maxBytes)
      for (const b of data) out.push(b)
      return
    }
    check(depth < 8)
    if (Array.isArray(v)) {
      header(4, v.length)
      for (const item of v) write(item, depth + 1)
    } else {
      check(v instanceof Map && v.size <= 24)
      header(5, v.size)
      for (const key of [...v.keys()].sort((a, b) => a - b)) {
        header(0, uint(key, 0, 23))
        write(v.get(key)!, depth + 1)
      }
    }
  }
  write(value, 0)
  check(out.length <= maxBytes)
  return Uint8Array.from(out)
}
export function decode(raw: Uint8Array, allowText = false): Value {
  check(raw.length <= maxBytes)
  let pos = 0
  function next() {
    check(pos < raw.length)
    return raw[pos++]
  }
  function read(depth: number): Value {
    const first = next(),
      type = first >> 5,
      ai = first & 31
    check(ai <= 27)
    let n = ai
    if (ai >= 24) {
      n = 0
      for (let i = 0; i < 2 ** (ai - 24); i++) n = n * 256 + next()
    }
    if (type === 0) return uint(n)
    check(n <= raw.length - pos)
    if (type === 2 || type === 3) {
      const data = Uint8Array.from(raw.subarray(pos, pos + n))
      pos += n
      if (type === 2) return data
      check(allowText)
      try {
        return decoder.decode(data)
      } catch {
        throw new ProtocolError('invalid_format')
      }
    }
    check(depth < 8)
    if (type === 4) {
      const a: Value[] = []
      for (let i = 0; i < n; i++) a.push(read(depth + 1))
      return a
    }
    check(type === 5 && n <= 24)
    const m: Fields = new Map()
    let last = -1
    for (let i = 0; i < n; i++) {
      const k = next()
      check(k <= 23 && k > last)
      m.set(k, read(depth + 1))
      last = k
    }
    return m
  }
  const result = read(0)
  check(pos === raw.length && equalBytes(raw, encode(result, allowText)))
  return result
}

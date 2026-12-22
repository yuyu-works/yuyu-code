import { bytes, check, decode, list, map, uint, type Value } from './cbor'
import { compare, head, keys, uuid, type Head } from './suite'

function operation(value: Value) {
  check(value instanceof Map)
  const code = uint(value.get(0))
  const id = (i: number) => bytes(value.get(i), 16)
  const n = (i: number, min = 1, max = Number.MAX_SAFE_INTEGER) => uint(value.get(i), min, max)
  const target = () => id(1)
  switch (code) {
    case 1:
      map(value, [0, 1, 2, 3])
      return { code, mode: n(1, 1, 2), recovery: n(2, 1, 2), target: id(3) }
    case 2:
    case 21:
    case 25:
      map(value, [0, 1])
      return { code, target: target() }
    case 3:
    case 7:
    case 23:
      map(value, [0, 1, 2])
      return { code, target: target(), reason: n(2, 1, code === 7 ? 5 : 4) }
    case 4:
    case 22:
      map(value, [0, 1, 2])
      return { code, target: target(), role: n(2, 1, 2) }
    case 5:
      map(value, [0, 1, 2, 3])
      return { code, target: target(), device: id(2), signature: bytes(value.get(3), 64) }
    case 6: {
      const kind = n(4, 1, 5),
        method = n(5, 0, 5)
      check(kind !== 4 && (kind <= 2 || method === 0 || method === 5))
      map(value, [0, 2, 3, 4, 5, ...(kind <= 2 ? [1] : []), ...(kind <= 2 && method ? [6] : [])])
      return {
        code,
        kind,
        method,
        keys: keys(value.get(2), value.get(3)),
        target: kind <= 2 ? target() : undefined,
        request: value.has(6) ? uuid(value.get(6)) : undefined,
      }
    }
    case 8:
    case 27:
      map(value, [0, 1, 2, 3])
      return {
        code,
        epoch: n(1),
        check: bytes(value.get(2), 32),
        recipients: bytes(value.get(3), 32),
      }
    case 9:
    case 28: {
      map(value, [0, 1, 2, 3, 4])
      const type = n(1, 1, 5)
      check(type === 5 || (code === 28 && type !== 3))
      return { code, type, target: id(2), version: n(3), digest: bytes(value.get(4), 32) }
    }
    case 24:
      map(value, [0, 1, 2, 3])
      return { code, keys: keys(value.get(1), value.get(2)), target: id(3) }
    default:
      check(false)
  }
}
export type Anchor = { project: Uint8Array; head: Head }
export type Operation = ReturnType<typeof operation>
function ordered(ids: Uint8Array[]) {
  for (let i = 1; i < ids.length; i++) check(compare(ids[i - 1], ids[i]) < 0)
}
export function parseCommit(raw: Uint8Array) {
  const m = map(decode(raw), [0, 1, 2, 3, 5, 7, 8, 11], [4, 6, 9, 10, 12])
  check(m.get(0) === 1)
  const project = uint(m.get(1), 1, 2) === 2
  const seq = uint(m.get(5))
  check(m.has(4) === project && m.has(9) === project && m.has(6) === seq > 0)
  const ops = list(m.get(8), 1, 64).map(operation)
  check(ops.every((o) => o.code >= 21 === project))
  const events = m.has(10) ? list(m.get(10), 1, 64).map((v) => bytes(v, 16)) : []
  ordered(events)
  const anchors: Anchor[] = []
  if (m.has(12)) {
    check(!project && ops.some((o) => o.code === 3 || o.code === 7))
    for (const row of list(m.get(12), 1)) {
      const [id, seq, hash] = list(row, 3, 3)
      anchors.push({ project: bytes(id, 16), head: head([seq, hash]) })
    }
    ordered(anchors.map((a) => a.project))
  }
  return {
    instance: bytes(m.get(2), 16),
    team: bytes(m.get(3), 16),
    project: project ? bytes(m.get(4), 16) : undefined,
    seq,
    previous: seq ? bytes(m.get(6), 32) : undefined,
    signer: bytes(m.get(7), 16),
    ops,
    teamHead: project ? head(m.get(9)) : undefined,
    events,
    time: uint(m.get(11)),
    anchors,
  }
}
export type Commit = ReturnType<typeof parseCommit>

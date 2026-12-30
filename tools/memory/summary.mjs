// Run offline on the probe's snapshot. Attribute shallow bytes to one shortest retaining
// path (ignoring weak edges), not inclusive or dominator sizes. Never print string contents.
import { readFileSync } from 'node:fs'

const { snapshot, nodes, edges, strings } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const { node_fields: nf, edge_fields: ef, node_types: nt, edge_types: et } = snapshot.meta
const width = nf.length
const count = nodes.length / width
const first = new Uint32Array(count + 1)
const parent = new Int32Array(count).fill(-1)
const via = new Uint32Array(count)
const queue = new Uint32Array(count)
const edgeCount = nf.indexOf('edge_count')
const self = nf.indexOf('self_size')
const name = nf.indexOf('name')
const type = nf.indexOf('type')
for (let i = 0; i < count; i++) first[i + 1] = first[i] + nodes[i * width + edgeCount] * ef.length
parent[0] = 0
let end = 1
for (let pos = 0; pos < end; pos++) {
  const i = queue[pos]
  for (let e = first[i]; e < first[i + 1]; e += ef.length) {
    if (et[0][edges[e]] === 'weak') continue
    const dest = edges[e + 2] / width
    if (parent[dest] !== -1) continue
    parent[dest] = i
    via[dest] = e
    queue[end++] = dest
  }
}

function path(i) {
  const keys = []
  for (let depth = 0; depth < 20 && i > 0 && parent[i] >= 0; depth++) {
    const e = via[i]
    const kind = et[0][edges[e]]
    const key = kind === 'element' || kind === 'hidden' ? '[]' : strings[edges[e + 1]]
    i = parent[i]
    const label = strings[nodes[i * width + name]]
    keys.push(
      (/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(label) ? label : '*') +
        '.' +
        (/^[a-zA-Z_$][a-zA-Z0-9_$]{0,39}$/.test(key) ? key : '[]'),
    )
  }
  return keys.join(' <- ')
}

const types = new Map()
const paths = new Map()
function add(map, key, bytes) {
  const row = map.get(key) ?? { bytes: 0, count: 0 }
  row.bytes += bytes
  row.count++
  map.set(key, row)
}
for (let i = 1; i < count; i++) {
  const offset = i * width
  const kind = nt[type][nodes[offset + type]]
  const bytes = nodes[offset + self]
  const label = strings[nodes[offset + name]]
  add(types, kind === 'object' ? kind + ':' + label : kind, bytes)
  if (bytes < 1024) continue
  add(paths, kind + ' ' + path(i), bytes)
}
for (const map of [types, paths]) {
  for (const [key, row] of [...map].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 12)) {
    console.log(row.bytes, row.count, key.slice(0, 200))
  }
}

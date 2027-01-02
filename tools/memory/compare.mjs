import { addEdges } from './edges.mjs'
// With both trees built including reads.mjs, pass their output directories and the seed file.
// Each version gets its own worker connections and a separate copy of the same closed database.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const [base, head, file] = process.argv.slice(2)
const root = mkdtempSync(resolve('out/compare-'))
const load = createRequire(import.meta.url)
const db = new DatabaseSync(file, { readOnly: true })
const counts = db
  .prepare(
    'SELECT session_id id, count(*) n FROM entries GROUP BY session_id ORDER BY n DESC,session_id',
  )
  .all()
assert.equal(counts.length, 3652)
assert.equal(
  counts.reduce((total, row) => total + row.n, 0),
  992000,
)
const long = counts.filter(({ n }) => n >= 4000)
assert.equal(long.length, 20)
db.close()
const pair = []
let edges = []
try {
  for (const dir of [base, head]) {
    const path = resolve(root, String(pair.length))
    mkdirSync(path)
    const copy = resolve(path, 'threads.db')
    copyFileSync(file, copy)
    if (process.argv.includes('--check')) edges = addEdges(copy)
    pair.push(await load(resolve(dir, 'reads.cjs')).open(copy))
  }
  if (process.argv.includes('--check')) {
    for (const { id } of counts) {
      const before = await pair[0].window(id)
      assert.ok(before, id)
      assert.deepStrictEqual(await pair[1].window(id), before, id)
    }
    for (const id of edges) {
      const before = await pair[0].window(id)
      assert.equal(before === null, ['missing', 'corrupt', 'tail'].includes(id), id)
      if (id === 'approval') assert.equal(before.entries.at(-1).entry.permission.requestId, 'ask')
      if (id === 'compressed') assert.ok(before.entries.some((row) => row.entry.id === 'summary'))
      if (id === 'skipped') assert.ok(before.left.some(([, pos]) => pos === 1))
      if (id === 'one' || id === 'old') assert.equal(before.from, 0)
      if (id === 'subagent') assert.ok(before.session.subagent)
      if (id === 'gap') assert.equal(before.setAside.length, 4)
      assert.deepStrictEqual(await pair[1].window(id), before, id)
    }
    console.log('Identical windows', counts.length, 'plus', edges.length, 'edge cases')
  } else {
    const samples = []
    for (let round = 0; round <= 36; round++) {
      for (const temp of round % 2 ? ['cold', 'hot'] : ['hot', 'cold']) {
        for (const [i, { id }] of long.entries()) {
          for (const version of (i + round) % 2 ? [0, 1] : [1, 0]) {
            const store = pair[version]
            if (temp === 'cold') await store.cold()
            else await store.read(id)
            const sample = await store.read(id)
            if (round) samples.push({ round, temp, version, id, ...sample })
            await store.read('sample-00002')
          }
        }
      }
      console.log('Round', round)
    }
    for (const temp of ['cold', 'hot']) {
      for (const version of [0, 1]) {
        const batch = samples.filter((s) => s.temp === temp && s.version === version)
        assert.equal(batch.length, 720)
        for (const rows of [
          batch,
          batch.filter((s) => s.id === long[0].id || s.id === long[1].id),
          ...long.slice(0, 2).map(({ id }) => batch.filter((s) => s.id === id)),
        ]) {
          for (const key of ['total', 'page', 'window']) {
            const values = rows.map((s) => s[key]).sort((a, b) => a - b)
            const n = values.length
            console.log(
              temp,
              version,
              n,
              n === 36 ? rows[0].id : 'all',
              key,
              (values[n / 2 - 1] + values[n / 2]) / 2,
              values[Math.ceil(n * 0.95) - 1],
            )
          }
        }
      }
    }
  }
} finally {
  await Promise.all(pair.map((s) => s.close()))
  rmSync(root, { recursive: true, force: true })
}

// Populate only the empty databases a disposable host has just created.
import assert from 'node:assert/strict'
import { statSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { isThreadEntry } from '../../src/shared/thread'

const json = JSON.stringify
const agentId = 'fake-agent'
const sid = (i) => 'sample-' + String(i).padStart(5, '0')
const base = 'main'
const baseOid = 'a'.repeat(40)

function worktree(project, id) {
  const path = project + '-worktrees/' + id
  return {
    path,
    branch: 'feature/review-replacement-history-and-check-for-updates-in-current-project/' + id,
    base,
    baseOid,
    removed: 'branch',
    repositories: Array.from({ length: 4 }, (_, i) => ({
      repo: project + '/module-' + i,
      path: path + '/module-' + i,
      base,
      baseOid,
    })),
  }
}

function head(i, small) {
  const commands = small
    ? []
    : Array.from({ length: 46 }, (_, index) => ({
        name: 'command-' + index,
        description: ('Instructions for variant ' + (i % 35)).padEnd(263, '.'),
      }))
  return json({
    title: null,
    config: [],
    commands,
    usage: null,
    subagent: null,
    context: null,
    sideChat: null,
    speed: null,
    lastRequest: null,
    turnCache: null,
  })
}

function counts(small) {
  if (small) return [3250, ...Array(499).fill(8)]
  const sizes = [65000, 65000, 72, 19000]
  for (let i = 4; i <= 1250; i++)
    sizes.push((i - 50) % 75 === 0 ? 4000 + ((i - 50) / 75) * 500 : 72)
  let remaining = 992000 - sizes.reduce((a, b) => a + b)
  while (sizes.length < 3652) {
    const n = 3652 - sizes.length
    const size = n === 1 ? remaining : Math.floor((remaining / n) * (n % 2 ? 0.24 : 1.76))
    sizes.push(size)
    remaining -= size
  }
  return sizes
}

function seedUsage(file, project, now) {
  const db = new DatabaseSync(file)
  const size = () =>
    db.prepare('PRAGMA page_count').get().page_count *
    db.prepare('PRAGMA page_size').get().page_size
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usage').get().n, 0)
  const insert = db.prepare(`
    WITH RECURSIVE batch(i) AS (SELECT ? UNION ALL SELECT i+1 FROM batch WHERE i < ?)
    INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
      reasoning, cache_read, cache_write, cache_write_1h, turn, cost)
    SELECT printf('row:sample:%016d',i), CASE WHEN i%20=0 THEN 'kettu' ELSE 'log' END, 'fake-agent', printf('sample-%05d',i%3652),
      ?, 'sample-model', ?-i*1000, 1234, 56, 10, 990, 0, 0, 1, 0.01 FROM batch`)
  let i = 0
  while (size() < 340000000) {
    insert.run(i, i + 9999, project, now)
    i += 10000
  }
  db.exec(`INSERT INTO buckets(quarter,source,agent_id,model,project,reported,rows,input,output,
    reasoning,cache_read,cache_write,cache_write_1h,turns,cost)
    SELECT at/900000,source,agent_id,model,project,1,count(*),sum(input),sum(output),sum(reasoning),
    sum(cache_read),sum(cache_write),sum(cache_write_1h),sum(turn),sum(cost) FROM usage
    GROUP BY 1,2,3,4,5`)
  db.close()
  console.log('Usage rows and bytes', i, statSync(file).size)
}

export function seed(root, small) {
  const state = root + '/state/'
  const projectPath = root + '/project'
  const now = Date.now() - 10000
  const sessions = []
  const db = new DatabaseSync(state + 'threads.db')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM threads').get().n, 0)
  const thread = db.prepare(
    'INSERT INTO threads(session_id,agent_id,acp_session_id,session_json,next_pos,updated_at) VALUES(?,?,?,?,?,?)',
  )
  const write = db.prepare(
    'INSERT INTO entries(session_id,pos,turn,entry_id,kind,json) VALUES(?,?,?,?,?,?)',
  )
  const origin = db.prepare('INSERT INTO origins(session_id,seq,text,json) VALUES(?,?,?,?)')
  const blob = db.prepare("INSERT INTO blobs(session_id,hash,mime,data) VALUES(?,?,'image/png',?)")
  const sizes = counts(small)
  assert.equal(
    sizes.reduce((a, b) => a + b),
    small ? 7242 : 992000,
  )
  let origins = 0
  let blobs = 0
  for (const [i, n] of sizes.entries()) {
    const id = sid(i)
    const updatedAt = now - i * 60000
    const createdAt = updatedAt - n * 250
    const child = !small && i >= 2435
    const title = 'Sample project ' + i
    sessions.push({
      id,
      acpSessionId: id,
      agentId,
      projectPath,
      title,
      titleSource: 'given',
      createdAt,
      updatedAt,
      lastViewedAt: updatedAt,
      parentId: child ? sid(i - 1217) : null,
      origin: child ? 'subagent' : 'user',
      description: null,
      branch: null,
      ...(!small && i >= 1318 ? { archivedAt: updatedAt } : {}),
      ...(!small && i >= 4 ? { worktree: worktree(projectPath, id) } : {}),
    })
    const long = n === 65000
    const turns = long ? 1900 : Math.floor(n / 4)
    const gap = long || i === 3 ? 217 : 0
    db.exec('BEGIN')
    thread.run(id, agentId, id, head(i, small), n + gap, updatedAt)
    let pos = 0
    let turn = 0
    let bytes = 0
    let compressed = 0
    function append(kind, fields) {
      const entryId = 'entry:' + id + ':' + pos
      const entry = { id: entryId, kind, ...fields }
      assert.ok(isThreadEntry(entry), kind)
      let data = json(entry)
      bytes += Buffer.byteLength(data)
      if (kind === 'tool' && data.length >= 4096) {
        data = 'KTGZ:' + gzipSync(data, { level: 3 }).toString('base64')
        compressed++
      }
      write.run(id, pos++, turn, entryId, kind, data)
    }
    const perTurn = (total, j) =>
      Math.floor(((j + 1) * total) / turns) - Math.floor((j * total) / turns)
    let tools = 0
    for (let j = 0; j < turns; j++) {
      // An edit discarded the old suffix. The replacement starts at the old next_pos.
      if (j === Math.floor(turns / 2)) pos += gap
      turn = pos
      const at = createdAt + pos * 200
      const text = 'Review sample ' + id + ' turn ' + j
      const device =
        !small && origins < 12000 && j < 4 ? { device: { id: '1'.repeat(32), name: 'Sample' } } : {}
      if (device.device) {
        origin.run(id, turn, text, json(device))
        origins++
      }
      append('user', { at, content: [{ type: 'text', text }], ...device })
      if (long && j < 1100) {
        const job = {
          requestId: id + '-' + j,
          title,
          agentId,
          targetHostId: null,
          targetHostName: 'Local',
          projectPath,
          projectName: 'Sample',
          branch: null,
          sessionId: sid(j + 4),
          status: 'delivered',
        }
        append('bot_dispatch', {
          ...job,
          botId: 'bot',
          targetPlatform: 'linux',
          model: null,
          scope: { level: 'read', web: false },
          summary: 'Finished',
          error: null,
          after: null,
        })
        append('bot_receipt', { botId: 'bot', jobs: [job], after: null })
      }
      if (long) {
        for (let k = 0; k < perTurn(12000, j); k++)
          append('thought', { markdown: ('Considering ' + pos).padEnd(430, '.'), streaming: false })
      }
      const count = long ? perTurn(41000, j) : perTurn(n - turns * 3, j)
      for (let k = 0; k < count; k++) {
        const index = tools++
        const edit = index % 17 === 1
        const path = projectPath + '/file-' + j + '.ts'
        const length = long ? (index % 3 === 0 ? 8200 : 1300) : 220
        const markdown = ('Test results for ' + id + ' ' + pos + ' ').padEnd(length, 'x')
        append('tool', {
          title: edit ? 'Edit file' : 'Run checks',
          toolKind: edit ? 'edit' : 'execute',
          status: 'completed',
          content: edit
            ? [{ type: 'diff', path, oldText: 'a', newText: 'b' }]
            : [{ type: 'markdown', markdown }],
          locations: edit ? [{ path }] : [],
          permission: null,
          permissionResult: null,
        })
      }
      for (let k = 0; k < (long ? perTurn(6000, j) : 1); k++)
        append('agent', {
          at: at + 100,
          markdown: ('Result ' + id + ' ' + pos).padEnd(long ? 600 : 96, '.'),
          streaming: false,
          attachments: [],
        })
      append('turn_end', { stopReason: 'end_turn', durationMs: 150 })
    }
    if (!small)
      for (let k = 0; k < 5 && blobs < 15600; k++)
        blob.run(id, (blobs++).toString(16).padStart(64, '0'), Buffer.alloc(512, k))
    assert.equal(pos, n + gap)
    db.exec('COMMIT')
    if (long) console.log(id, { n, tools, bytes, compressed })
  }
  console.log(
    'Fixture',
    sizes.length,
    sizes.reduce((a, b) => a + b),
    origins,
    blobs,
  )
  db.close()
  const index = json({ version: 1, sessions, emptySessionsRemovedAt: now })
  console.log('Index bytes', Buffer.byteLength(index))
  writeFileSync(state + 'sessions.json', index, { flag: 'wx' })
  writeFileSync(
    state + 'projects.json',
    json({
      version: 1,
      projects: [
        {
          path: projectPath,
          name: 'Sample',
          addedAt: sessions.at(-1).createdAt,
          lastOpenedAt: now,
        },
      ],
    }),
    { flag: 'wx' },
  )
  if (!small) seedUsage(state + 'usage.db', projectPath, now)
}

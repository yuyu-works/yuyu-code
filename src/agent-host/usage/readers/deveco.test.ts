import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../../testing/temp'
import { inUsageWorker } from '../../testing/usage-worker'
import { UsageManager } from '../manager'
import { recordRows } from '../record'
import { UsageStore } from '../store'
import { LOG_READERS } from './index'

const readers = LOG_READERS.filter((reader) => reader.agentId === 'deveco')
const day = Date.UTC(2026, 11, 20)
const next = day + 86_400_000

function writeTurn(home: string): void {
  const folder = path.join(home, '.local', 'share', 'deveco')
  mkdirSync(folder, { recursive: true })
  const db = new DatabaseSync(path.join(folder, 'deveco.db'))
  try {
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE session_message (id TEXT PRIMARY KEY);
    `)
    const fork = day + 5000
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?)').run('s', '/project', fork, day + 9000)
    const insert = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
    // The fork copied one earlier message, retaining its original time in the JSON.
    for (const step of [0, 1, 2, 3]) {
      const created = step === 0 ? day + 1000 : fork + step * 1000
      const data = JSON.stringify({
        role: 'assistant',
        modelID: 'test-model',
        time: { created, completed: created + 500 },
        tokens: {
          input: step === 0 ? 900 : step * 100,
          output: step * 10,
          reasoning: step,
          cache: { read: 5, write: 7 },
        },
      })
      insert.run(`msg_${step}`, 's', Math.max(fork, created), day + 9000, data)
    }
  } finally {
    db.close()
  }
}

describe('DevEco Code usage', () => {
  it('counts all three requests once even when the host recorded the last one', async () => {
    const home = await tempFolder('kettu-usage-deveco-')
    const store = new UsageStore({
      file: path.join(home, 'usage.db'),
      createWorker: (file) => inUsageWorker(file, readers),
      log: () => {},
      onChanged: () => {},
      onProgress: () => {},
      onStatus: () => {},
    })
    const manager = new UsageManager({
      store,
      readers,
      fromComputer: true,
      platform: process.platform,
      home,
      env: async () => ({}),
      timings: { enableWatcher: false },
      isScratch: () => false,
      log: () => {},
      changed: () => {},
      status: () => {},
    })
    try {
      writeTurn(home)
      await store.ready
      await store.write(
        recordRows({
          sessionId: 'local',
          acpSessionId: 's',
          agentId: 'deveco',
          project: '/project',
          turnEntryId: 'turn',
          at: day + 9000,
          model: 'test-model',
          models: [],
          tokens: { total: 345, input: 300, output: 30, thought: 3, cacheRead: 5, cacheWrite: 7 },
        }),
      )
      await manager.sync()
      const summary = await manager.summary([day, next], day, next, 'computer')
      expect(summary.days).toMatchObject([
        {
          agentId: 'deveco',
          requests: 3,
          input: 600,
          output: 60,
          reasoning: 6,
          cacheRead: 15,
          cacheWrite: 21,
        },
      ])
      const own = await manager.summary([day, next], day, next, 'kettu')
      expect(own.days).toMatchObject([{ agentId: 'deveco', turns: 1, input: 300 }])
    } finally {
      await manager.close()
    }
  })

  it('resolves DEVECO_DB within the data folder or as an absolute path', () => {
    expect(readers).toHaveLength(1)
    const { locations } = readers[0]!
    const env = { XDG_DATA_HOME: '/data', DEVECO_DB: 'work.db' }
    expect(locations(env, '/home/test', 'linux')).toEqual(['/data/deveco/work.db'])
    expect(locations({ DEVECO_DB: '/backup/work.db' }, '/home/test', 'linux')).toEqual([
      '/backup/work.db',
    ])
    expect(locations({ DEVECO_DB: ':memory:' }, '/home/test', 'linux')).toEqual([])
    const home = 'C:\\Users\\Test'
    expect(locations({ XDG_DATA_HOME: 'D:\\Data' }, home, 'win32')).toEqual([
      'D:\\Data\\deveco\\deveco.db',
    ])
    expect(locations({ DEVECO_DB: 'E:\\work.db' }, home, 'win32')).toEqual(['E:\\work.db'])
  })
})

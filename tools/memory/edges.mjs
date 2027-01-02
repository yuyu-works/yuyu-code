import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'

// Work only on the two disposable comparison copies, with the same deterministic mutations.
// Always branch from a session long enough to leave some entries outside the recent turns.
export function addEdges(file) {
  const db = new DatabaseSync(file)
  db.exec('BEGIN')
  const cases = [
    'fork',
    'gap',
    'subagent',
    'old',
    'one',
    'approval',
    'compressed',
    'corrupt',
    'skipped',
    'tail',
    'ids',
  ]
  for (const id of cases) {
    db.prepare(
      `INSERT INTO threads
      (session_id,agent_id,acp_session_id,session_json,next_pos,updated_at)
      SELECT ?,agent_id,?,session_json,2400,updated_at FROM threads WHERE session_id='sample-00003'`,
    ).run(id, id)
    db.prepare(
      `INSERT INTO entries(session_id,pos,turn,entry_id,kind,json,json_zstd)
      SELECT ?,pos,turn,entry_id,kind,json,json_zstd FROM entries WHERE session_id='sample-00003' AND pos<2400`,
    ).run(id)
  }
  db.exec(`
    DELETE FROM entries WHERE session_id='gap' AND pos BETWEEN 100 AND 499;
    INSERT INTO set_aside SELECT session_id,pos,entry_id,json FROM entries
      WHERE session_id='gap' AND pos>=2396;
    DELETE FROM entries WHERE session_id='gap' AND pos>=2396;
    UPDATE threads SET updated_at=1,
      session_json='{"title":null,"commands":[],"config":[],"usage":null,"subagent":null}' WHERE session_id='old';
    DELETE FROM entries WHERE session_id='one' AND turn>0;
    UPDATE entries SET json='{' WHERE (session_id='corrupt' AND pos=0)
      OR (session_id='skipped' AND pos=1) OR (session_id='tail' AND pos=2399);
    DELETE FROM entries WHERE session_id='approval' AND pos>=2398;
  `)
  const child = { description: 'Review', canCancel: true, stateKnown: false, stopReason: null }
  db.prepare(
    "UPDATE threads SET session_json=json_set(session_json,'$.subagent',json(?)) WHERE session_id='subagent'",
  ).run(JSON.stringify(child))
  db.prepare(
    `UPDATE entries SET json=json_set(json,'$.permission',json(?),'$.status','in_progress')
    WHERE session_id='approval' AND pos=2397`,
  ).run(JSON.stringify({ requestId: 'ask', options: [] }))
  const summary = {
    id: 'summary',
    kind: 'compaction',
    status: 'completed',
    summary: 'Earlier changes',
  }
  db.prepare(
    "UPDATE entries SET json='',json_zstd=?,entry_id='summary',kind='compaction' WHERE session_id='compressed' AND pos=4",
  ).run(zstdCompressSync(JSON.stringify(summary)))
  const special = 'quote" /\n\t\\ \u2603'
  db.prepare(
    "UPDATE entries SET entry_id=?,json=json_set(json,'$.id',?) WHERE session_id='ids' AND pos=1",
  ).run(special, special)
  db.exec('COMMIT')
  db.close()
  return [...cases, 'missing']
}

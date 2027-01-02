// The host needs every omitted id for late patches and its exact position for edits.
// Group by position to bound each JSON array, even in a thread with gaps. Only the
// covering index is read. Exclude the positions actually returned by the earlier read
// rather than rechecking their kinds after a possible concurrent write.
export const WINDOW_IDS = `
  SELECT CAST(json_group_array(json_array(entry_id, pos) ORDER BY pos) AS BLOB) AS pairs
  FROM entries INDEXED BY entries_by_id
  WHERE session_id = ? AND pos < ? AND pos NOT IN (SELECT value FROM json_each(?))
  GROUP BY pos >> 12 ORDER BY pos >> 12`

const decoder = new TextDecoder()

export function appendWindowIds(left: [string, number][], chunk: Uint8Array): void {
  // Both fields come from NOT NULL columns of a STRICT table. SQLite quotes ids,
  // independent of the (possibly unreadable) entry JSON.
  const pairs: [string, number][] = JSON.parse(decoder.decode(chunk))
  for (const pair of pairs) left.push(pair)
}

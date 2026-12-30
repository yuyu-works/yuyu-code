// The usage database: Kettu's record and the imported log rows, summed per quarter hour.
// node:sqlite is synchronous, so this runs in the usage worker, never on the host's event loop.

import { existsSync, mkdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLOutputValue, type StatementSync } from 'node:sqlite'
import type { AgentId, TurnUsage } from '@shared/thread'
import {
  DOLLARS,
  type ClockRequest,
  type DayUsage,
  type HourUsage,
  type ModelUsage,
  type TokenParts,
  type UsageSource,
  type UsageSummary,
} from '@shared/usage'
import { harnessOf } from '@shared/agents'
import { isAgyPlaceholderModel, resolveAgyModelName } from '../acp/agy-proto'
import { transaction } from '../sqlite'
import { foldWal, foldWalToClose } from '../wal'
import { bucketQuery } from './codex-fallback'
import { GAP_PREFIX, HIDDEN_PREFIX, isHiddenKey, sessionGaps, type SessionUsage } from './gaps'
import { unloggedRecord } from './unlogged'
import {
  addUsageParts,
  canonicalModel,
  normalizeModel,
  priceFor,
  PRICES,
  providerBill,
  QUARTER_MS,
  type FileCursor,
  type ModelTotal,
  type RunningTotal,
  type SessionTotals,
  type StoredCost,
  type UsageRow,
} from './model'
import type { LogRemoval, OwnTurn } from './protocol' // yuyu: ours
import { buildTurnUsage, parseTurnEntryId, type TurnCostRow } from './record'
import { keepsNewer, peerCursorId } from './rows'
import { detectSessionUnknownUsage, upgradeUsageDbToV11 } from './unknown-usage'

export const SCHEMA_VERSION = 12

/** Claude Code's rows, whose sessions are looked up one by one; `claudf` is the next key after them. */
const CLAUDE_KEYS = "source = 'log' AND key >= 'claude' AND key < 'claudf'"

/** What version 10 adds, to find what Claude Code's messages leave out of a session's usage. */
const GAP_SCHEMA = `
  CREATE INDEX IF NOT EXISTS usage_claude_session ON usage (session_id) WHERE ${CLAUDE_KEYS};
  CREATE INDEX IF NOT EXISTS usage_kettu_session ON usage (session_id) WHERE source = 'kettu';
  -- The running totals in a session's log.
  CREATE TABLE IF NOT EXISTS totals (
    session_id TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    agent_id   TEXT NOT NULL,
    project    TEXT,
    at         INTEGER NOT NULL,
    until      INTEGER,
    start      INTEGER,
    base       INTEGER NOT NULL,
    models     TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  ) STRICT, WITHOUT ROWID;
  -- Sessions with messages stored under another one, which a fork copied them to.
  CREATE TABLE IF NOT EXISTS kin (
    session_id TEXT NOT NULL,
    other      TEXT NOT NULL,
    PRIMARY KEY (session_id, other)
  ) STRICT, WITHOUT ROWID;
  -- Sessions whose usage changed since their gaps were last worked out.
  CREATE TABLE IF NOT EXISTS unsettled (
    session_id TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL
  ) STRICT, WITHOUT ROWID;
`

/**
 * `reported` tells where a bucket's cost comes from: 0 for PRICES when it is read, 1 for an amount
 * given without what its cache reads saved, 2 for a provider's own price, which gives both.
 */
const BUCKETS = `
  CREATE TABLE buckets (
    quarter     INTEGER NOT NULL,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    model       TEXT NOT NULL,
    project     TEXT NOT NULL,
    reported    INTEGER NOT NULL DEFAULT 0,
    currency    TEXT NOT NULL DEFAULT 'USD',
    rows        INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER NOT NULL,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turns       INTEGER NOT NULL,
    cost        REAL NOT NULL DEFAULT 0,
    saved       REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (quarter, source, agent_id, model, project, reported, currency)
  ) STRICT, WITHOUT ROWID;
`

/**
 * `turn_prices` keeps the providers' prices Kettu's turns were billed at. An agent's log names no
 * price, so a row of it takes the one of the turn it falls in, by session, model and time; the
 * index finds the rows that were read before their turn ended. `upkeep` holds what an upgrade left
 * to do, until it is done.
 */
const BILLING = `
  CREATE TABLE IF NOT EXISTS turn_prices (
    session_id  TEXT NOT NULL,
    model       TEXT NOT NULL,
    from_at     INTEGER NOT NULL,
    to_at       INTEGER NOT NULL,
    currency    TEXT NOT NULL,
    input       REAL NOT NULL,
    output      REAL NOT NULL,
    cache_read  REAL,
    cache_write REAL,
    PRIMARY KEY (session_id, model, from_at)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS usage_log_sessions ON usage (session_id, at) WHERE source = 'log';
  CREATE TABLE IF NOT EXISTS upkeep (
    task        TEXT PRIMARY KEY
  ) STRICT, WITHOUT ROWID;
`

/** The task in `upkeep` of reading back the costs the threads stored with their turns. */
const TURN_COSTS = 'turn-costs'

const USAGE = `
  CREATE TABLE usage (
    key         TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    session_id  TEXT,
    project     TEXT,
    model       TEXT NOT NULL,
    at          INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turn        INTEGER NOT NULL,
    cost        REAL,
    currency    TEXT NOT NULL DEFAULT 'USD',
    saved       REAL,
    model_turn  INTEGER NOT NULL DEFAULT 0,
    usage_unknown INTEGER NOT NULL DEFAULT 0
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX usage_by_agent ON usage (source, agent_id);
`

const SCHEMA = `
  ${USAGE}
  ${BUCKETS}
  -- Upgrade 9 creates the buckets as BUCKETS has them, and upgrade 11 adds this column the same way.
  ALTER TABLE buckets ADD COLUMN model_turns INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE buckets ADD COLUMN unknown_requests INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE cursors (
    id        TEXT PRIMARY KEY,
    agent_id  TEXT NOT NULL,
    size      INTEGER NOT NULL,
    mtime_ns  INTEGER NOT NULL,
    offset    INTEGER NOT NULL,
    tail      INTEGER,
    state     TEXT,
    seen_at   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX cursors_by_agent ON cursors (agent_id);
  ${BILLING}
  ${GAP_SCHEMA}
`

/** Kettu's buckets summed again from its rows on the pre-v4 schema (used by upgrades 1 and 2). */
const KETTU_BUCKETS_V3 = `
  DELETE FROM buckets WHERE source = 'kettu';
  INSERT INTO buckets (quarter, source, agent_id, model, project, rows, input, output, reasoning,
    cache_read, cache_write, cache_write_1h, turns)
  SELECT CAST(at / ${QUARTER_MS} AS INTEGER), source, agent_id, model, COALESCE(project, ''),
    COUNT(*), SUM(input), SUM(output), COALESCE(SUM(reasoning), 0), SUM(cache_read),
    SUM(cache_write), SUM(cache_write_1h), SUM(turn)
  FROM usage WHERE source = 'kettu'
  GROUP BY CAST(at / ${QUARTER_MS} AS INTEGER), source, agent_id, model, COALESCE(project, '');
`

// Version 1 kept no split of the cache writes and no turns. Claude Code's rows are dropped, since
// its reader is the one that fills the hour's cache writes, and Kettu's buckets are rebuilt
// from its rows so their turns match.
const UPGRADE_1 = `
  ALTER TABLE usage ADD COLUMN cache_write_1h INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE usage ADD COLUMN turn INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE buckets ADD COLUMN cache_write_1h INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE buckets ADD COLUMN turns INTEGER NOT NULL DEFAULT 0;
  DELETE FROM usage WHERE source = 'log' AND agent_id = 'claude-code';
  DELETE FROM buckets WHERE source = 'log' AND agent_id = 'claude-code';
  DELETE FROM cursors WHERE agent_id = 'claude-code';
  UPDATE usage SET turn = 1 WHERE key IN (
    SELECT MIN(key) FROM usage WHERE source = 'kettu'
    GROUP BY substr(key, 1, length(key) - length(model))
  );
  ${KETTU_BUCKETS_V3}
`

/**
 * The harnesses whose input held the cache in Kettu's record before version 3: Pi, DeepSeek
 * Harness and Cline through their own interfaces, and the ACP agents that count it in their input.
 */
const CACHE_IN_INPUT = ['pi', 'deepseek', 'cline', 'gemini', 'mistral-vibe', 'qoder', 'qoder-cn']

// Version 2 took the input of these harnesses' rows as it was reported, cache included, while
// every other row and the page count the cache apart from it.
const UPGRADE_2 = `
  UPDATE usage SET input = input - cache_read - cache_write
  WHERE source = 'kettu'
    AND substr(agent_id, 1, instr(agent_id || '~', '~') - 1)
      IN (${CACHE_IN_INPUT.map((harness) => `'${harness}'`).join(', ')})
    AND cache_read + cache_write > 0 AND input >= cache_read + cache_write;
  ${KETTU_BUCKETS_V3}
`

// Version 3 stored no log-reported USD cost; every existing row and bucket continues to be priced
// from the model price list (reported = 0, cost = 0).
const UPGRADE_3 = `
  ALTER TABLE usage ADD COLUMN cost REAL;
  CREATE TABLE buckets_v4 (
    quarter     INTEGER NOT NULL,
    source      TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    model       TEXT NOT NULL,
    project     TEXT NOT NULL,
    reported    INTEGER NOT NULL DEFAULT 0,
    rows        INTEGER NOT NULL,
    input       INTEGER NOT NULL,
    output      INTEGER NOT NULL,
    reasoning   INTEGER NOT NULL,
    cache_read  INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    cache_write_1h INTEGER NOT NULL,
    turns       INTEGER NOT NULL,
    cost        REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (quarter, source, agent_id, model, project, reported)
  ) STRICT, WITHOUT ROWID;
  INSERT INTO buckets_v4 (quarter, source, agent_id, model, project, reported, rows, input, output,
    reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
  SELECT quarter, source, agent_id, model, project, 0, rows, input, output,
    reasoning, cache_read, cache_write, cache_write_1h, turns, 0
  FROM buckets;
  DROP TABLE buckets;
  ALTER TABLE buckets_v4 RENAME TO buckets;
`

/**
 * Version 4 could persist unresolved `model_placeholder_*` rows from Antigravity logs when
 * CHECKPOINT steps lacked a matching `gen_metadata` row or used newer placeholder enums.
 * Resolves known static placeholders and same-session neighbor models in place, rebuilds
 * affected log buckets, and resets Antigravity cursors so local conversation DBs re-scan once
 * with validated step/gen_metadata matching.
 */
function upgradeToV5(db: DatabaseSync): void {
  const placeholderRows = db
    .prepare(
      `SELECT key, agent_id, session_id, model, at
       FROM usage
       WHERE source = 'log' AND LOWER(model) LIKE 'model_placeholder_%'`,
    )
    .all() as {
    key?: unknown
    agent_id?: unknown
    session_id?: unknown
    model?: unknown
    at?: unknown
  }[]

  const updateModel = db.prepare('UPDATE usage SET model = ? WHERE key = ?')
  const affectedAgents = new Set<string>()
  const pendingNeighbor: { key: string; agentId: string; sessionId: string; at: number }[] = []

  // Pass 1: resolve placeholders covered by the static fallback table.
  for (const row of placeholderRows) {
    const key = typeof row.key === 'string' ? row.key : ''
    const agentId = typeof row.agent_id === 'string' ? row.agent_id : ''
    const rawModel = typeof row.model === 'string' ? row.model : ''
    if (!key || !agentId || !isAgyPlaceholderModel(rawModel)) continue
    const resolved = resolveAgyModelName({ model: rawModel })
    if (resolved && !isAgyPlaceholderModel(resolved)) {
      const normalized = normalizeModel(resolved)
      if (normalized && !isAgyPlaceholderModel(normalized)) {
        updateModel.run(normalized, key)
        affectedAgents.add(agentId)
        continue
      }
    }
    const sessionId = typeof row.session_id === 'string' ? row.session_id : ''
    if (sessionId) {
      pendingNeighbor.push({ key, agentId, sessionId, at: num(row.at as SQLOutputValue) })
    }
  }

  // Pass 2: inherit resolved models from neighboring rows in the same session.
  if (pendingNeighbor.length > 0) {
    const prevNeighbor = db.prepare(`
      SELECT model FROM usage
      WHERE source = 'log' AND agent_id = ? AND session_id = ?
        AND model != '' AND LOWER(model) NOT LIKE 'model_placeholder_%'
        AND at <= ?
      ORDER BY at DESC, key DESC
      LIMIT 1
    `)
    const nextNeighbor = db.prepare(`
      SELECT model FROM usage
      WHERE source = 'log' AND agent_id = ? AND session_id = ?
        AND model != '' AND LOWER(model) NOT LIKE 'model_placeholder_%'
        AND at > ?
      ORDER BY at ASC, key ASC
      LIMIT 1
    `)
    for (const item of pendingNeighbor) {
      const match =
        (prevNeighbor.get(item.agentId, item.sessionId, item.at) as
          { model?: unknown } | undefined) ??
        (nextNeighbor.get(item.agentId, item.sessionId, item.at) as { model?: unknown } | undefined)
      const model = typeof match?.model === 'string' ? match.model : ''
      if (model && !isAgyPlaceholderModel(model)) {
        updateModel.run(model, item.key)
        affectedAgents.add(item.agentId)
      }
    }
  }

  if (affectedAgents.size > 0) {
    const deleteAgentBuckets = db.prepare(
      "DELETE FROM buckets WHERE source = 'log' AND agent_id = ?",
    )
    const rebuildAgentBuckets = db.prepare(`
      INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
        output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
      SELECT
        CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
             ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
        source,
        agent_id,
        model,
        COALESCE(project, ''),
        CASE WHEN cost IS NULL THEN 0 ELSE 1 END,
        COUNT(*),
        SUM(input),
        SUM(output),
        COALESCE(SUM(reasoning), 0),
        SUM(cache_read),
        SUM(cache_write),
        SUM(cache_write_1h),
        SUM(turn),
        COALESCE(SUM(cost), 0)
      FROM usage
      WHERE source = 'log' AND agent_id = ?
      GROUP BY
        CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
             ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
        source,
        agent_id,
        model,
        COALESCE(project, ''),
        CASE WHEN cost IS NULL THEN 0 ELSE 1 END
    `)
    for (const agentId of affectedAgents) {
      deleteAgentBuckets.run(agentId)
      rebuildAgentBuckets.run(agentId)
    }
  }

  // Reset Antigravity cursors so still-present conversation DBs re-scan with validated matching.
  db.exec("DELETE FROM cursors WHERE agent_id = 'antigravity' OR agent_id LIKE 'antigravity~%'")
}

/**
 * Version 5 曾把附加 Antigravity 账号（`antigravity~*`）的本地日志一律写入主账号 `antigravity`，
 * 导致 `scope='computer'` 下主账号 `log` 与附加账号 `kettu` 双倍统计。
 * 升级时先根据同 `session_id` 的 `kettu` 记录原地纠正已入库历史 `log` 行的 `agent_id` 并重建受影响的
 * `log` buckets，再重置 Antigravity 游标使仍在磁盘上的附加账号日志按准确归属重扫。
 */
function upgradeToV6(db: DatabaseSync): void {
  const misattributed = db
    .prepare(
      `SELECT LOWER(k.session_id) AS session_id, MIN(k.agent_id) AS target_agent
       FROM usage k
       WHERE k.source = 'kettu'
         AND k.agent_id LIKE 'antigravity~%'
         AND k.session_id IS NOT NULL
         AND k.session_id != ''
         AND EXISTS (
           SELECT 1 FROM usage l
           WHERE l.source = 'log' AND l.agent_id = 'antigravity' AND LOWER(l.session_id) = LOWER(k.session_id)
         )
       GROUP BY LOWER(k.session_id)
       HAVING COUNT(DISTINCT k.agent_id) = 1`,
    )
    .all() as { session_id?: unknown; target_agent?: unknown }[]

  const affectedAgents = new Set<string>()
  if (misattributed.length > 0) {
    const moveRows = db.prepare(
      "UPDATE usage SET agent_id = ? WHERE source = 'log' AND agent_id = 'antigravity' AND LOWER(session_id) = ?",
    )
    for (const row of misattributed) {
      const sessionId = typeof row.session_id === 'string' ? row.session_id : ''
      const targetAgent = typeof row.target_agent === 'string' ? row.target_agent : ''
      if (!sessionId || !targetAgent) continue
      moveRows.run(targetAgent, sessionId)
      affectedAgents.add('antigravity')
      affectedAgents.add(targetAgent)
    }
  }

  if (affectedAgents.size > 0) {
    const deleteAgentBuckets = db.prepare(
      "DELETE FROM buckets WHERE source = 'log' AND agent_id = ?",
    )
    const rebuildAgentBuckets = db.prepare(`
      INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input,
        output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
      SELECT
        CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
             ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
        source,
        agent_id,
        model,
        COALESCE(project, ''),
        CASE WHEN cost IS NULL THEN 0 ELSE 1 END,
        COUNT(*),
        SUM(input),
        SUM(output),
        COALESCE(SUM(reasoning), 0),
        SUM(cache_read),
        SUM(cache_write),
        SUM(cache_write_1h),
        SUM(turn),
        COALESCE(SUM(cost), 0)
      FROM usage
      WHERE source = 'log' AND agent_id = ?
      GROUP BY
        CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
             ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
        source,
        agent_id,
        model,
        COALESCE(project, ''),
        CASE WHEN cost IS NULL THEN 0 ELSE 1 END
    `)
    for (const agentId of affectedAgents) {
      deleteAgentBuckets.run(agentId)
      rebuildAgentBuckets.run(agentId)
    }
  }

  db.exec("DELETE FROM cursors WHERE agent_id = 'antigravity' OR agent_id LIKE 'antigravity~%'")
}

/**
 * Version 7 (shipped briefly in v0.1.57) added gateway_requests, extra columns on usage
 * (provider, response_id, matched_gateway), and provider in buckets' primary key.
 * Version 8 drops gateway tables/rows and restores the clean schema while preserving all
 * kettu/log rows and rebuilding buckets (including rows previously deduped against gateway).
 */
function upgradeToV8(db: DatabaseSync): void {
  const hasTable = (name: string): boolean =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  const hasColumn = (table: string, column: string): boolean =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((info) => info.name === column)

  const needsGatewayCleanup =
    hasTable('gateway_requests') ||
    hasColumn('usage', 'provider') ||
    hasColumn('usage', 'response_id') ||
    hasColumn('usage', 'matched_gateway') ||
    hasColumn('buckets', 'provider')

  if (!needsGatewayCleanup) return

  db.exec(`
    DROP TABLE IF EXISTS gateway_requests;
    DELETE FROM cursors WHERE agent_id = 'gateway' OR id LIKE 'gateway:%';
    CREATE TABLE usage_v8 (
      key         TEXT PRIMARY KEY,
      source      TEXT NOT NULL,
      agent_id    TEXT NOT NULL,
      session_id  TEXT,
      project     TEXT,
      model       TEXT NOT NULL,
      at          INTEGER NOT NULL,
      input       INTEGER NOT NULL,
      output      INTEGER NOT NULL,
      reasoning   INTEGER,
      cache_read  INTEGER NOT NULL,
      cache_write INTEGER NOT NULL,
      cache_write_1h INTEGER NOT NULL,
      turn        INTEGER NOT NULL,
      cost        REAL
    ) STRICT, WITHOUT ROWID;
    INSERT INTO usage_v8 (key, source, agent_id, session_id, project, model, at, input, output,
      reasoning, cache_read, cache_write, cache_write_1h, turn, cost)
    SELECT key, source, agent_id, session_id, project, model, at, input, output,
      reasoning, cache_read, cache_write, cache_write_1h, turn, cost
    FROM usage
    WHERE source IN ('kettu', 'log');
    DROP TABLE usage;
    ALTER TABLE usage_v8 RENAME TO usage;
    CREATE INDEX usage_by_agent ON usage (source, agent_id);
    CREATE TABLE buckets_v8 (
      quarter     INTEGER NOT NULL,
      source      TEXT NOT NULL,
      agent_id    TEXT NOT NULL,
      model       TEXT NOT NULL,
      project     TEXT NOT NULL,
      reported    INTEGER NOT NULL DEFAULT 0,
      rows        INTEGER NOT NULL,
      input       INTEGER NOT NULL,
      output      INTEGER NOT NULL,
      reasoning   INTEGER NOT NULL,
      cache_read  INTEGER NOT NULL,
      cache_write INTEGER NOT NULL,
      cache_write_1h INTEGER NOT NULL,
      turns       INTEGER NOT NULL,
      cost        REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (quarter, source, agent_id, model, project, reported)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO buckets_v8 (quarter, source, agent_id, model, project, reported, rows, input,
      output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
    SELECT
      CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
           ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
      source,
      agent_id,
      model,
      COALESCE(project, ''),
      CASE WHEN cost IS NULL THEN 0 ELSE 1 END,
      COUNT(*),
      SUM(input),
      SUM(output),
      COALESCE(SUM(reasoning), 0),
      SUM(cache_read),
      SUM(cache_write),
      SUM(cache_write_1h),
      SUM(turn),
      COALESCE(SUM(cost), 0)
    FROM usage
    GROUP BY
      CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
           ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
      source,
      agent_id,
      model,
      COALESCE(project, ''),
      CASE WHEN cost IS NULL THEN 0 ELSE 1 END;
    DROP TABLE buckets;
    ALTER TABLE buckets_v8 RENAME TO buckets;
  `)
}

/**
 * Version 8 kept every cost in dollars and no provider's own price. Each stored row and bucket
 * stays as it is, in dollars; what the threads know better is read back later, as `upkeep` says.
 */
function upgradeToV9(db: DatabaseSync): void {
  const hasColumn = (table: string, column: string): boolean =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((info) => info.name === column)
  if (!hasColumn('usage', 'currency')) {
    db.exec("ALTER TABLE usage ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'")
  }
  if (!hasColumn('usage', 'saved')) db.exec('ALTER TABLE usage ADD COLUMN saved REAL')
  if (!hasColumn('buckets', 'currency')) {
    // SQLite cannot add a column to a primary key.
    db.exec(`
      ALTER TABLE buckets RENAME TO buckets_v8;
      ${BUCKETS}
      INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turns, cost)
      SELECT quarter, source, agent_id, model, project, reported, rows, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turns, cost
      FROM buckets_v8;
      DROP TABLE buckets_v8;
    `)
  }
  db.exec(BILLING)
  db.prepare('INSERT OR IGNORE INTO upkeep (task) VALUES (?)').run(TURN_COSTS)
}

/**
 * Kettu numbers its own upgrades 9 and 10, which are this app's 10 and 11. A file its version 10
 * wrote has the turns by model of upgrade 11 but not the currency of upgrade 9, which would add its
 * columns after them and leave them out of its copy of the buckets. Both tables are copied here to
 * the shape a new file has, with their turns by model; upgrade 9 then finds its columns there.
 */
function fromKettuV10(db: DatabaseSync): void {
  const hasColumn = (table: string, column: string): boolean =>
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((info) => info.name === column)
  if (hasColumn('usage', 'model_turn') && !hasColumn('usage', 'currency')) {
    const unknown = hasColumn('usage', 'usage_unknown') ? 'usage_unknown' : '0'
    // A renamed table keeps its indexes, whose names the copy needs.
    db.exec(`
      DROP INDEX IF EXISTS usage_by_agent;
      DROP INDEX IF EXISTS usage_claude_session;
      DROP INDEX IF EXISTS usage_kettu_session;
      ALTER TABLE usage RENAME TO usage_kettu;
      ${USAGE}
      INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost, model_turn, usage_unknown)
      SELECT key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost, model_turn, ${unknown}
      FROM usage_kettu;
      DROP TABLE usage_kettu;
      ${GAP_SCHEMA}
    `)
  }
  if (hasColumn('buckets', 'model_turns') && !hasColumn('buckets', 'currency')) {
    const unknown = hasColumn('buckets', 'unknown_requests') ? 'unknown_requests' : '0'
    db.exec(`
      ALTER TABLE buckets RENAME TO buckets_kettu;
      ${BUCKETS}
      ALTER TABLE buckets ADD COLUMN model_turns INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE buckets ADD COLUMN unknown_requests INTEGER NOT NULL DEFAULT 0;
      INSERT INTO buckets (quarter, source, agent_id, model, project, reported, rows, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turns, cost, model_turns, unknown_requests)
      SELECT quarter, source, agent_id, model, project, reported, rows, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turns, cost, model_turns, ${unknown}
      FROM buckets_kettu;
      DROP TABLE buckets_kettu;
    `)
  }
}

/**
 * Version 10 reads Claude Code's running totals, which earlier versions skipped: its logs are read
 * again from their start. The rows stay, since a session's log may be gone by now.
 */
function upgradeToV10(db: DatabaseSync): void {
  db.exec(`
    ${GAP_SCHEMA}
    DELETE FROM cursors WHERE agent_id = 'claude-code' OR agent_id LIKE 'claude-code~%';
    INSERT OR IGNORE INTO unsettled (session_id, agent_id)
      SELECT session_id, MIN(agent_id) FROM usage
      WHERE source = 'kettu' AND session_id IS NOT NULL
        AND (agent_id = 'claude-code' OR agent_id LIKE 'claude-code~%')
      GROUP BY session_id;
  `)
}

/**
 * Version 11 counts a turn for every model it used, not only the first one reported. The rows of a
 * turn share the start of their key, so the turns already recorded are filled in; a row whose key
 * does not tell its turn keeps what it had. Buckets are added to, not summed again.
 */
function upgradeToV11(db: DatabaseSync): void {
  for (const [table, column] of [
    ['usage', 'model_turn'],
    ['buckets', 'model_turns'],
  ]) {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(table!)
    if (columns.some((info) => info.name === column)) continue
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`)
  }
  db.exec(`
    UPDATE usage SET model_turn = turn WHERE turn <> 0;
    UPDATE buckets SET model_turns = turns WHERE turns <> 0;
  `)
  // What Kettu asked for itself has no turn, so its rows add up to none.
  const rows = db
    .prepare(
      `WITH recorded AS (
         SELECT *, substr(key, 1, length(key) - length(model)) AS turn_key FROM usage
         WHERE source = 'kettu' AND key GLOB 'ob:*'
           AND substr(key, length(key) - length(model)) = ':' || model
       )
       SELECT key, turn_key, model, agent_id, COALESCE(project, '') AS project, at, currency,
         CASE WHEN cost IS NULL THEN 0 WHEN saved IS NULL THEN 1 ELSE 2 END AS reported
       FROM recorded
       WHERE turn_key IN (
         SELECT turn_key FROM recorded GROUP BY turn_key HAVING COUNT(*) > 1 AND SUM(turn) = 1
       )
       ORDER BY turn_key, turn DESC, key`,
    )
    .all() as Row[]
  const mark = db.prepare('UPDATE usage SET model_turn = 1 WHERE key = ?')
  const count = db.prepare(`
    UPDATE buckets SET model_turns = model_turns + 1
    WHERE quarter = ? AND source = 'kettu' AND agent_id = ? AND model = ? AND project = ?
      AND reported = ? AND currency = ?`)
  let turn: SQLOutputValue | undefined
  const models = new Set<string>()
  for (const row of rows) {
    if (row.turn_key !== turn) models.clear()
    turn = row.turn_key
    // Older rows may name one model in two ways. The first row is the one already counted.
    const model = canonicalModel(String(row.model))
    if (!models.has(model) && models.size > 0) {
      mark.run(String(row.key))
      count.run(
        quarterOf(num(row.at)),
        String(row.agent_id),
        String(row.model),
        String(row.project),
        num(row.reported),
        String(row.currency),
      )
    }
    models.add(model)
  }
}

function upgradeToV12(db: DatabaseSync): void {
  upgradeUsageDbToV11(db)
  // The upstream rebuild groups all billed requests in dollars. Restore the billed buckets of
  // affected agents from their rows, keeping unknown requests in the unpriced bucket.
  const affected = db
    .prepare("SELECT DISTINCT agent_id FROM buckets WHERE source = 'log' AND unknown_requests > 0")
    .all()
  const remove = db.prepare(
    "DELETE FROM buckets WHERE source = 'log' AND agent_id = ? AND reported > 0",
  )
  const restore = db.prepare(`
    INSERT INTO buckets (quarter, source, agent_id, model, project, reported, currency, rows,
      input, output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost, saved, model_turns)
    SELECT CASE WHEN at >= 0 THEN CAST(at / ${QUARTER_MS} AS INTEGER)
                ELSE CAST((at - ${QUARTER_MS - 1}) / ${QUARTER_MS} AS INTEGER) END,
      source, agent_id, model, COALESCE(project, ''), CASE WHEN saved IS NULL THEN 1 ELSE 2 END,
      currency, COUNT(*), SUM(input), SUM(output), COALESCE(SUM(reasoning), 0), SUM(cache_read),
      SUM(cache_write), SUM(cache_write_1h), SUM(turn), SUM(cost), COALESCE(SUM(saved), 0), SUM(model_turn)
    FROM usage WHERE source = 'log' AND agent_id = ? AND cost IS NOT NULL AND usage_unknown = 0
    GROUP BY 1, 2, 3, 4, 5, 6, 7`)
  for (const row of affected) {
    remove.run(String(row.agent_id))
    restore.run(String(row.agent_id))
  }
}

/** The price list the queries join, in a temporary table of this connection. */
function fillPrices(db: DatabaseSync): Set<string> {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS prices (
    model TEXT PRIMARY KEY,
    input REAL NOT NULL,
    output REAL NOT NULL,
    cache_read REAL NOT NULL,
    cache_write REAL NOT NULL,
    cache_write_1h REAL
  )`)
  const insert = db.prepare(`
    INSERT OR REPLACE INTO temp.prices (model, input, output, cache_read, cache_write, cache_write_1h)
    VALUES (?, ?, ?, ?, ?, ?)`)
  const known = new Set<string>()
  for (const [model, price] of Object.entries(PRICES.models)) {
    known.add(model)
    insert.run(
      model,
      price.input,
      price.output,
      price.cacheRead,
      price.cacheWrite,
      price.cacheWrite1h ?? null,
    )
  }
  // Resolve stored variant model names (e.g. -medium, -high, -tiered-high, -preview) via priceFor.
  const storedModels = db.prepare('SELECT DISTINCT model FROM buckets').all() as Row[]
  for (const row of storedModels) {
    const model = String(row.model)
    if (!model || known.has(model)) continue
    known.add(model)
    const resolved = priceFor(model)
    if (!resolved) continue
    insert.run(
      model,
      resolved.input,
      resolved.output,
      resolved.cacheRead,
      resolved.cacheWrite,
      resolved.cacheWrite1h ?? null,
    )
  }
  return known
}

// SQLite's primary result codes, the low byte of node:sqlite's `errcode`.
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
// SQLite PRAGMA auto_vacuum value for INCREMENTAL mode.
const AUTO_VACUUM_INCREMENTAL = 2
// Bounded pages moved per incremental_vacuum step so worker queries stay responsive.
const INCREMENTAL_VACUUM_PAGES = 500
// Steady-state write cadence before checking whether accumulated freelist pages should be reclaimed.
const WRITE_RECLAIM_ROW_INTERVAL = 500
const WRITE_RECLAIM_MIN_FREELIST = 64

export type UsageDbStatus = 'ok' | 'created' | 'recovered' | 'newer' | 'unavailable'
export type UsageDbLog = (level: 'info' | 'warn' | 'error', message: string) => void

export interface UsageReclaimResult {
  autoVacuum: number
  before: number
  after: number
}

/** Which source counts for each agent; an agent left out counts nothing. */
export type SourceMap = Partial<Record<AgentId, UsageSource>>

export type DbSummary = Omit<UsageSummary, 'sources' | 'first' | 'agents' | 'projects'> & {
  projects: Omit<UsageSummary['projects'][number], 'scratch'>[]
}

/** Optional drill-down filters applied by `UsageDb.summary`. */
export interface DbSummaryFilter {
  /** Model id, matching rows stored under its aliases too, or '' for rows without a model. */
  model?: string
  /** Raw `buckets.project` values to include ('' stands for no project). */
  projects?: readonly string[]
}

/** Which quarter hours to read, by their number since the epoch, and of what. */
export interface BucketQuery {
  /** The first quarter hour. */
  from: number
  /** The first one after them. */
  to: number
  agentId?: AgentId
  source?: UsageSource
  /** Raw `buckets.project` values to include ('' stands for no project). */
  projects?: readonly string[]
  limit: number
}

/** The use of one model by one agent in one folder within a quarter hour. */
export interface BucketRow {
  quarter: number
  source: UsageSource
  agentId: AgentId
  model: string
  /** As it was stored; '' for none. */
  project: string
  requests: number
  turns: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  cacheWrite1h: number
  /** In USD; null when no price is known. */
  cost: number | null
}

export interface BucketPage {
  rows: BucketRow[]
  /** The quarter hour the next page starts at; null after the last. */
  next: number | null
}

/** What one agent's rows from one source hold, for Settings and the page's first day. */
export interface SourceStats {
  agentId: AgentId
  source: UsageSource
  /** Among the logs only what those gave, not the rows that stand in for Kettu's record. */
  rows: number
  first: number
  last: number
}

function resultCode(error: unknown): number | null {
  const errcode = (error as { errcode?: unknown } | null)?.errcode
  return typeof errcode === 'number' ? errcode & 0xff : null
}

const isCorrupt = (error: unknown): boolean => {
  const code = resultCode(error)
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB
}

type Row = Record<string, SQLOutputValue>

const num = (value: SQLOutputValue | undefined): number => Number(value ?? 0)
const quarterOf = (at: number): number => Math.floor(at / QUARTER_MS)
const QUARTERS_A_DAY = 96

/** A row's sums; `byModel` counts the turns that used its model, which other models may share. */
function parts(row: Row, byModel = false): TokenParts {
  const unknownRequests = num(row.unknown_requests)
  const sum: TokenParts = {
    input: num(row.input),
    output: num(row.output),
    reasoning: num(row.reasoning),
    cacheRead: num(row.cache_read),
    cacheWrite: num(row.cache_write),
    requests: num(row.requests),
    ...(unknownRequests > 0 ? { unknownRequests } : {}),
    turns: num(byModel ? row.model_turns : row.turns),
    // A sum over unpriced rows only is NULL: no model in it had a price.
    cost: row.cost === null || row.cost === undefined ? null : num(row.cost),
    unpricedTokens: num(row.unpriced_tokens),
    cacheSaved: num(row.cache_saved),
  }
  const currency = String(row.currency)
  if (currency === DOLLARS) return sum
  const billed = { currency, cost: num(row.billed), cacheSaved: num(row.billed_saved) }
  return { ...sum, currencies: [{ ...sum, ...billed, unpricedTokens: 0 }] }
}

/** A price matches a row's model by its name, or by the name without a stored trailing date. */
const PRICE_JOIN = `
  LEFT JOIN temp.prices AS p ON p.model = b.model
  LEFT JOIN temp.prices AS pd ON p.model IS NULL
    AND pd.model = CASE
      WHEN b.model GLOB '*-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
      THEN substr(b.model, 1, length(b.model) - 9)
    END`
const INPUT_PRICE = 'COALESCE(p.input, pd.input)'
const OUTPUT_PRICE = 'COALESCE(p.output, pd.output)'
const READ_PRICE = 'COALESCE(p.cache_read, pd.cache_read)'
const WRITE_PRICE = 'COALESCE(p.cache_write, pd.cache_write)'
const HOUR_PRICE = `COALESCE(p.cache_write_1h, pd.cache_write_1h, ${WRITE_PRICE})`
const PRICED = 'COALESCE(p.model, pd.model) IS NOT NULL'

const IN_DOLLARS = `b.currency = '${DOLLARS}'`

// `cost`, `unpriced_tokens` and `cache_saved` are in dollars, and take what was billed in another
// currency at its list price; `billed` and `billed_saved` are in the group's own currency.
const SUMS = `
  b.currency AS currency,
  SUM(b.rows) AS requests,
  SUM(b.unknown_requests) AS unknown_requests,
  SUM(b.turns) AS turns,
  SUM(b.model_turns) AS model_turns,
  SUM(b.input) AS input,
  SUM(b.output) AS output,
  SUM(b.reasoning) AS reasoning,
  SUM(b.cache_read) AS cache_read,
  SUM(b.cache_write) AS cache_write,
  SUM(CASE WHEN b.reported > 0 AND ${IN_DOLLARS} THEN b.cost
    WHEN ${PRICED} AND b.rows > 0 THEN
      b.input * ${INPUT_PRICE}
      + (b.output + b.reasoning) * ${OUTPUT_PRICE}
      + b.cache_read * ${READ_PRICE}
      + (b.cache_write - b.cache_write_1h) * ${WRITE_PRICE}
      + b.cache_write_1h * ${HOUR_PRICE}
    ELSE NULL END) AS cost,
  SUM(CASE WHEN (b.reported > 0 AND ${IN_DOLLARS}) OR ${PRICED} THEN 0
    ELSE b.input + b.output + b.reasoning + b.cache_read + b.cache_write END) AS unpriced_tokens,
  SUM(CASE WHEN b.reported = 2 AND ${IN_DOLLARS} THEN b.saved
    WHEN ${PRICED} THEN b.cache_read * (${INPUT_PRICE} - ${READ_PRICE})
    ELSE 0 END) AS cache_saved,
  SUM(b.cost) AS billed,
  SUM(b.saved) AS billed_saved`

const FILTER_WHERE = `
  WHERE b.quarter >= ? AND b.quarter < ?
    AND (? IS NULL OR b.model IN (SELECT value FROM json_each(?)))
    AND (? IS NULL OR b.project IN (SELECT value FROM json_each(?)))`

// Euclidean modulo into [0, 95] before dividing by 4 so negative quarters or UTC offsets stay in [0, 23].
const CLOCK_HOUR = `((((b.quarter + CAST(? AS INTEGER)) % ${QUARTERS_A_DAY}) + ${QUARTERS_A_DAY}) % ${QUARTERS_A_DAY}) / 4`

function prepareAll(db: DatabaseSync) {
  const sql = (text: string): StatementSync => db.prepare(text)
  const buckets = (text: string) => bucketQuery(db, text)
  const cursor = sql('SELECT * FROM cursors WHERE id = ?')
  // mtime_ns is past 2^53.
  cursor.setReadBigInts(true)
  return {
    cursor,
    codexOwner: sql(`
      SELECT agent_id FROM usage INDEXED BY usage_log_sessions
      WHERE source = 'log' AND session_id = ? AND (agent_id = 'codex' OR agent_id GLOB 'codex~*')
        AND key NOT GLOB '${HIDDEN_PREFIX}*'
      LIMIT 1`),
    row: sql('SELECT * FROM usage WHERE key = ?'),
    insertRow: sql(`
      INSERT INTO usage (key, source, agent_id, session_id, project, model, at, input, output,
        reasoning, cache_read, cache_write, cache_write_1h, turn, cost, currency, saved,
        model_turn, usage_unknown)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    updateRow: sql(`
      UPDATE usage SET agent_id = ?, session_id = ?, project = ?, model = ?, at = ?, input = ?, output = ?,
        reasoning = ?, cache_read = ?, cache_write = ?, cache_write_1h = ?, turn = ?, cost = ?,
        currency = ?, saved = ?, model_turn = ?, usage_unknown = ?
      WHERE key = ?`),
    markUnknown: sql('UPDATE usage SET usage_unknown = 1 WHERE key = ?'),
    addBucket: sql(`
      INSERT INTO buckets (quarter, source, agent_id, model, project, reported, currency, rows,
        input, output, reasoning, cache_read, cache_write, cache_write_1h, turns, cost, saved,
        model_turns, unknown_requests)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (quarter, source, agent_id, model, project, reported, currency) DO UPDATE SET
        rows = rows + excluded.rows,
        input = input + excluded.input,
        output = output + excluded.output,
        reasoning = reasoning + excluded.reasoning,
        cache_read = cache_read + excluded.cache_read,
        cache_write = cache_write + excluded.cache_write,
        cache_write_1h = cache_write_1h + excluded.cache_write_1h,
        turns = turns + excluded.turns,
        cost = cost + excluded.cost,
        saved = saved + excluded.saved,
        model_turns = model_turns + excluded.model_turns,
        unknown_requests = unknown_requests + excluded.unknown_requests`),
    dropEmptyBucket: sql(
      `DELETE FROM buckets
      WHERE quarter = ? AND source = ? AND agent_id = ? AND model = ? AND project = ? AND reported = ?
        AND currency = ? AND rows <= 0 AND unknown_requests <= 0`,
    ),
    turnPrice: sql(`
      SELECT currency, input, output, cache_read, cache_write FROM turn_prices
      WHERE session_id = ? AND model = ? AND from_at <= ? AND to_at >= ?
      ORDER BY from_at DESC LIMIT 1`),
    putTurnPrice: sql(`
      INSERT OR REPLACE INTO turn_prices
        (session_id, model, from_at, to_at, currency, input, output, cache_read, cache_write)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    deleteTurnPrices: sql('DELETE FROM turn_prices'),
    turnLogRows: sql(`
      SELECT * FROM usage INDEXED BY usage_log_sessions
      WHERE source = 'log' AND session_id = ? AND at BETWEEN ? AND ? AND model = ?`),
    upkeep: sql('SELECT 1 FROM upkeep WHERE task = ?'),
    endUpkeep: sql('DELETE FROM upkeep WHERE task = ?'),
    putPrice: sql(`
      INSERT OR REPLACE INTO temp.prices (model, input, output, cache_read, cache_write, cache_write_1h)
      VALUES (?, ?, ?, ?, ?, ?)`),
    putCursor: sql(`
      INSERT INTO cursors (id, agent_id, size, mtime_ns, offset, tail, state, seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        agent_id = excluded.agent_id,
        size = excluded.size,
        mtime_ns = excluded.mtime_ns,
        offset = excluded.offset,
        tail = excluded.tail,
        state = excluded.state,
        seen_at = excluded.seen_at`),
    dayBuckets: buckets(`
      SELECT b.quarter, b.agent_id, b.source, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      WHERE b.quarter >= ? AND b.quarter < ?
      GROUP BY b.quarter, b.agent_id, b.source, b.model, b.currency`),
    bucketPage: sql(`
      SELECT b.quarter, b.source, b.agent_id, b.model, b.project,
        SUM(b.cache_write_1h) AS cache_write_1h, ${SUMS}
      FROM buckets b ${PRICE_JOIN}
      WHERE b.quarter >= ? AND b.quarter < ?
        AND b.rows > 0
        AND (? IS NULL OR b.agent_id = ?)
        AND (? IS NULL OR b.source = ?)
        AND (? IS NULL OR b.project IN (SELECT value FROM json_each(?)))
      GROUP BY b.quarter, b.source, b.agent_id, b.model, b.project
      ORDER BY b.quarter, b.source, b.agent_id, b.model, b.project
      LIMIT ?`),
    filteredDayBuckets: buckets(`
      SELECT b.quarter, b.agent_id, b.source, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      ${FILTER_WHERE}
      GROUP BY b.quarter, b.agent_id, b.source, b.model, b.currency`),
    // The local hour each bucket began in: its quarter moved by the offset, normalized to [0, 23].
    clockBuckets: buckets(`
      SELECT ${CLOCK_HOUR} AS hour, b.agent_id, b.source, ${SUMS}
      FROM buckets b ${PRICE_JOIN}
      WHERE b.quarter >= ? AND b.quarter < ?
      GROUP BY hour, b.agent_id, b.source, b.currency`),
    filteredClockBuckets: buckets(`
      SELECT ${CLOCK_HOUR} AS hour, b.agent_id, b.source, ${SUMS}
      FROM buckets b ${PRICE_JOIN}
      ${FILTER_WHERE}
      GROUP BY hour, b.agent_id, b.source, b.currency`),
    modelBuckets: buckets(`
      SELECT b.agent_id, b.source, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      WHERE b.quarter >= ? AND b.quarter < ?
      GROUP BY b.agent_id, b.source, b.model, b.currency`),
    filteredModelBuckets: buckets(`
      SELECT b.agent_id, b.source, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      ${FILTER_WHERE}
      GROUP BY b.agent_id, b.source, b.model, b.currency`),
    projectBuckets: buckets(`
      SELECT b.agent_id, b.source, b.project, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      WHERE b.quarter >= ? AND b.quarter < ?
      GROUP BY b.agent_id, b.source, b.project, b.model, b.currency`),
    filteredProjectBuckets: buckets(`
      SELECT b.agent_id, b.source, b.project, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      ${FILTER_WHERE}
      GROUP BY b.agent_id, b.source, b.project, b.model, b.currency`),
    distinctProjects: sql('SELECT DISTINCT project FROM buckets'),
    totals: buckets(`
      SELECT b.agent_id, b.source, b.model, ${SUMS} FROM buckets b ${PRICE_JOIN}
      WHERE b.quarter >= ? AND b.quarter < ?
      GROUP BY b.agent_id, b.source, b.model, b.currency`),
    stats: sql(`
      SELECT agent_id, source, SUM(rows + unknown_requests) AS rows, MIN(quarter) AS first,
        MAX(quarter) AS last
      FROM buckets GROUP BY agent_id, source`),
    // 使用 `+source` 屏蔽二级索引 `usage_by_agent`，强制命中 WITHOUT ROWID 主键 `key` 范围 B-Tree 索引。
    sessionKettuRows: sql(`
      SELECT key, model, input, output, reasoning, cache_read, cache_write, cache_write_1h, cost,
        currency, saved
      FROM usage
      WHERE key >= ? AND key < ? AND +source = 'kettu'`),
    // 按指定 turnEntryId 列表下推到主键前缀范围查询，CROSS JOIN + `+u.source` 确保逐 turn 命中主键 B-Tree 索引。
    sessionKettuRowsByTurns: sql(`
      SELECT u.key, u.model, u.input, u.output, u.reasoning, u.cache_read, u.cache_write, u.cache_write_1h, u.cost,
        u.currency, u.saved
      FROM json_each(?) AS t
      CROSS JOIN usage AS u
      WHERE u.key >= ? || t.value || ':'
        AND u.key < ? || t.value || ';'
        AND +u.source = 'kettu'
        AND length(u.key) > length(?) + length(u.model) + 1
        AND substr(u.key, length(u.key) - length(u.model)) = ':' || u.model
        AND substr(u.key, length(?) + 1, length(u.key) - length(?) - length(u.model) - 1) = t.value`),
    moveRow: sql('UPDATE usage SET session_id = ? WHERE key = ?'),
    claudeRows: sql(`SELECT * FROM usage WHERE ${CLAUDE_KEYS} AND session_id = ?`),
    kettuRows: sql("SELECT * FROM usage WHERE source = 'kettu' AND session_id = ?"),
    // A row an agent's log gave, not one worked out beside it.
    logRow: sql(`
      SELECT 1 FROM usage WHERE source = 'log' AND agent_id = ?
        AND key NOT GLOB '${GAP_PREFIX}*' AND key NOT GLOB '${HIDDEN_PREFIX}*' LIMIT 1`),
    unlogged: unloggedRecord(db),
    hiddenRows: sql(`SELECT * FROM usage WHERE key GLOB '${HIDDEN_PREFIX}*'`),
    addKin: sql('INSERT OR IGNORE INTO kin (session_id, other) VALUES (?, ?)'),
    dropKin: sql('DELETE FROM kin WHERE session_id = ? AND other = ?'),
    kin: sql('SELECT other FROM kin WHERE session_id = ?'),
    unsettle: sql('INSERT OR IGNORE INTO unsettled (session_id, agent_id) VALUES (?, ?)'),
    unsettledAgents: sql('SELECT DISTINCT agent_id FROM unsettled'),
    unsettled: sql('SELECT session_id FROM unsettled WHERE agent_id = ? LIMIT ?'),
    settled: sql('DELETE FROM unsettled WHERE session_id = ?'),
    totalsOf: sql('SELECT * FROM totals WHERE session_id = ?'),
    putTotal: sql(`
      INSERT OR REPLACE INTO totals (session_id, seq, agent_id, project, at, until, start, base, models)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    closeTotals: sql('UPDATE totals SET until = ? WHERE session_id = ? AND until IS NULL'),
    dropTotals: sql('DELETE FROM totals WHERE session_id = ?'),
    deleteTotals: sql('DELETE FROM totals WHERE agent_id = ?'),
    unsettleRecord: sql(`
      INSERT OR IGNORE INTO unsettled (session_id, agent_id)
      SELECT DISTINCT session_id, agent_id FROM usage
      WHERE source = 'kettu' AND agent_id = ? AND session_id IS NOT NULL`),
    unsettleGaps: sql(`
      INSERT OR IGNORE INTO unsettled (session_id, agent_id)
      SELECT DISTINCT session_id, agent_id FROM usage
      WHERE ${CLAUDE_KEYS} AND key GLOB '${GAP_PREFIX}*'`),
    deleteRows: sql('DELETE FROM usage WHERE source = ? AND agent_id = ?'),
    deleteBuckets: sql('DELETE FROM buckets WHERE source = ? AND agent_id = ?'),
    deleteRow: sql('DELETE FROM usage WHERE key = ?'),
    deleteCursor: sql('DELETE FROM cursors WHERE id = ?'),
    deleteAgentCursor: sql('DELETE FROM cursors WHERE id = ? AND agent_id = ?'),
    harnessCursors: sql(
      'SELECT id, agent_id, state FROM cursors WHERE agent_id = ? OR agent_id LIKE ?',
    ),
    deleteCursors: sql('DELETE FROM cursors WHERE agent_id = ?'),
    // Codex rows move between owners, but codexCursorId prefixes each added account's
    // rollout name with "agentId:". A previous owner must reread that file even after a restart.
    deleteCodexCursors: sql(`
      WITH rollouts AS (
        SELECT id, agent_id,
          CASE WHEN agent_id = 'codex' THEN id ELSE substr(id, length(agent_id) + 2) END AS name
        FROM cursors WHERE agent_id IN (SELECT value FROM json_each(?))
      )
      DELETE FROM cursors WHERE id IN (
        SELECT id FROM rollouts WHERE name IN (SELECT name FROM rollouts WHERE agent_id = ?)
      )`),
    deleteSourceRows: sql('DELETE FROM usage WHERE source = ?'),
    deleteSourceBuckets: sql('DELETE FROM buckets WHERE source = ?'),
  }
}

type Statements = ReturnType<typeof prepareAll>

export class UsageDb {
  private db: DatabaseSync | null = null
  private sql: Statements | null = null
  private knownModels = new Set<string>()
  private writesSinceReclaim = 0
  status: UsageDbStatus = 'ok'

  private constructor(
    private readonly file: string,
    private readonly log: UsageDbLog,
    private readonly now: () => number,
  ) {}

  /** Opens the file, creating it, or moving a damaged one aside and starting empty. */
  static open(file: string, log: UsageDbLog, now: () => number = Date.now): UsageDb {
    const store = new UsageDb(file, log, now)
    mkdirSync(path.dirname(file), { recursive: true })
    try {
      store.connect()
    } catch (error) {
      if (!isCorrupt(error)) throw error
      store.recover(error)
    }
    return store
  }

  get open(): boolean {
    return this.db !== null
  }

  private connect(): void {
    const db = new DatabaseSync(this.file)
    try {
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
      if (version > SCHEMA_VERSION) {
        db.close()
        this.status = 'newer'
        this.log(
          'warn',
          `${path.basename(this.file)} has schema version ${version}, newer than this app understands (${SCHEMA_VERSION}); usage is neither read nor written this run`,
        )
        return
      }
      if (version === 0) {
        // auto_vacuum takes effect only before the first table exists.
        db.exec('PRAGMA auto_vacuum = INCREMENTAL')
        db.exec('PRAGMA journal_mode = WAL')
        db.exec(`BEGIN; ${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`)
        if (this.status === 'ok') this.status = 'created'
      } else if (version < SCHEMA_VERSION) {
        this.upgrade(db, version)
        this.reclaimDb(db)
      }
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
      this.knownModels = fillPrices(db)
      this.sql = prepareAll(db)
      this.db = db
    } catch (error) {
      try {
        db.close()
      } catch {
        // Closing a handle that failed to read anything can fail too; the first error matters.
      }
      throw error
    }
  }

  /** Brings an older file to `SCHEMA_VERSION` in one transaction. */
  private upgrade(db: DatabaseSync, from: number): void {
    const hasColumn = (table: string, column: string): boolean =>
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .some((info) => info.name === column)
    const hasTable = (name: string): boolean =>
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
      undefined
    transaction(db, () => {
      if (from === 1) db.exec(UPGRADE_1)
      if (from <= 2) db.exec(UPGRADE_2)
      if (from <= 3 && !hasColumn('usage', 'cost')) db.exec(UPGRADE_3)
      if (from <= 4) upgradeToV5(db)
      if (from <= 5) upgradeToV6(db)
      if (from <= 7) upgradeToV8(db)
      // Kettu numbers its own upgrades 9 and 10, which are this app's 10 and 11, so a file it wrote
      // may say 9 or 10 without this app's 9. From here each upgrade looks at what the file holds,
      // and one that finds all it adds there is not run again.
      const hasVersion12 =
        hasColumn('usage', 'usage_unknown') && hasColumn('buckets', 'unknown_requests')
      fromKettuV10(db)
      const hasVersion9 =
        hasColumn('usage', 'currency') &&
        hasColumn('usage', 'saved') &&
        hasColumn('buckets', 'currency') &&
        hasTable('turn_prices') &&
        hasTable('upkeep')
      if (!hasVersion9) upgradeToV9(db)
      // Replacing usage also drops its partial index, even if both billing tables survived.
      else db.exec(BILLING)
      if (!hasTable('totals')) upgradeToV10(db)
      if (!hasColumn('usage', 'model_turn')) upgradeToV11(db)
      if (!hasVersion12) upgradeToV12(db)
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    })
  }

  /** Moves the damaged file and its WAL aside, keeping them together, and starts empty. */
  private recover(error: unknown): void {
    try {
      this.close(false)
    } catch {
      // A damaged file may refuse to close cleanly; it is moved aside either way.
    }
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
    const target = `${this.file}.corrupt-${stamp}`
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(this.file + suffix)) renameSync(this.file + suffix, target + suffix)
    }
    this.log(
      'error',
      `${path.basename(this.file)} is damaged (${(error as Error).message}); it was moved to ${path.basename(target)} and usage starts empty`,
    )
    this.status = 'recovered'
    this.connect()
  }

  /** Runs `run`, turning damage into a fresh database; null while the database is not open. */
  private guard<T>(run: (sql: Statements, db: DatabaseSync) => T, fallback: T): T {
    const { sql, db } = this
    if (!sql || !db) return fallback
    try {
      return run(sql, db)
    } catch (error) {
      if (isCorrupt(error)) this.recover(error)
      throw error
    }
  }

  private transaction(db: DatabaseSync, run: () => void): void {
    transaction(db, run)
  }

  private bucket(sql: Statements, row: UsageRow, sign: 1 | -1): void {
    const quarter = quarterOf(row.at)
    // A key column cannot be null; '' stands for no project.
    const project = row.project ?? ''
    const unknown = row.usageUnknown === true
    const { cost, currency, saved } = billed(unknown ? {} : row)
    const reported = cost === null ? 0 : saved === null ? 1 : 2
    // Avoid -0, which node:sqlite binds as REAL and STRICT INTEGER columns reject.
    const delta = (value: number): number => (value === 0 ? 0 : sign * value)
    sql.addBucket.run(
      quarter,
      row.source,
      row.agentId,
      row.model,
      project,
      reported,
      currency,
      unknown ? 0 : sign,
      unknown ? 0 : delta(row.input),
      unknown ? 0 : delta(row.output),
      unknown ? 0 : delta(row.reasoning ?? 0),
      unknown ? 0 : delta(row.cacheRead),
      unknown ? 0 : delta(row.cacheWrite),
      unknown ? 0 : delta(row.cacheWrite1h),
      unknown ? 0 : delta(row.turn),
      unknown ? 0 : delta(cost ?? 0),
      unknown ? 0 : delta(saved ?? 0),
      unknown ? 0 : delta(row.modelTurn ?? row.turn),
      unknown ? sign : 0,
    )
    if (sign < 0) {
      sql.dropEmptyBucket.run(
        quarter,
        row.source,
        row.agentId,
        row.model,
        project,
        reported,
        currency,
      )
    }
  }

  /** Puts `next` in a stored row's place, and moves what it adds to its bucket. */
  private replace(sql: Statements, previous: UsageRow, next: UsageRow): void {
    const { cost, currency, saved } = billed(next)
    sql.updateRow.run(
      next.agentId,
      next.sessionId,
      next.project,
      next.model,
      next.at,
      next.input,
      next.output,
      next.reasoning,
      next.cacheRead,
      next.cacheWrite,
      next.cacheWrite1h,
      next.turn,
      cost,
      currency,
      saved,
      next.modelTurn ?? next.turn,
      next.usageUnknown ? 1 : 0,
      next.key,
    )
    this.bucket(sql, previous, -1)
    this.bucket(sql, next, 1)
  }

  /** A log row at the price its turn was billed at in Kettu, when it was one of a turn's. */
  private atTurnPrice(sql: Statements, row: UsageRow): UsageRow {
    if (row.source !== 'log' || !row.sessionId || !row.model) return row
    const price = sql.turnPrice.get(row.sessionId, row.model, row.at, row.at)
    if (!price) return row
    return {
      ...row,
      ...providerBill(row, {
        currency: String(price.currency),
        input: num(price.input),
        output: num(price.output),
        ...(price.cache_read === null ? {} : { cacheRead: num(price.cache_read) }),
        ...(price.cache_write === null ? {} : { cacheWrite: num(price.cache_write) }),
      }),
    }
  }

  /**
   * Keeps the provider's price a turn of Kettu's was billed at, and bills the turn's requests at
   * it that were read from the agent's log while it ran. Returns how many changed.
   */
  private keepTurnPrice(sql: Statements, turn: UsageRow): number {
    const { billing, sessionId, model, at } = turn
    if (!billing || !sessionId || !model) return 0
    const { from, price } = billing
    sql.putTurnPrice.run(
      sessionId,
      model,
      from,
      at,
      price.currency,
      price.input,
      price.output,
      price.cacheRead ?? null,
      price.cacheWrite ?? null,
    )
    let changed = 0
    for (const stored of sql.turnLogRows.all(sessionId, from, at, model)) {
      const row = fromRow(stored)
      this.replace(sql, row, this.atTurnPrice(sql, row))
      changed++
    }
    return changed
  }

  /** Every name `model`'s rows may be stored under; `knownModels` holds all stored names. */
  private storedNames(model: string): string[] {
    const canonical = canonicalModel(model)
    const names = [...this.knownModels].filter((name) => canonicalModel(name) === canonical)
    return [...new Set([model, canonical, ...names])]
  }

  private ensureModelPrice(sql: Statements, model: string): void {
    if (!model || this.knownModels.has(model)) return
    this.knownModels.add(model)
    const resolved = priceFor(model)
    if (!resolved) return
    sql.putPrice.run(
      model,
      resolved.input,
      resolved.output,
      resolved.cacheRead,
      resolved.cacheWrite,
      resolved.cacheWrite1h ?? null,
    )
  }

  private insert(sql: Statements, row: UsageRow): void {
    this.ensureModelPrice(sql, row.model)
    const { cost, currency, saved } = billed(row)
    sql.insertRow.run(
      row.key,
      row.source,
      row.agentId,
      row.sessionId,
      row.project,
      row.model,
      row.at,
      row.input,
      row.output,
      row.reasoning,
      row.cacheRead,
      row.cacheWrite,
      row.cacheWrite1h,
      row.turn,
      cost,
      currency,
      saved,
      row.modelTurn ?? row.turn,
      row.usageUnknown ? 1 : 0,
    )
    this.bucket(sql, row, 1)
  }

  private remove(sql: Statements, row: UsageRow): void {
    sql.deleteRow.run(row.key)
    this.bucket(sql, row, -1)
  }

  /** Marks a Claude Code session whose usage changed, so what its messages leave out is worked out again. */
  private unsettle(sql: Statements, row: UsageRow): void {
    if (!row.sessionId || harnessOf(row.agentId) !== 'claude-code' || isHiddenKey(row.key)) return
    sql.unsettle.run(row.sessionId, row.agentId)
  }

  /**
   * Keeps a message two logs hold, which a fork's copy makes, with the session it came from. Where
   * the copy does not say, the session it is missing from remembers which one has it.
   */
  private placeCopy(sql: Statements, stored: UsageRow, row: UsageRow): void {
    if (row.source !== 'log' || !row.sessionId || !stored.sessionId) return
    if (row.sessionId === stored.sessionId || harnessOf(row.agentId) !== 'claude-code') return
    if (row.copied) {
      sql.moveRow.run(row.sessionId, row.key)
      sql.dropKin.run(row.sessionId, stored.sessionId)
      this.unsettle(sql, stored)
    } else {
      sql.addKin.run(row.sessionId, stored.sessionId)
    }
    this.unsettle(sql, row)
  }

  private writeTotals(sql: Statements, read: SessionTotals): void {
    const { sessionId, agentId, project } = read
    if (read.whole) sql.dropTotals.run(sessionId)
    else if (read.next !== null) sql.closeTotals.run(read.next, sessionId)
    for (const total of read.totals) {
      sql.putTotal.run(
        sessionId,
        total.seq,
        agentId,
        project,
        total.at,
        total.until,
        total.start,
        total.base ? 1 : 0,
        JSON.stringify(total.models),
      )
    }
    sql.unsettle.run(sessionId, agentId)
  }

  /**
   * Stores rows, adding each new one to its bucket and moving a grown one by the difference, with
   * the running totals read beside them and the cursor they were read up to, in one transaction.
   * Returns how many rows changed.
   */
  write(
    rows: readonly UsageRow[],
    cursor: FileCursor | null = null,
    totals: SessionTotals | null = null,
  ): number {
    return this.guard((sql, db) => {
      let changed = 0
      this.transaction(db, () => {
        if (totals) this.writeTotals(sql, totals)
        const previousOwners = cursor ? new Set<AgentId>() : null
        for (const given of rows) {
          const row = this.atTurnPrice(sql, given)
          this.ensureModelPrice(sql, row.model)
          const stored = sql.row.get(row.key)
          if (!stored) {
            this.insert(sql, row)
            this.unsettle(sql, row)
            changed++
          } else {
            const previous = fromRow(stored)
            this.placeCopy(sql, previous, row)
            const agentId =
              previous.source === 'log' && row.source === 'log' ? row.agentId : previous.agentId
            const agentChanged = agentId !== previous.agentId
            if (agentChanged || keepsNewer(previous, { ...row, cost: billed(row).cost })) {
              if (agentChanged) previousOwners?.add(previous.agentId)
              this.unsettle(sql, row)
              const sessionId =
                row.copied || row.source !== 'log'
                  ? row.sessionId
                  : (previous.sessionId ?? row.sessionId)
              this.replace(sql, previous, { ...row, source: previous.source, agentId, sessionId })
              changed++
            }
          }
          changed += this.keepTurnPrice(sql, row)
        }
        for (const row of sql.unlogged.replacedBy(rows)) {
          this.remove(sql, fromRow(row))
          changed++
        }
        if (cursor) {
          // Drop the previous owner's cursor for this file so a future handoff rereads it cleanly.
          for (const previousOwner of previousOwners!) {
            const staleId = peerCursorId(cursor, previousOwner)
            if (staleId && staleId !== cursor.id) {
              sql.deleteAgentCursor.run(staleId, previousOwner)
            }
          }
          sql.putCursor.run(
            cursor.id,
            cursor.agentId,
            cursor.size,
            cursor.mtimeNs,
            cursor.offset,
            cursor.tail,
            cursor.state,
            this.now(),
          )
        }
      })
      if (changed > 0) {
        this.writesSinceReclaim += changed
        if (this.writesSinceReclaim >= WRITE_RECLAIM_ROW_INTERVAL) {
          this.writesSinceReclaim = 0
          const freelist = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0)
          if (freelist >= WRITE_RECLAIM_MIN_FREELIST) {
            this.reclaimDb(db)
          }
        }
      }
      return changed
    }, 0)
  }

  codexOwner(sessionId: string): AgentId | undefined {
    return this.guard(
      (sql) => sql.codexOwner.get(sessionId)?.agent_id as AgentId | undefined,
      undefined,
    )
  }

  cursor(id: string): FileCursor | null {
    return this.guard((sql) => {
      const row = sql.cursor.get(id)
      if (!row) return null
      return {
        id: String(row.id),
        agentId: String(row.agent_id) as AgentId,
        size: num(row.size),
        mtimeNs: BigInt(row.mtime_ns as bigint),
        offset: num(row.offset),
        tail: row.tail === null ? null : num(row.tail),
        state: row.state === null ? null : String(row.state),
      }
    }, null)
  }

  /** yuyu: The turns this app itself recorded in [from, to), by its own session ids. */
  ownTurns(from: number, to: number): OwnTurn[] {
    return this.guard(
      (_sql, db) =>
        db
          .prepare(
            `SELECT key, at FROM usage
             WHERE key >= 'ob:' AND key < 'ob;' AND turn = 1 AND at >= ? AND at < ?`,
          )
          .all(from, to)
          .map((row) => ({ sessionId: String(row.key).split(':', 2)[1]!, at: num(row.at) })),
      [],
    )
  }

  /** Distinct raw project paths stored in buckets ('' stands for no project). */
  projects(): string[] {
    return this.guard((sql) => sql.distinctProjects.all().map((row) => String(row.project)), [])
  }

  /**
   * The stored quarter hours of a range, oldest first. A page never ends inside one, so what it
   * holds of a quarter hour is all of it; it is larger than `limit` only when a single one is.
   */
  buckets(query: BucketQuery): BucketPage {
    const agentId = query.agentId ?? null
    const source = query.source ?? null
    const projects = query.projects ? JSON.stringify(query.projects) : null
    return this.guard(
      (sql) => {
        const read = (from: number, to: number, limit: number): BucketRow[] =>
          sql.bucketPage
            .all(from, to, agentId, agentId, source, source, projects, projects, limit)
            .map((row) => {
              const sums = parts(row)
              return {
                quarter: num(row.quarter),
                source: row.source === 'log' ? 'log' : 'kettu',
                agentId: String(row.agent_id) as AgentId,
                model: String(row.model),
                project: String(row.project),
                requests: sums.requests,
                turns: sums.turns,
                input: sums.input,
                output: sums.output,
                reasoning: sums.reasoning,
                cacheRead: sums.cacheRead,
                cacheWrite: sums.cacheWrite,
                cacheWrite1h: num(row.cache_write_1h),
                cost: sums.cost,
              }
            })
        const rows = read(query.from, query.to, query.limit + 1)
        if (rows.length <= query.limit) return { rows, next: null }
        const cut = rows[rows.length - 1]!.quarter
        const whole = rows.filter((row) => row.quarter < cut)
        if (whole.length > 0) return { rows: whole, next: cut }
        return { rows: read(cut, cut + 1, -1), next: cut + 1 < query.to ? cut + 1 : null }
      },
      { rows: [], next: null },
    )
  }

  /**
   * Sums per period and agent over `dayStarts`, local days or a day's hours (n periods take n + 1
   * ascending boundaries, each on a quarter hour), per model and per project over [from, to), and
   * with `clock`, per local hour of the day and agent over its range.
   */
  summary(
    dayStarts: readonly number[],
    from: number,
    to: number,
    sources: SourceMap,
    clock?: ClockRequest,
    filter?: DbSummaryFilter,
  ): DbSummary {
    return this.guard(
      (sql) => {
        if (filter?.projects !== undefined && filter.projects.length === 0) {
          return { days: [], clock: [], models: [], projects: [], pricesAsOf: PRICES.asOf }
        }
        const filtered =
          filter !== undefined && (filter.model !== undefined || filter.projects !== undefined)
        const modelFlag = filter?.model !== undefined ? 1 : null
        const modelsJson =
          filter?.model !== undefined ? JSON.stringify(this.storedNames(filter.model)) : null
        const projectsFlag = filter?.projects !== undefined ? 1 : null
        const projectsJson = filter?.projects !== undefined ? JSON.stringify(filter.projects) : null
        const filters = [modelFlag, modelsJson, projectsFlag, projectsJson]
        const queryDays = (a: number, b: number) =>
          filtered
            ? sql.filteredDayBuckets(sources, a, b, ...filters)
            : sql.dayBuckets(sources, a, b)
        const queryModels = (a: number, b: number) =>
          filtered
            ? sql.filteredModelBuckets(sources, a, b, ...filters)
            : sql.modelBuckets(sources, a, b)
        const queryProjects = (a: number, b: number) =>
          filtered
            ? sql.filteredProjectBuckets(sources, a, b, ...filters)
            : sql.projectBuckets(sources, a, b)
        const queryClock = (offsetQuarters: number, a: number, b: number) =>
          filtered
            ? sql.filteredClockBuckets(sources, offsetQuarters, a, b, ...filters)
            : sql.clockBuckets(sources, offsetQuarters, a, b)

        const byModel = filter?.model !== undefined
        const counts = (row: Row): boolean =>
          sources[String(row.agent_id) as AgentId] === String(row.source)
        const days = new Map<string, DayUsage>()
        if (dayStarts.length > 1) {
          const quarters = dayStarts.map(quarterOf)
          let day = 0
          const rows = queryDays(quarters[0]!, quarters[quarters.length - 1]!)
          // Rows come grouped, not ordered; sorting keeps the walk over the days forward only.
          rows.sort((a, b) => num(a.quarter) - num(b.quarter))
          for (const row of rows) {
            if (!counts(row)) continue
            const quarter = num(row.quarter)
            while (day < quarters.length - 2 && quarter >= quarters[day + 1]!) day++
            const agentId = String(row.agent_id) as AgentId
            const key = `${day}\n${agentId}`
            const sum = days.get(key)
            if (sum) addUsageParts(sum, parts(row, byModel))
            else days.set(key, { day, agentId, ...parts(row, byModel) })
          }
        }
        const models = new Map<string, ModelUsage>()
        for (const row of queryModels(quarterOf(from), quarterOf(to)).filter(counts)) {
          const agentId = String(row.agent_id) as AgentId
          const model = canonicalModel(String(row.model))
          const key = `${agentId}\n${model}`
          const sum = models.get(key)
          if (sum) addUsageParts(sum, parts(row, true))
          else models.set(key, { agentId, model, ...parts(row, true) })
        }
        const projects = new Map<string, Omit<DbSummary['projects'][number], 'scratch'>>()
        for (const row of queryProjects(quarterOf(from), quarterOf(to)).filter(counts)) {
          const agentId = String(row.agent_id) as AgentId
          const project = row.project === '' ? null : String(row.project)
          const key = `${agentId}\n${project ?? ''}`
          const sum = projects.get(key)
          if (sum) addUsageParts(sum, parts(row, byModel))
          else projects.set(key, { agentId, project, ...parts(row, byModel) })
        }
        const hours = new Map<string, HourUsage>()
        if (clock) {
          const end = quarterOf(clock.to)
          clock.zones.forEach((zone, i) => {
            const next = clock.zones[i + 1]
            const a = Math.max(quarterOf(clock.from), quarterOf(zone.from))
            const b = Math.min(end, next ? quarterOf(next.from) : end)
            if (a >= b) return
            for (const row of queryClock(zone.offset / 15, a, b)) {
              if (!counts(row)) continue
              const hour = num(row.hour)
              const agentId = String(row.agent_id) as AgentId
              const key = `${hour}\n${agentId}`
              const sum = hours.get(key)
              if (sum) addUsageParts(sum, parts(row, byModel))
              else hours.set(key, { hour, agentId, ...parts(row, byModel) })
            }
          })
        }
        return {
          days: [...days.values()],
          clock: [...hours.values()],
          models: [...models.values()],
          projects: [...projects.values()],
          pricesAsOf: PRICES.asOf,
        }
      },
      { days: [], clock: [], models: [], projects: [], pricesAsOf: PRICES.asOf },
    )
  }

  /** Each agent's sums over [from, to), for the counted sources. */
  totals(from: number, to: number, sources: SourceMap): (TokenParts & { agentId: AgentId })[] {
    return this.guard((sql) => {
      const agents = new Map<AgentId, TokenParts & { agentId: AgentId }>()
      for (const row of sql
        .totals(sources, quarterOf(from), quarterOf(to))
        .filter((row) => sources[String(row.agent_id) as AgentId] === String(row.source))) {
        const agentId = String(row.agent_id) as AgentId
        const sum = agents.get(agentId)
        if (sum) addUsageParts(sum, parts(row))
        else agents.set(agentId, { agentId, ...parts(row) })
      }
      return [...agents.values()]
    }, [])
  }

  stats(): SourceStats[] {
    return this.guard((sql) => {
      const shown = sql.unlogged.counts()
      return sql.stats.all().map((row) => ({
        agentId: String(row.agent_id) as AgentId,
        source: String(row.source) as UsageSource,
        rows: num(row.rows) - (row.source === 'log' ? (shown.get(String(row.agent_id)) ?? 0) : 0),
        first: num(row.first) * QUARTER_MS,
        last: (num(row.last) + 1) * QUARTER_MS,
      }))
    }, [])
  }

  /**
   * Returns per-turn usage breakdowns recorded by Kettu for one session, keyed by `turnEntryId`.
   * Uses a primary-key prefix range scan (`ob:<sessionId>:`) for fast hydration of legacy threads.
   * 传入可选 `turnEntryIds` 时在 SQL 层按对应主键范围精准裁剪，不传则保持全量查询行为。
   */
  sessionTurnUsage(sessionId: string, turnEntryIds?: readonly string[]): Record<string, TurnUsage> {
    if (!sessionId) return {}
    let wanted: Set<string> | null = null
    if (turnEntryIds !== undefined) {
      wanted = new Set<string>()
      for (const id of turnEntryIds) {
        if (id) wanted.add(id)
      }
      if (wanted.size === 0) return {}
    }
    return this.guard((sql) => {
      const from = `ob:${sessionId}:`
      const to = `ob:${sessionId};`
      const rows = wanted
        ? sql.sessionKettuRowsByTurns.all(JSON.stringify([...wanted]), from, from, from, from, from)
        : sql.sessionKettuRows.all(from, to)
      const byTurn = new Map<string, TurnCostRow[]>()
      for (const row of rows) {
        const key = String(row.key)
        const model = String(row.model)
        const turnEntryId = parseTurnEntryId(key, sessionId, model)
        if (!turnEntryId || (wanted && !wanted.has(turnEntryId))) continue
        const list = byTurn.get(turnEntryId) ?? []
        list.push({
          model,
          input: num(row.input),
          output: num(row.output),
          reasoning: row.reasoning === null ? null : num(row.reasoning),
          cacheRead: num(row.cache_read),
          cacheWrite: num(row.cache_write),
          cacheWrite1h: num(row.cache_write_1h),
          cost: row.cost === null ? null : num(row.cost),
          currency: String(row.currency),
          saved: row.saved === null ? null : num(row.saved),
        })
        byTurn.set(turnEntryId, list)
      }
      const result: Record<string, TurnUsage> = {}
      for (const [turnEntryId, turnRows] of byTurn) {
        const built = buildTurnUsage(turnRows)
        if (built) result[turnEntryId] = built
      }
      return result
    }, {})
  }

  /** Whether an upgrade left the costs stored in the threads to read back. */
  awaitsTurnCosts(): boolean {
    return this.guard((sql) => sql.upkeep.get(TURN_COSTS) !== undefined, false)
  }

  /**
   * Gives Kettu's rows the costs their threads stored, and with `last` ends that upkeep. A row
   * that has a cost or other tokens keeps what it has, so doing it again changes nothing.
   */
  restoreTurnCosts(costs: readonly StoredCost[], last: boolean): number {
    return this.guard((sql, db) => {
      let changed = 0
      this.transaction(db, () => {
        for (const { key, ...stored } of costs) {
          const found = sql.row.get(key)
          const row = found && fromRow(found)
          if (!row || row.source !== 'kettu' || row.cost !== null || stored.cost < 0) continue
          if (
            row.input !== stored.input ||
            row.output !== stored.output ||
            row.cacheRead !== stored.cacheRead ||
            row.cacheWrite !== stored.cacheWrite
          )
            continue
          this.replace(sql, row, { ...row, cost: stored.cost, currency: stored.currency })
          changed++
        }
        if (last) sql.endUpkeep.run(TURN_COSTS)
      })
      return changed
    }, 0)
  }

  /**
   * Returns aggregated Kettu-recorded usage for an Antigravity subagent stored under
   * `ob-sub:<agentId>:<acpSessionId>:` keys, enabling cost estimation in `sessions.usages()`.
   */
  subagentTurnUsage(agentId: AgentId, acpSessionId: string): TurnUsage | null {
    const norm = acpSessionId.trim().toLowerCase()
    if (!agentId || !norm) return null
    return this.guard((sql) => {
      const from = `ob-sub:${agentId}:${norm}:`
      const to = `ob-sub:${agentId}:${norm};`
      const rows = sql.sessionKettuRows.all(from, to)
      if (rows.length === 0) return null
      return buildTurnUsage(
        rows.map((row) => ({
          model: String(row.model),
          input: num(row.input),
          output: num(row.output),
          reasoning: row.reasoning === null ? null : num(row.reasoning),
          cacheRead: num(row.cache_read),
          cacheWrite: num(row.cache_write),
          cacheWrite1h: num(row.cache_write_1h),
          cost: row.cost === null || row.cost === undefined ? null : num(row.cost),
        })),
      )
    }, null)
  }

  /**
   * Works out what the messages of up to `limit` changed sessions leave out of their usage, and
   * brings the rows that hold it up to date. Returns how many rows changed and whether more
   * sessions wait. An agent no log was read for is left alone: Kettu's own record counts for it.
   */
  settle(limit: number): { changed: number; more: boolean } {
    return this.guard(
      (sql, db) => {
        let changed = 0
        let done = 0
        this.transaction(db, () => {
          for (const { agent_id } of sql.unsettledAgents.all()) {
            if (done >= limit) break
            const agentId = String(agent_id) as AgentId
            if (!sql.logRow.get(agentId)) continue
            for (const { session_id } of sql.unsettled.all(agentId, limit - done)) {
              changed += this.settleSession(sql, String(session_id), agentId)
              sql.settled.run(String(session_id))
              done++
            }
          }
        })
        return { changed, more: done >= limit }
      },
      { changed: 0, more: false },
    )
  }

  private settleSession(sql: Statements, sessionId: string, agentId: AgentId): number {
    const stored = new Map<string, UsageRow>()
    const messages: UsageRow[] = []
    for (const row of sql.claudeRows.all(sessionId).map(fromRow)) {
      if (row.key.startsWith(GAP_PREFIX)) stored.set(row.key, row)
      else messages.push(row)
    }
    const kin = sql.kin.all(sessionId).map((row) => String(row.other))
    for (const other of kin) {
      for (const row of sql.claudeRows.all(other).map(fromRow)) {
        if (!row.key.startsWith(GAP_PREFIX)) messages.push(row)
      }
    }
    let changed = 0
    const detectedUnknown = detectSessionUnknownUsage(messages)
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!
      if (msg.usageUnknown || !detectedUnknown.has(msg.key)) continue
      const next: UsageRow = { ...msg, usageUnknown: true }
      sql.markUnknown.run(msg.key)
      this.bucket(sql, msg, -1)
      this.bucket(sql, next, 1)
      messages[i] = next
      changed++
    }
    const totals = sql.totalsOf.all(sessionId)
    const session: SessionUsage = {
      sessionId,
      messages,
      turns: sql.kettuRows
        .all(sessionId)
        .map(fromRow)
        .filter((row) => harnessOf(row.agentId) === 'claude-code' && !isHiddenKey(row.key)),
      agentId: totals[0] ? (String(totals[0].agent_id) as AgentId) : agentId,
      project: totals[0]?.project ? String(totals[0].project) : null,
      totals: totals.map((row): RunningTotal => ({
        seq: num(row.seq),
        at: num(row.at),
        until: row.until === null ? null : num(row.until),
        start: row.start === null ? null : num(row.start),
        base: num(row.base) === 1,
        models: JSON.parse(String(row.models)) as ModelTotal[],
      })),
      shared: kin.length > 0,
    }
    for (const gap of sessionGaps(session)) {
      // What the messages leave out was billed as they were, at their turn's price when it had one.
      const row = this.atTurnPrice(sql, gap)
      const old = stored.get(row.key)
      stored.delete(row.key)
      if (old && sameUsage(old, row)) continue
      if (old) this.remove(sql, old)
      this.insert(sql, row)
      changed++
    }
    for (const row of stored.values()) {
      this.remove(sql, row)
      changed++
    }
    return changed
  }

  /**
   * Shows what Kettu recorded of an agent among its logs, where those do not hold it, as the record
   * says it by now. Returns how many rows changed.
   */
  settleUnlogged(agentId: AgentId): number {
    return this.guard((sql, db) => {
      const { wanted, shown } = sql.unlogged.of(agentId)
      const missing = new Map<string, UsageRow>()
      for (const recorded of wanted) {
        const key = `${HIDDEN_PREFIX}${recorded}`
        const row = fromRow(sql.row.get(recorded)!)
        // A log names its session in lower case, and finds the row to replace by that name.
        const sessionId = row.sessionId && row.sessionId.toLowerCase()
        missing.set(key, { ...row, key, source: 'log', sessionId, turn: 0, modelTurn: 0 })
      }
      const stale: UsageRow[] = []
      for (const row of shown.map(fromRow)) {
        const next = missing.get(row.key)
        if (next && sameUsage(row, next)) missing.delete(row.key)
        else stale.push(row)
      }
      const changed = missing.size + stale.length
      if (changed === 0) return 0
      this.transaction(db, () => {
        for (const row of stale) this.remove(sql, row)
        for (const row of missing.values()) this.insert(sql, row)
      })
      return changed
    }, 0)
  }

  /** Forget only accounts the reader still covers. Removed accounts keep their history. */
  removeLogs(agentId: AgentId, removal: LogRemoval = {}): void {
    this.guard((sql, db) => {
      let deleted = 0
      this.transaction(db, () => {
        for (const id of removal.accounts ?? [agentId]) {
          deleted += Number(sql.deleteRows.run('log', id).changes ?? 0)
          deleted += Number(sql.deleteBuckets.run('log', id).changes ?? 0)
          const peers = removal.codexPeers
          const cursors =
            harnessOf(id) === 'codex' && peers?.length
              ? sql.deleteCodexCursors.run(JSON.stringify([id, ...peers]), id)
              : sql.deleteCursors.run(id)
          deleted += Number(cursors.changes ?? 0)
          sql.deleteTotals.run(id)
          if (harnessOf(id) === 'claude-code') sql.unsettleRecord.run(id)
        }
      })
      if (deleted > 0) this.reclaimDb(db)
    }, undefined)
  }

  /** The files a harness has read, its added instances' included. */
  cursorsOf(harness: string): { id: string; agentId: AgentId; state: string | null }[] {
    return this.guard(
      (sql) =>
        sql.harnessCursors.all(harness, `${harness}~%`).map((row) => ({
          id: String(row.id),
          agentId: String(row.agent_id) as AgentId,
          state: row.state === null ? null : String(row.state),
        })),
      [],
    )
  }

  /**
   * Removes the rows an agent stored from `files`, which belong to another now, and returns how
   * many. A row can stand for a request copied into a file the agent keeps, so all its files but
   * the `unread` ones are read again, which restores such a row.
   */
  releaseLogs(
    agentId: AgentId,
    files: readonly string[],
    keys: Iterable<string>,
    unread: ReadonlySet<string>,
  ): number {
    return this.guard((sql, db) => {
      let removed = 0
      this.transaction(db, () => {
        for (const key of keys) {
          const stored = sql.row.get(key)
          if (!stored) continue
          const row = fromRow(stored)
          if (row.source !== 'log' || row.agentId !== agentId) continue
          sql.deleteRow.run(key)
          this.bucket(sql, row, -1)
          removed++
        }
        const again = removed > 0 ? this.cursorsOf(agentId) : []
        for (const cursor of again) {
          if (cursor.agentId === agentId && !unread.has(cursor.id)) sql.deleteCursor.run(cursor.id)
        }
        for (const file of files) sql.deleteCursor.run(file)
      })
      return removed
    }, 0)
  }

  /** Deletes Kettu's own record and the prices it kept; the imported logs stay. */
  clearRecord(): void {
    this.guard((sql, db) => {
      let deleted = 0
      this.transaction(db, () => {
        // What was worked out from the record goes with it.
        sql.unsettleGaps.run()
        for (const row of sql.hiddenRows.all().map(fromRow)) this.remove(sql, row)
        deleted += Number(sql.deleteSourceRows.run('kettu').changes ?? 0)
        deleted += Number(sql.deleteSourceBuckets.run('kettu').changes ?? 0)
        deleted += Number(sql.deleteTurnPrices.run().changes ?? 0)
      })
      if (deleted > 0) this.reclaimDb(db)
    }, undefined)
  }

  /**
   * Reclaims up to `pages` freelist pages incrementally when `auto_vacuum = INCREMENTAL` (2),
   * returning the auto_vacuum mode and freelist page counts before and after.
   */
  reclaim(pages = INCREMENTAL_VACUUM_PAGES): UsageReclaimResult {
    const noop: UsageReclaimResult = { autoVacuum: 0, before: 0, after: 0 }
    return this.guard((_sql, db) => this.reclaimDb(db, pages), noop)
  }

  /** Runs a non-blocking passive WAL checkpoint so reclaimed pages can truncate on disk. */
  checkpointPassive(): void {
    this.guard((_sql, db) => {
      db.exec('PRAGMA wal_checkpoint(PASSIVE)')
    }, undefined)
  }

  /** Folds the WAL into the file once it is over `minBytes`; false when a reader is in the way. */
  foldWal(minBytes?: number): boolean {
    return this.guard((_sql, db) => foldWal(db, this.file, minBytes), true)
  }

  /** Reads SQLite page and auto_vacuum metrics for diagnostics and tests. */
  pragmas(): { autoVacuum: number; pageCount: number; freelistCount: number } {
    return this.guard(
      (_sql, db) => ({
        autoVacuum: Number(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum ?? 0),
        pageCount: Number(db.prepare('PRAGMA page_count').get()?.page_count ?? 0),
        freelistCount: Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0),
      }),
      { autoVacuum: 0, pageCount: 0, freelistCount: 0 },
    )
  }

  private reclaimDb(db: DatabaseSync, pages = INCREMENTAL_VACUUM_PAGES): UsageReclaimResult {
    const autoVacuum = Number(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum ?? 0)
    const before = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0)
    if (autoVacuum !== AUTO_VACUUM_INCREMENTAL || before <= 0) {
      return { autoVacuum, before, after: before }
    }
    const count = Math.max(1, Math.trunc(pages))
    db.exec(`PRAGMA incremental_vacuum(${count})`)
    const after = Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count ?? 0)
    return { autoVacuum, before, after }
  }

  /** Releases unused SQLite page cache memory while idle; safe no-op if closed. */
  shrinkMemory(): void {
    if (!this.db) return
    try {
      this.db.exec('PRAGMA shrink_memory')
    } catch {
      // Ignore closed or unavailable handles during idle memory shrink.
    }
  }

  close(checkpoint = true): void {
    const db = this.db
    this.db = null
    this.sql = null
    if (!db) return
    try {
      if (checkpoint) {
        this.reclaimDb(db)
        foldWalToClose(db)
      }
    } finally {
      db.close()
    }
  }
}

/** A row's confirmed cost as it is stored, in dollars while it has none. */
function billed(row: Pick<UsageRow, 'cost' | 'currency' | 'saved'>): {
  cost: number | null
  currency: string
  saved: number | null
} {
  const { cost, currency = DOLLARS, saved } = row
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
    return { cost: null, currency: DOLLARS, saved: null }
  }
  return {
    cost,
    currency,
    saved: typeof saved === 'number' && Number.isFinite(saved) ? saved : null,
  }
}

/** Whether a worked-out row still says the same, at the same price. */
function sameUsage(a: UsageRow, b: UsageRow): boolean {
  const [billedA, billedB] = [billed(a), billed(b)]
  return (
    a.at === b.at &&
    a.agentId === b.agentId &&
    a.sessionId === b.sessionId &&
    a.project === b.project &&
    a.model === b.model &&
    a.input === b.input &&
    a.output === b.output &&
    a.reasoning === b.reasoning &&
    a.cacheRead === b.cacheRead &&
    a.cacheWrite === b.cacheWrite &&
    a.cacheWrite1h === b.cacheWrite1h &&
    Boolean(a.usageUnknown) === Boolean(b.usageUnknown) &&
    billedA.cost === billedB.cost &&
    billedA.currency === billedB.currency &&
    billedA.saved === billedB.saved
  )
}

function fromRow(row: Row): UsageRow {
  return {
    key: String(row.key),
    source: String(row.source) as UsageSource,
    agentId: String(row.agent_id) as AgentId,
    sessionId: row.session_id === null ? null : String(row.session_id),
    project: row.project === null ? null : String(row.project),
    model: String(row.model),
    at: num(row.at),
    input: num(row.input),
    output: num(row.output),
    reasoning: row.reasoning === null ? null : num(row.reasoning),
    cacheRead: num(row.cache_read),
    cacheWrite: num(row.cache_write),
    cacheWrite1h: num(row.cache_write_1h),
    turn: num(row.turn),
    modelTurn: num(row.model_turn),
    cost: row.cost === null ? null : num(row.cost),
    currency: String(row.currency),
    saved: row.saved === null ? null : num(row.saved),
    ...(num(row.usage_unknown) === 1 ? { usageUnknown: true } : {}),
  }
}

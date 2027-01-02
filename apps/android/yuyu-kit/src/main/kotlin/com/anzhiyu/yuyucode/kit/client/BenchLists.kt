package com.anzhiyu.yuyucode.kit.client

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Synthetic Home (20 projects, 300 sessions) and Inbox (200 items) fixtures for macrobenchmarks.
 * Only loaded when `kettu_bench` and `kettu_bench_lists` are set on Debug/bench builds.
 */
object BenchLists {
    const val PROJECT_COUNT = 20
    const val SESSIONS_PER_PROJECT = 15
    const val INBOX_COUNT = 200
    const val FIRST_INBOX_SENDER = "Bench Sender 1"

    private val PROJECT_NAMES = listOf(
        "habit-tracker", "atlas-api", "billing-core", "cache-proxy", "design-system",
        "edge-router", "feature-flags", "graph-engine", "identity-hub", "job-runner",
        "kettu-bridge", "log-pipeline", "metrics-ui", "notify-hub", "order-flow",
        "payment-sdk", "query-planner", "relay-mesh", "search-index", "telemetry-kit",
    )

    private val SESSION_TITLES = listOf(
        "Refactor retry backoff and jitter policy",
        "Investigate slow query plan on weekly rollup",
        "Add streaming parser for chunked tool output",
        "Tighten lock timeout on background sync",
        "Migrate token refresh to single-flight cache",
        "Fix flaky race in reconnect state machine",
        "Trim memory retention in long scroll sessions",
        "Audit schema migration for empty snapshots",
        "Split integration suite into parallel shards",
        "Profile JSON decoding on large session lists",
        "Clean up stale worktree branches after merge",
        "Improve diff hunk alignment for wide lines",
        "Add structured metrics for cold start phases",
        "Validate webhook signature on rotated keys",
        "Support incremental index rebuild on startup",
    )

    private val BRANCHES = listOf(
        "main", "dev", "feat/perf-scroll", "fix/retry-backoff", "chore/deps-update",
    )

    private val TOOL_KINDS = listOf("edit", "execute", "search", "read")

    private val INBOX_TITLES = listOf(
        "Approve rollout for",
        "Confirm schema migration in",
        "Review default config picked for",
        "Integration check failed in",
        "Completed nightly audit for",
    )

    private fun projectPath(index: Int): String = "/Users/me/Dev/${PROJECT_NAMES[index]}"

    /** 20 projects; index 0 matches BenchThread's projectPath. */
    fun projects(now: Double): List<JsonObject> = List(PROJECT_COUNT) { idx ->
        buildJsonObject {
            put("path", projectPath(idx))
            put("name", PROJECT_NAMES[idx])
            put("missing", false)
            put("lastOpenedAt", now - idx * 1_800_000.0)
        }
    }

    /** 300 sessions (20 projects x 15 sessions), including BenchThread at project 0 slot 0. */
    fun sessions(now: Double): List<JsonObject> = buildList(PROJECT_COUNT * SESSIONS_PER_PROJECT) {
        for (p in 0 until PROJECT_COUNT) {
            val path = projectPath(p)
            val projName = PROJECT_NAMES[p]
            for (s in 0 until SESSIONS_PER_PROJECT) {
                if (p == 0 && s == 0) {
                    add(BenchThread.summary(now))
                    continue
                }
                val globalIdx = p * SESSIONS_PER_PROJECT + s
                val isRunning = s == 0
                val isUnread = s in 1..3
                val isFailed = s == 4
                val ageMs = when {
                    isRunning -> (p + 1) * 30_000.0
                    s <= 3 -> (globalIdx + 1) * 180_000.0
                    s <= 8 -> 86_400_000.0 + globalIdx * 300_000.0
                    else -> 86_400_000.0 * (2 + (s % 12)) + p * 600_000.0
                }
                val updatedAt = now - ageMs
                val createdAt = updatedAt - 1_200_000.0
                val agentId = if (globalIdx % 3 == 0) "codex" else "claude-code"
                val model = if (agentId == "codex") "gpt-5.3-codex" else "claude-sonnet-4-6"
                add(
                    buildJsonObject {
                        put("id", "bench-sess-$p-$s")
                        put("agentId", agentId)
                        put("projectPath", path)
                        put("scratch", false)
                        put("title", "${SESSION_TITLES[(p + s) % SESSION_TITLES.size]} ($projName #$s)")
                        put("status", when {
                            isRunning -> "running"
                            isFailed -> "failed"
                            else -> "ready"
                        })
                        put("attention", if (isUnread) "unread" else "none")
                        put("permissionCount", 0)
                        put("createdAt", createdAt)
                        put("updatedAt", updatedAt)
                        put("origin", "user")
                        put("branch", BRANCHES[(p + s) % BRANCHES.size])
                        put("model", model)
                        if (isRunning) {
                            put("turnStartedAt", now - (p + 1) * 20_000.0)
                            put("activity", buildJsonObject {
                                put("entryId", "act-$p-$s")
                                put("toolKind", TOOL_KINDS[p % TOOL_KINDS.size])
                                put("title", "Edit src/$projName/handler.kt")
                                put("detail", "Updating batch processor in $projName")
                                put("startedAt", now - (p + 1) * 5_000.0)
                            })
                        } else if (isFailed) {
                            put("lastTurn", buildJsonObject {
                                put("reason", "failed")
                                put("endedAt", updatedAt)
                                put("error", "Test shard exited with code 1")
                            })
                        } else {
                            put("lastTurn", buildJsonObject {
                                put("reason", "end_turn")
                                put("endedAt", updatedAt)
                            })
                        }
                    },
                )
            }
        }
    }

    /** 200 distinct-sender inbox items: 30 hand_off (Needs you), 70 unread notices, 100 read notices. */
    fun inbox(now: Double): JsonObject {
        val items = List(INBOX_COUNT) { i ->
            val projIdx = i % PROJECT_COUNT
            val projName = PROJECT_NAMES[projIdx]
            val projPath = projectPath(projIdx)
            val agentId = if (i % 3 == 0) "codex" else "claude-code"
            val agentName = if (agentId == "codex") "Codex" else "Claude Code"
            val createdAt = now - (i + 1) * 90_000.0
            val updatedAt = createdAt + 15_000.0
            val kind = when {
                i < 30 -> "hand_off"
                i < 60 -> "default_chosen"
                i < 80 -> "failed"
                else -> "report"
            }
            val renderKind = when (kind) {
                "hand_off" -> "question"
                "default_chosen" -> "pick"
                "failed" -> "question"
                else -> "report"
            }
            val unread = i < 100
            val status = if (i < 100) "open" else "done"
            val prefix = when (kind) {
                "hand_off" -> INBOX_TITLES[0]
                "default_chosen" -> INBOX_TITLES[2]
                "failed" -> INBOX_TITLES[3]
                else -> if (i % 2 == 0) INBOX_TITLES[4] else INBOX_TITLES[1]
            }
            buildJsonObject {
                put("id", "bench-inbox-${i + 1}")
                put("sessionId", "bench-inbox-sess-${i + 1}")
                put("projectPath", projPath)
                put("agentId", agentId)
                put("agentName", agentName)
                put("kind", kind)
                put("renderKind", renderKind)
                put("title", "$prefix $projName #${i + 1}")
                put("context", "Automated check for $projName batch #${i + 1} completed with 14 changed files.")
                put("taskTitle", "Bench Sender ${i + 1}")
                put("createdAt", createdAt)
                put("updatedAt", updatedAt)
                put("unread", unread)
                put("status", status)
                put("sender", buildJsonObject {
                    put("kind", "session")
                    put("id", "bench-inbox-sess-${i + 1}")
                })
                if (kind == "failed") {
                    put("notDone", "Command exited with status 1 during smoke verification")
                }
                if (kind == "default_chosen") {
                    put("options", buildJsonArray {
                        add(buildJsonObject {
                            put("id", "opt-a")
                            put("title", "Keep existing cache format")
                            put("recommended", true)
                        })
                        add(buildJsonObject {
                            put("id", "opt-b")
                            put("title", "Rebuild index from scratch")
                            put("recommended", false)
                        })
                    })
                }
                if (status == "done") {
                    put("done", buildJsonObject {
                        put("answer", "approve")
                        put("at", updatedAt)
                        put("label", "Reviewed")
                    })
                }
            }
        }
        return buildJsonObject {
            put("items", JsonArray(items))
            put("muted", JsonArray(emptyList()))
        }
    }
}

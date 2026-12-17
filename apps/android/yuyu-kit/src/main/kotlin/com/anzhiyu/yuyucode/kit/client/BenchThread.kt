package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * A long thread made up for the benches, with no real data: 99 finished turns and the start of a
 * running one, 20 entries a turn, most of them tool calls, each turn ending on a reply long with
 * code, a table and maths. [stream] writes the rest of the running turn at an agent's pace. The
 * iPhone app's bench thread is the same, so the two compare.
 */
object BenchThread {
    const val SESSION_ID = "bench-thread"
    const val TITLE = "Add a --json flag to the report command"
    private const val PROJECT = "/Users/me/Dev/habit-tracker"
    private const val TURNS = 100

    /** The running turn's entries the snapshot holds: the message, the thought and 8 steps. */
    private const val STARTED = 10

    /** Patches the host sends after [pauseMs]. */
    class Batch(val pauseMs: Long, val patches: List<JsonObject>)

    fun summary(now: Double): JsonObject = buildJsonObject {
        put("id", SESSION_ID)
        put("agentId", "claude-code")
        put("projectPath", PROJECT)
        put("title", TITLE)
        put("status", "running")
        put("attention", "none")
        put("permissionCount", 0)
        put("createdAt", now - TURNS * 300_000.0)
        put("updatedAt", now)
        put("origin", "user")
        put("branch", "feat/report-json")
        put("model", "claude-sonnet-4-6")
        put("turnStartedAt", now - 60_000.0)
    }

    fun snapshot(now: Double): JsonObject = buildJsonObject {
        put("session", buildJsonObject {
            put("id", SESSION_ID)
            put("agentId", "claude-code")
            put("projectPath", PROJECT)
            put("status", "running")
            put("title", TITLE)
            put("turnStartedAt", now - 60_000.0)
            put("createdAt", now - TURNS * 300_000.0)
            put("updatedAt", now)
            put("origin", "user")
            put("queue", JsonArray(emptyList()))
            put("queuePaused", false)
        })
        put("entries", JsonArray(entries(now)))
        put("seq", 0)
    }

    /** About 2,000 entries, oldest first. */
    fun entries(now: Double): List<JsonObject> = buildList {
        for (number in 0 until TURNS) {
            val all = turn(number, at = now - (TURNS - number) * 300_000.0)
            addAll(if (number == TURNS - 1) all.take(STARTED) else all)
        }
    }

    /**
     * What the host sends for the rest of the running turn, each batch after its pause: steps that
     * start and end, replies written 16 characters every 50 ms, about what a model writes, then
     * the turn's end.
     */
    fun stream(now: Double): List<Batch> = buildList {
        for (entry in turn(TURNS - 1, at = now).drop(STARTED)) {
            val id = (entry["id"] as JsonPrimitive).content
            when ((entry["kind"] as JsonPrimitive).content) {
                "tool" -> {
                    val started = JsonObject(entry + mapOf("status" to JsonPrimitive("in_progress"), "content" to JsonArray(emptyList())))
                    add(Batch(150, listOf(addPatch(started))))
                    add(Batch(600, listOf(updatePatch(id, entry))))
                }
                "agent" -> {
                    val markdown = (entry["markdown"] as JsonPrimitive).content
                    val started = JsonObject(entry + mapOf("markdown" to JsonPrimitive(""), "streaming" to JsonPrimitive(true)))
                    add(Batch(150, listOf(addPatch(started))))
                    for (piece in markdown.chunked(16)) {
                        add(Batch(50, listOf(buildJsonObject {
                            put("op", "entry.appendText")
                            put("id", id)
                            put("text", piece)
                        })))
                    }
                    add(Batch(50, listOf(updatePatch(id, buildJsonObject { put("streaming", false) }))))
                }
            }
        }
        add(
            Batch(
                200,
                listOf(
                    addPatch(buildJsonObject {
                        put("kind", "turn_end")
                        put("id", "end-bench")
                        put("stopReason", "end_turn")
                        put("durationMs", 95_000)
                    }),
                    buildJsonObject {
                        put("op", "session.update")
                        put("changes", buildJsonObject {
                            put("status", "ready")
                            put("turnStartedAt", JsonNull)
                        })
                    },
                ),
            ),
        )
    }

    /** Plays [stream] into [channel] as the host would send it, from the snapshot's sequence on. */
    suspend fun play(channel: FixtureChannel, now: Double) {
        for ((index, batch) in stream(now).withIndex()) {
            delay(batch.pauseMs)
            channel.emitEvent(
                "session.patches",
                buildJsonObject {
                    put("batch", buildJsonObject {
                        put("sessionId", SESSION_ID)
                        put("seq", index + 1)
                        put("patches", JsonArray(batch.patches))
                    })
                },
            )
        }
        // The host's summary of the session says the turn ended too.
        val ready = (summary(now) - "turnStartedAt") + ("status" to JsonPrimitive("ready"))
        channel.emitEvent("session.summary", buildJsonObject { put("summary", JsonObject(ready)) })
    }

    private fun addPatch(entry: JsonObject) = buildJsonObject {
        put("op", "entry.add")
        put("entry", entry)
    }

    private fun updatePatch(id: String, changes: JsonObject) = buildJsonObject {
        put("op", "entry.update")
        put("id", id)
        put("changes", changes)
    }

    /** A turn's 20 entries: the message, a thought, 8 steps, a short reply, 8 more steps and the long reply. */
    private fun turn(number: Int, at: Double): List<JsonObject> = buildList {
        add(buildJsonObject {
            put("kind", "user")
            put("id", "u-$number")
            put("content", JsonArray(listOf(buildJsonObject {
                put("type", "text")
                put("text", ASKS[number % ASKS.size])
            })))
            put("at", at)
        })
        add(buildJsonObject {
            put("kind", "thought")
            put("id", "th-$number")
            put("markdown", THOUGHT)
            put("streaming", false)
            put("durationMs", 4_200)
        })
        for (step in 0 until 8) add(tool(number, step))
        add(agent("m-$number-a", MID_REPLY, at = at + 40_000.0))
        for (step in 8 until 16) add(tool(number, step))
        add(agent("m-$number-b", reply(number), at = at + 90_000.0))
    }

    private fun agent(id: String, markdown: String, at: Double) = buildJsonObject {
        put("kind", "agent")
        put("id", id)
        put("markdown", markdown)
        put("attachments", JsonArray(emptyList()))
        put("streaming", false)
        put("at", at)
    }

    private fun tool(number: Int, step: Int): JsonObject {
        val file = FILES[(number + step) % FILES.size]
        val path = "$PROJECT/$file"
        val fields: Map<String, JsonElement> = when (step % 4) {
            0 -> mapOf(
                "title" to JsonPrimitive("Read $file"),
                "toolKind" to JsonPrimitive("read"),
                "content" to JsonArray(emptyList()),
                "locations" to JsonArray(listOf(location(path, 1))),
                "rawInput" to JsonNull,
            )
            1 -> {
                val found = (0 until 9).joinToString("\n") { "- ${FILES[(it + step) % FILES.size]}:${12 + it * 7}" }
                mapOf(
                    "title" to JsonPrimitive("Search for formatRow"),
                    "toolKind" to JsonPrimitive("search"),
                    "content" to JsonArray(listOf(markdown("Found 9 matches\n\n$found"))),
                    "locations" to JsonArray(emptyList()),
                    "rawInput" to JsonPrimitive("""{"pattern":"formatRow","path":"src"}"""),
                )
            }
            2 -> mapOf(
                "title" to JsonPrimitive("Edit $file"),
                "toolKind" to JsonPrimitive("edit"),
                "content" to JsonArray(listOf(buildJsonObject {
                    put("type", "diff")
                    put("path", path)
                    put("oldText", OLD_CODE)
                    put("newText", code(number))
                })),
                "locations" to JsonArray(listOf(location(path, 12))),
                "rawInput" to JsonNull,
            )
            else -> mapOf(
                "title" to JsonPrimitive("Run pnpm test --filter report"),
                "toolKind" to JsonPrimitive("execute"),
                "content" to JsonArray(listOf(markdown("```\n${testOutput(number)}\n```"))),
                "locations" to JsonArray(emptyList()),
                "rawInput" to JsonPrimitive("pnpm test --filter report"),
                "description" to JsonPrimitive("Runs the report tests after the change."),
            )
        }
        return JsonObject(
            mapOf(
                "kind" to JsonPrimitive("tool"),
                "id" to JsonPrimitive("t-$number-$step"),
                "status" to JsonPrimitive("completed"),
                "permission" to JsonNull,
                "permissionResult" to JsonNull,
            ) + fields,
        )
    }

    private fun location(path: String, line: Int) = buildJsonObject {
        put("path", path)
        put("line", line)
    }

    private fun markdown(text: String) = buildJsonObject {
        put("type", "markdown")
        put("markdown", text)
    }

    private val ASKS = listOf(
        "Why does the streak reset at midnight?", "Plan the report command",
        "Add a --json flag to the report command. Same columns as the table.", "Does --json honor the date range too?",
        "Run the whole suite before you commit", "Now add the same flag to the export command",
        "Open a PR when it passes", "Add shell completions", "Why does zsh completion print twice?",
        "Speed up the sync job", "Retry sync on a 503", "Add a weekly habit grid view",
    )

    private val FILES = listOf(
        "src/report/rows.ts", "src/report/json.ts", "src/report/table.ts", "src/cli/report.ts",
        "test/report.test.ts", "src/sync/retry.ts", "src/streak.ts", "README.md",
    )

    private const val THOUGHT = "The rows are built twice, once for the table and once for the JSON. If `formatRow` moves into " +
        "`rows.ts`, both writers share it and the columns can't drift apart. I should check its callers " +
        "first, then the tests that pin the table's spacing, since those would break if a column moved."

    private const val MID_REPLY = "I found where the rows are built. `formatRow` runs in both writers, so I move it into " +
        "`rows.ts` and point the table and the JSON at it."

    private val OLD_CODE = """
        export function formatRow(habit: Habit, day: Date): string {
          const done = habit.days.has(isoDay(day))
          return [isoDay(day), habit.name, String(habit.streak), done ? "yes" : "no"].join("  ")
        }

        export function printTable(rows: string[]): void {
          for (const row of rows) console.log(row)
        }
    """.trimIndent()

    private fun code(number: Int): String = """
        export interface Row {
          date: string
          habit: string
          streak: number
          done: boolean
          rate: number
        }

        export function formatRow(habit: Habit, day: Date, window = ${30 + number % 5}): Row {
          const key = isoDay(day)
          const days = lastDays(day, window)
          const done = days.filter((d) => habit.days.has(d)).length
          return {
            date: key,
            habit: habit.name,
            streak: habit.streak,
            done: habit.days.has(key),
            rate: days.length === 0 ? 0 : done / days.length,
          }
        }

        export function toTable(rows: Row[]): string[] {
          return rows.map((row) =>
            [row.date, row.habit, String(row.streak), row.done ? "yes" : "no", percent(row.rate)].join("  "),
          )
        }
    """.trimIndent()

    private fun testOutput(number: Int): String {
        val passing = (0 until 24).map { " ✓ report > row ${it + 1} keeps its columns (${2 + (it * 3 + number) % 9} ms)" }
        val tests = 24 + number % 4
        return (
            listOf("> habit-tracker@0.4.2 test", "> vitest run --filter report", "") + passing + listOf(
                "",
                " Test Files  3 passed (3)",
                "      Tests  $tests passed ($tests)",
                "   Duration  ${1 + number % 3}.${number % 10}s",
            )
            ).joinToString("\n")
    }

    private fun reply(number: Int): String {
        val day = 10 + number % 18
        val streak = number % 40
        val rate = 80 + number % 20
        val window = 30 + number % 5
        val tests = 24 + number % 4
        val math = "$$"
        return listOf(
            "## What changed in turn ${number + 1}",
            "",
            "The report now builds its rows once and writes them as a table or as JSON, so the two can't " +
                "drift apart again. `formatRow` returns a `Row`, the table formats it with the same spacing as " +
                "before, and the JSON writer prints the objects as they are. Nothing changes for anyone who " +
                "runs the command without a flag.",
            "",
            "- `--json` prints one object per row, with ISO 8601 dates in the user's time zone.",
            "- `--from` and `--to` filter the rows before either writer runs, so a range works the same way.",
            "- An empty range prints `[]` and exits with 0, which scripts can rely on.",
            "- The window for the completion rate is $window days, the same as the weekly grid.",
            "",
            "```ts",
            code(number),
            "```",
            "",
            "| Column | Table | JSON | Notes |",
            "| --- | --- | --- | --- |",
            "| date | 2026-11-$day | \"2026-11-$day\" | local midnight, never UTC |",
            "| habit | Read | \"Read\" | as the user named it |",
            "| streak | $streak | $streak | days in a row, today included |",
            "| done | yes | true | whether today is done |",
            "| rate | $rate% | 0.$rate | share of the window done |",
            "",
            "The completion rate is the share of days done in the window:",
            "",
            math,
            "r = \\frac{1}{n} \\sum_{i=1}^{n} d_i, \\quad d_i \\in \\{0, 1\\}",
            math,
            "",
            "so a 30-day window with 26 days done gives ${math}r = 26/30 \\approx 0.87$math, which the table " +
                "rounds to 87%. The streak counts back from today and stops at the first day missed, which is " +
                "why a missed day yesterday resets it even when the rate stays high.",
            "",
            "I ran the report tests and the whole suite: **all $tests tests pass**, and the " +
                "snapshot of the table is unchanged. See the [report docs](https://example.com/docs/report) for " +
                "the flags; I updated the examples there, and `pnpm lint` is clean.",
        ).joinToString("\n")
    }
}

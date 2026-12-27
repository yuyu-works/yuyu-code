#!/usr/bin/env python3
"""For pictures only, never merged: the demo computers answer from files, and a change is written back to them. usage: answers.py <checkout>
Beside <method>.json a folder may hold <method>.hang (never answers) or <method>.error (fails with these words)."""
import pathlib, sys
root = pathlib.Path(sys.argv[1]) / "apps/android"
def change(path, pairs):
    f = root / path; text = f.read_text()
    for old, new in pairs:
        assert text.count(old) == 1, (path, old, text.count(old))
        text = text.replace(old, new)
    f.write_text(text)

FIXTURE = '''    var reviewDir: String? = null

    private suspend fun reviewAnswer(method: String, params: JsonObject): JsonElement? {
        val dir = reviewDir ?: return null
        if (java.io.File(dir, "$method.hang").exists()) kotlinx.coroutines.awaitCancellation()
        java.io.File(dir, "$method.error").takeIf { it.exists() }?.let {
            throw HostRpcException("unavailable", it.readText().trim())
        }
        reviewChange(dir, method, params)?.let { return it }
        val key = params.str("sessionId") ?: params.str("routineId")
        val names = if (key != null && params["before"] != null) listOf("$method@$key+older.json")
        else listOfNotNull(key?.let { "$method@$it.json" }, "$method.json")
        val file = names.map { java.io.File(dir, it) }.firstOrNull { it.exists() } ?: return null
        return YuyuJson.parseToJsonElement(file.readText())
    }

    private fun reviewChange(dir: String, method: String, params: JsonObject): JsonElement? {
        val file = java.io.File(dir, "routines.list.json")
        if (!file.exists()) return null
        synchronized(handlers) {
            val list = YuyuJson.parseToJsonElement(file.readText()) as JsonObject
            val rows = (list["routines"] as JsonArray).map { it as JsonObject }
            val id = params.str("routineId")
            val now = System.currentTimeMillis().toDouble()
            fun save(next: List<JsonObject>) =
                file.writeText(JsonObject(list + ("routines" to JsonArray(next))).toString())
            fun edit(match: (JsonObject) -> Boolean, fields: (JsonObject) -> Map<String, JsonElement>): JsonObject? {
                var changed: JsonObject? = null
                save(rows.map { row -> if (match(row)) JsonObject(row + fields(row)).also { changed = it } else row })
                return changed
            }
            fun active(row: JsonObject) = row["activeRun"] as? JsonObject
            when (method) {
                "routines.update" -> {
                    val changes = params["changes"] as JsonObject
                    val saved = edit({ it.str("id") == id }) { row ->
                        val next = row + changes + ("updatedAt" to JsonPrimitive(now))
                        val routine = YuyuJson.decodeFromJsonElement(
                            com.anzhiyu.yuyucode.kit.model.Routine.serializer(), JsonObject(next),
                        )
                        val at = if (routine.enabled) routine.schedule.nextThreeRuns(now).firstOrNull()?.at else null
                        next + mapOf(
                            "state" to JsonPrimitive(if (routine.enabled) "on" else "off"),
                            "nextRunAt" to (if (at == null) JsonNull else JsonPrimitive(at)),
                        )
                    }
                    return saved
                }
                "routines.markSeen" -> {
                    edit({ it.str("id") == id }) {
                        mapOf("unseen" to YuyuJson.parseToJsonElement("""{"failed":0,"ended":0}"""))
                    }
                    java.io.File(dir, "routines.runs@$id.json").takeIf { it.exists() }?.let {
                        it.writeText(it.readText().replace("\\"seen\\": false", "\\"seen\\": true"))
                    }
                    return JsonNull
                }
                "routines.delete" -> {
                    save(rows.filterNot { it.str("id") == id })
                    return JsonNull
                }
                "routines.runNow" -> {
                    val run = buildJsonObject {
                        put("id", "run-now"); put("routineId", id); put("trigger", "manual"); put("status", "running")
                        put("startedAt", now); put("workingMs", 0)
                    }
                    edit({ it.str("id") == id }) { mapOf("activeRun" to run) }
                    return run
                }
                "routines.cancelRun" -> {
                    val runId = params.str("runId")
                    edit({ active(it)?.str("id") == runId }) { row ->
                        val ended = JsonObject(active(row)!! + mapOf("status" to JsonPrimitive("cancelled"), "endedAt" to JsonPrimitive(now)))
                        tryEmitEvent("routine.run", buildJsonObject { put("run", ended) })
                        mapOf("activeRun" to JsonNull, "lastRun" to ended)
                    }
                    return JsonNull
                }
                "permissions.respond" -> {
                    val sid = params.str("sessionId")
                    var run: JsonObject? = null
                    edit({ active(it)?.str("sessionId") == sid }) { row ->
                        JsonObject(active(row)!! + ("status" to JsonPrimitive("running"))).let {
                            run = it
                            mapOf("activeRun" to it)
                        }
                    }
                    val answered = run ?: return null
                    java.io.File(dir, "sessions.requests@$sid.json").writeText("""{"entries":[]}""")
                    val sessions = java.io.File(dir, "sessions.list.json")
                    val next = (YuyuJson.parseToJsonElement(sessions.readText()) as JsonArray).map { item ->
                        val row = item as JsonObject
                        if (row.str("id") != sid) row else JsonObject(row + mapOf(
                            "status" to JsonPrimitive("running"), "attention" to JsonPrimitive("none"),
                            "permissionCount" to JsonPrimitive(0), "updatedAt" to JsonPrimitive(now),
                        )).also { tryEmitEvent("session.summary", buildJsonObject { put("summary", it) }) }
                    }
                    sessions.writeText(JsonArray(next).toString())
                    tryEmitEvent("routine.run", buildJsonObject { put("run", answered) })
                    return JsonNull
                }
                else -> return null
            }
        }
    }

    private suspend fun dispatchRequest(
'''
change("yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/client/FixtureChannel.kt", [
    ("    private suspend fun dispatchRequest(\n", FIXTURE),
    ("        val handler = synchronized(handlers) { handlers[method] }\n", "        reviewAnswer(method, params)?.let { return it }\n        val handler = synchronized(handlers) { handlers[method] }\n"),
    ("    override fun hasFeature(feature: String): Boolean = feature in features\n",
     "    override fun hasFeature(feature: String): Boolean =\n        feature in features || (reviewDir != null && feature == \"bot-routine-full-access\")\n"),
])
change("app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/AppModel.kt", [
    ("        if (hostModels.isNotEmpty()) return\n        val nowMs = System.currentTimeMillis().toDouble()\n", '''        if (hostModels.isNotEmpty()) return
        if (File(context.filesDir, "demo/nohost").exists()) {
            visibleHostsInitialized = true
            _state.update { it.copy(phase = AppPhase.Main, hosts = emptyList()) }
            return
        }
        val nowMs = System.currentTimeMillis().toDouble()
'''),
    ("        this.demoChannel = demoChannel\n", '        this.demoChannel = demoChannel\n        demoChannel.reviewDir = File(context.filesDir, "demo/mac").path\n'),
    ("            val linuxChannel = FixtureChannel.demoLinux(nowMs = nowMs)\n", '            val linuxChannel = FixtureChannel.demoLinux(nowMs = nowMs)\n            linuxChannel.reviewDir = File(context.filesDir, "demo/studio").path\n'),
    ('                name = "Ubuntu Workstation",\n', '                name = "工作室",\n'),
    ("            hostModels[linuxModel.id] = linuxModel\n", '            hostModels[linuxModel.id] = linuxModel\n            if (File(context.filesDir, "demo/studio/offline").exists()) linuxModel.reviewOffline(6_000)\n'),
])
ONLINE = "    val isOnline: Boolean\n        get() = _state.value.linkVisual == HostLinkVisual.Online\n"
change("app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/HostModel.kt", [
    (ONLINE, ONLINE + '''
    /** The computer goes away after it was read once. */
    fun reviewOffline(afterMs: Long) {
        scope.launch {
            delay(afterMs)
            _state.update { it.copy(linkVisual = HostLinkVisual.Offline) }
        }
    }
'''),
])
print("demo computers answer from files")

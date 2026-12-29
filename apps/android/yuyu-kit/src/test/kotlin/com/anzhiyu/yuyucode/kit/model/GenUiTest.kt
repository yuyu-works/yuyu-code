package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.genUiDismiss
import com.anzhiyu.yuyucode.kit.client.genUiPromote
import com.anzhiyu.yuyucode.kit.client.genUiSaveState
import com.anzhiyu.yuyucode.kit.client.genUiSubmit
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str

class GenUiTest {

    // ========================================================================
    // 1. Zero-eval AST expression evaluator
    // ========================================================================

    @Test
    fun `evaluates arithmetic, ternary, comparisons, dotted keys, length, and allowlisted helpers`() {
        val state: GenUiState = mapOf(
            "nodes" to GenUiValue.of(3),
            "price" to GenUiValue.of(32),
            "ha" to GenUiValue.of(true),
            "selected" to GenUiValue.of(listOf("r1", "r2", "r3")),
            "mult" to GenUiValue.of(1.15),
            "cluster.region" to GenUiValue.of("sg-1"),
            "label" to GenUiValue.of("hello"),
        )

        assertEquals(GenUiValue.Num(96.0), evalGenUiExpr("nodes * price", state))
        assertEquals(GenUiValue.Num(147.0), evalGenUiExpr("round((nodes + (ha ? 1 : 0)) * price * mult)", state))
        assertEquals(GenUiValue.Num(3.14), evalGenUiExpr("round(3.14159, 2)", state))
        assertEquals(GenUiValue.Num(3.0), evalGenUiExpr("floor(3.9)", state))
        assertEquals(GenUiValue.Num(4.0), evalGenUiExpr("ceil(3.1)", state))
        assertEquals(GenUiValue.Num(5.0), evalGenUiExpr("abs(-5)", state))
        assertEquals(GenUiValue.Num(2.0), evalGenUiExpr("min(5, 2, 9)", state))
        assertEquals(GenUiValue.Num(9.0), evalGenUiExpr("max(5, 2, 9)", state))
        assertEquals(GenUiValue.Num(100.0), evalGenUiExpr("clamp(nodes * 50, 0, 100)", state))
        assertEquals(GenUiValue.Num(3.0), evalGenUiExpr("count(selected)", state))
        assertEquals(GenUiValue.Num(3.0), evalGenUiExpr("len(selected)", state))
        assertEquals(GenUiValue.Num(5.0), evalGenUiExpr("label.length", state))
        assertEquals(GenUiValue.Num(3.0), evalGenUiExpr("selected.length", state))
        assertEquals(GenUiValue.Num(15.0), evalGenUiExpr("sum(1, 2, 3, 4, 5)", state))
        assertEquals(GenUiValue.Bool(true), evalGenUiExpr("includes(selected, \"r2\")", state))
        assertEquals(GenUiValue.Bool(false), evalGenUiExpr("includes(selected, 'missing')", state))
        assertEquals(GenUiValue.Bool(true), evalGenUiExpr("includes(label, 'ell')", state))
        assertEquals(GenUiValue.Str("HA"), evalGenUiExpr("if(ha, \"HA\", \"STD\")", state))
        assertEquals(GenUiValue.Str("99.99%"), evalGenUiExpr("ha ? \"99.99%\" : (nodes >= 3 ? \"99.95%\" : \"99.5%\")", state))
        assertEquals(GenUiValue.Str("60,000"), evalGenUiExpr("formatNum(nodes * 20000)", state))
        assertEquals(GenUiValue.Str("1,234.50"), evalGenUiExpr("formatNum(1234.5, 2)", state))
        assertEquals(GenUiValue.Num(0.0), evalGenUiExpr("nodes / 0", state))
        assertEquals(GenUiValue.Num(0.0), evalGenUiExpr("nodes % 0", state))
        assertEquals(GenUiValue.Str("sg-1"), evalGenUiExpr("cluster.region", state))
        assertEquals(GenUiValue.Bool(false), evalGenUiExpr("!ha", state))
        assertEquals(GenUiValue.Num(-3.0), evalGenUiExpr("-nodes", state))
        assertEquals(GenUiValue.Bool(true), evalGenUiExpr("nodes == 3 && price != 10", state))
        assertEquals(GenUiValue.Str("fallback"), evalGenUiExpr("missing || 'fallback'", state))
        assertEquals(GenUiValue.Str("Nodes: 3"), evalGenUiExpr("'Nodes: ' + nodes", state))
    }

    @Test
    fun `slider nodes require a representable range on Android`() {
        fun slider(min: Double, max: Double) = GenUiNode.fromJson(buildJsonObject {
            put("type", "slider")
            put("bind", "amount")
            put("min", min)
            put("max", max)
        })
        assertTrue(slider(0.0, Double.MAX_VALUE) is GenUiNode.Unknown)
        assertTrue(slider(-3e38, 3e38) is GenUiNode.Unknown)
        assertTrue(slider(1e12, 1e12 + 1) is GenUiNode.Unknown)
        assertTrue(slider(-1.0, 1.0) is GenUiNode.Slider)
    }

    @Test
    fun `rejects prototype pollution, unknown functions, and malformed expressions safely`() {
        val empty: GenUiState = emptyMap()
        assertNull(evalGenUiExpr("__proto__", empty))
        assertNull(evalGenUiExpr("constructor", empty))
        assertNull(evalGenUiExpr("prototype", empty))
        assertNull(evalGenUiExpr("a.__proto__", empty))
        assertNull(evalGenUiExpr("a.constructor", empty))
        assertNull(evalGenUiExpr("eval(\"1+1\")", empty))
        assertNull(evalGenUiExpr("alert(1)", empty))
        assertNull(evalGenUiExpr("1 +", empty))
        assertNull(evalGenUiExpr("(1 + 2", empty))
        assertNull(evalGenUiExpr("1 + 2)", empty))
        assertNull(evalGenUiExpr("'unterminated", empty))
        assertNull(evalGenUiExpr("a = 1", empty))
    }

    @Test
    fun `interpolates text templates and evaluates visibleWhen conditions`() {
        val state: GenUiState = mapOf(
            "nodes" to GenUiValue.of(4),
            "price" to GenUiValue.of(25),
            "ha" to GenUiValue.of(true),
            "region" to GenUiValue.of("sg-1"),
            "tags" to GenUiValue.of(listOf("alpha", "beta")),
            "emptyList" to GenUiValue.of(emptyList<String>()),
        )

        assertEquals(
            "Total 4 nodes · \$100/mo · alpha, beta",
            interpolateGenUiText("Total {{nodes}} nodes · \${{nodes * price}}/mo · {{tags}}", state),
        )
        assertEquals("No placeholders", interpolateGenUiText("No placeholders", state))

        assertTrue(evalGenUiCondition(null, state))
        assertTrue(evalGenUiCondition(GenUiVisibleWhen(key = "ha", eq = GenUiValue.Bool(true)), state))
        assertFalse(evalGenUiCondition(GenUiVisibleWhen(key = "ha", eq = GenUiValue.Bool(false)), state))
        assertTrue(
            evalGenUiCondition(
                GenUiVisibleWhen(key = "region", inValues = listOf(GenUiValue.Str("sg-1"), GenUiValue.Str("jp-1"))),
                state,
            ),
        )
        assertFalse(evalGenUiCondition(GenUiVisibleWhen(key = "region", neq = GenUiValue.Str("sg-1")), state))
        assertTrue(evalGenUiCondition(GenUiVisibleWhen(key = "tags", truthy = true), state))
        assertTrue(evalGenUiCondition(GenUiVisibleWhen(key = "emptyList", truthy = false), state))
        assertFalse(evalGenUiCondition(GenUiVisibleWhen(key = "__proto__", truthy = false), state))
    }

    // ========================================================================
    // 2. JSON parsing for Tier-1 spec, Tier-2 HTML, all 23 nodes & unknown nodes
    // ========================================================================

    @Test
    fun `decodes Tier-1 spec entry with all 23 node types and graceful unknown node fallback`() {
        val rawJson = """
            {
              "kind": "genui",
              "id": "genui-1",
              "format": 1,
              "mode": "spec",
              "title": "Cluster Configurator",
              "interaction": "blocking",
              "status": "waiting",
              "state": {
                "nodes": 3,
                "ha": true,
                "region": "sg-1",
                "tags": ["r1", "r2"],
                "note": null
              },
              "initialState": { "nodes": 2, "ha": false },
              "spec": {
                "format": 1,
                "subtitle": "Configure {{nodes}} replicas",
                "body": [
                  { "type": "stack", "direction": "horizontal", "gap": "sm", "children": [
                    { "type": "badge", "text": "Prod", "tone": "ok" },
                    { "type": "text", "content": "Live estimate", "size": "sm", "tone": "neutral", "mono": true }
                  ]},
                  { "type": "grid", "columns": 3, "children": [
                    { "type": "metric", "label": "Monthly", "expr": "nodes * 32", "prefix": "${'$'}", "precision": 0, "delta": "+12%", "deltaTone": "warn" },
                    { "type": "progress", "label": "Capacity", "expr": "nodes * 15", "max": 100, "tone": "ok" },
                    { "type": "callout", "title": "Tip", "content": "Enable HA for zero downtime", "tone": "accent" }
                  ]},
                  { "type": "tabs", "defaultTab": "t1", "tabs": [
                    { "id": "t1", "label": "Compute", "children": [
                      { "type": "slider", "bind": "nodes", "label": "Replicas", "min": 1, "max": 8, "step": 1, "unit": "nodes", "marks": [{ "value": 1, "label": "1" }, { "value": 8, "label": "8" }] },
                      { "type": "number_input", "bind": "port", "label": "Port", "min": 1024, "max": 65535, "step": 1, "unit": "tcp" },
                      { "type": "text_input", "bind": "name", "label": "Cluster name", "placeholder": "prod-sg", "multiline": false, "maxLength": 40 },
                      { "type": "switch", "bind": "ha", "label": "Failover", "description": "Multi-AZ replication" },
                      { "type": "segmented", "bind": "tier", "label": "Tier", "options": [{ "value": "std", "label": "Standard" }, { "value": "pro", "label": "Pro" }] },
                      { "type": "select", "bind": "region", "label": "Region", "options": [{ "value": "sg-1", "label": "Singapore" }, { "value": "jp-1", "label": "Tokyo" }] },
                      { "type": "radio_group", "bind": "disk", "label": "Disk", "columns": 2, "options": [{ "value": "ssd", "label": "SSD", "description": "Fast" }, { "value": "nvme", "label": "NVMe" }] },
                      { "type": "checkbox_group", "bind": "tags", "label": "Add-ons", "options": [{ "value": "r1", "label": "Metrics" }, { "value": "r2", "label": "Backups" }] },
                      { "type": "date_picker", "bind": "launchDate", "label": "Launch date", "min": "2026-01-01", "max": "2027-12-31" }
                    ]}
                  ]},
                  { "type": "section", "title": "Summary", "collapsible": true, "defaultOpen": false, "children": [
                    { "type": "kv", "items": [{ "label": "Region", "expr": "region", "mono": true }] },
                    { "type": "divider" },
                    { "type": "button", "actionId": "copy_json", "label": "Copy", "behavior": "copy", "variant": "subtle" }
                  ]},
                  { "type": "table", "columns": [{ "key": "name", "label": "Suite" }, { "key": "ms", "label": "ms", "numeric": true, "sortable": true }], "rows": [{ "id": "r1", "name": "relay.test.ts", "ms": 14.8 }], "searchable": true, "filters": [{ "label": "Slow", "key": "name", "value": "relay.test.ts" }], "selectable": "multi", "bindSelection": "tags", "defaultSort": { "key": "ms", "desc": true } },
                  { "type": "chart", "chartType": "donut", "data": [{ "label": "CPU", "value": 42, "tone": "fox", "note": "Peak" }, { "label": "Mem", "value": 58 }], "unit": "%", "bindSelected": "pickedSlice", "height": 200 },
                  { "type": "future_widget_v9", "id": "fw1", "customField": 123 }
                ],
                "footer": {
                  "summaryTemplate": "{{nodes}} nodes in {{region}}",
                  "actions": [
                    { "type": "button", "actionId": "apply", "label": "Apply", "variant": "primary", "behavior": "submit", "disabledWhen": { "key": "ha", "eq": false } }
                  ]
                }
              },
              "fallbackMarkdown": "**Cluster Configurator**",
              "after": "e:10",
              "at": 1700000000000
            }
        """.trimIndent()

        val obj = YuyuJson.parseToJsonElement(rawJson).jsonObject
        val decoded = ThreadEntry.fromJson(obj)
        assertTrue(decoded is ThreadEntry.GenUi, "Expected ThreadEntry.GenUi but got $decoded")
        val entry = (decoded as ThreadEntry.GenUi).entry

        assertEquals("genui-1", entry.id)
        assertEquals(GenUiMode.SPEC, entry.mode)
        assertEquals(GenUiInteraction.BLOCKING, entry.interaction)
        assertEquals(GenUiStatus.WAITING, entry.status)
        assertEquals(GenUiValue.Num(3.0), entry.state["nodes"])
        assertEquals(GenUiValue.Bool(true), entry.state["ha"])
        assertEquals(GenUiValue.StrList(listOf("r1", "r2")), entry.state["tags"])
        assertEquals(GenUiValue.Null, entry.state["note"])

        val spec = entry.spec
        assertNotNull(spec)
        assertEquals(7, spec!!.body.size)
        assertTrue(spec.body[0] is GenUiNode.Stack)
        assertTrue(spec.body[1] is GenUiNode.Grid)
        assertTrue(spec.body[2] is GenUiNode.Tabs)
        assertTrue(spec.body[3] is GenUiNode.Section)
        assertTrue(spec.body[4] is GenUiNode.Table)
        assertTrue(spec.body[5] is GenUiNode.Chart)
        val unknown = spec.body[6]
        assertTrue(unknown is GenUiNode.Unknown)
        assertEquals("future_widget_v9", (unknown as GenUiNode.Unknown).rawType)

        val table = spec.body[4] as GenUiNode.Table
        assertEquals("r1", table.rows.single().id)
        assertEquals(GenUiValue.Num(14.8), table.rows.single().cells["ms"])
        assertEquals(GenUiNode.TableSelectable.MULTI, table.selectable)

        val pending = decoded.toPendingRequest()
        assertTrue(pending is ThreadRequest.GenUi)
        assertEquals("genui-1", pending!!.id)
    }

    @Test
    fun `decodes Tier-2 HTML entry with height, artifactId, and settled submission`() {
        val rawJson = """
            {
              "kind": "genui",
              "id": "genui-html-2",
              "format": 1,
              "mode": "html",
              "title": "Interactive Diff Explorer",
              "interaction": "passive",
              "status": "submitted",
              "html": "<div>Hello GenUI</div>",
              "height": 420,
              "artifactId": "art_01XYZ",
              "state": { "tab": "diff" },
              "submission": {
                "action": "approve",
                "label": "Approve",
                "summary": "Approved 2 hunks",
                "state": { "tab": "diff" },
                "payload": { "count": 2 },
                "submittedAt": 1700000123456
              },
              "after": null,
              "at": 1700000000000
            }
        """.trimIndent()

        val decoded = ThreadEntry.fromJson(YuyuJson.parseToJsonElement(rawJson).jsonObject)
        assertTrue(decoded is ThreadEntry.GenUi)
        val entry = (decoded as ThreadEntry.GenUi).entry
        assertEquals(GenUiMode.HTML, entry.mode)
        assertEquals("<div>Hello GenUI</div>", entry.html)
        assertEquals(420, entry.height)
        assertEquals("art_01XYZ", entry.artifactId)
        assertNull(entry.spec)
        assertEquals(GenUiStatus.SUBMITTED, entry.status)
        assertTrue(entry.status.isSettled)
        assertEquals("approve", entry.submission?.action)
        assertEquals("Approved 2 hunks", entry.submission?.summary)
        assertEquals(GenUiValue.Num(2.0), entry.submission?.payload?.get("count"))
        assertNull(decoded.toPendingRequest())
    }

    // ========================================================================
    // 3. Semantic passive-action notice parser & formatter
    // ========================================================================

    @Test
    fun `round-trips and parses passive GenUI action notice cleanly`() {
        val notice = GenUiActionNotice(
            entryId = "e:42",
            title = "Slow Tests",
            action = "optimize",
            summary = "Optimize 3 suites (31.4 s saved)",
            state = mapOf("picked" to GenUiValue.of(listOf("r1", "r2", "r3"))),
            payload = buildJsonObject { put("estSavedSec", 31.4) },
        )
        val formatted = formatGenUiActionNotice(notice)
        val parsed = parseGenUiActionNotice(formatted)
        assertNotNull(parsed)
        assertEquals("e:42", parsed!!.entryId)
        assertEquals("Slow Tests", parsed.title)
        assertEquals("optimize", parsed.action)
        assertEquals("Optimize 3 suites (31.4 s saved)", parsed.summary)
        assertEquals(GenUiValue.StrList(listOf("r1", "r2", "r3")), parsed.state["picked"])
        assertEquals(31.4, parsed.payload?.get("estSavedSec")?.let { (it as JsonPrimitive).content.toDouble() })

        assertNull(parseGenUiActionNotice("Just a normal user message"))
        assertNull(parseGenUiActionNotice("I submitted an action in GenUI card `Foo` (`id`): bar\n\nnot json"))
    }

    // ========================================================================
    // 4. Host RPC wire protocol (`genui.saveState`, `submit`, `dismiss`, `promote`)
    // ========================================================================

    @Test
    fun `HostClient GenUI RPCs send exact method names and payloads`() = runTest {
        val channel = FixtureChannel { method, _ ->
            when (method) {
                "genui.promote" -> buildJsonObject {
                    put("artifactId", "art_promoted_1")
                    put("version", 1)
                }
                else -> JsonNull
            }
        }
        val client = HostClient(channel)

        client.genUiSaveState(
            sessionId = "s-1",
            entryId = "g-1",
            state = mapOf("nodes" to GenUiValue.of(4), "ha" to GenUiValue.of(true)),
        )
        assertEquals("genui.saveState", channel.lastRequest?.method)
        assertEquals("s-1", channel.lastRequest?.params.str("sessionId"))
        assertEquals("g-1", channel.lastRequest?.params.str("entryId"))
        assertEquals(4, channel.lastRequest?.params.obj("state").int("nodes"))

        client.genUiSubmit(
            sessionId = "s-1",
            entryId = "g-1",
            action = "apply",
            state = mapOf("nodes" to GenUiValue.of(4)),
            label = "Apply",
            summary = "4 nodes",
            payload = mapOf("confirmed" to GenUiValue.of(true)),
        )
        assertEquals("genui.submit", channel.lastRequest?.method)
        assertEquals("apply", channel.lastRequest?.params.str("action"))
        assertEquals("Apply", channel.lastRequest?.params.str("label"))
        assertEquals("4 nodes", channel.lastRequest?.params.str("summary"))
        assertNotNull(channel.lastRequest?.params.obj("payload"))

        client.genUiDismiss(sessionId = "s-1", entryId = "g-1")
        assertEquals("genui.dismiss", channel.lastRequest?.method)
        assertEquals("g-1", channel.lastRequest?.params.str("entryId"))

        val promoted = client.genUiPromote(sessionId = "s-1", entryId = "g-1")
        assertEquals("genui.promote", channel.lastRequest?.method)
        assertEquals("art_promoted_1", promoted.artifactId)
        assertEquals(1, promoted.version)
    }
}

package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import kotlinx.serialization.json.*
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.TestFactory

class SharePageTest {
    private fun JsonObject.text(key: String) = get(key)?.jsonPrimitive?.contentOrNull
    private fun JsonObject.flag(key: String) = text(key) == "true"
    private fun JsonObject.obj(key: String) = get(key) as? JsonObject
    private fun action(name: String?) = when (name) {
        null -> null
        "publish" -> Action.Publish
        "update" -> Action.Update
        "access:code" -> Action.Access(ShareAccess.CODE)
        else -> error("Unexpected action $name")
    }

    @TestFactory
    fun cases() = requireNotNull(javaClass.getResourceAsStream("/share-page-cases.json")).bufferedReader().use {
        val cases = YuyuJson.parseToJsonElement(it.readText()).jsonObject.getValue("cases").jsonArray
        assertEquals(34, cases.size)
        cases.map { entry ->
            val input = entry.jsonObject
            dynamicTest(input.text("id")!!) {
                val p = input.obj("page")
                val fresh = input.obj("new")
                val source = p ?: fresh ?: JsonObject(emptyMap())
                val target = source.text("target")?.let { SharingTarget.fromRaw(it) }
                val destinations = fresh?.get("targets")?.jsonArray?.map { it.jsonPrimitive.content }
                    ?: listOfNotNull(target?.rawValue)
                val access = ShareAccess.fromRaw(p?.text("access"))
                val page = p?.let {
                    PublishedArtifact(
                        "art", "https://example.invalid/", it.text("version")!!.toInt(), 0.0,
                        target!!, it.flag("otherAccount"), it.text("email"), access,
                        "7k4m".takeIf { access == ShareAccess.CODE }, it.flag("codeLocked"), it.flag("takenDown"),
                    )
                }
                val status = if (!input.flag("loaded")) null else SharingStatus(
                    SharingStatus.Yuyu(
                        account = SharingStatus.Yuyu.Account("demo@example.invalid").takeIf {
                            p != null || source.flag("signedIn")
                        },
                        storage = p?.let { SharingStatus.Yuyu.Storage(it.text("used")!!.toDouble(), 1.0) },
                        offered = when {
                            source.flag("closed") -> false
                            "kettu" in destinations || source.flag("cloudOff") -> true
                            else -> null
                        },
                    ),
                    cloudflare = SharingStatus.Cloudflare("demo", "demo").takeIf { "cloudflare" in destinations },
                    published = listOfNotNull(page),
                    auto = SharingStatus.Auto(source.flag("auto")),
                )
                val plan = SharePage.plan(
                    page, status, source.text("head")?.toInt(), !source.flag("cloudOff"),
                    source.text("visitors")?.toInt(), action(input.text("doing")),
                    input.obj("failed")?.let {
                        SharePage.Failure(action(it.text("what"))!!, SharingFailureException(it.text("reason")!!))
                    },
                    target, ShareAccess.fromRaw(source.text("choice")), companyOff = source.flag("companyOff"),
                )
                fun Enum<*>.key() = name.replaceFirstChar { it.lowercase() }
                val actual = buildJsonObject {
                    put("scene", plan.scene?.key())
                    put("head", plan.head?.key())
                    putJsonArray("sub") {
                        plan.sub.forEach { row -> addJsonArray { row.forEach { add(it.key()) } } }
                    }
                    put("notice", plan.notice?.key())
                    put("link", plan.link)
                    put("open", plan.open)
                    put("publishTo", plan.publishTo)
                    put("levels", plan.levels.key())
                    put("selected", plan.selected?.rawValue)
                    put("spinner", plan.spinner?.rawValue)
                    put("code", plan.code)
                    put("note", plan.note?.key())
                    putJsonArray("buttons") { plan.buttons.forEach { add(it.key()) } }
                    put("unpublish", plan.unpublish.key())
                }
                assertEquals(input["want"], actual)
            }
        }
    }
}

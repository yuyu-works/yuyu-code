package com.anzhiyu.yuyucode.kit.core

import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

/** Kettu 协议统一 JSON 编解码器（忽略未知字段，兼容新旧主机版本）。 */
val YuyuJson: Json = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    isLenient = true
    explicitNulls = false
}

/** 便捷读取 JsonElement 字段的扩展，与 iOS JSONValue 语义保持一致。 */
fun JsonElement?.objOrNull(): JsonObject? = this as? JsonObject
fun JsonElement?.arrOrNull(): JsonArray? = this as? JsonArray
fun JsonElement?.primOrNull(): JsonPrimitive? = this as? JsonPrimitive

fun JsonElement?.str(key: String): String? =
    (this as? JsonObject)?.get(key)?.let { if (it is JsonNull) null else (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

fun JsonElement?.strVal(): String? =
    if (this is JsonNull) null else (this as? JsonPrimitive)?.takeIf { it.isString }?.content

fun JsonElement?.int(key: String): Int? =
    (this as? JsonObject)?.get(key)?.primOrNull()?.intOrNull

fun JsonElement?.long(key: String): Long? =
    (this as? JsonObject)?.get(key)?.primOrNull()?.longOrNull

fun JsonElement?.double(key: String): Double? =
    (this as? JsonObject)?.get(key)?.primOrNull()?.doubleOrNull

fun JsonElement?.bool(key: String): Boolean? =
    (this as? JsonObject)?.get(key)?.primOrNull()?.booleanOrNull

fun JsonElement?.obj(key: String): JsonObject? =
    (this as? JsonObject)?.get(key) as? JsonObject

fun JsonElement?.arr(key: String): JsonArray? =
    (this as? JsonObject)?.get(key) as? JsonArray

fun JsonElement?.strList(key: String): List<String> =
    arr(key)?.mapNotNull { it.strVal() } ?: emptyList()

/**
 * 解码主机 RPC 返回的二进制字节字段，统一兼容：
 * 1. RemoteChannel 流式回填对象 `{"$bytes": "<base64url>", "size": N}`；
 * 2. 标准 Base64 或 URL-Safe Base64 字符串；
 * 3. Node Buffer JSON 对象 `{"type": "Buffer", "data": [byte, ...]}`。
 */
fun JsonElement?.bytesVal(): ByteArray? = when (this) {
    is JsonPrimitive -> if (isString) decodeBase64Flexible(content) else null
    is JsonObject -> {
        val streamBytes = str("\$bytes")
        if (streamBytes != null) {
            decodeBase64Flexible(streamBytes)
        } else if (str("type") == "Buffer") {
            val dataArr = arr("data") ?: return null
            val out = ByteArray(dataArr.size)
            for (i in dataArr.indices) {
                val b = dataArr[i].primOrNull()?.intOrNull ?: return null
                out[i] = b.toByte()
            }
            out
        } else {
            null
        }
    }
    else -> null
}

/** 按键读取对象中编码的二进制字节字段。 */
fun JsonElement?.bytes(key: String): ByteArray? =
    (this as? JsonObject)?.get(key)?.bytesVal()

private fun decodeBase64Flexible(raw: String): ByteArray? {
    val clean = raw.trim()
    if (clean.isEmpty()) return ByteArray(0)
    // 含 '-' 或 '_' 时优先按 URL-Safe Base64 解码，否则先按标准 Base64 解码再兜底 URL-Safe
    return if (clean.indexOf('-') >= 0 || clean.indexOf('_') >= 0) {
        runCatching { Base64.getUrlDecoder().decode(clean) }.getOrNull()
            ?: runCatching { Base64.getDecoder().decode(clean) }.getOrNull()
    } else {
        runCatching { Base64.getDecoder().decode(clean) }.getOrNull()
            ?: runCatching { Base64.getUrlDecoder().decode(clean) }.getOrNull()
    }
}

/** 快速构造 JsonObject 的 DSL 辅助方法。 */
fun jsonObj(vararg pairs: Pair<String, Any?>): JsonObject {
    val map = LinkedHashMap<String, JsonElement>(pairs.size)
    for ((k, v) in pairs) {
        if (v != null) map[k] = toJsonElement(v)
    }
    return JsonObject(map)
}

/** 包含显式 null 键的 JsonObject 构造器。 */
fun jsonObjNullable(vararg pairs: Pair<String, Any?>): JsonObject {
    val map = LinkedHashMap<String, JsonElement>(pairs.size)
    for ((k, v) in pairs) {
        map[k] = toJsonElement(v)
    }
    return JsonObject(map)
}

fun toJsonElement(value: Any?): JsonElement = when (value) {
    null -> JsonNull
    is JsonElement -> value
    is String -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is Int -> JsonPrimitive(value)
    is Long -> JsonPrimitive(value)
    is Double -> JsonPrimitive(value)
    is Float -> JsonPrimitive(value.toDouble())
    is Number -> JsonPrimitive(value.toDouble())
    is List<*> -> JsonArray(value.map { toJsonElement(it) })
    is Map<*, *> -> JsonObject(value.entries.associate { (k, v) -> k.toString() to toJsonElement(v) })
    else -> JsonPrimitive(value.toString())
}

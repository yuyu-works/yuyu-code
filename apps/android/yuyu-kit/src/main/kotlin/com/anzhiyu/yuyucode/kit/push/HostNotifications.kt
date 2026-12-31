package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.primOrNull
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.LenientOptionalBooleanSerializer
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import com.anzhiyu.yuyucode.kit.remote.Relay

/** Apple 推送环境枚举（与主机协议 `apns.environment` 对齐）。 */
@Serializable
enum class ApnsEnvironment(val rawValue: String) {
    SANDBOX("sandbox"),
    PRODUCTION("production");

    companion object {
        fun fromRawValue(value: String?): ApnsEnvironment? =
            entries.firstOrNull { it.rawValue == value }
    }
}

/**
 * 设备的推送投递目标（支持 APNs 令牌、Live Activity 令牌以及可选 FCM 令牌扩展）。
 */
data class PushTarget(
    val token: String,
    val environment: ApnsEnvironment,
    val activityStart: String? = null,
    val activityUpdate: String? = null,
    val fcmToken: String? = null,
) {
    /** 转为 `notifications.set` 使用的协议 JSON 对象。 */
    fun toJson(): JsonObject {
        val map = LinkedHashMap<String, JsonElement>()
        map["apns"] = jsonObj("token" to token, "environment" to environment.rawValue)
        val activity = LinkedHashMap<String, JsonElement>()
        if (activityStart != null) activity["start"] = JsonPrimitive(activityStart)
        if (activityUpdate != null) activity["update"] = JsonPrimitive(activityUpdate)
        if (activity.isNotEmpty()) map["activity"] = JsonObject(activity)
        if (fcmToken != null) map["fcm"] = jsonObj("token" to fcmToken)
        return JsonObject(map)
    }

    companion object {
        private val APNS_TOKEN_REGEX = Regex("^(?:[0-9a-f]{2}){16,200}$")

        /** 校验是否为合法的小写十六进制推送令牌（16~200 字节）。 */
        fun isValidApnsToken(value: String?): Boolean =
            value != null && APNS_TOKEN_REGEX.matches(value)

        /** 将原始令牌字节格式化为小写十六进制字符串。 */
        fun hex(token: ByteArray): String = HexCodec.encode(token)

        /** 按主机协议严格校验并解析 `PushTarget` JSON，非法返回 null。 */
        fun fromJson(json: JsonElement?): PushTarget? {
            val obj = json as? JsonObject ?: return null
            val apns = obj.obj("apns") ?: return null
            val token = apns.str("token")?.takeIf { isValidApnsToken(it) } ?: return null
            val env = ApnsEnvironment.fromRawValue(apns.str("environment")) ?: return null
            val activityElem = obj["activity"]
            var start: String? = null
            var update: String? = null
            if (activityElem != null) {
                val actObj = activityElem as? JsonObject ?: return null
                if ("start" in actObj) {
                    start = actObj.str("start")?.takeIf { isValidApnsToken(it) } ?: return null
                }
                if ("update" in actObj) {
                    update = actObj.str("update")?.takeIf { isValidApnsToken(it) } ?: return null
                }
            }
            val fcmToken = obj.obj("fcm")?.str("token")?.takeIf { it.isNotEmpty() }
            return PushTarget(
                token = token,
                environment = env,
                activityStart = start,
                activityUpdate = update,
                fcmToken = fcmToken,
            )
        }
    }
}

/**
 * 设备在某台主机上的通知偏好设置（保存在主机端）。
 */
@Serializable
data class NotificationChoices(
    val permission: Boolean = true,
    val turnEnded: Boolean = true,
    val errors: Boolean = true,
    val routines: Boolean = false,
    val onlyAway: Boolean = true,
    val details: Boolean = true,
    val muted: List<String> = emptyList(),
    /** 主机存在可安装的 Kettu 更新通知（旧主机不返回时为 null）。 */
    val updates: Boolean? = null,
    /** 套餐限额达到 90%、耗尽或重置通知（旧主机不返回时为 null）。 */
    val planLimits: Boolean? = null,
    /** 工作流需求/任务等待或结束通知（旧主机不返回时为 null）。 */
    val tasks: Boolean? = null,
    val subscriptionExpiry: Boolean? = null,
    /** 新设备请求连接通知（旧主机不返回或非布尔时为 null）。 */
    @Serializable(with = LenientOptionalBooleanSerializer::class)
    val device: Boolean? = null,
) {
    companion object {
        const val MAX_MUTED: Int = 500

        /** 校验并解析部分通知偏好修改（对齐 `push.ts` 的 `parseChoices`）。 */
        fun parsePartial(json: JsonElement?): Map<String, Any>? {
            val obj = json as? JsonObject ?: return null
            val out = LinkedHashMap<String, Any>()
            val switches = listOf(
                "permission", "turnEnded", "errors", "routines", "onlyAway", "details",
                "updates", "planLimits", "subscriptionExpiry", "tasks", "device",
            )
            for (key in switches) {
                val elem = obj[key] ?: continue
                val prim = elem.primOrNull() ?: return null
                if (prim.isString) return null
                val b = prim.booleanOrNull ?: return null
                out[key] = b
            }
            if ("muted" in obj) {
                val arr = obj["muted"] as? JsonArray ?: return null
                if (arr.size > MAX_MUTED) return null
                val muted = LinkedHashSet<String>(arr.size)
                for (item in arr) {
                    val id = item.primOrNull()?.takeIf { it.isString }?.content ?: return null
                    if (!isPushId(id)) return null
                    muted.add(id)
                }
                out["muted"] = muted.toList()
            }
            return out
        }
    }
}

/** `notifications.set` 参数构造器，仅序列化发生变更的字段。 */
data class NotificationsUpdate(
    val target: Target = Target.Keep,
    val permission: Boolean? = null,
    val turnEnded: Boolean? = null,
    val errors: Boolean? = null,
    val routines: Boolean? = null,
    val onlyAway: Boolean? = null,
    val details: Boolean? = null,
    val muted: List<String>? = null,
    val updates: Boolean? = null,
    val planLimits: Boolean? = null,
    val tasks: Boolean? = null,
    val subscriptionExpiry: Boolean? = null,
    val device: Boolean? = null,
) {
    sealed class Target {
        /** 保持原推送目标不变。 */
        data object Keep : Target()

        /** 清空主机上保存的本设备推送目标。 */
        data object Clear : Target()

        /** 设置新的推送目标。 */
        data class Set(val target: PushTarget) : Target()
    }

    fun toJson(): JsonObject {
        val params = LinkedHashMap<String, JsonElement>()
        when (target) {
            Target.Keep -> Unit
            Target.Clear -> params["target"] = JsonNull
            is Target.Set -> params["target"] = target.target.toJson()
        }
        val choices = LinkedHashMap<String, JsonElement>()
        val switches = listOf(
            "permission" to permission,
            "turnEnded" to turnEnded,
            "errors" to errors,
            "routines" to routines,
            "onlyAway" to onlyAway,
            "details" to details,
            "updates" to updates,
            "planLimits" to planLimits,
            "subscriptionExpiry" to subscriptionExpiry,
            "tasks" to tasks,
            "device" to device,
        )
        for ((key, value) in switches) {
            if (value != null) choices[key] = JsonPrimitive(value)
        }
        if (muted != null) {
            choices["muted"] = JsonArray(muted.map { JsonPrimitive(it) })
        }
        if (choices.isNotEmpty()) {
            params["choices"] = JsonObject(choices)
        }
        return JsonObject(params)
    }
}

/** `notifications.get` 与 `notifications.set` 的主机应答状态。 */
data class NotificationsState(
    val choices: NotificationChoices,
    val hasTarget: Boolean,
    val hasActivityStart: Boolean,
    val hasActivityUpdate: Boolean,
    val signedIn: Boolean,
    val hostId: String,
    val hostKey: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (other is NotificationsState &&
            choices == other.choices &&
            hasTarget == other.hasTarget &&
            hasActivityStart == other.hasActivityStart &&
            hasActivityUpdate == other.hasActivityUpdate &&
            signedIn == other.signedIn &&
            hostId == other.hostId &&
            hostKey.contentEquals(other.hostKey))

    override fun hashCode(): Int {
        var r = choices.hashCode()
        r = 31 * r + hasTarget.hashCode()
        r = 31 * r + hasActivityStart.hashCode()
        r = 31 * r + hasActivityUpdate.hashCode()
        r = 31 * r + signedIn.hashCode()
        r = 31 * r + hostId.hashCode()
        r = 31 * r + hostKey.contentHashCode()
        return r
    }

    companion object {
        /** 解析主机返回的通知状态，并严格校验 `Relay.hostId(hostKey) == hostId`。 */
        fun fromJson(json: JsonElement?): NotificationsState? {
            val obj = json as? JsonObject ?: return null
            val choicesElem = obj["choices"] as? JsonObject ?: return null
            if ("subscriptionExpiry" in choicesElem &&
                NotificationChoices.parsePartial(jsonObj("subscriptionExpiry" to choicesElem["subscriptionExpiry"])) == null
            ) return null
            val choices = try {
                YuyuJson.decodeFromJsonElement(NotificationChoices.serializer(), choicesElem)
            } catch (_: Exception) {
                return null
            }
            val targetObj = obj.obj("target") ?: return null
            val apns = targetObj.bool("apns") ?: return null
            val start = targetObj.bool("activityStart") ?: return null
            val update = targetObj.bool("activityUpdate") ?: return null
            val signedIn = obj.bool("signedIn") ?: return null
            val hostObj = obj.obj("host") ?: return null
            val id = hostObj.str("id") ?: return null
            val keyText = hostObj.str("key") ?: return null
            val keyBytes = Base64Url.decode(keyText) ?: return null
            if (keyBytes.size != PushCrypto.KEY_BYTES) return null
            if (Relay.hostId(keyBytes) != id) return null
            return NotificationsState(
                choices = choices,
                hasTarget = apns,
                hasActivityStart = start,
                hasActivityUpdate = update,
                signedIn = signedIn,
                hostId = id,
                hostKey = keyBytes,
            )
        }
    }
}

/** 读写主机通知配置失败的异常。 */
class PushException(
    val reason: Reason,
    message: String = reason.name,
) : Exception(message) {
    enum class Reason {
        /** 主机协议版本低于 4 或未启用推送能力。 */
        UNSUPPORTED,

        /** 主机返回的状态格式非法或其签名公钥与主机 ID 不匹配。 */
        INVALID_STATE,
    }
}

/** 推送网关接收的请求载荷结构（用于 `push-vectors.json` 校验与协议互通）。 */
data class GatewayPushRequest(
    val time: Long,
    val token: String,
    val environment: ApnsEnvironment,
    val push: GatewayPush,
)

/** 推送网关投递指令分类。 */
sealed class GatewayPush {
    data class Alert(val sealed: String, val collapse: String) : GatewayPush()
    data class Background(val sealed: String) : GatewayPush()
    data class LiveActivityStart(val sealed: String, val attributes: String) : GatewayPush()
    data class LiveActivityUpdate(val event: String, val sealed: String) : GatewayPush()
}

/** 解析并严格校验推送网关请求 JSON（对照 `push.ts` 的 `parsePushRequest`）。 */
object PushRequestParser {
    private val COLLAPSE_REGEX = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val strictJson = Json { ignoreUnknownKeys = true; isLenient = false }

    fun parse(text: String): GatewayPushRequest? {
        if (text.length > PushCrypto.MAX_PUSH_BODY) return null
        val obj = try {
            strictJson.parseToJsonElement(text) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: return null

        val timePrim = obj["time"]?.primOrNull()?.takeIf { !it.isString } ?: return null
        val time = timePrim.longOrNull ?: return null
        if (time < 0L) return null
        val token = obj.str("token")?.takeIf { PushTarget.isValidApnsToken(it) } ?: return null
        val env = ApnsEnvironment.fromRawValue(obj.str("environment")) ?: return null
        val push = parseGatewayPush(obj.obj("push")) ?: return null
        return GatewayPushRequest(time = time, token = token, environment = env, push = push)
    }

    private fun isValidSealed(text: String?): Boolean =
        text != null && text.length <= PushCrypto.MAX_SEALED && Base64Url.isValidChars(text)

    private fun parseGatewayPush(obj: JsonObject?): GatewayPush? {
        if (obj == null) return null
        val sealed = obj.str("sealed")?.takeIf { isValidSealed(it) } ?: return null
        return when (obj.str("type")) {
            "alert" -> {
                val collapse = obj.str("collapse")?.takeIf { COLLAPSE_REGEX.matches(it) } ?: return null
                GatewayPush.Alert(sealed = sealed, collapse = collapse)
            }
            "background" -> GatewayPush.Background(sealed = sealed)
            "liveactivity" -> when (val event = obj.str("event")) {
                "start" -> {
                    val attributes = obj.str("attributes")?.takeIf { isValidSealed(it) } ?: return null
                    GatewayPush.LiveActivityStart(sealed = sealed, attributes = attributes)
                }
                "update", "end" -> GatewayPush.LiveActivityUpdate(event = event, sealed = sealed)
                else -> null
            }
            else -> null
        }
    }
}

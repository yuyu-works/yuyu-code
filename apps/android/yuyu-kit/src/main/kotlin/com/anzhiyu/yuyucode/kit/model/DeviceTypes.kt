package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import java.util.Base64
import kotlin.math.max
import kotlin.math.min

// ============================================================================
// 主机侧移动设备（模拟器 / 仿真器 / 真机）投屏与输入流控模型（1:1 对照 MobileDeviceTypes.swift）
// ============================================================================

/** 主机或目标移动设备尚未就绪的原因标识。 */
@Serializable(with = MobileDeviceProblemSerializer::class)
enum class MobileDeviceProblem(val rawValue: String) {
    XCODE_MISSING("xcode-missing"),
    APPLE_SILICON_REQUIRED("apple-silicon-required"),
    ANDROID_SDK_MISSING("android-sdk-missing"),
    DEVELOPER_MODE_OFF("developer-mode-off"),
    NOT_PAIRED("not-paired"),
    DDI_NOT_MOUNTED("ddi-not-mounted"),
    USB_REQUIRED("usb-required"),
    IOS_27_FOR_INPUT("ios-27-for-input"),
    RUNNER_UNSIGNED("runner-unsigned"),
    RUNNER_UNTRUSTED("runner-untrusted"),
    UI_AUTOMATION_OFF("ui-automation-off"),
    USB_DEBUGGING_UNAUTHORIZED("usb-debugging-unauthorized"),
    OFFLINE("offline");

    companion object {
        fun fromRaw(raw: String?): MobileDeviceProblem? = entries.firstOrNull { it.rawValue == raw }
        fun known(raw: List<String>?): List<MobileDeviceProblem> = raw?.mapNotNull { fromRaw(it) } ?: emptyList()
    }
}

private object MobileDeviceProblemSerializer : KSerializer<MobileDeviceProblem> {
    override val descriptor = PrimitiveSerialDescriptor("MobileDeviceProblem", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: MobileDeviceProblem) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): MobileDeviceProblem =
        MobileDeviceProblem.fromRaw(decoder.decodeString())
            ?: throw SerializationException("未知 MobileDeviceProblem")
}

/** 当前正在操控移动设备的操作者。 */
@Serializable
data class MobileDeviceOperator(
    val sessionId: String? = null,
    val agentName: String? = null,
    /** true 表示用户手动接管，此时 Agent 操作会被拒绝直至交还。 */
    val user: Boolean = false,
)

/** 主机上发现的单个移动设备（iOS 模拟器/真机、Android 仿真器/真机）。 */
@Serializable
data class MobileDevice(
    /** 如 `ios-sim:<udid>`、`ios:<udid>`、`android:<serial>` 或 `avd:<name>`。 */
    val id: String,
    val platform: Platform,
    val kind: Kind,
    val name: String,
    val osVersion: String? = null,
    val model: String? = null,
    val state: State,
    val connection: Connection? = null,
    val sessionId: String? = null,
    @SerialName("operator")
    val operatedBy: MobileDeviceOperator? = null,
    @SerialName("problems")
    val rawProblems: List<String> = emptyList(),
    val input: Boolean = false,
    val bootedByHost: Boolean = false,
) {
    @Serializable
    enum class Platform {
        @SerialName("ios")
        IOS,

        @SerialName("android")
        ANDROID,
    }

    @Serializable
    enum class Kind {
        @SerialName("simulator")
        SIMULATOR,

        @SerialName("emulator")
        EMULATOR,

        @SerialName("physical")
        PHYSICAL,
    }

    @Serializable
    enum class State {
        @SerialName("booted")
        BOOTED,

        @SerialName("booting")
        BOOTING,

        @SerialName("shutdown")
        SHUTDOWN,

        @SerialName("connected")
        CONNECTED,

        @SerialName("unavailable")
        UNAVAILABLE,
    }

    @Serializable(with = MobileDeviceConnectionSerializer::class)
    enum class Connection(val rawValue: String) {
        USB("usb"),
        NETWORK("network");

        companion object {
            fun fromRaw(raw: String?): Connection? = entries.firstOrNull { it.rawValue == raw }
        }
    }

    /** 当前客户端已知的就绪问题列表（自动过滤未来新增的未知标识）。 */
    val problems: List<MobileDeviceProblem> get() = MobileDeviceProblem.known(rawProblems)

    /** 是否为虚拟设备（模拟器或仿真器）。 */
    val isVirtual: Boolean get() = kind != Kind.PHYSICAL

    /** 是否支持双指触控（Android 设备及 iOS 真机支持，iOS 模拟器仅支持单指）。 */
    val takesTwoFingers: Boolean get() = platform == Platform.ANDROID || kind == Kind.PHYSICAL

    companion object {
        /** 容错解码设备列表，跳过无法识别的新设备条目而不致整个列表失败。 */
        fun listFromJson(json: JsonElement?): List<MobileDevice> {
            val arr = json as? JsonArray ?: return emptyList()
            return arr.mapNotNull { runCatching { ModelJson.decodeFromJsonElement<MobileDevice>(it) }.getOrNull() }
        }
    }
}

private object MobileDeviceConnectionSerializer : KSerializer<MobileDevice.Connection> {
    override val descriptor = PrimitiveSerialDescriptor("MobileDevice.Connection", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: MobileDevice.Connection) = encoder.encodeString(value.rawValue)
    override fun deserialize(decoder: Decoder): MobileDevice.Connection =
        MobileDevice.Connection.fromRaw(decoder.decodeString())
            ?: throw SerializationException("未知设备连接类型")
}

/** 主机运行移动设备的环境能力摘要。 */
@Serializable
data class MobileDeviceEnvironment(
    /** `darwin`、`linux` 或 `win32`。 */
    val platform: String = "",
    val ios: Boolean = false,
    val iosStream: Boolean = false,
    val android: Boolean = false,
    @SerialName("problems")
    val rawProblems: List<String> = emptyList(),
) {
    val problems: List<MobileDeviceProblem> get() = MobileDeviceProblem.known(rawProblems)
    val runsDevices: Boolean get() = ios || android
}

/** 设备视频流的分辨率、方向与编解码器描述。 */
@Serializable
data class MobileDeviceScreen(
    val width: Int,
    val height: Int,
    /** `portrait`、`portrait_upside_down`、`landscape_left` 或 `landscape_right`。 */
    val orientation: String,
    /** WebCodecs 格式字符串，如 `avc1.640033` 或 `hvc1.1.6.L153.B0`。 */
    val codec: String,
)

/** 模拟器外观边框及屏幕挖孔位置（竖屏坐标系）。 */
data class MobileDeviceChrome(
    val width: Double,
    val height: Double,
    val screen: Rect,
    /** 屏幕四角圆角半径：左上、右上、右下、左下。 */
    val radii: List<Double>,
    val pictures: List<Picture>,
) {
    data class Rect(val x: Double, val y: Double, val width: Double, val height: Double) {
        companion object {
            fun fromJson(json: JsonElement?): Rect? {
                val obj = json as? JsonObject ?: return null
                val x = obj.double("x") ?: return null
                val y = obj.double("y") ?: return null
                val w = obj.double("width")?.takeIf { it >= 0.0 } ?: return null
                val h = obj.double("height")?.takeIf { it >= 0.0 } ?: return null
                return Rect(x, y, w, h)
            }
        }
    }

    data class Picture(val rect: Rect, val png: ByteArray) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is Picture && rect == other.rect && png.contentEquals(other.png))

        override fun hashCode(): Int = 31 * rect.hashCode() + png.contentHashCode()
    }

    class MalformedException : Exception("设备边框数据格式无效")

    companion object {
        fun read(result: JsonObject): MobileDeviceChrome? {
            val frame = result["frame"] ?: throw MalformedException()
            if (frame is JsonNull) return null
            val obj = frame as? JsonObject ?: throw MalformedException()
            val width = obj.double("width")?.takeIf { it > 0.0 } ?: throw MalformedException()
            val height = obj.double("height")?.takeIf { it > 0.0 } ?: throw MalformedException()
            val screen = Rect.fromJson(obj["screen"]) ?: throw MalformedException()
            val radiiArr = obj["radii"] as? JsonArray ?: throw MalformedException()
            val corners = radiiArr.mapNotNull { (it as? JsonPrimitive)?.content?.toDoubleOrNull() }
            if (corners.size != 4) throw MalformedException()
            val imagesArr = obj["images"] as? JsonArray ?: throw MalformedException()
            val pictures = imagesArr.map { imgEl ->
                val imgObj = imgEl as? JsonObject ?: throw MalformedException()
                val rect = Rect.fromJson(imgObj) ?: throw MalformedException()
                val b64 = imgObj.str("png") ?: throw MalformedException()
                val png = runCatching { Base64.getDecoder().decode(b64) }.getOrNull() ?: throw MalformedException()
                Picture(rect, png)
            }
            return MobileDeviceChrome(width, height, screen, corners, pictures)
        }
    }
}

/** 移动设备硬件/系统按键。 */
@Serializable
enum class MobileDeviceButton(val rawValue: String) {
    @SerialName("back")
    BACK("back"),

    @SerialName("home")
    HOME("home"),

    @SerialName("recents")
    RECENTS("recents"),

    @SerialName("lock")
    LOCK("lock"),

    @SerialName("volumeDown")
    VOLUME_DOWN("volumeDown"),

    @SerialName("volumeUp")
    VOLUME_UP("volumeUp"),

    @SerialName("rotate")
    ROTATE("rotate");

    companion object {
        /** 返回指定平台支持的按键列表（iOS 不含返回键）。 */
        fun of(platform: MobileDevice.Platform): List<MobileDeviceButton> =
            if (platform == MobileDevice.Platform.ANDROID) entries.toList() else entries.filter { it != BACK }
    }
}

/** 发送给移动设备的远程操作输入。 */
sealed class MobileDeviceInput {
    enum class TouchPhase(val rawValue: String) { BEGIN("begin"), MOVE("move"), END("end") }
    enum class KeyPhase(val rawValue: String) { DOWN("down"), UP("up") }

    /** 归一化坐标 `[0, 1]` 的触控事件。 */
    data class Touch(val phase: TouchPhase, val x: Double, val y: Double, val finger: Int) : MobileDeviceInput()

    /** 非文本按键事件（使用 `KeyboardEvent.code`，如 `Enter`、`ArrowLeft`）。 */
    data class Key(val phase: KeyPhase, val code: String) : MobileDeviceInput()

    /** 文本输入（支持中文等多字节输入法文本）。 */
    data class Text(val text: String) : MobileDeviceInput()

    /** 硬件/系统按键。 */
    data class Button(val button: MobileDeviceButton) : MobileDeviceInput()

    val movingFinger: Int?
        get() = if (this is Touch && phase == TouchPhase.MOVE) finger else null

    fun toJson(): JsonObject = when (this) {
        is Touch -> {
            val cx = if (x.isFinite()) min(1.0, max(0.0, x)) else 0.0
            val cy = if (y.isFinite()) min(1.0, max(0.0, y)) else 0.0
            buildJsonObject {
                put("type", "touch")
                put("phase", phase.rawValue)
                put("x", cx)
                put("y", cy)
                put("finger", finger)
            }
        }
        is Key -> buildJsonObject {
            put("type", "key")
            put("phase", phase.rawValue)
            put("code", code)
        }
        is Text -> buildJsonObject {
            put("type", "text")
            put("text", text)
        }
        is Button -> buildJsonObject {
            put("type", "button")
            put("button", button.rawValue)
        }
    }
}

/** 移动设备输入有序队列（自动合并同指尾部连续 Move，防止弱网下拖拽积压）。 */
class MobileDeviceInputQueue {
    private val waiting = ArrayDeque<MobileDeviceInput>()

    val isEmpty: Boolean get() = waiting.isEmpty()

    fun add(input: MobileDeviceInput) {
        val finger = input.movingFinger
        if (finger != null) {
            val idx = waiting.indexOfLast { it.movingFinger == finger }
            if (idx >= 0 && (idx until waiting.size).all { waiting[it].movingFinger != null }) {
                waiting[idx] = input
                return
            }
        }
        waiting.addLast(input)
    }

    fun next(): MobileDeviceInput? = if (waiting.isEmpty()) null else waiting.removeFirst()
}

/** 单帧设备投屏数据。 */
data class MobileDeviceFrame(
    val deviceId: String,
    val seq: Int,
    val kind: Kind,
    val data: ByteArray,
) {
    enum class Kind(val rawValue: String) {
        DESCRIPTION("description"),
        KEY("key"),
        DELTA("delta"),
        SEED("seed");

        companion object {
            fun fromRaw(raw: String?): Kind? = entries.firstOrNull { it.rawValue == raw }
        }
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is MobileDeviceFrame) return false
        return deviceId == other.deviceId && seq == other.seq && kind == other.kind && data.contentEquals(other.data)
    }

    override fun hashCode(): Int {
        var r = deviceId.hashCode()
        r = 31 * r + seq
        r = 31 * r + kind.hashCode()
        r = 31 * r + data.contentHashCode()
        return r
    }
}

/** 视频流状态。 */
enum class MobileDeviceStreamState(val rawValue: String) {
    STARTING("starting"),
    LIVE("live"),
    STOPPED("stopped"),
    ERROR("error");

    companion object {
        fun fromRaw(raw: String?): MobileDeviceStreamState? = entries.firstOrNull { it.rawValue == raw }
    }
}

/** 主机设备服务推送事件。 */
sealed class MobileDeviceEvent {
    data class Changed(val devices: List<MobileDevice>) : MobileDeviceEvent()
    data class Screen(val deviceId: String, val screen: MobileDeviceScreen) : MobileDeviceEvent()
    data class Frame(val frame: MobileDeviceFrame) : MobileDeviceEvent()
    data class Stream(val deviceId: String, val state: MobileDeviceStreamState, val error: String?) : MobileDeviceEvent()
    data class Opened(val deviceId: String, val sessionId: String) : MobileDeviceEvent()
    data object Restarted : MobileDeviceEvent()
    data class Other(val type: String) : MobileDeviceEvent()

    class MalformedException(val eventType: String) : Exception("损坏的移动设备事件: $eventType")

    companion object {
        fun isDeviceEvent(type: String): Boolean = type.startsWith("device.") || type.startsWith("devices.")

        fun fromJson(json: JsonObject): MobileDeviceEvent {
            val type = json.str("type") ?: ""
            val deviceId = json.str("deviceId")
            return when (type) {
                "devices.changed" -> {
                    val devicesEl = json["devices"]
                    if (devicesEl !is JsonArray) throw MalformedException(type)
                    Changed(MobileDevice.listFromJson(devicesEl))
                }
                "device.screen" -> {
                    if (deviceId == null) throw MalformedException(type)
                    val screen = json["screen"]
                        ?.let { runCatching { ModelJson.decodeFromJsonElement<MobileDeviceScreen>(it) }.getOrNull() }
                        ?: throw MalformedException(type)
                    Screen(deviceId, screen)
                }
                "device.frame" -> {
                    if (deviceId == null) throw MalformedException(type)
                    val seq = json.int("seq") ?: throw MalformedException(type)
                    val kind = MobileDeviceFrame.Kind.fromRaw(json.str("kind")) ?: throw MalformedException(type)
                    val encoded = json.str("data") ?: throw MalformedException(type)
                    val bytes = runCatching { Base64.getDecoder().decode(encoded) }.getOrNull()
                        ?: throw MalformedException(type)
                    Frame(MobileDeviceFrame(deviceId, seq, kind, bytes))
                }
                "device.stream" -> {
                    if (deviceId == null) throw MalformedException(type)
                    val state = MobileDeviceStreamState.fromRaw(json.str("state")) ?: throw MalformedException(type)
                    Stream(deviceId, state, json.str("error"))
                }
                "device.opened" -> {
                    val sessionId = json.str("sessionId")
                    if (deviceId == null || sessionId == null) throw MalformedException(type)
                    Opened(deviceId, sessionId)
                }
                "devices.restarted" -> Restarted
                else -> Other(type)
            }
        }
    }
}

/** 移动设备投屏流控与文本切片常量。 */
object MobileDeviceFlow {
    /** 未确认帧上限，超过后主机自动跳至下一关键帧。 */
    const val WINDOW = 8
    /** 单次文本输入最大 UTF-16 码元数。 */
    const val MAX_TEXT = 4096

    /** 按主机协议清洗非法控制字符（保留 Tab 和 LF）并按不超过 [MAX_TEXT] UTF-16 单元分片（不截断代理对）。 */
    fun textPieces(text: String): List<String> {
        val pieces = mutableListOf<String>()
        val current = StringBuilder()
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            val charCount = Character.charCount(cp)
            i += charCount
            if (!isAllowed(cp)) continue
            if (current.length + charCount > MAX_TEXT && current.isNotEmpty()) {
                pieces.add(current.toString())
                current.setLength(0)
            }
            current.appendCodePoint(cp)
        }
        if (current.isNotEmpty()) pieces.add(current.toString())
        return pieces
    }

    private fun isAllowed(codePoint: Int): Boolean = when (codePoint) {
        0x09, 0x0A -> true
        in 0x00..0x1F, 0x7F -> false
        else -> true
    }
}

/** 单设备帧确认合并器（仅保留最新已解码帧号）。 */
class MobileDeviceAcks {
    private var waiting: Int? = null

    /** 记录某帧已解码或跳过；若此前无待发确认则返回 true 提醒调度发送。 */
    fun done(seq: Int): Boolean {
        val wasEmpty = waiting == null
        waiting = seq
        return wasEmpty
    }

    /** 取出并清空待发送的最新确认帧号。 */
    fun take(): Int? {
        val current = waiting
        waiting = null
        return current
    }

    fun reset() {
        waiting = null
    }
}

/** 视频帧解码门控：在配置变更、丢帧或重连后丢弃关键帧之前的 delta 帧。 */
class MobileDeviceFrameGate {
    enum class Step { CONFIGURE, DECODE, SEED, SKIP }

    var waitingForKey: Boolean = true
        private set

    fun admit(kind: MobileDeviceFrame.Kind): Step = when (kind) {
        MobileDeviceFrame.Kind.DESCRIPTION -> {
            waitingForKey = true
            Step.CONFIGURE
        }
        MobileDeviceFrame.Kind.SEED -> Step.SEED
        MobileDeviceFrame.Kind.KEY -> {
            waitingForKey = false
            Step.DECODE
        }
        MobileDeviceFrame.Kind.DELTA -> if (waitingForKey) Step.SKIP else Step.DECODE
    }

    fun lost() {
        waitingForKey = true
    }
}

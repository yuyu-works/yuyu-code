package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import kotlin.math.roundToLong

/**
 * Direction of battery power flow when a battery wattage reading is present.
 */
enum class HostBatteryPowerState(val rawValue: String) {
    CHARGING("charging"),
    DISCHARGING("discharging"),
    IDLE("idle");

    companion object {
        /** Returns the matching power state for a wire string, or null when unrecognized. */
        fun fromRaw(raw: String?): HostBatteryPowerState? =
            entries.firstOrNull { it.rawValue == raw }
    }
}

/**
 * Single overview power reading for compact load headers: whole-system draw first,
 * falling back to CPU package draw explicitly tagged as [Kind.CPU].
 */
data class PrimaryPowerReading(
    val kind: Kind,
    val watts: Double,
) {
    enum class Kind {
        SYSTEM,
        CPU,
    }
}

/**
 * Unprivileged power consumption readings reported by a host, in watts.
 * Omitted on [HostLoad] when no field holds a valid, reliable sensor reading.
 */
@Serializable(with = HostPowerLoadSerializer::class)
data class HostPowerLoad(
    /** Whole-system power draw in watts; null when hardware/OS cannot report it reliably. */
    val systemWatts: Double? = null,
    /** CPU package power draw in watts (for example Linux RAPL); null when unavailable. */
    val cpuWatts: Double? = null,
    /** Battery charge or discharge power magnitude in watts; null when unavailable. */
    val batteryWatts: Double? = null,
    /** Direction of [batteryWatts] when a battery wattage reading is present. */
    val batteryState: HostBatteryPowerState? = null,
) {
    /**
     * Picks the single headline power reading for overview headers: whole-system power first,
     * else CPU package power explicitly tagged as [PrimaryPowerReading.Kind.CPU].
     * Never promotes battery-only wattage into a system or CPU reading.
     */
    val primaryReading: PrimaryPowerReading?
        get() = primaryReading(this)

    companion object {
        /**
         * Validates and normalizes an untrusted JSON `power` payload.
         * Returns null when the payload is malformed, contains invalid numbers or states,
         * or carries no wattage readings at all (never fabricates `0 W`).
         * Strips `batteryState` whenever `batteryWatts` is absent.
         */
        fun parse(element: JsonElement?): HostPowerLoad? {
            val obj = element as? JsonObject ?: return null

            val systemWatts = parseOptionalWatts(obj, "systemWatts") ?: return null
            val cpuWatts = parseOptionalWatts(obj, "cpuWatts") ?: return null
            val batteryWatts = parseOptionalWatts(obj, "batteryWatts") ?: return null

            val sys = systemWatts.value
            val cpu = cpuWatts.value
            val bat = batteryWatts.value
            if (sys == null && cpu == null && bat == null) return null

            val rawStateEl = obj["batteryState"]
            val batteryState = if (rawStateEl == null || rawStateEl is JsonNull) {
                null
            } else {
                val prim = rawStateEl as? JsonPrimitive ?: return null
                if (!prim.isString) return null
                val parsed = HostBatteryPowerState.fromRaw(prim.content) ?: return null
                if (bat != null) parsed else null
            }

            return HostPowerLoad(
                systemWatts = sys,
                cpuWatts = cpu,
                batteryWatts = bat,
                batteryState = batteryState,
            )
        }

        /**
         * Picks the primary overview reading: whole-system power first, then CPU power.
         * Returns null when [power] is null or only reports battery power.
         */
        fun primaryReading(power: HostPowerLoad?): PrimaryPowerReading? {
            if (power == null) return null
            val sys = power.systemWatts
            if (sys != null && sys.isFinite() && sys >= 0.0) {
                return PrimaryPowerReading(PrimaryPowerReading.Kind.SYSTEM, normalizeZero(sys))
            }
            val cpu = power.cpuWatts
            if (cpu != null && cpu.isFinite() && cpu >= 0.0) {
                return PrimaryPowerReading(PrimaryPowerReading.Kind.CPU, normalizeZero(cpu))
            }
            return null
        }

        /**
         * Formats power draw in watts rounded to one decimal place while stripping a trailing ".0"
         * (for example "10.3 W", "30 W", "0 W").
         */
        fun formatWatts(watts: Double): String {
            if (!watts.isFinite() || watts <= 0.0) return "0 W"
            val tenths = (watts * 10.0).roundToLong()
            if (tenths <= 0L) return "0 W"
            val whole = tenths / 10L
            val frac = tenths % 10L
            return if (frac == 0L) "$whole W" else "$whole.$frac W"
        }

        private class ParsedOptionalDouble(val value: Double?)

        /**
         * Parses an optional non-negative finite number field.
         * Returns null if the field is present with an invalid type or value;
         * returns [ParsedOptionalDouble] wrapping null when the field is absent or JSON null.
         */
        private fun parseOptionalWatts(obj: JsonObject, key: String): ParsedOptionalDouble? {
            val el = obj[key]
            if (el == null || el is JsonNull) return ParsedOptionalDouble(null)
            val prim = el as? JsonPrimitive ?: return null
            if (prim.isString) return null
            val num = prim.doubleOrNull ?: return null
            if (!num.isFinite() || num < 0.0) return null
            return ParsedOptionalDouble(normalizeZero(num))
        }

        private fun normalizeZero(value: Double): Double = if (value == 0.0) 0.0 else value
    }
}

private object HostPowerLoadSerializer : KSerializer<HostPowerLoad> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("HostPowerLoad")

    override fun serialize(encoder: Encoder, value: HostPowerLoad) {
        val jsonEncoder = encoder as? JsonEncoder
            ?: throw SerializationException("HostPowerLoad only supports JSON encoding")
        val obj = buildJsonObject {
            putOptionalWatts("systemWatts", value.systemWatts)
            putOptionalWatts("cpuWatts", value.cpuWatts)
            putOptionalWatts("batteryWatts", value.batteryWatts)
            if (value.batteryWatts != null && value.batteryState != null) {
                put("batteryState", value.batteryState.rawValue)
            }
        }
        jsonEncoder.encodeJsonElement(obj)
    }

    override fun deserialize(decoder: Decoder): HostPowerLoad {
        val jsonDecoder = decoder as? JsonDecoder
            ?: throw SerializationException("HostPowerLoad only supports JSON decoding")
        val element = jsonDecoder.decodeJsonElement()
        return HostPowerLoad.parse(element)
            ?: throw SerializationException("Invalid or empty HostPowerLoad payload")
    }

    private fun kotlinx.serialization.json.JsonObjectBuilder.putOptionalWatts(
        key: String,
        value: Double?,
    ) {
        if (value != null && value.isFinite() && value >= 0.0) {
            put(key, if (value == 0.0) 0.0 else value)
        } else {
            put(key, JsonNull)
        }
    }
}

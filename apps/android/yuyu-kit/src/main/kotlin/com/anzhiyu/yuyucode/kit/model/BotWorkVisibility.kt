package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

@Serializable(with = BotWorkVisibilitySerializer::class)
enum class BotWorkVisibility(val rawValue: String) {
    PROJECT("project"),
    BOT_PRIVATE("bot_private"),
}

private object BotWorkVisibilitySerializer : KSerializer<BotWorkVisibility> {
    override val descriptor = PrimitiveSerialDescriptor("BotWorkVisibility", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: BotWorkVisibility) = encoder.encodeString(value.rawValue)

    override fun deserialize(decoder: Decoder): BotWorkVisibility =
        if (decoder.decodeString() == "project") BotWorkVisibility.PROJECT else BotWorkVisibility.BOT_PRIVATE
}

/** Only work lacking an explicit visibility inherits its owning Bot's preference. */
fun SessionSummary.isBotWorkListedInProject(owner: BotView?): Boolean {
    if (scratch || !isBotWork) return false
    val ref = bot ?: return false
    return when (ref.visibility) {
        BotWorkVisibility.PROJECT -> true
        BotWorkVisibility.BOT_PRIVATE -> false
        null -> owner != null && owner.id == ref.botId && owner.showWorkInProjects == true
    }
}

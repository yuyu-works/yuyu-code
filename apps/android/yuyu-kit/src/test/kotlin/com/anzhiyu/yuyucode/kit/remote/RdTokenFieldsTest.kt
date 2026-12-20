package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.long
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RdTokenFieldsTest {
    @Test
    fun sharedKeyIdAndAliasRules() {
        val vectors = loadTestResourceJson("rd-relay-vectors.json")
        val signed = SignedRegionList.fromJson(vectors.obj("sponsors"))!!
        val keys = mapOf(signed.key to vectors.str("regionKey")!!)
        val region = RelayRegions.verify(signed, "https://main.example", keys, sponsors = true)!!.regions.single()
        val now = vectors.long("now")!!
        val expiry = now + 3_600_000L
        val scope = jsonObj("n" to region.id, "rd" to region.rd!!.generation, "i" to now, "e" to expiry)
        val signature = Base64Url.encode(ByteArray(64) { 1 })
        val cases = Json.parseToJsonElement(loadTestResourceText("rd-token-fields.json")).jsonArray
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val payload = JsonObject(scope + case.obj("fields")!!)
            val token = "kr2." + Base64Url.encode(payload.toString().encodeToByteArray()) + ".$signature"
            val entry = RelayToken.NodeToken(token, expiry)
            val held = RelayToken("never-forward", expiry, nodeTokens = mapOf(region.id to entry))
            val grant = region.rdGrant(held, now)
            assertEquals(case.bool("valid")!!, grant != null, case.str("name"))
            if (grant != null) assertTrue(grant.validForDial(now), case.str("name"))
        }
    }
}

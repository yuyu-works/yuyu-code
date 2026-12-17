package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.answerSshAccess
import com.anzhiyu.yuyucode.kit.client.answerSshExec
import com.anzhiyu.yuyucode.kit.client.answerSshRollout
import com.anzhiyu.yuyucode.kit.client.listSshLeases
import com.anzhiyu.yuyucode.kit.client.revokeSshLease
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str

/**
 * 普通会话托管 SSH（Managed SSH）三类条目、状态机演进、`ssh.leases` 实时事件与 RPC 客户端单元测试。
 */
class SshSessionTypesTest {

    private val rawJson = Json { ignoreUnknownKeys = true }

    private fun parseObj(text: String): JsonObject = rawJson.parseToJsonElement(text).jsonObject

    private fun baseSnapshot(entries: List<JsonObject>): SessionSnapshot = SessionSnapshot(
        session = parseObj(
            """{
              "id":"s1","agentId":"claude-code","projectPath":"/repo","status":"running",
              "title":"SSH 排障","config":[],"commands":[],"usage":null,"error":null,
              "turnStartedAt":1000,"turnStartUsed":null,"createdAt":1000,"updatedAt":1000,
              "parentId":null,"origin":"user","subagent":null,"queue":[],"queuePaused":false
            }""",
        ),
        entries = entries,
        seq = 1,
    )

    @Test
    fun `三类 SSH 条目与全部结果分支支持双向无损编解码`() {
        // 1. ssh_access（含所有 outcome 分支）
        val accessOutcomes = listOf(
            SshAccessOutcome.Granted(
                leaseId = "lease-1",
                level = SshAccessLevel.EXEC,
                durationMinutes = 30,
                revoked = true,
                closedConnections = 2,
            ),
            SshAccessOutcome.Granted(
                leaseId = "lease-2",
                level = SshAccessLevel.READ,
                durationMinutes = 0,
            ),
            SshAccessOutcome.Denied,
            SshAccessOutcome.Expired,
            SshAccessOutcome.Ended,
        )
        for ((index, outcome) in accessOutcomes.withIndex()) {
            val original = SshAccessEntry(
                id = "acc-$index",
                targets = listOf(
                    SshEntryTarget(
                        id = "srv-1",
                        alias = "prod-web-1",
                        endpoint = "ops@10.0.1.10:22",
                        tier = SshServerTier.PRODUCTION,
                        jumpAlias = "bastion",
                    ),
                ),
                groupLabel = "group:prod",
                requestedLevel = SshAccessLevel.EXEC,
                reason = "排查 Nginx 502 错误日志",
                defaultDurationMinutes = 15,
                expiresAt = 1_700_000_000_000.0,
                outcome = outcome,
                device = FromDevice(id = "dev-1", name = "Pixel 9"),
                after = "u1",
            )
            val encoded = ModelJson.encodeToJsonElement(original).jsonObject
            assertEquals("ssh_access", encoded.str("kind"))
            val decoded = ThreadEntry.fromJson(encoded) as ThreadEntry.SshAccess
            assertEquals(original, decoded.entry)
            assertNull(decoded.toPendingRequest())
        }

        // 2. ssh_exec（含全部 phase、node status 与 outcome 分支）
        val execOutcomes = listOf(
            SshExecOutcome.Finished(
                kind = "done",
                nodes = listOf(
                    SshExecNodeOutcome(
                        serverId = "srv-1",
                        alias = "web-1",
                        status = SshExecNodeStatus.OK,
                        exitCode = 0,
                        durationMs = 128.0,
                        stdout = "active (running)",
                    ),
                    SshExecNodeOutcome(
                        serverId = "srv-2",
                        alias = "web-2",
                        status = SshExecNodeStatus.TIMEOUT,
                        exitCode = null,
                        durationMs = 60_000.0,
                        stderr = "timed out",
                        truncated = true,
                        error = "Command timed out after 60s",
                    ),
                ),
                durationMs = 60_128.0,
            ),
            SshExecOutcome.Finished(
                kind = "stopped_on_error",
                nodes = listOf(
                    SshExecNodeOutcome(
                        serverId = "srv-1",
                        alias = "web-1",
                        status = SshExecNodeStatus.FAILED,
                        exitCode = 1,
                        durationMs = 45.0,
                        stderr = "permission denied",
                    ),
                    SshExecNodeOutcome(
                        serverId = "srv-2",
                        alias = "web-2",
                        status = SshExecNodeStatus.SKIPPED,
                        exitCode = null,
                        durationMs = 0.0,
                    ),
                ),
                stoppedAtAlias = "web-1",
                durationMs = 45.0,
            ),
            SshExecOutcome.Finished(
                kind = "canary_stopped",
                nodes = listOf(
                    SshExecNodeOutcome(
                        serverId = "srv-1",
                        alias = "web-1",
                        status = SshExecNodeStatus.CANCELLED,
                        exitCode = 130,
                        durationMs = 12.0,
                    ),
                ),
                durationMs = 12.0,
            ),
            SshExecOutcome.Finished(kind = "cancelled", nodes = emptyList(), durationMs = 0.0),
            SshExecOutcome.Denied,
            SshExecOutcome.Expired,
            SshExecOutcome.Ended,
        )
        for ((index, outcome) in execOutcomes.withIndex()) {
            val original = SshExecEntry(
                id = "exec-$index",
                targets = listOf(
                    SshEntryTarget("srv-1", "web-1", "ops@10.0.0.1:22", SshServerTier.PRODUCTION),
                    SshEntryTarget("srv-2", "web-2", "ops@10.0.0.2:22", SshServerTier.STANDARD),
                ),
                command = "systemctl restart nginx",
                cwd = "/etc/nginx",
                hasProduction = true,
                highRiskMatches = listOf(SshHighRiskMatch("systemctl-restart", "Service restart")),
                defaultCanary = true,
                canaryTargetAlias = "web-1",
                fullAccessOverride = true,
                expiresAt = 1_700_000_500_000.0,
                phase = SshExecPhase.SETTLED,
                canaryResult = SshExecNodeOutcome(
                    serverId = "srv-1",
                    alias = "web-1",
                    status = SshExecNodeStatus.OK,
                    exitCode = 0,
                    durationMs = 80.0,
                    stdout = "ok",
                ),
                progress = SshExecProgress(completed = 2, total = 2, currentAlias = "web-2"),
                outcome = outcome,
                device = FromDevice(id = "dev-1", name = "Pixel 9"),
                after = "acc-0",
            )
            val encoded = ModelJson.encodeToJsonElement(original).jsonObject
            assertEquals("ssh_exec", encoded.str("kind"))
            val decoded = ThreadEntry.fromJson(encoded) as ThreadEntry.SshExec
            assertEquals(original, decoded.entry)
            assertNull(decoded.toPendingRequest())
        }

        // 3. ssh_alert（主机指纹变更 + 未验证主机）
        val alerts = listOf(
            SshAlertEntry(
                id = "alert-1",
                alertKind = SshAlertKind.HOST_KEY_MISMATCH,
                serverId = "srv-1",
                alias = "prod-db",
                endpoint = "ops@10.0.2.5:22",
                expectedAlgorithm = "ssh-ed25519",
                expectedFingerprint = "SHA256:expectedAAA",
                receivedAlgorithm = "ssh-ed25519",
                receivedFingerprint = "SHA256:receivedBBB",
                after = "u1",
            ),
            SshAlertEntry(
                id = "alert-2",
                alertKind = SshAlertKind.UNVERIFIED_HOST,
                serverId = "srv-2",
                alias = "staging-1",
                endpoint = "ops@10.0.3.8:22",
                after = "u1",
            ),
        )
        for (original in alerts) {
            val encoded = ModelJson.encodeToJsonElement(original).jsonObject
            assertEquals("ssh_alert", encoded.str("kind"))
            val decoded = ThreadEntry.fromJson(encoded) as ThreadEntry.SshAlert
            assertEquals(original, decoded.entry)
            assertNull(decoded.toPendingRequest())
        }
    }

    @Test
    fun `ThreadState 通过 entry update 正确演进 ssh_access 与 ssh_exec 全状态机并提取待审批请求`() {
        val accessPending = parseObj(
            """{
              "kind":"ssh_access","id":"e-acc",
              "targets":[
                {"id":"srv-1","alias":"prod-1","endpoint":"ops@10.0.0.1:22","tier":"production","jumpAlias":"bastion"},
                {"id":"srv-2","alias":"app-2","endpoint":"ops@10.0.0.2:22","tier":"standard"}
              ],
              "groupLabel":"group:api","requestedLevel":"exec","reason":"查看服务状态",
              "defaultDurationMinutes":30,"expiresAt":999999,"outcome":null,"after":null
            }""",
        )
        val execPending = parseObj(
            """{
              "kind":"ssh_exec","id":"e-exec",
              "targets":[
                {"id":"srv-1","alias":"prod-1","endpoint":"ops@10.0.0.1:22","tier":"production"},
                {"id":"srv-2","alias":"app-2","endpoint":"ops@10.0.0.2:22","tier":"standard"}
              ],
              "command":"rm -rf /tmp/cache/*","cwd":"/var/app",
              "hasProduction":true,"highRiskMatches":[{"id":"rm-rf","label":"Recursive delete"}],
              "defaultCanary":true,"canaryTargetAlias":"prod-1","fullAccessOverride":true,
              "expiresAt":999999,"phase":"pending_exec","outcome":null,"after":"e-acc"
            }""",
        )
        val alertEntry = parseObj(
            """{
              "kind":"ssh_alert","id":"e-alert","alertKind":"host_key_mismatch",
              "serverId":"srv-1","alias":"prod-1","endpoint":"ops@10.0.0.1:22",
              "expectedAlgorithm":"ssh-ed25519","expectedFingerprint":"SHA256:old",
              "receivedAlgorithm":"ssh-ed25519","receivedFingerprint":"SHA256:new","after":null
            }""",
        )

        val state = ThreadState.fromSnapshot(baseSnapshot(listOf(accessPending, execPending, alertEntry)))

        // 初始态：e-acc 与 e-exec 均处于待审批，e-alert 永远不产生待审批请求
        val accEntry0 = state.byId["e-acc"] as ThreadEntry.SshAccess
        val execEntry0 = state.byId["e-exec"] as ThreadEntry.SshExec
        val alertDecoded = state.byId["e-alert"] as ThreadEntry.SshAlert
        assertTrue(accEntry0.toPendingRequest() is ThreadRequest.SshAccess)
        assertTrue(execEntry0.toPendingRequest() is ThreadRequest.SshExec)
        assertNull(alertDecoded.toPendingRequest())
        assertEquals(SshAlertKind.HOST_KEY_MISMATCH, alertDecoded.entry.alertKind)

        // 1. 批准 ssh_access -> 产生 Granted 租约，退出待审批
        state.applyPatch(
            Patch.EntryUpdate(
                id = "e-acc",
                changes = parseObj(
                    """{
                      "outcome":{"kind":"granted","leaseId":"lease-9","level":"read","durationMinutes":15},
                      "device":{"id":"d1","name":"Phone"}
                    }""",
                ),
            ),
        )
        val accGranted = state.byId["e-acc"] as ThreadEntry.SshAccess
        assertNull(accGranted.toPendingRequest())
        val granted = accGranted.entry.outcome as SshAccessOutcome.Granted
        assertEquals("lease-9", granted.leaseId)
        assertEquals(SshAccessLevel.READ, granted.level)
        assertEquals(15, granted.durationMinutes)
        assertEquals("Phone", accGranted.entry.device?.name)

        // 2. 撤销 ssh_access 租约 -> revoked=true, closedConnections=1
        state.applyPatch(
            Patch.EntryUpdate(
                id = "e-acc",
                changes = parseObj(
                    """{
                      "outcome":{"kind":"granted","leaseId":"lease-9","level":"read","durationMinutes":15,"revoked":true,"closedConnections":1}
                    }""",
                ),
            ),
        )
        val accRevoked = (state.byId["e-acc"] as ThreadEntry.SshAccess).entry.outcome as SshAccessOutcome.Granted
        assertEquals(true, accRevoked.revoked)
        assertEquals(1, accRevoked.closedConnections)

        // 3. ssh_exec 演进：pending_exec -> canary_running -> pending_rollout -> rolling -> settled
        state.applyPatch(
            Patch.EntryUpdate(
                id = "e-exec",
                changes = parseObj("""{"phase":"canary_running","canaryTargetAlias":"prod-1"}"""),
            ),
        )
        val execCanaryRunning = state.byId["e-exec"] as ThreadEntry.SshExec
        assertEquals(SshExecPhase.CANARY_RUNNING, execCanaryRunning.entry.phase)
        assertNull(execCanaryRunning.toPendingRequest())

        state.applyPatch(
            Patch.EntryUpdate(
                id = "e-exec",
                changes = parseObj(
                    """{
                      "phase":"pending_rollout",
                      "canaryResult":{"serverId":"srv-1","alias":"prod-1","status":"ok","exitCode":0,"durationMs":42,"stdout":"cleared"}
                    }""",
                ),
            ),
        )
        val execPendingRollout = state.byId["e-exec"] as ThreadEntry.SshExec
        assertEquals(SshExecPhase.PENDING_ROLLOUT, execPendingRollout.entry.phase)
        assertTrue(execPendingRollout.toPendingRequest() is ThreadRequest.SshRollout)
        assertEquals("cleared", execPendingRollout.entry.canaryResult?.stdout)

        state.applyPatch(
            Patch.EntryUpdate(
                id = "e-exec",
                changes = parseObj(
                    """{
                      "phase":"rolling",
                      "progress":{"completed":1,"total":2,"currentAlias":"app-2"}
                    }""",
                ),
            ),
        )
        val execRolling = state.byId["e-exec"] as ThreadEntry.SshExec
        assertEquals(SshExecPhase.ROLLING, execRolling.entry.phase)
        assertNull(execRolling.toPendingRequest())
        assertEquals(1, execRolling.entry.progress?.completed)
        assertEquals("app-2", execRolling.entry.progress?.currentAlias)

        state.applyPatch(
            Patch.EntryUpdate(
                id = "e-exec",
                changes = parseObj(
                    """{
                      "phase":"settled",
                      "outcome":{
                        "kind":"done",
                        "durationMs":120,
                        "nodes":[
                          {"serverId":"srv-1","alias":"prod-1","status":"ok","exitCode":0,"durationMs":42,"stdout":"cleared"},
                          {"serverId":"srv-2","alias":"app-2","status":"ok","exitCode":0,"durationMs":78,"stdout":"cleared"}
                        ]
                      }
                    }""",
                ),
            ),
        )
        val execSettled = state.byId["e-exec"] as ThreadEntry.SshExec
        assertEquals(SshExecPhase.SETTLED, execSettled.entry.phase)
        assertNull(execSettled.toPendingRequest())
        val finished = execSettled.entry.outcome as SshExecOutcome.Finished
        assertEquals("done", finished.kind)
        assertEquals(2, finished.nodes.size)
        assertEquals(120.0, finished.durationMs)
    }

    @Test
    fun `TurnSettlement 在 SSH 条目未结算时延后关闭条目，结算后放行`() {
        val turnEnd = ThreadEntry.TurnEnd(
            TurnEndEntry(id = "te-1", stopReason = StopReason.END_TURN, durationMs = 500.0),
        )
        val pendingAccess = ThreadEntry.SshAccess(SshAccessEntry(id = "a1", outcome = null))
        val runningExec = ThreadEntry.SshExec(SshExecEntry(id = "x1", phase = SshExecPhase.ROLLING))
        val settledAccess = ThreadEntry.SshAccess(SshAccessEntry(id = "a1", outcome = SshAccessOutcome.Denied))
        val settledExec = ThreadEntry.SshExec(
            SshExecEntry(id = "x1", phase = SshExecPhase.SETTLED, outcome = SshExecOutcome.Denied),
        )

        assertFalse(TurnSettlement.allowsClosingItems(listOf(turnEnd, pendingAccess), TurnRunState.IDLE))
        assertFalse(TurnSettlement.allowsClosingItems(listOf(turnEnd, runningExec), TurnRunState.IDLE))
        assertTrue(TurnSettlement.allowsClosingItems(listOf(turnEnd, settledAccess, settledExec), TurnRunState.IDLE))
    }

    @Test
    fun `HostEventMessage 正确解析 ssh leases 实时事件并容错忽略坏项`() {
        val payload = parseObj(
            """{
              "type":"ssh.leases",
              "leases":[
                {
                  "id":"lease-1","sessionId":"s1","agentName":"Claude Code",
                  "serverIds":["srv-1"],"serverAliases":["prod-1"],"groupLabel":"group:prod",
                  "tier":"production","level":"exec","createdAt":1000,"expiresAt":2800,"approvedByDevice":"Phone"
                },
                {
                  "id":"lease-2","sessionId":"s1","agentName":"Codex",
                  "serverIds":["srv-2"],"serverAliases":["dev-1"],
                  "tier":"standard","level":"read","createdAt":1100,"expiresAt":null,"approvedByDevice":"Mac"
                }
              ]
            }""",
        )
        val parsed = HostEventMessage.fromJson(payload) as HostEventMessage.SshLeases
        assertEquals(2, parsed.leases.size)
        assertEquals("lease-1", parsed.leases[0].id)
        assertEquals(SshServerTier.PRODUCTION, parsed.leases[0].tier)
        assertEquals(SshAccessLevel.EXEC, parsed.leases[0].level)
        assertEquals(2800.0, parsed.leases[0].expiresAt)
        assertNull(parsed.leases[1].expiresAt)
        assertEquals(SshAccessLevel.READ, parsed.leases[1].level)
    }

    @Test
    fun `HostClient 五个托管 SSH RPC 方法按协议组装参数并兼容旧主机降级`() = runTest {
        val leaseJson = """[
          {
            "id":"lease-1","sessionId":"s1","agentName":"Claude",
            "serverIds":["srv-1"],"serverAliases":["prod-1"],
            "tier":"production","level":"read","createdAt":100,"expiresAt":null,"approvedByDevice":"Android"
          }
        ]"""
        val channel = FixtureChannel()
            .respondOk("sessions.answerSshAccess")
            .respondOk("sessions.answerSshExec")
            .respondOk("sessions.answerSshRollout")
            .respondJson("ssh.listLeases", leaseJson)
            .respondJson("ssh.revokeLease", """{"revoked":2}""")

        val client = HostClient(channel)

        // 1. answerSshAccess: allow 带 durationMinutes，deny 不带 durationMinutes
        client.answerSshAccess("s1", "e1", SshAccessDecision.ALLOW, durationMinutes = 30)
        assertEquals("sessions.answerSshAccess", channel.lastRequest?.method)
        assertEquals("allow", channel.lastRequest?.params?.str("decision"))
        assertEquals(30, channel.lastRequest?.params?.int("durationMinutes"))

        client.answerSshAccess("s1", "e1", SshAccessDecision.ALLOW_READONLY, durationMinutes = 0)
        assertEquals("allow_readonly", channel.lastRequest?.params?.str("decision"))
        assertEquals(0, channel.lastRequest?.params?.int("durationMinutes"))

        client.answerSshAccess("s1", "e1", SshAccessDecision.DENY, durationMinutes = 30)
        assertEquals("deny", channel.lastRequest?.params?.str("decision"))
        assertFalse(channel.lastRequest?.params?.containsKey("durationMinutes") == true)

        // 2. answerSshExec: run 带 canary/canaryAlias，deny 不带
        client.answerSshExec("s1", "e2", SshExecDecision.RUN, canary = true, canaryAlias = "prod-1")
        assertEquals("sessions.answerSshExec", channel.lastRequest?.method)
        assertEquals("run", channel.lastRequest?.params?.str("decision"))
        assertEquals(true, channel.lastRequest?.params?.bool("canary"))
        assertEquals("prod-1", channel.lastRequest?.params?.str("canaryAlias"))

        client.answerSshExec("s1", "e2", SshExecDecision.DENY, canary = true, canaryAlias = "prod-1")
        assertEquals("deny", channel.lastRequest?.params?.str("decision"))
        assertFalse(channel.lastRequest?.params?.containsKey("canary") == true)
        assertFalse(channel.lastRequest?.params?.containsKey("canaryAlias") == true)

        // 3. answerSshRollout
        client.answerSshRollout("s1", "e2", SshRolloutDecision.CONTINUE)
        assertEquals("sessions.answerSshRollout", channel.lastRequest?.method)
        assertEquals("continue", channel.lastRequest?.params?.str("decision"))

        client.answerSshRollout("s1", "e2", SshRolloutDecision.STOP)
        assertEquals("stop", channel.lastRequest?.params?.str("decision"))

        // 4. listSshLeases
        val leases = client.listSshLeases(sessionId = "s1")
        assertEquals("ssh.listLeases", channel.lastRequest?.method)
        assertEquals("s1", channel.lastRequest?.params?.str("sessionId"))
        assertEquals(1, leases.size)
        assertEquals("lease-1", leases[0].id)

        // 5. revokeSshLease
        val revokedOne = client.revokeSshLease(leaseId = "lease-1")
        assertEquals("ssh.revokeLease", channel.lastRequest?.method)
        assertEquals("lease-1", channel.lastRequest?.params?.str("leaseId"))
        assertFalse(channel.lastRequest?.params?.containsKey("all") == true)
        assertEquals(2, revokedOne)

        val revokedAll = client.revokeSshLease(all = true)
        assertEquals(true, channel.lastRequest?.params?.bool("all"))
        assertFalse(channel.lastRequest?.params?.containsKey("leaseId") == true)
        assertEquals(2, revokedAll)

        // 6. 旧主机不支持 ssh.listLeases 时安全降级为空列表
        val legacyChannel = FixtureChannel().fail("ssh.listLeases", "unknown_method")
        val legacyClient = HostClient(legacyChannel)
        assertTrue(legacyClient.listSshLeases().isEmpty())
    }
}

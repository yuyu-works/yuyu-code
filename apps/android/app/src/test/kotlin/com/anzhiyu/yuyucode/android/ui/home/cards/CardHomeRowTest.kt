package com.anzhiyu.yuyucode.android.ui.home.cards

import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class CardHomeRowTest {
    @Test fun pendingWorkCountsOnlyOnceAlongsideRunningSiblings() {
        val host = HostModel(
            knownHost = KnownHost(name = "Host", publicKey = ByteArray(32) { 1 }),
            channel = FixtureChannel(), deviceCache = null, dispatcher = Dispatchers.Unconfined,
        )
        try {
            val state = host.state.value
            val session = SessionSummary(
                id = "s", agentId = "a", projectPath = "/p",
                status = SessionStatus.AWAITING_PERMISSION, permissionCount = 1,
            )
            val task = TaskSummary(
                id = "t", projectPath = "/p", title = "Task", workflowId = "flow", workflowName = "Flow",
                status = TaskStatus.RUNNING, needsYou = true, running = true, createdAt = 0.0, updatedAt = 0.0,
            )
            fun row(node: HomeNode, waiting: Int) =
                CardHomeRow(node.stableListKey, "", "a", AppRoute.Bots, node, waiting = waiting)

            val pending = row(HomeNode(host, state, session = session), 1)
            val workflow = row(HomeNode(host, state, task = task), 1)
            val active = row(HomeNode(host, state, session = session.copy(
                id = "running", status = SessionStatus.RUNNING, permissionCount = 0,
            )), 0)
            assertTrue(pending.node.running && workflow.node.running)
            assertEquals(0, pending.running)
            assertEquals(0, workflow.running)
            val section = CardHomeSection("group", host, listOf(workflow), dispatched = listOf(pending, active))
            assertEquals(1, section.running)
            assertEquals(2, section.waiting)
        } finally {
            host.stop()
        }
    }
}

package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.runtime.*
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.ui.common.AskingPress
import com.anzhiyu.yuyucode.android.ui.common.rememberAskingPress
import com.anzhiyu.yuyucode.kit.client.SubscriptionChange
import com.anzhiyu.yuyucode.kit.client.refreshLimits
import com.anzhiyu.yuyucode.kit.client.setSubscription
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.canEditSubscription
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

// The normal account key contains the email address. Keep it out of saved navigation state.
internal fun planRouteKey(key: String): String =
    Base64Url.encode(CryptoPrimitives.sha256(key.toByteArray()))

internal fun AgentStatus.planKey(hostId: String): String =
    planRouteKey(accountKey?.let { "account:$it" } ?: "agent:$hostId:$id")

internal class SubscriptionActions(
    private val app: AppModel,
    private val scope: CoroutineScope,
    val press: AskingPress,
) {
    private data class Failure(val targets: List<PlanCardHostRef>, val change: SubscriptionChange?)
    private var failure by mutableStateOf<Failure?>(null)
    val error: String? get() = failure?.let {
        tf("Could not update %@", it.targets.map { ref -> ref.hostName }.distinct().joinToString(", "))
    }

    fun retry(card: PlanCardItem) {
        val failed = failure ?: return
        run(card, failed.change, failed.targets)
    }

    fun run(card: PlanCardItem, change: SubscriptionChange? = null, retry: List<PlanCardHostRef>? = null) {
        if (press.waits || !scope.isActive) return
        val targets = card.hosts.filter { ref ->
            ref.isOnline && (change == null || ref.editable) && (retry == null ||
                retry.any { it.hostId == ref.hostId && it.agentId == ref.agentId })
        }
        if (targets.isEmpty()) {
            app.showToast(t("No matching computer is online"))
            return
        }
        press.run {
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                press.began()
                try {
                    val failed = targets.map { ref ->
                        async {
                            try {
                                val host = checkNotNull(app.hostById(ref.hostId))
                                val target = checkNotNull(current(host, card, ref))
                                if (change == null) {
                                    host.client.refreshLimits(target.id)
                                } else {
                                    host.client.setSubscription(target, change) {
                                        current(host, card, ref)?.canEditSubscription == true
                                    }
                                }
                                // A void acknowledgement is not a new reading.
                                if (current(host, card, ref) != null) host.refreshAll()
                                null
                            } catch (cancelled: CancellationException) {
                                throw cancelled
                            } catch (_: Exception) {
                                ref
                            }
                        }
                    }.awaitAll().filterNotNull()
                    if (isActive) failure = failed.takeIf { it.isNotEmpty() }?.let { Failure(it, change) }
                } finally {
                    press.ended()
                }
            }
        }
    }

    private fun current(host: HostModel, card: PlanCardItem, ref: PlanCardHostRef): AgentStatus? {
        if (!scope.isActive || !host.isOnline || app.hostById(ref.hostId) !== host) return null
        val agent = host.state.value.agents.singleOrNull { it.id == ref.agentId && it.isListed } ?: return null
        return agent.takeIf {
            if (card.isProvider) it.providers.orEmpty().any { p ->
                planRouteKey("provider:${host.id}:${it.id}:${p.id}") == card.cardKey
            } else it.planKey(host.id) == card.cardKey
        }
    }
}

@Composable
internal fun rememberSubscriptionActions(app: AppModel): SubscriptionActions {
    val scope = rememberCoroutineScope()
    val press = rememberAskingPress()
    return remember(scope, app, press) { SubscriptionActions(app, scope, press) }
}

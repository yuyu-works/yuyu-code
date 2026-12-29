package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.LocalWholeButtonLabels
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.usage.PlanCardItem
import com.anzhiyu.yuyucode.android.ui.usage.PlanDivider
import com.anzhiyu.yuyucode.android.ui.usage.SubscriptionPanel
import com.anzhiyu.yuyucode.kit.model.AgentAccount
import com.anzhiyu.yuyucode.kit.model.planName

@Composable
internal fun AgentAccountCard(
    app: AppModel,
    plan: PlanCardItem?,
    hostName: String,
    onNavigate: (AppRoute) -> Unit,
    content: @Composable ColumnScope.(Boolean) -> Unit,
) {
    if (plan == null || (plan.status.subscription == null && !plan.status.loginRequired)) {
        if (plan != null && plan.status.errors.isNotEmpty()) {
            YuyuCard(Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                SubscriptionPanel(app, plan, onNavigate, inAgent = true)
            }
        }
        YuyuCard(Modifier.fillMaxWidth()) { content(false) }
        return
    }
    CompositionLocalProvider(LocalWholeButtonLabels provides true) {
        YuyuCard(Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
            SubscriptionPanel(app, plan, onNavigate, inAgent = true)
            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp)) {
                PlanDivider()
                content(true)
            }
        }
    }
    if (plan.status.subscription != null) {
        Text(tf("The date and email stay on %@ only.", hostName), Modifier.padding(start = 4.dp, top = 10.dp),
            style = YuyuType.facts, color = Palette.colors.ink3)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AgentPlanIdentity(
    account: AgentAccount?,
    email: String?,
    copied: Boolean,
    copy: (String) -> Unit,
    actions: @Composable () -> Unit,
) {
    val colors = Palette.colors
    FlowRow(Modifier.fillMaxWidth().padding(vertical = 10.dp), horizontalArrangement = Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.padding(end = 8.dp)) {
            Text(account?.planName ?: account?.label ?: t("No account linked"),
                style = YuyuType.rowTitle, color = colors.ink)
            if (email != null) {
                Row(Modifier.clickable(role = Role.Button, onClickLabel = t("Copy")) { copy(email) },
                    horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(email, Modifier.weight(1f, fill = false), style = YuyuType.facts, color = colors.ink3)
                    YuyuIconView(if (copied) YuyuIcon.Check else YuyuIcon.Copy, size = 14.dp,
                        tint = if (copied) colors.success else colors.ink3)
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            actions()
        }
    }
}

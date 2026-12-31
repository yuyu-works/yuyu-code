package com.anzhiyu.yuyucode.android.ui.usage

import android.content.SharedPreferences
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*

@Stable
internal class QuotaListState(private val prefs: SharedPreferences) {
    var sort by mutableStateOf(QuotaSort.entries.firstOrNull { it.name == prefs.getString("sort", null) } ?: QuotaSort.RISK)
        private set
    var order by mutableStateOf(prefs.getString("order", null)?.lines().orEmpty())
        private set
    var searching by mutableStateOf(false)
    var kind by mutableStateOf("all")
    var group by mutableStateOf<String?>(null)
    var opened by mutableStateOf<Pair<String, String>?>(null)
    val visible = mutableSetOf<Pair<String, String>>()

    fun choose(mode: QuotaSort) {
        sort = mode
        prefs.edit().putString("sort", mode.name).apply()
    }

    fun move(rows: List<AccountRow>, from: Int, to: Int) {
        order = reorderCardKeys(rows.map { it.id }, order, from, to)
        prefs.edit().putString("order", order.joinToString("\n")).apply()
    }

    fun open(row: AccountRow) { opened = row.card.primaryHostId to row.id }
}

@Composable
internal fun usageColumns(): Int {
    val width = minOf(900, LocalConfiguration.current.screenWidthDp)
    return when {
        largeUsageText -> 1
        width < 600 -> 2
        else -> ((width - 22) / 190).coerceAtLeast(2)
    }
}

@Composable
internal fun orderedAccounts(rows: List<AccountRow>, state: QuotaListState, now: Double) =
    remember(rows, state.sort, state.order, now) {
        if (rows.size > 16 && state.sort == QuotaSort.RISK) pageOrder(rows.map { it.account }).let { accounts ->
            val byId = rows.associateBy { it.id }
            accounts.map { byId.getValue(it.id) }
        } else {
            val byId = rows.associateBy { it.id }
            sortQuotaCards(rows.map { it.sort }, state.sort, now, state.order).map { byId.getValue(it.key) }
        }
    }

internal fun LazyListScope.quotaTiles(
    app: AppModel, rows: List<AccountRow>, state: QuotaListState, now: Double, left: Boolean,
    maxColumns: Int, list: LazyListState, reset: (PlanCardItem) -> Unit, navigate: (AppRoute) -> Unit,
) {
    val columns = if (rows.size <= 3) 1 else maxColumns
    item("quota-heading") { QuotaHeading(rows.size, state.sort, left, state::choose, app::setPlanLimitDisplayMode) }
    rows.chunked(columns).forEachIndexed { i, line ->
        item("quota-row-$i") {
            val width = minOf(900, LocalConfiguration.current.screenWidthDp)
            val tileWidth = (width.dp - 32.dp - 10.dp * (columns - 1)) / columns
            // A single column needs its natural height, including wrapped window labels.
            val base = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 10.dp)
            Row(if (columns == 1) base else base.height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                line.forEachIndexed { j, row ->
                    key(row.id) {
                        VisiblePlan(row, state.visible)
                        val modifier = if (columns == 1) Modifier.weight(1f) else Modifier.weight(1f).fillMaxHeight()
                        val tile = if (state.sort == QuotaSort.CUSTOM)
                            modifier.reorderAccount(i * columns + j, columns, rows.size, list, "quota-row-$i", 10.dp) { from, to ->
                                state.move(rows, from, to)
                            }
                        else modifier
                        QuotaTile(app, row, now, left, columns == 1, tileWidth, tile, state::open, reset, navigate)
                    }
                }
                if (line.size < columns) Spacer(Modifier.weight((columns - line.size).toFloat()))
            }
        }
    }
}

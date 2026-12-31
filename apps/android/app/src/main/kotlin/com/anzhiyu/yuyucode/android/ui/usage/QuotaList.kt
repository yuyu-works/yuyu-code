package com.anzhiyu.yuyucode.android.ui.usage

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*

import android.content.SharedPreferences
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.ui.platform.LocalConfiguration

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
    maxColumns: Int, reset: (PlanCardItem) -> Unit, navigate: (AppRoute) -> Unit,
) {
    val columns = if (rows.size <= 3) 1 else maxColumns
    val title = pageTitle(rows.map { it.account }, left)
    item("quota-heading") { QuotaHeading(title, now, state.sort, left, state::choose, app::setPlanLimitDisplayMode) }
    rows.chunked(columns).forEachIndexed { i, line ->
        item("quota-row-$i") {
            val narrow = LocalConfiguration.current.screenWidthDp < 436 || columns > 2
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                line.forEachIndexed { j, row ->
                    key(row.id) {
                        VisiblePlan(row, state.visible)
                        val modifier = Modifier.weight(1f)
                        val tile = if (state.sort == QuotaSort.CUSTOM)
                            modifier.reorderAccount(i * columns + j, columns, rows.size) { from, to -> state.move(rows, from, to) }
                        else modifier
                        QuotaTile(app, row, now, left, columns == 1, narrow, tile, state::open, reset, navigate)
                    }
                }
                if (line.size < columns) Spacer(Modifier.weight((columns - line.size).toFloat()))
            }
        }
    }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun QuotaDrawer(app: AppModel, state: QuotaListState, navigate: (AppRoute) -> Unit) {
    val (id, key) = state.opened ?: return
    val host = app.hostById(id) ?: return
    val close = { state.opened = null }
    ModalBottomSheet(onDismissRequest = close,
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Palette.colors.app) {
        PlanLimitsDetailScreen(app, host, key, close) { route -> close(); navigate(route) }
    }
}

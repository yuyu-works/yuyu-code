package com.anzhiyu.yuyucode.android.ui.usage

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.theme.*
import com.anzhiyu.yuyucode.android.ui.common.*
import com.anzhiyu.yuyucode.kit.model.*
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun UsageSearch(value: String, hint: String, change: (String) -> Unit, modifier: Modifier = Modifier,
    autofocus: Boolean = false,
) {
    val requester = remember { FocusRequester() }
    LaunchedEffect(autofocus) { if (autofocus) requester.requestFocus() }
    Row(modifier.background(usageColors.tabTrack, RoundedCornerShape(13.dp)).heightIn(min = 38.dp)
        .padding(horizontal = 13.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        YuyuIconView(YuyuIcon.Search, size = 16.dp, tint = Palette.colors.ink2)
        BasicTextField(value, change, Modifier.weight(1f).focusRequester(requester), singleLine = true,
            textStyle = TextStyle(color = Palette.colors.ink, fontSize = 15.sp),
            decorationBox = { content ->
                if (value.isEmpty()) UsageCaption(hint, size = 15)
                content()
            })
        if (value.isNotEmpty()) Text("×", Modifier.clickable { change("") }, color = Palette.colors.ink3)
    }
}

@Composable
internal fun usageExport(app: AppModel, data: List<DayTotal>?): (() -> Unit)? {
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf<List<DayTotal>?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        val report = pending
        pending = null
        if (report != null && uri != null) scope.launch {
            val result = runSuspendCatching {
                withContext(Dispatchers.IO) {
                    checkNotNull(app.context.contentResolver.openOutputStream(uri, "wt")).bufferedWriter().use { writer ->
                        writer.appendLine("date,tokens,requests,turns,input,output,reasoning,cache_read,cache_write,cache_rate,currency,cost")
                        for (day in report) {
                            val date = Instant.ofEpochMilli(day.day.toLong()).atZone(ZoneId.systemDefault()).toLocalDate()
                            for ((currency, p) in day.parts.currencyParts) {
                                val code = currency.filter { it.isLetter() }
                                val ratio = p.cacheRatio()?.let { "%.6f".format(Locale.US, it) }.orEmpty()
                                writer.appendLine(listOf(date, p.total, p.requests, p.turns, p.input, p.output, p.reasoning,
                                    p.cacheRead, p.cacheWrite, ratio, code, p.cost ?: "").joinToString(","))
                            }
                        }
                    }
                }
            }
            if (result.isFailure) app.showToast(words("Could not export usage", "用量导出失败"))
        }
    }
    if (data == null) return null
    return { pending = data; launcher.launch("usage.csv") }
}

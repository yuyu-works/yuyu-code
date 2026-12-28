package com.anzhiyu.yuyucode.android.ui.bots

import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.kettuSwitchRow
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.sanitizeExportFileName
import com.anzhiyu.yuyucode.android.ui.common.writeExportFileSafely
import com.anzhiyu.yuyucode.kit.model.BotExportResult
import com.anzhiyu.yuyucode.kit.model.BotView
import java.io.File

/**
 * Dual-section Bot deletion sheet matching iOS `BotDeleteSheet.swift`:
 * - Explicitly contrasts `Will be deleted` vs `Will stay` (`keepSessions` toggle)
 * - Offers one-tap `.zip` backup export (`bots.export`) before deleting
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotDeleteSheet(
    bot: BotView,
    host: HostModel,
    onDeleted: () -> Unit,
    onToast: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()

    var keepSessions by remember(bot.id) { mutableStateOf(true) }
    var exporting by remember { mutableStateOf(false) }
    var exported by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var pendingExport by remember { mutableStateOf<BotExportResult?>(null) }

    val saveLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/zip"),
    ) { uri ->
        val payload = pendingExport
        pendingExport = null
        if (payload == null || uri == null) {
            exporting = false
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            runCatching {
                withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(payload.bytes)
                    } ?: error("Cannot open output stream")
                }
            }.onSuccess {
                exported = true
                haptics.confirm()
                onToast(YuyuStrings.t("Backup exported"))
            }.onFailure { err ->
                haptics.reject()
                error = err.message ?: YuyuStrings.t("Couldn't save it")
            }
            exporting = false
        }
    }

    fun startExport() {
        if (exporting || deleting || !host.isOnline) return
        exporting = true
        error = null
        val fallbackStem = bot.handle.ifBlank { bot.id }.ifBlank { "bot-backup" }
        scope.launch {
            host.exportBot(bot.id)
                .onSuccess { result ->
                    val safeName = sanitizeExportFileName(
                        rawName = result.fileName,
                        extension = "zip",
                        defaultStem = fallbackStem,
                        lastSegmentOnly = true,
                    )
                    pendingExport = result
                    runCatching {
                        saveLauncher.launch(safeName)
                    }.onFailure {
                        pendingExport = null
                        shareBotExportZip(context, result, fallbackStem = fallbackStem)
                            .onSuccess {
                                exported = true
                                haptics.confirm()
                                onToast(YuyuStrings.t("Backup ready to share"))
                            }
                            .onFailure { err ->
                                haptics.reject()
                                error = err.message ?: YuyuStrings.t("Couldn't save it")
                            }
                        exporting = false
                    }
                }
                .onFailure { err ->
                    exporting = false
                    haptics.reject()
                    error = err.message ?: YuyuStrings.t("Export failed")
                }
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!deleting && !exporting) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 40.dp,
                    botId = bot.id,
                    host = host,
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(
                        text = YuyuStrings.tf("Delete %@?", bot.name),
                        style = YuyuType.navTitle.copy(fontSize = 17.sp),
                        color = colors.ink,
                    )
                    if (bot.handle.isNotBlank()) {
                        Text(text = "@${bot.handle}", style = YuyuType.tag, color = colors.ink3)
                    }
                }
                TextButton(enabled = !deleting && !exporting, onClick = onDismiss) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            }

            // Will be deleted section
            BotFormSectionCard(title = YuyuStrings.t("Will be deleted")) {
                DeleteImpactRow(
                    icon = YuyuIcon.Doc,
                    text = YuyuStrings.t("Bot profile, ROLE.md, resource grants, and webhook/channel bindings"),
                    danger = true,
                )
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                DeleteImpactRow(
                    icon = YuyuIcon.Brain,
                    text = YuyuStrings.t("Bot shared memory and Space files"),
                    danger = true,
                )
                if (!keepSessions) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    DeleteImpactRow(
                        icon = YuyuIcon.Chat,
                        text = YuyuStrings.t("All Bot chats and dispatched work sessions"),
                        danger = true,
                    )
                }
            }

            // Will stay section
            BotFormSectionCard(title = YuyuStrings.t("Will stay")) {
                DeleteImpactRow(
                    icon = YuyuIcon.Folder,
                    text = YuyuStrings.t("Your project folders, git branches, and code on disk"),
                    danger = false,
                )
                if (keepSessions) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    DeleteImpactRow(
                        icon = YuyuIcon.Chat,
                        text = YuyuStrings.t("Existing work session transcripts (converted to regular history)"),
                        danger = false,
                    )
                }
            }

            // Keep existing sessions toggle
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                color = colors.card,
                border = BorderStroke(0.5.dp, colors.line),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .kettuSwitchRow(
                            checked = keepSessions,
                            onCheckedChange = { keepSessions = it },
                        )
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = YuyuStrings.t("Keep existing sessions"),
                            style = YuyuType.rowTitle.copy(fontSize = 14.5.sp),
                            color = colors.ink,
                        )
                        Text(
                            text = YuyuStrings.t("Preserves work transcripts after this Bot is deleted."),
                            style = YuyuType.tag,
                            color = colors.ink3,
                        )
                    }
                    YuyuSwitch(checked = keepSessions, onCheckedChange = { keepSessions = it }, decorative = true)
                }
            }

            // Optional .zip backup before delete
            YuyuButton(
                text = when {
                    exporting -> YuyuStrings.t("Exporting backup…")
                    exported -> YuyuStrings.t("Backup exported (.zip)")
                    else -> YuyuStrings.t("Export .zip backup first")
                },
                icon = if (exported) YuyuIcon.Check else YuyuIcon.Download,
                style = YuyuButtonStyle.Subtle,
                enabled = host.isOnline && !exporting && !deleting,
                modifier = Modifier.fillMaxWidth(),
                onClick = ::startExport,
            )

            if (!error.isNullOrBlank()) {
                Text(text = error!!, style = YuyuType.facts, color = colors.dangerStrong)
            }

            YuyuButton(
                text = if (deleting) YuyuStrings.t("Deleting…") else YuyuStrings.t("Delete Bot"),
                icon = YuyuIcon.Trash,
                style = YuyuButtonStyle.Danger,
                enabled = host.isOnline && !deleting && !exporting,
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    haptics.reject()
                    deleting = true
                    error = null
                    scope.launch {
                        host.deleteBot(bot.id, keepSessions = keepSessions)
                            .onSuccess {
                                deleting = false
                                onDeleted()
                            }
                            .onFailure { err ->
                                deleting = false
                                haptics.reject()
                                error = err.message ?: YuyuStrings.t("Delete failed")
                            }
                    }
                },
            )
        }
    }
}

@Composable
private fun DeleteImpactRow(
    icon: YuyuIcon,
    text: String,
    danger: Boolean,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        YuyuIconView(
            icon = icon,
            size = 15.dp,
            tint = if (danger) colors.dangerStrong else colors.success,
            modifier = Modifier.padding(top = 2.dp),
        )
        Text(text = text, style = YuyuType.facts, color = colors.ink2, modifier = Modifier.weight(1f))
    }
}

internal fun writeBotExportZipFile(
    dir: File,
    fileName: String,
    bytes: ByteArray,
    fallbackStem: String = "bot-backup",
): File = writeExportFileSafely(
    dir = dir,
    rawName = fileName,
    extension = "zip",
    defaultStem = fallbackStem,
    bytes = bytes,
    lastSegmentOnly = true,
)

internal suspend fun shareBotExportZip(
    context: Context,
    export: BotExportResult,
    fallbackStem: String = "bot-backup",
): Result<Unit> = runCatching {
    val file = withContext(Dispatchers.IO) {
        val dir = File(context.serverCacheDir, "bot_exports")
        writeBotExportZipFile(dir, export.fileName, export.bytes, fallbackStem = fallbackStem)
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "application/zip"
        putExtra(Intent.EXTRA_STREAM, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(intent, file.name))
}

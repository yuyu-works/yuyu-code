package com.anzhiyu.yuyucode.android.ui.plugins

import android.content.Context
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DataUrlImageProfile
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketDataUrlImageCache
import com.anzhiyu.yuyucode.kit.model.InstalledYuyuPlugin
import com.anzhiyu.yuyucode.kit.model.PluginPanelId
import java.util.Locale
import kotlin.math.abs

// ============================================================================
// Plugin Brand Mark, Declarative Icon Mapping & Opened Panel Persistence
// (1:1 parity with iOS PR #222 PluginPanelIcon.swift)
// ============================================================================

private val PLUGIN_MONGRAM_PALETTE = listOf(
    Color(0xFF5E6AD2), // Linear indigo
    Color(0xFF362D59), // Sentry plum
    Color(0xFF171717), // Vercel noir
    Color(0xFF2563EB), // Blue
    Color(0xFF0D9488), // Teal
    Color(0xFFD97706), // Amber
    Color(0xFFDC2626), // Crimson
    Color(0xFF7C3AED), // Violet
)

/**
 * Renders a plugin's own mark inside Workbench tiles, Add-a-panel rows, and Plugin Panel headers:
 * - Data-URL (`data:image/...;base64,...`) decoded natively
 * - Remote `http(s)://` icon loaded via Coil
 * - Deterministic branded monogram tile using the plugin's title initial (never a generic puzzle icon).
 */
@Composable
fun PluginPanelMark(
    plugin: InstalledYuyuPlugin,
    locale: String = YuyuStrings.activeLocale().toLanguageTag(),
    size: Dp = 28.dp,
    cornerRadius: Dp = 8.dp,
    modifier: Modifier = Modifier,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val iconSpec = plugin.contents.icon?.trim()
    val shape = RoundedCornerShape(cornerRadius)
    val title = plugin.contents.shownTitle(locale).ifBlank { plugin.id }

    val isDataUrl = iconSpec != null && iconSpec.startsWith("data:image/", ignoreCase = true)
    val decodedDataBitmap by produceState<ImageBitmap?>(
        initialValue = if (isDataUrl) {
            MarketDataUrlImageCache.peek(iconSpec!!, DataUrlImageProfile.ICON)
        } else {
            null
        },
        key1 = iconSpec,
    ) {
        value = if (isDataUrl) {
            MarketDataUrlImageCache.decode(iconSpec!!, DataUrlImageProfile.ICON)
        } else {
            null
        }
    }

    val bitmap = decodedDataBitmap
    when {
        bitmap != null -> {
            Image(
                bitmap = bitmap,
                contentDescription = title,
                contentScale = ContentScale.Crop,
                modifier = modifier.size(size).clip(shape),
            )
        }
        iconSpec != null && (iconSpec.startsWith("http://") || iconSpec.startsWith("https://")) -> {
            AsyncImage(
                model = iconSpec,
                contentDescription = title,
                contentScale = ContentScale.Crop,
                modifier = modifier.size(size).clip(shape),
            )
        }
        else -> {
            val bg = remember(plugin.id) {
                val idx = abs(plugin.id.hashCode()) % PLUGIN_MONGRAM_PALETTE.size
                PLUGIN_MONGRAM_PALETTE[idx]
            }
            val monogram = remember(title) {
                title.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "P"
            }
            Box(
                modifier = modifier
                    .size(size)
                    .clip(shape)
                    .background(bg),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = monogram,
                    color = Color.White,
                    fontSize = (size.value * 0.48f).sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                )
            }
        }
    }
}

/** Maps a declarative format-1 plugin view icon string to a native [YuyuIcon]. */
fun pluginViewIcon(name: String?): YuyuIcon = when (name?.trim()?.lowercase(Locale.ROOT)) {
    "inbox" -> YuyuIcon.Inbox
    "bug" -> YuyuIcon.Bug
    "alert", "warning", "alert-triangle" -> YuyuIcon.Alert
    "alert-circle", "error" -> YuyuIcon.AlertCircle
    "rocket", "deploy", "deployment" -> YuyuIcon.Rocket
    "pr", "git-pr", "pull-request" -> YuyuIcon.Pr
    "branch", "git-branch" -> YuyuIcon.Branch
    "commit", "git-commit" -> YuyuIcon.Commit
    "check", "done" -> YuyuIcon.Check
    "check-circle", "passed", "success" -> YuyuIcon.CheckCircle
    "x-circle", "failed" -> YuyuIcon.XCircle
    "clock", "pending", "history" -> YuyuIcon.Clock
    "link", "external" -> YuyuIcon.External
    "star" -> YuyuIcon.Star
    "folder" -> YuyuIcon.Folder
    "file", "doc" -> YuyuIcon.Doc
    "code" -> YuyuIcon.Code
    "terminal" -> YuyuIcon.Terminal
    "search" -> YuyuIcon.Search
    "settings", "sliders" -> YuyuIcon.Settings
    "refresh", "reload" -> YuyuIcon.Refresh
    "plus", "add" -> YuyuIcon.Plus
    "trash", "delete" -> YuyuIcon.Trash
    "edit", "pencil" -> YuyuIcon.Edit
    "play", "run" -> YuyuIcon.Play
    "stop" -> YuyuIcon.Stop
    "flag" -> YuyuIcon.Flag
    "tag" -> YuyuIcon.Tag
    "user" -> YuyuIcon.User
    "users" -> YuyuIcon.Users
    "bolt", "zap" -> YuyuIcon.Bolt
    "chart", "activity" -> YuyuIcon.Activity
    "globe", "web" -> YuyuIcon.Globe
    "database" -> YuyuIcon.Database
    "shield" -> YuyuIcon.Shield
    "mail" -> YuyuIcon.Mail
    "bell" -> YuyuIcon.Bell
    "calendar" -> YuyuIcon.Calendar
    else -> YuyuIcon.Puzzle
}

/** Persists the user's opened/pinned Workbench plugin panels per host in SharedPreferences. */
object OpenedPluginPanels {
    private const val PREFS_NAME = "kettu_opened_plugin_panels"

    fun load(context: Context, hostId: String): List<PluginPanelId> {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString("host_$hostId", null) ?: return emptyList()
        return raw.split('\n')
            .mapNotNull { PluginPanelId.parse(it.trim()) }
            .distinct()
    }

    fun add(context: Context, hostId: String, panelId: PluginPanelId): List<PluginPanelId> {
        val current = load(context, hostId).toMutableList()
        if (panelId !in current) {
            current.add(panelId)
            save(context, hostId, current)
        }
        return current
    }

    fun remove(context: Context, hostId: String, panelId: PluginPanelId): List<PluginPanelId> {
        val current = load(context, hostId).filter { it != panelId }
        save(context, hostId, current)
        return current
    }

    private fun save(context: Context, hostId: String, list: List<PluginPanelId>) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString("host_$hostId", list.joinToString("\n") { it.rawValue }).apply()
    }
}

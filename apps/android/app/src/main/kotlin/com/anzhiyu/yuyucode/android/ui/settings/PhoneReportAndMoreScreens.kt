package com.anzhiyu.yuyucode.android.ui.settings

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YouSubPage
import com.anzhiyu.yuyucode.android.system.AppUpdateState
import com.anzhiyu.yuyucode.android.system.CrashReports
import com.anzhiyu.yuyucode.android.system.DiagnosticText
import com.anzhiyu.yuyucode.android.system.MAX_REPORT_SCREENSHOTS
import com.anzhiyu.yuyucode.android.system.ReportScreenshotAttachment
import com.anzhiyu.yuyucode.android.system.ReportScreenshotError
import com.anzhiyu.yuyucode.android.system.ReportScreenshotException
import com.anzhiyu.yuyucode.android.system.formatReportScreenshotBatchNotice
import com.anzhiyu.yuyucode.android.system.loadAndCompressReportScreenshot
import com.anzhiyu.yuyucode.android.system.planReportScreenshotSelection
import com.anzhiyu.yuyucode.android.system.removeReportScreenshot
import com.anzhiyu.yuyucode.android.theme.YuyuBrandIcon
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.rememberThemeStore
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.ConnectionStatusDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ImageViewerDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.ViewerImage
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.hosts.HostReportDraftOutcome
import com.anzhiyu.yuyucode.android.ui.hosts.hostReportDraftLanguage
import com.anzhiyu.yuyucode.android.ui.hosts.requestHostReportDraft
import com.anzhiyu.yuyucode.android.ui.requests.formatProblemReportFailure
import com.anzhiyu.yuyucode.android.ui.requests.reportQuotaMessage
import com.anzhiyu.yuyucode.kit.account.AccountNetworkException
import com.anzhiyu.yuyucode.kit.account.AccountNotSignedInException
import com.anzhiyu.yuyucode.kit.account.AccountServiceException
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.ReportUnconfirmedException
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.client.buildReport
import com.anzhiyu.yuyucode.kit.client.draftReport
import com.anzhiyu.yuyucode.kit.client.submitReport
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ReportNotBuiltException
import com.anzhiyu.yuyucode.kit.model.ReportNotSubmittedException
import com.anzhiyu.yuyucode.kit.model.ReportOrigin
import com.anzhiyu.yuyucode.kit.model.ReportRange
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.io.File
import java.util.Locale

// ============================================================================
// 子页 8：Help（常见问题折叠手风琴 + 官方文档外链 + 快捷问题上报）
// ============================================================================

private data class FaqEntry(
    val id: String,
    val icon: YuyuIcon,
    val question: String,
    val answer: String,
)

@Composable
internal fun HelpSettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    var expandedFaqId by remember { mutableStateOf<String?>("pairing") }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    val faqs = remember(langVersion) {
        if (YuyuStrings.isChinese()) {
            listOf(
                FaqEntry(
                    id = "pairing",
                    icon = YuyuIcon.Scan,
                    question = "如何配对并连接到我的电脑？",
                    answer = "方式一：在电脑端和手机端登录同一个鱼鱼 Code 账号，进入「添加电脑」即可直接发起 6 位验证码核对配对。\n方式二：在电脑鱼鱼 Code 的「设置 › 远程访问」打开添加设备（服务器可运行 ${YuyuBrand.CLI} pair），用手机扫码或粘贴配对链接即可完成本地或自建中继配对。",
                ),
                FaqEntry(
                    id = "e2ee",
                    icon = YuyuIcon.ShieldCheck,
                    question = "我的代码、对话与密钥安全吗？",
                    answer = "手机与每台电脑之间采用 Noise_IKpsk1 协议建立端到端加密通道，设备私钥保存在 AndroidKeyStore 硬件隔离区且禁用云备份。鱼鱼 Code 中继服务器仅透传加密后的二进制帧，无法读取你的会话、代码、文件或智能体登录态。",
                ),
                FaqEntry(
                    id = "relay",
                    icon = YuyuIcon.Relay,
                    question = "鱼鱼 Code 中继与自建中继有什么区别？",
                    answer = "同一 Wi-Fi 或 VPN 下，鱼鱼 Code 会优先直连你的电脑；离开本地网络后会自动无缝切到测速最快的鱼鱼 Code 区域中继。如果你希望完全脱离官方服务器，也可在电脑端部署开源的 yuyu-relay 并开启本地模式，全程免账号运行。",
                ),
                FaqEntry(
                    id = "notify_widget",
                    icon = YuyuIcon.Bell,
                    question = "通知、Live Updates 与桌面小组件如何使用？",
                    answer = "开启通知后，当智能体等待权限批准、提问或一轮结束时，手机会第一时间收到加密推送；可直接在通知栏点「允许一次」或「拒绝」（若开启生物识别确认，允许需先解锁验证）。长按 Android 桌面还可添加「套餐限额」与「会话待办」Glance 小组件。",
                ),
                FaqEntry(
                    id = "troubleshoot",
                    icon = YuyuIcon.Wrench,
                    question = "连不上电脑或遇到异常怎么办？",
                    answer = "1. 检查电脑上鱼鱼 Code 是否仍在运行且已开启远程访问；\n2. 在「你 › 连接」点击刷新测速，确认未误开「本地优先模式」；\n3. 如果问题持续，点击下方「报告问题」即可附带脱敏日志或崩溃堆栈一键发送诊断包。",
                ),
            )
        } else {
            listOf(
                FaqEntry(
                    id = "pairing",
                    icon = YuyuIcon.Scan,
                    question = "How do I pair and connect to my computer?",
                    answer = "Option 1: Sign in to the same Yuyu Code account on both devices and open Add a computer to pair with a 6-digit verification code.\nOption 2: On your computer open Settings › Remote access › Add device (or run ${YuyuBrand.CLI} pair on a server) and scan the QR code or paste the pairing link.",
                ),
                FaqEntry(
                    id = "e2ee",
                    icon = YuyuIcon.ShieldCheck,
                    question = "Are my code, prompts, and keys end-to-end encrypted?",
                    answer = "Yes. Every connection uses a Noise_IKpsk1 end-to-end encrypted channel with hardware-backed keys in AndroidKeyStore (backup disabled). The Yuyu Code relay forwards only opaque ciphertext and never sees sessions, prompts, code, files, or agent credentials.",
                ),
                FaqEntry(
                    id = "relay",
                    icon = YuyuIcon.Relay,
                    question = "How do the Yuyu Code relay and self-hosted relay work?",
                    answer = "Yuyu Code prefers direct LAN/VPN links when available and switches seamlessly to the fastest Yuyu Code relay region when away. For fully independent hosting, run the open-source yuyu-relay on your own server—no Yuyu Code account required.",
                ),
                FaqEntry(
                    id = "notify_widget",
                    icon = YuyuIcon.Bell,
                    question = "How do notifications, Live Updates, and widgets work?",
                    answer = "When an agent needs approval or finishes a turn, Yuyu Code sends an encrypted alert with quick Allow once / Deny actions (biometric lock restricts Allow until unlocked). You can also pin Glance home-screen widgets for plan limits and waiting sessions.",
                ),
                FaqEntry(
                    id = "troubleshoot",
                    icon = YuyuIcon.Wrench,
                    question = "What if a computer won't connect or something breaks?",
                    answer = "1. Confirm Yuyu Code is running on the computer with Remote access turned on.\n2. Open You › Connection to refresh relay ping and check that Local-only mode isn't blocking remote reach.\n3. Tap Report a problem below to submit sanitized diagnostic logs or crash reports.",
                ),
            )
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SettingsTopBar(title = YuyuStrings.t("Help"), onBack = onBack)

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            // 1. 常见问题折叠手风琴卡片
            item(key = "help_faq") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "常见问题" else "Frequently asked questions",
                ) {
                    faqs.forEachIndexed { idx, faq ->
                        if (idx > 0) SettingsRowDivider()
                        val expanded = expandedFaqId == faq.id
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { expandedFaqId = if (expanded) null else faq.id }
                                .padding(horizontal = 14.dp, vertical = 13.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(modifier = Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                                    YuyuIconView(
                                        icon = faq.icon,
                                        size = 19.dp,
                                        tint = if (expanded) colors.control else colors.iconInk,
                                    )
                                }
                                Text(
                                    text = faq.question,
                                    style = YuyuType.rowTitle.copy(
                                        fontWeight = if (expanded) FontWeight.SemiBold else FontWeight.Medium,
                                    ),
                                    color = colors.ink,
                                    modifier = Modifier.weight(1f),
                                )
                                YuyuIconView(
                                    icon = if (expanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                                    size = 16.dp,
                                    tint = colors.faint,
                                )
                            }
                            AnimatedVisibility(
                                visible = expanded,
                                enter = fadeIn() + expandVertically(),
                                exit = fadeOut() + shrinkVertically(),
                            ) {
                                Text(
                                    text = faq.answer,
                                    style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp),
                                    color = colors.ink2,
                                    modifier = Modifier.padding(start = 36.dp, top = 8.dp, end = 4.dp),
                                )
                            }
                        }
                    }
                }
            }

            // 2. 官方帮助文档与版本说明
            item(key = "help_docs") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "文档与指南" else "Documentation",
                ) {
                    if (ui.instancePolicy.allowOfficialWebLinks) {
                        SettingsItemRow(
                            title = YuyuStrings.t("Docs"),
                            icon = YuyuIcon.Book,
                            value = YuyuBrand.HOST,
                            showExternal = true,
                            onClick = { pendingExternalUrl = app.account.page("/docs/") },
                        )
                        SettingsRowDivider()
                    }
                    SettingsItemRow(
                        title = YuyuStrings.t("What's new"),
                        icon = YuyuIcon.Sparkles,
                        value = "v${BuildConfig.VERSION_NAME}",
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.WhatsNew)) },
                    )
                }
            }

            // 3. 快捷反馈与社区支持
            item(key = "help_support") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "反馈与社区" else "Support & community",
                    footer = if (YuyuStrings.isChinese()) {
                        "提交问题前可预览所有附带的诊断内容，不会包含任何对话明文或密钥。"
                    } else {
                        "You review everything attached before sending. Logs hold no prompts, code, or keys."
                    },
                ) {
                    SettingsItemRow(
                        title = YuyuStrings.t("Report a problem"),
                        subtitle = if (YuyuStrings.isChinese()) "提交本机日志、崩溃堆栈或电脑诊断包" else "Send device logs, crash reports, or computer diagnostics",
                        icon = YuyuIcon.Bug,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.PhoneReport(includeCrash = false)) },
                    )
                    if (ui.instancePolicy.allowOfficialWebLinks) {
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("Star Kettu on GitHub"),
                            icon = YuyuIcon.Github,
                            value = YuyuBrand.REPOSITORY,
                            showExternal = true,
                            onClick = { pendingExternalUrl = KETTU_GITHUB_URL },
                        )
                    }
                }
            }
        }
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(activity, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

// ============================================================================
// Sub-screen 9: What's new (versioned release notes loaded from assets/release-notes.json)
// ============================================================================

internal data class PhoneReleaseNote(
    val version: String,
    val date: String,
    val en: List<String>,
    val zh: List<String>,
) {
    fun items(isChinese: Boolean): List<String> = if (isChinese) zh else en

    fun isCurrentVersion(installedVersion: String): Boolean = version == installedVersion
}

private val releaseNotesJson = Json { ignoreUnknownKeys = true }

private val SHORT_ENGLISH_MONTHS = arrayOf(
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
)

internal fun parsePhoneReleaseNotes(rawJson: String): List<PhoneReleaseNote> {
    val root = runCatching { releaseNotesJson.parseToJsonElement(rawJson) }.getOrNull() as? JsonArray
        ?: return emptyList()
    return root.mapNotNull { element ->
        val obj = element as? JsonObject ?: return@mapNotNull null
        val version = (obj["version"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
            ?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val date = (obj["date"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
            ?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val en = (obj["en"] as? JsonArray)?.mapNotNull { item ->
            (item as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        }.orEmpty()
        val zh = (obj["zh"] as? JsonArray)?.mapNotNull { item ->
            (item as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        }.orEmpty()
        if (en.isEmpty() || zh.isEmpty()) return@mapNotNull null
        PhoneReleaseNote(version = version, date = date, en = en, zh = zh)
    }.distinctBy { it.version }
}

internal fun formatReleaseNoteDate(isoDate: String, isChinese: Boolean): String {
    val parts = isoDate.split('-')
    if (parts.size != 3 || parts[0].length != 4 || parts[0].toIntOrNull() == null) return isoDate
    val month = parts[1].toIntOrNull() ?: return isoDate
    val day = parts[2].toIntOrNull() ?: return isoDate
    if (month !in 1..12 || day !in 1..31) return isoDate
    return if (isChinese) "${month}月${day}日" else "${SHORT_ENGLISH_MONTHS[month - 1]} $day"
}

private object PhoneReleaseNotes {
    @Volatile
    var cached: List<PhoneReleaseNote>? = null
        private set

    fun load(context: Context): List<PhoneReleaseNote> {
        cached?.let { return it }
        return synchronized(this) {
            cached ?: runCatching {
                context.assets.open("release-notes.json").bufferedReader().use {
                    parsePhoneReleaseNotes(it.readText())
                }
            }.getOrElse { emptyList() }.also {
                if (it.isNotEmpty()) cached = it
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WhatsNewSettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    val context = LocalContext.current.applicationContext
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    val releases = remember(context) { PhoneReleaseNotes.load(context) }
    val isChinese = remember(langVersion) { YuyuStrings.isChinese() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SettingsTopBar(title = YuyuStrings.t("What's new"), onBack = onBack)

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            items(releases, key = { "whatsnew_${it.version}" }) { release ->
                Column(modifier = Modifier.fillMaxWidth()) {
                    FlowRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 6.dp, end = 6.dp, bottom = 7.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                        itemVerticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "v${release.version}",
                            style = YuyuType.section,
                            color = colors.ink3,
                            modifier = Modifier.padding(end = 8.dp),
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (release.isCurrentVersion(BuildConfig.VERSION_NAME)) {
                                YuyuTag(text = if (isChinese) "当前版本" else "This version")
                            }
                            Text(
                                text = formatReleaseNoteDate(release.date, isChinese),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    }
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        cornerRadius = 15.dp,
                        padding = PaddingValues(14.dp),
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            release.items(isChinese).forEach { note ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.Top,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        text = "•",
                                        style = YuyuType.facts.copy(fontSize = 13.5.sp, lineHeight = 19.sp),
                                        color = colors.ink3,
                                    )
                                    Text(
                                        text = note,
                                        style = YuyuType.facts.copy(fontSize = 13.5.sp, lineHeight = 19.sp),
                                        color = colors.ink2,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (ui.instancePolicy.allowOfficialWebLinks) {
                item(key = "whatsnew_all_releases") {
                    SettingsGroupSection {
                        SettingsItemRow(
                            title = YuyuStrings.t("Every release"),
                            icon = YuyuIcon.List,
                            value = YuyuBrand.HOST,
                            showExternal = true,
                            onClick = { pendingExternalUrl = app.account.page("/changelog/") },
                        )
                    }
                }
            }
        }
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(activity, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

// ============================================================================
// Sub-screen 10: About (official Kettu brand icon, version & build info, links, diagnostics copy)
// ============================================================================

@Composable
internal fun AboutSettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val updateState by app.updater.state.collectAsState()
    val availableUpdate by app.updater.availableRelease.collectAsState()
    val themeState by rememberThemeStore().state.collectAsState()
    val colors = Palette.colors
    val clipboard = LocalClipboardManager.current
    val zh = YuyuStrings.isChinese()

    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    val hostVersions = remember(ui.hosts) {
        ui.hosts.mapNotNull { it.state.value.version?.takeIf { v -> v.isNotBlank() } }.distinct()
    }

    fun buildDiagnosticsSummary(): String = buildString {
        appendLine("Yuyu Code for Android v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
        appendLine("Device: ${Build.MANUFACTURER} ${Build.MODEL}")
        appendLine("OS: Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        appendLine("ABI: ${Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown"}")
        appendLine("Language: ${ui.language} | Appearance: ${ui.appearance.key} | Theme: ${themeState.activeThemeName}")
        appendLine("Server: ${if (ui.activeInstance.isOfficial) "hosted" else "self-hosted (${ui.activeInstance.discovery?.egress?.rawValue ?: "internal"})"}")
        appendLine("Local mode: ${ui.localMode} | Relay enabled: ${ui.relayEnabled}")
        appendLine("Signed in: ${accountStatus is AccountStatus.SignedIn}")
        appendLine("Paired computers: ${ui.hosts.size}" + if (hostVersions.isNotEmpty()) " (host versions: ${hostVersions.joinToString(", ")})" else "")
    }.trim()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SettingsTopBar(title = YuyuStrings.t("About"), onBack = onBack)

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            // 1. Official Kettu brand icon hero and version / build info
            item(key = "about_hero") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    YuyuBrandIcon(
                        size = 88.dp,
                        appIcon = ui.appIcon,
                        elevated = true,
                    )
                    Spacer(Modifier.height(14.dp))
                    Text(
                        text = if (YuyuStrings.isChinese()) "鱼鱼 Code Android 版" else "Yuyu Code for Android",
                        style = YuyuType.pageTitle.copy(fontSize = 21.sp),
                        color = colors.ink,
                    )
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text = "v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                        style = YuyuType.mono.copy(fontSize = 14.sp),
                        color = colors.ink3,
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = "Android ${Build.VERSION.RELEASE} · API ${Build.VERSION.SDK_INT}",
                        style = YuyuType.facts,
                        color = colors.faint,
                    )
                }
            }

            // 1.5 在线软件更新检查与安装入口（私有实例下禁止访问官方更新源）
            item(key = "about_update") {
                if (!ui.instancePolicy.allowUpdateChecks) {
                    SettingsGroupSection(
                        header = if (zh) "软件更新" else "Software Update",
                    ) {
                        SettingsItemRow(
                            title = if (zh) "检查更新" else "Check for updates",
                            subtitle = YuyuInstanceStrings.t("Your company manages updates."),
                            icon = YuyuIcon.Shield,
                            enabled = false,
                        )
                    }
                    return@item
                }
                val (statusTitle, statusSubtitle) = when (val s = updateState) {
                    is AppUpdateState.Checking ->
                        (if (zh) "正在检查更新…" else "Checking for updates…") to null
                    is AppUpdateState.Downloading -> {
                        val pct = (s.progress * 100f).toInt().coerceIn(0, 100)
                        (if (zh) "正在下载 v${s.release.version} ($pct%)" else "Downloading v${s.release.version} ($pct%)") to
                            (if (zh) "点击查看下载进度" else "Tap to view progress")
                    }
                    is AppUpdateState.Verifying ->
                        (if (zh) "正在校验 v${s.release.version}…" else "Verifying v${s.release.version}…") to null
                    is AppUpdateState.NeedsInstallPermission ->
                        (if (zh) "需要开启安装权限" else "Install permission needed") to
                            (if (zh) "点击前往系统设置开启后自动安装" else "Tap to allow installs from Yuyu Code")
                    is AppUpdateState.ReadyToInstall ->
                        (if (zh) "v${s.release.version} 已准备就绪" else "v${s.release.version} ready to install") to
                            (if (zh) "点击立即覆盖安装" else "Tap to install now")
                    is AppUpdateState.Available ->
                        (if (zh) "发现新版本 v${s.release.version}" else "Update available: v${s.release.version}") to
                            (if (zh) "点击查看更新说明并在线升级" else "Tap to view notes and update")
                    is AppUpdateState.UpToDate ->
                        (if (zh) "已是最新版本" else "Up to date") to
                            (if (zh) "当前为最新正式版 v${BuildConfig.VERSION_NAME}，点击重新检查" else "v${BuildConfig.VERSION_NAME} is the latest release. Tap to recheck.")
                    is AppUpdateState.Failed ->
                        (if (zh) "检查更新失败" else "Update check failed") to s.message
                    AppUpdateState.Idle ->
                        if (availableUpdate != null) {
                            (if (zh) "发现新版本 v${availableUpdate!!.version}" else "Update available: v${availableUpdate!!.version}") to
                                (if (zh) "点击立即更新" else "Tap to update")
                        } else {
                            (if (zh) "检查更新" else "Check for updates") to
                                (if (zh) "从官方下载服务检查 Android 新版本" else "Check ${YuyuBrand.DOWNLOADS_HOST} for newer releases") // not a count: the download host
                        }
                }
                SettingsGroupSection(
                    header = if (zh) "软件更新" else "Software Update",
                ) {
                    SettingsItemRow(
                        title = statusTitle,
                        subtitle = statusSubtitle,
                        icon = if (availableUpdate != null) YuyuIcon.Download else YuyuIcon.Refresh,
                        iconTint = if (availableUpdate != null) colors.primaryInk else colors.iconInk,
                        trailing = when {
                            updateState is AppUpdateState.Checking || updateState is AppUpdateState.Verifying -> {
                                {
                                    DotMatrix(
                                        size = 14.dp,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            availableUpdate != null -> {
                                {
                                    YuyuTag(
                                        text = "v${availableUpdate!!.version}",
                                        color = colors.primaryInk,
                                        background = colors.primaryBg,
                                    )
                                }
                            }
                            else -> null
                        },
                        showChevron = updateState !is AppUpdateState.Checking && updateState !is AppUpdateState.Verifying,
                        onClick = {
                            when (updateState) {
                                is AppUpdateState.Checking, is AppUpdateState.Verifying -> Unit
                                is AppUpdateState.Downloading,
                                is AppUpdateState.NeedsInstallPermission,
                                is AppUpdateState.ReadyToInstall,
                                is AppUpdateState.Available,
                                -> app.updater.openDialog()
                                else -> {
                                    if (availableUpdate != null) {
                                        app.updater.openDialog()
                                    } else {
                                        app.updater.checkForUpdates(manual = true)
                                    }
                                }
                            }
                        },
                    )
                }
            }

            // 2. 官网、GitHub、隐私政策与开源致谢
            item(key = "about_links") {
                SettingsGroupSection(
                    footer = if (hostVersions.isNotEmpty()) {
                        if (YuyuStrings.isChinese()) {
                            "你的电脑运行着鱼鱼 Code ${hostVersions.joinToString("、")}。${copyrightLine()}"
                        } else {
                            "Your computers run Yuyu Code ${hostVersions.joinToString(", ")}. ${copyrightLine()}"
                        }
                    } else {
                        copyrightLine()
                    },
                ) {
                    if (ui.instancePolicy.allowOfficialWebLinks) {
                        SettingsItemRow(
                            title = if (YuyuStrings.isChinese()) "官方网站" else "Website",
                            subtitle = YuyuBrand.HOST,
                            icon = YuyuIcon.Globe,
                            showExternal = true,
                            onClick = { pendingExternalUrl = KETTU_WEBSITE_URL },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = "GitHub",
                            subtitle = YuyuBrand.REPOSITORY,
                            icon = YuyuIcon.Github,
                            showExternal = true,
                            onClick = { pendingExternalUrl = KETTU_GITHUB_URL },
                        )
                        SettingsRowDivider()
                        SettingsItemRow(
                            title = YuyuStrings.t("Privacy"),
                            icon = YuyuIcon.Shield,
                            showExternal = true,
                            onClick = { pendingExternalUrl = app.account.page("/privacy/") },
                        )
                        SettingsRowDivider()
                    }
                    SettingsItemRow(
                        title = YuyuStrings.t("Acknowledgements"),
                        icon = YuyuIcon.Doc,
                        showChevron = true,
                        onClick = { onNavigate(AppRoute.YouPage(YouSubPage.Acknowledgements)) },
                    )
                }
            }

            // 3. 拷贝诊断信息卡片
            item(key = "about_diagnostics") {
                SettingsGroupSection(
                    header = if (YuyuStrings.isChinese()) "诊断信息" else "Diagnostics",
                    footer = if (YuyuStrings.isChinese()) {
                        "仅包含应用版本、系统型号与连接模式摘要，不含任何密钥或聊天内容。"
                    } else {
                        "Includes app version, device model, and connection mode only—never keys or session contents."
                    },
                    contentPadding = PaddingValues(14.dp),
                ) {
                    Text(
                        text = buildDiagnosticsSummary(),
                        style = YuyuType.code.copy(fontSize = 12.sp, lineHeight = 18.sp),
                        color = colors.ink2,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.codeBlock)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .padding(10.dp),
                    )
                    Spacer(Modifier.height(12.dp))
                    YuyuButton(
                        text = if (YuyuStrings.isChinese()) "拷贝诊断信息" else "Copy diagnostic info",
                        icon = YuyuIcon.Copy,
                        style = YuyuButtonStyle.Primary,
                        onClick = {
                            clipboard.setText(AnnotatedString(buildDiagnosticsSummary()))
                            app.showToast(YuyuStrings.t("Copied"))
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(activity, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

/** Names this app. The project it is based on is named first in the third-party notices. */
private fun copyrightLine(): String = "© 2026 ${YuyuBrand.shownName(YuyuStrings.isChinese())}"

// ============================================================================
// Sub-screen 11: Acknowledgements (open-source licenses, host versions, trademarks)
// ============================================================================

@Composable
internal fun AcknowledgementsSettingsSubScreen(
    app: AppModel,
    activity: AppCompatActivity,
    onBack: () -> Unit,
) {
    val _lang = LocalLanguageVersion.current
    val ui by app.state.collectAsState()
    val colors = Palette.colors
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    val noticesTitle = if (YuyuStrings.isChinese()) "第三方许可声明" else "Third-party notices"
    var showingNotices by remember { mutableStateOf(false) }

    val hostVersions = remember(ui.hosts) {
        ui.hosts.mapNotNull { it.state.value.version?.takeIf { v -> v.isNotBlank() } }
            .distinct()
            .sortedDescending()
    }
    val licenses = remember(_lang) {
        listOf(
            // Our license, with the notice of what we modified and since when (AGPL section 5).
            Triple(YuyuBrand.shownName(YuyuStrings.isChinese()), "AGPL-3.0", YuyuBrand.LICENSE_NOTICE_URL),
            Triple("Jetpack Compose & AndroidX", "Apache-2.0", "https://developer.android.com/jetpack/compose"),
            Triple("Kotlin Coroutines & Serialization", "Apache-2.0", "https://github.com/Kotlin/kotlinx.coroutines"),
            Triple("OkHttp", "Apache-2.0", "https://square.github.io/okhttp/"),
            Triple("WebRTC (stream-webrtc-android)", "Apache-2.0 / BSD-3-Clause", "https://github.com/GetStream/stream-webrtc-android"),
            Triple("Coil", "Apache-2.0", "https://github.com/coil-kt/coil"),
            Triple("ZXing", "Apache-2.0", "https://github.com/zxing/zxing"),
            Triple("KaTeX", "MIT", "https://github.com/KaTeX/KaTeX"),
            Triple("Mermaid", "MIT", "https://github.com/mermaid-js/mermaid"),
            Triple("JetBrains Mono", "OFL-1.1", "https://github.com/JetBrains/JetBrainsMono"),
            Triple("Outfit", "OFL-1.1", "https://github.com/Outfitio/Outfit-Fonts"),
            Triple("Frost UI Serif", "OFL-1.1", "https://github.com/adobe-fonts/source-serif"),
            Triple("Simple Icons", "CC0-1.0", "https://simpleicons.org"),
            Triple("Lobe Icons", "MIT", "https://github.com/lobehub/lobe-icons"),
            Triple("Hugeicons", "MIT", "https://hugeicons.com"),
        )
    }

    val footerText = buildString {
        if (hostVersions.isNotEmpty()) {
            val joined = if (YuyuStrings.isChinese()) {
                hostVersions.joinToString("、")
            } else {
                hostVersions.joinToString(", ")
            }
            appendLine(YuyuStrings.tf("Your computers run Kettu %@.", joined))
        }
        appendLine(YuyuStrings.t("The agents' names and marks are trademarks of their owners."))
        append(copyrightLine())
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SettingsTopBar(title = YuyuStrings.t("Acknowledgements"), onBack = onBack)

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp),
        ) {
            item(key = "ack_licenses") {
                SettingsGroupSection(
                    header = YuyuStrings.t("Licenses"),
                    footer = footerText,
                ) {
                    licenses.forEachIndexed { idx, (name, license, url) ->
                        if (idx > 0) SettingsRowDivider()
                        SettingsItemRow(
                            title = name,
                            value = license,
                            showExternal = true,
                            onClick = { pendingExternalUrl = url },
                        )
                    }
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = YuyuStrings.t("Agent marks"),
                        value = YuyuStrings.t("Their owners'"),
                    )
                    SettingsRowDivider()
                    SettingsItemRow(
                        title = noticesTitle,
                        showChevron = true,
                        onClick = { showingNotices = true },
                    )
                }
            }
        }
    }

    if (showingNotices) {
        val file = "THIRD_PARTY_NOTICES.txt"
        var paragraphs by remember { mutableStateOf<List<String>>(emptyList()) }
        LaunchedEffect(activity) {
            paragraphs = try {
                withContext(Dispatchers.IO) {
                    activity.assets.open(file).bufferedReader().use { it.readText() }.split("\n\n")
                }
            } catch (_: java.io.IOException) {
                listOf(YuyuStrings.tf("Couldn’t load %@", file))
            }
        }
        AlertDialog(
            onDismissRequest = { showingNotices = false },
            title = { Text(noticesTitle) },
            text = {
                SelectionContainer {
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        items(paragraphs.size) { index -> Text(paragraphs[index]) }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showingNotices = false }) { Text(YuyuStrings.t("Close")) }
            },
        )
    }

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(activity, url)
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }
}

// ============================================================================
// 3. LanguageScreen：无重启即时语言切换页（三项大圆角单选卡片）
// ============================================================================

@Composable
fun LanguageScreen(
    app: AppModel,
    onBack: () -> Unit,
) {
    val langVersion = LocalLanguageVersion.current
    val _recompose = langVersion
    val ui by app.state.collectAsState()
    val colors = Palette.colors

    val systemMatched = remember(langVersion) {
        if (Locale.getDefault().language.startsWith("zh")) "简体中文" else "English"
    }

    val choices = remember(langVersion, systemMatched) {
        listOf(
            Triple(
                "system",
                if (YuyuStrings.isChinese()) "跟随系统" else "Follow system",
                if (YuyuStrings.isChinese()) "当前系统语言：$systemMatched" else "System language: $systemMatched",
            ),
            Triple(
                "en",
                "English",
                if (YuyuStrings.isChinese()) "英语" else null,
            ),
            Triple(
                "zh-CN",
                "简体中文",
                if (YuyuStrings.isChinese()) null else "Chinese, Simplified",
            ),
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SettingsTopBar(title = YuyuStrings.t("Language"), onBack = onBack)

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "lang_cards") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    choices.forEach { (code, title, subtitle) ->
                        val selected = ui.language == code
                        val shape = RoundedCornerShape(16.dp)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(shape)
                                .background(if (selected) colors.controlTint else colors.card)
                                .border(
                                    width = if (selected) 1.5.dp else 0.5.dp,
                                    color = if (selected) colors.control else colors.line,
                                    shape = shape,
                                )
                                .clickable { app.setLanguage(code) }
                                .padding(horizontal = 16.dp, vertical = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(
                                modifier = Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Text(
                                    text = title,
                                    style = YuyuType.rowTitle.copy(
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                    ),
                                    color = colors.ink,
                                )
                                if (!subtitle.isNullOrBlank()) {
                                    Text(
                                        text = subtitle,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                }
                            }
                            if (selected) {
                                Box(
                                    modifier = Modifier
                                        .size(26.dp)
                                        .clip(CircleShape)
                                        .background(colors.control),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Check, size = 15.dp, tint = colors.onFill)
                                }
                            } else {
                                Box(
                                    modifier = Modifier
                                        .size(22.dp)
                                        .clip(CircleShape)
                                        .border(1.5.dp, colors.lineStrong, CircleShape),
                                )
                            }
                        }
                    }
                }
            }

            item(key = "lang_note") {
                Text(
                    text = YuyuStrings.t("Agents keep answering in the language you write to them."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 6.dp),
                )
            }
        }
    }
}

// ============================================================================
// 4. PhoneReportScreen：本机问题反馈与崩溃日志上报页（1:1 复刻 iOS PhoneReportPage）
// ============================================================================

@Composable
fun PhoneReportScreen(
    app: AppModel,
    includeCrash: Boolean = false,
    onBack: () -> Unit,
) {
    val reportOwner = app.account.reportOwners.collectAsState().value
    key(reportOwner, includeCrash) {
        PhoneReportForm(app, includeCrash, onBack, reportOwner)
    }
}

/** The [picked] computer while it is online, else the one the app shows alone, else the first online. */
internal fun <T> reportComputer(online: List<T>, picked: String?, filter: String?, id: (T) -> String): T? =
    online.firstOrNull { id(it) == picked }
        ?: online.firstOrNull { id(it) == filter }
        ?: online.firstOrNull()

/** Only the computer picked for this upload may supply its logs. */
internal fun <T> reportLogComputer(online: List<T>, picked: String?, attach: Boolean, id: (T) -> String): T? =
    if (attach) online.firstOrNull { id(it) == picked } else null

@Composable
private fun PhoneReportForm(
    app: AppModel,
    includeCrash: Boolean,
    onBack: () -> Unit,
    reportOwner: YuyuAccount.ReportOwner,
) {
    val langVersion = LocalLanguageVersion.current
    val _recompose = langVersion
    val ui by app.state.collectAsState()
    val account = app.account
    val accountStatus by account.status.collectAsState()
    val colors = Palette.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    val signedIn = accountStatus is AccountStatus.SignedIn
    val hostPairs = collectKeyedHostStates(ui.hosts)
    val onlineHosts = remember(hostPairs) {
        hostPairs.filter { it.second.linkVisual == HostLinkVisual.Online }
    }

    val diagnosticsDir = remember { File(app.context.filesDir, "diagnostics") }
    val crashFile = remember { File(diagnosticsDir, "last_crash.txt") }
    val appLogFile = remember { File(diagnosticsDir, "app.log") }

    var description by remember { mutableStateOf("") }
    var draftNote by remember { mutableStateOf<String?>(null) }
    var drafting by remember { mutableStateOf(false) }

    var screenshots by remember { mutableStateOf<List<ReportScreenshotAttachment>>(emptyList()) }
    var loadingScreenshotUris by remember { mutableStateOf<Set<String>>(emptySet()) }
    var screenshotNotice by remember { mutableStateOf<String?>(null) }
    var previewScreenshotIndex by remember { mutableStateOf<Int?>(null) }
    var showExport by remember { mutableStateOf(false) }

    var withDeviceLog by remember { mutableStateOf(true) }
    var hasCrashFile by remember { mutableStateOf(app.crashReports.hasCrashReport()) }
    var crashPreview by remember { mutableStateOf<String?>(null) }
    var crashExpanded by remember { mutableStateOf(includeCrash) }
    var withCrash by remember(includeCrash) {
        mutableStateOf(includeCrash || app.crashReports.hasCrashReport())
    }

    var attachHostLogs by remember { mutableStateOf(false) }
    var pickedHostId by remember { mutableStateOf<String?>(null) }
    var selectedRange by remember { mutableStateOf<ReportRange>(ReportRange.TODAY) }

    var sending by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var submittedReportId by remember { mutableStateOf<String?>(null) }
    var submittedHostReportId by remember { mutableStateOf<String?>(null) }
    val hostReceipts = remember(reportOwner, includeCrash) {
        mutableMapOf<Triple<String, ReportRange, String>, String>()
    }
    var checkFeedback by remember(reportOwner, includeCrash) { mutableStateOf(false) }

    val canSubmit = signedIn && ui.instancePolicy.allowProblemReportUpload
    var assistantAvailable by remember(reportOwner, canSubmit, includeCrash) { mutableStateOf(false) }
    var assistantConsent by remember(reportOwner, canSubmit, includeCrash) { mutableStateOf(false) }
    LaunchedEffect(reportOwner, canSubmit, includeCrash) {
        if (canSubmit) assistantAvailable = account.supportsReportAssistant(reportOwner)
    }

    val screenshotPicker = rememberReportScreenshotPicker(
        onUrisPicked = { picked ->
            val uriByKey = picked.associateBy { it.toString() }
            val existingKeys = screenshots.map { it.sourceUri }.toSet() + loadingScreenshotUris
            val plan = planReportScreenshotSelection(
                pickedUris = picked.map { it.toString() },
                existingUris = existingKeys,
                occupiedCount = screenshots.size + loadingScreenshotUris.size,
            )
            if (plan.acceptedUris.isEmpty()) {
                screenshotNotice = formatReportScreenshotBatchNotice(plan, emptyList())
                return@rememberReportScreenshotPicker
            }
            screenshotNotice = null
            loadingScreenshotUris = loadingScreenshotUris + plan.acceptedUris
            scope.launch {
                val batchErrors = mutableListOf<ReportScreenshotError>()
                for (uriKey in plan.acceptedUris) {
                    val uri = uriByKey[uriKey] ?: Uri.parse(uriKey)
                    try {
                        val processed = withContext(Dispatchers.IO) {
                            loadAndCompressReportScreenshot(context, uri)
                        }
                        if (screenshots.size < MAX_REPORT_SCREENSHOTS &&
                            screenshots.none { it.sourceUri == processed.sourceUri }
                        ) {
                            screenshots = screenshots + processed
                        }
                    } catch (cancel: CancellationException) {
                        throw cancel
                    } catch (err: ReportScreenshotException) {
                        batchErrors += err.error
                    } catch (_: Throwable) {
                        batchErrors += ReportScreenshotError.UNREADABLE
                    } finally {
                        loadingScreenshotUris = loadingScreenshotUris - uriKey
                    }
                }
                screenshotNotice = formatReportScreenshotBatchNotice(plan, batchErrors)
            }
        },
        onPickerUnavailable = { message ->
            screenshotNotice = message
        },
    )

    // 进入时若由崩溃提醒打开则关闭横幅，并异步读取崩溃堆栈摘要
    LaunchedEffect(includeCrash) {
        if (includeCrash) app.crashReports.closeNotice()
        withContext(Dispatchers.IO) {
            hasCrashFile = crashFile.exists()
            crashPreview = if (crashFile.exists()) {
                runCatching { DiagnosticText.crash(crashFile.readText()).lines().take(18).joinToString("\n") }.getOrNull()
            } else {
                null
            }
        }
    }

    val chosenOnlineHost = reportComputer(onlineHosts, pickedHostId, ui.hostFilter) { it.first.id }
    val shownLogHost = chosenOnlineHost?.takeIf { !attachHostLogs || it.first.id == pickedHostId }
    val offlineLogMessage = if (YuyuStrings.isChinese()) {
        "你选的电脑现在不在线。请另选一台，或关掉附带日志再发。"
    } else {
        "The computer you picked is offline. Pick another one, or turn off its logs, and send again."
    }
    LaunchedEffect(attachHostLogs, shownLogHost?.first?.id) {
        if ((!attachHostLogs || shownLogHost != null) && errorMessage == offlineLogMessage) errorMessage = null
    }

    /** Builds a plain-text diagnostic summary for local sharing and clipboard export. */
    suspend fun buildExportSummary(): String = withContext(Dispatchers.IO) {
        buildString {
            appendLine("=== Yuyu Code Android Diagnostic Report ===")
            appendLine("App: v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
            appendLine("Device: ${Build.MANUFACTURER} ${Build.MODEL} / Android ${Build.VERSION.RELEASE}")
            appendLine("Signed in: $signedIn | Local mode: ${ui.localMode} | Relay: ${ui.relayEnabled}")
            if (screenshots.isNotEmpty()) {
                appendLine("Screenshots attached: ${screenshots.size}")
            }
            appendLine()
            appendLine("--- Description ---")
            appendLine(description.trim().ifEmpty { "(no description)" })
            if (withCrash && crashFile.exists()) {
                appendLine()
                appendLine("--- Last Crash ---")
                appendLine(runCatching { DiagnosticText.crash(crashFile.readText()).take(6000) }.getOrDefault(""))
            }
            if (withDeviceLog && appLogFile.exists()) {
                appendLine()
                appendLine("--- Recent App Log ---")
                appendLine(runCatching {
                    DiagnosticText.log(appLogFile.readText()).trimEnd().lines().takeLast(80).joinToString("\n")
                }.getOrDefault(""))
            }
        }
    }

    fun requestHostDraft() {
        val target = chosenOnlineHost ?: return
        if (drafting) return
        val hostOnline = target.second.effectiveLinkVisual() == HostLinkVisual.Online && target.first.isOnline
        drafting = true
        scope.launch {
            try {
                when (
                    val outcome = requestHostReportDraft(
                        isHostOnline = hostOnline,
                        hostName = target.second.name,
                        origin = if (includeCrash || withCrash) ReportOrigin.CRASH else null,
                        language = hostReportDraftLanguage(),
                    ) { origin, lang ->
                        target.first.client.draftReport(
                            origin = origin,
                            sessionId = null,
                            agentId = null,
                            error = null,
                            language = lang,
                        )
                    }
                ) {
                    is HostReportDraftOutcome.Drafted -> {
                        if (description != outcome.draft) assistantConsent = false
                        description = outcome.draft
                        draftNote = outcome.note
                    }
                    is HostReportDraftOutcome.Empty -> {
                        draftNote = outcome.message
                        app.showToast(outcome.message)
                    }
                    is HostReportDraftOutcome.HostOffline -> {
                        app.showToast(outcome.message)
                    }
                    is HostReportDraftOutcome.Failed -> {
                        app.showToast(outcome.message)
                    }
                }
            } finally {
                drafting = false
            }
        }
    }

    fun submitProblemReport() {
        if (sending || checkFeedback || submittedReportId != null) return
        if (!ui.instancePolicy.allowProblemReportUpload) {
            errorMessage = YuyuInstanceStrings.t(
                "Reports aren’t uploaded to the official service from a company server. Copy the diagnostic summary instead.",
            )
            return
        }
        val trimmed = description.trim()
        if (trimmed.isEmpty()) {
            errorMessage = if (YuyuStrings.isChinese()) "请先简单描述遇到的问题。" else "Please describe what happened first."
            return
        }
        val hostTarget = reportLogComputer(
            app.state.value.hosts.filter { it.isOnline },
            pickedHostId,
            attachHostLogs,
        ) { it.id }
        if (attachHostLogs && hostTarget == null) {
            errorMessage = offlineLogMessage
            return
        }
        if (!signedIn && hostTarget == null) {
            errorMessage = if (YuyuStrings.isChinese()) {
                "当前未登录鱼鱼 Code 账号，请先在「你 › 账号」登录，或附带一台已登录的在线电脑，也可点击下方本地导出分享。"
            } else {
                "Sign in to Yuyu Code under You to send a report from this device, or export and share the summary locally."
            }
            return
        }
        if (!signedIn && screenshots.isNotEmpty()) {
            errorMessage = YuyuStrings.t("Sign in to Kettu under You to upload screenshots with this report.")
            return
        }
        sending = true
        errorMessage = null
        val allowAssistant = canSubmit && assistantAvailable && assistantConsent
        val hostVersions = hostPairs.mapNotNull { it.second.version }
        val range = selectedRange
        val attachedScreenshots = screenshots.map { it.toDiagnosticScreenshot() }
        scope.launch {
            try {
                val hostRefId = hostTarget?.let { host ->
                    // A missing phone receipt does not undo a successful computer upload.
                    hostReceipts.getOrPut(Triple(host.id, range, trimmed)) {
                        val built = host.client.buildReport(description = trimmed, range = range, extras = emptyList())
                        host.client.submitReport(built.ref).id
                    }
                }
                if (account.reportOwners.value !== reportOwner) return@launch
                submittedHostReportId = hostRefId

                if (signedIn) {
                    val bundleBytes = withContext(Dispatchers.IO) {
                        app.crashReports.packBundle(
                            includeLog = withDeviceLog,
                            includeCrash = withCrash && hasCrashFile,
                            deviceFacts = CrashReports.defaultDeviceFacts(hostVersions),
                            screenshots = attachedScreenshots,
                        )
                    }
                    val fullDesc = buildString {
                        append(trimmed)
                        if (hostRefId != null) {
                            append("\n\nComputer logs: ${DiagnosticText.masked(hostRefId)}")
                        }
                    }
                    val phoneId = app.account.submitReport(
                        bundle = bundleBytes,
                        description = fullDesc,
                        version = app.clientInfo.version,
                        platform = app.clientInfo.platform,
                        owner = reportOwner,
                        assistantConsent = allowAssistant,
                    )
                    if (account.reportOwners.value !== reportOwner) return@launch
                    submittedReportId = phoneId
                    if (withCrash) {
                        app.crashReports.closeNotice()
                    }
                } else if (hostRefId != null) {
                    submittedReportId = hostRefId
                }
            } catch (_: ReportUnconfirmedException) {
                assistantConsent = false
                checkFeedback = true
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (err: Throwable) {
                errorMessage = formatReportFailure(err, hostName = hostTarget?.state?.value?.name)
            } finally {
                sending = false
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .navigationBarsPadding(),
    ) {
        SettingsTopBar(
            title = YuyuStrings.t("Report a problem"),
            onBack = onBack,
        )

        if (submittedReportId != null) {
            // 发送成功回执页（展示 KR-XXXXXX 编号与一键复制）
            ReportSubmittedSuccessView(
                reportId = submittedReportId!!,
                hostReportId = submittedHostReportId.takeIf { it != submittedReportId },
                onCopyId = { id ->
                    clipboard.setText(AnnotatedString(id))
                    app.showToast(YuyuStrings.t("Copied"))
                },
                onDone = onBack,
            )
            return@Column
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 36.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            // 1. 问题描述输入卡片
            item(key = "report_desc") {
                SettingsGroupSection(
                    header = YuyuStrings.t("What happened"),
                    headerTrailing = if (chosenOnlineHost != null) {
                        {
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable(enabled = !drafting) { requestHostDraft() }
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                if (drafting) {
                                    DotMatrix(
                                        size = 13.dp,
                                        color = colors.control,
                                    )
                                } else {
                                    YuyuIconView(icon = YuyuIcon.Sparkles, size = 14.dp, tint = colors.control)
                                }
                                Text(
                                    text = YuyuStrings.t("Draft from computer"),
                                    style = YuyuType.buttonSmall.copy(fontSize = 13.sp),
                                    color = colors.control,
                                )
                            }
                        }
                    } else {
                        null
                    },
                    footer = draftNote,
                    contentPadding = PaddingValues(14.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(colors.subtle)
                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                            .padding(12.dp),
                    ) {
                        if (description.isEmpty()) {
                            Text(
                                text = YuyuStrings.t("What happened, and what you expected"),
                                style = YuyuType.body,
                                color = colors.faint,
                            )
                        }
                        BasicTextField(
                            value = description,
                            onValueChange = {
                                description = it
                                errorMessage = null
                            },
                            textStyle = YuyuType.body.copy(color = colors.ink),
                            cursorBrush = SolidColor(colors.control),
                            minLines = 4,
                            maxLines = 10,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }

            // Optional screenshots attached via the zero-permission Android system Photo Picker
            item(key = "report_screenshots") {
                ReportScreenshotsSection(
                    screenshots = screenshots,
                    loadingCount = loadingScreenshotUris.size,
                    noticeMessage = screenshotNotice,
                    disabled = sending,
                    onAddClick = {
                        screenshotPicker.launch(screenshots.size, loadingScreenshotUris.size)
                    },
                    onPreviewClick = { index ->
                        previewScreenshotIndex = index
                    },
                    onRemoveClick = { id ->
                        screenshots = removeReportScreenshot(screenshots, id)
                        screenshotNotice = null
                        val activePreview = previewScreenshotIndex
                        if (activePreview != null && activePreview >= screenshots.size) {
                            previewScreenshotIndex = screenshots.lastIndex.takeIf { it >= 0 }
                        }
                    },
                    onDismissNotice = { screenshotNotice = null },
                )
            }

            // 2. 本机日志与崩溃报告附件卡片
            item(key = "report_local_attachments") {
                SettingsGroupSection(
                    header = YuyuStrings.t("Attached"),
                ) {
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "这台设备的运行日志" else "This device's log",
                        subtitle = YuyuStrings.t("Connections, requests and errors"),
                        icon = YuyuIcon.Phone,
                        checked = withDeviceLog,
                        onCheckedChange = { withDeviceLog = it },
                    )
                    SettingsRowDivider()
                    SettingsToggleRow(
                        title = if (YuyuStrings.isChinese()) "包含最近一次崩溃报告" else "Include latest crash report",
                        subtitle = if (hasCrashFile) {
                            if (YuyuStrings.isChinese()) "已捕获上次意外退出的调用栈摘要" else "Stack trace captured from the last crash"
                        } else {
                            if (YuyuStrings.isChinese()) "本机当前未检测到崩溃记录" else "No crash report recorded on this device"
                        },
                        icon = YuyuIcon.Alert,
                        iconTint = if (hasCrashFile) colors.limitWarn else colors.iconInk,
                        checked = withCrash,
                        onCheckedChange = { withCrash = it },
                    )

                    if (hasCrashFile && !crashPreview.isNullOrBlank()) {
                        SettingsRowDivider(startIndent = 14.dp)
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { crashExpanded = !crashExpanded },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = if (YuyuStrings.isChinese()) "崩溃堆栈摘要" else "Crash stack preview",
                                    style = YuyuType.buttonSmall,
                                    color = colors.ink2,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = if (YuyuStrings.isChinese()) "清除记录" else "Clear crash",
                                    style = YuyuType.buttonSmall.copy(fontSize = 12.5.sp),
                                    color = colors.danger,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable {
                                            scope.launch {
                                                withContext(Dispatchers.IO) { runCatching { crashFile.delete() } }
                                                app.crashReports.closeNotice()
                                                hasCrashFile = false
                                                crashPreview = null
                                                withCrash = false
                                                app.showToast(YuyuStrings.t("Cleared"))
                                            }
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                                YuyuIconView(
                                    icon = if (crashExpanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                                    size = 15.dp,
                                    tint = colors.faint,
                                )
                            }
                            AnimatedVisibility(visible = crashExpanded) {
                                SelectionContainer {
                                    Text(
                                        text = crashPreview.orEmpty(),
                                        style = YuyuType.code.copy(fontSize = 11.5.sp, lineHeight = 16.sp),
                                        color = colors.ink2,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(colors.codeBlock)
                                            .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                                            .padding(10.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 3. 可选附带在线主机的日志包与时间范围选择
            if (attachHostLogs || onlineHosts.isNotEmpty()) {
                item(key = "report_host_logs") {
                    SettingsGroupSection(
                        header = if (YuyuStrings.isChinese()) "附带电脑诊断日志（可选）" else "Computer logs (optional)",
                        footer = if (YuyuStrings.isChinese()) {
                            "由所选电脑自行打包指定时间段内的脱敏日志并随报告提交。"
                        } else {
                            "The selected computer packs its own sanitized logs for the chosen time range."
                        },
                    ) {
                        SettingsToggleRow(
                            title = if (YuyuStrings.isChinese()) "附带一台在线电脑的日志包" else "Attach an online computer's logs",
                            subtitle = shownLogHost?.second?.name ?: YuyuStrings.t("Offline"),
                            icon = YuyuIcon.Computer,
                            checked = attachHostLogs,
                            onCheckedChange = { checked ->
                                if (checked) pickedHostId = shownLogHost?.first?.id
                                attachHostLogs = checked
                            },
                        )
                        AnimatedVisibility(visible = attachHostLogs) {
                            Column {
                                if (onlineHosts.size > 1 || shownLogHost == null) {
                                    onlineHosts.forEach { (host, hostUi) ->
                                        SettingsRowDivider()
                                        val isSelected = pickedHostId == host.id
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { pickedHostId = host.id }
                                                .padding(horizontal = 14.dp, vertical = 11.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            HostSystemIcon(system = hostUi.platform, size = 18.dp, tint = colors.ink)
                                            Text(
                                                text = hostUi.name,
                                                style = YuyuType.rowTitle,
                                                color = colors.ink,
                                                modifier = Modifier.weight(1f),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            ConnectionStatusDot(state = hostUi.linkVisual, size = 7.dp)
                                            if (isSelected) {
                                                YuyuIconView(icon = YuyuIcon.Check, size = 17.dp, tint = colors.control)
                                            }
                                        }
                                    }
                                }
                                SettingsRowDivider(startIndent = 14.dp)
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        text = if (YuyuStrings.isChinese()) "电脑日志时间范围" else "Log time range",
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                    )
                                    YuyuSegmentedControl(
                                        options = listOf(
                                            ReportRange.HOUR to if (YuyuStrings.isChinese()) "最近 1 小时" else "Last hour",
                                            ReportRange.TODAY to if (YuyuStrings.isChinese()) "今天" else "Today",
                                            ReportRange.TWO_DAYS to if (YuyuStrings.isChinese()) "最近 2 天" else "2 days",
                                        ),
                                        selected = selectedRange,
                                        onSelect = { selectedRange = it },
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 4. 隐私透明说明卡片
            item(key = "report_privacy") {
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    backgroundColor = colors.card,
                    cornerRadius = 14.dp,
                    padding = PaddingValues(13.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.ShieldCheck, size = 18.dp, tint = colors.ok)
                        Text(
                            text = if (YuyuStrings.isChinese()) {
                                "隐私承诺：仅在你点击「发送报告」时才会打包提交。诊断包只记录连接状态、错误码与崩溃堆栈，绝不包含密钥、登录凭据或明文对话内容。"
                            } else {
                                "Privacy note: nothing is uploaded until you tap Send report. Bundles contain connection events, errors, and stack traces only—never keys, tokens, or message text."
                            },
                            style = YuyuType.facts.copy(lineHeight = 19.sp),
                            color = colors.ink2,
                        )
                    }
                }
            }

            if (checkFeedback) {
                item(key = "report_check_feedback") {
                    Text(
                        text = if (YuyuStrings.isChinese()) {
                            "没收到报告编号。请先到官网「我的账号 › 反馈」核对。若已有这份报告，可在那里停止 AI 处理。在这里取消勾选不会撤回之前的授权。"
                        } else {
                            "We didn’t receive a report ID. Check My account › Feedback on the website before sending again. If the report is there, you can stop AI there. Unchecking the option here won’t revoke earlier permission."
                        },
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
            } else if (canSubmit && assistantAvailable) {
                item(key = "report_assistant") {
                    YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                        SettingsToggleRow(
                            title = if (YuyuStrings.isChinese()) "允许 AI 协助处理本次报告" else "Allow AI help for this report",
                            subtitle = if (YuyuStrings.isChinese()) {
                                "第三方 AI 可用本次报告的文字、应用版本和平台查重、回复和排查问题。它无法读取附件、诊断包和截图，也不会查看以前的消息。去除个人信息后的技术描述可能会整理成公开议题。可随时在官网「我的账号 › 反馈」查看回复或停止 AI 处理，已公开的内容不会自动删除。"
                            } else {
                                "Third-party AI can use this report’s text, app version and platform to find duplicates, reply and investigate. It can’t read attachments, diagnostic bundles, screenshots or past messages. Technical details may become a public issue without personal information. View replies or stop AI at any time on the website under My account › Feedback. Stopping won’t remove published details."
                            },
                            checked = assistantConsent,
                            enabled = !sending,
                            onCheckedChange = { assistantConsent = it },
                        )
                    }
                }
            }

            // 错误提示
            if (!errorMessage.isNullOrBlank()) {
                item(key = "report_error") {
                    YuyuCard(
                        modifier = Modifier.fillMaxWidth(),
                        backgroundColor = colors.dangerTint,
                        borderColor = colors.dangerBorder,
                        cornerRadius = 12.dp,
                        padding = PaddingValues(12.dp),
                    ) {
                        SelectionContainer {
                            Text(
                                text = errorMessage!!,
                                style = YuyuType.facts,
                                color = colors.dangerStrong,
                            )
                        }
                    }
                }
            }

            // 5. 发送与本地导出按钮区
            item(key = "report_actions") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (!ui.instancePolicy.allowProblemReportUpload) {
                        YuyuCard(
                            modifier = Modifier.fillMaxWidth(),
                            backgroundColor = colors.subtle,
                            cornerRadius = 12.dp,
                            padding = PaddingValues(12.dp),
                        ) {
                            Text(
                                text = YuyuInstanceStrings.t(
                                    "Reports aren’t uploaded to the official service from a company server. Copy the diagnostic summary instead.",
                                ),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                        }
                    }
                    if (checkFeedback) {
                        YuyuButton(
                            text = if (YuyuStrings.isChinese()) "已核对，未找到这份报告" else "I checked and the report is missing",
                            style = YuyuButtonStyle.Primary,
                            enabled = canSubmit && !sending,
                            onClick = { checkFeedback = false },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    } else {
                        YuyuButton(
                            text = if (sending) {
                                if (YuyuStrings.isChinese()) "正在打包并发送…" else "Packing & sending…"
                            } else {
                                YuyuStrings.t("Send report")
                            },
                            icon = if (sending) null else YuyuIcon.Send,
                            style = YuyuButtonStyle.Primary,
                            enabled = ui.instancePolicy.allowProblemReportUpload &&
                                !sending &&
                                loadingScreenshotUris.isEmpty() &&
                                description.isNotBlank(),
                            onClick = { submitProblemReport() },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    YuyuButton(
                        text = YuyuStrings.t("Share diagnostic report"),
                        icon = YuyuIcon.File,
                        style = YuyuButtonStyle.Subtle,
                        enabled = !sending && !drafting && loadingScreenshotUris.isEmpty(),
                        onClick = { showExport = true },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        YuyuButton(
                            text = if (YuyuStrings.isChinese()) "导出并分享摘要" else "Export & share",
                            icon = YuyuIcon.Share,
                            style = YuyuButtonStyle.Subtle,
                            enabled = !sending,
                            onClick = {
                                scope.launch {
                                    val summary = buildExportSummary()
                                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                                        type = "text/plain"
                                        putExtra(Intent.EXTRA_SUBJECT, "Yuyu Code Android Diagnostic Report")
                                        putExtra(Intent.EXTRA_TEXT, summary)
                                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    }
                                    runCatching {
                                        context.startActivity(
                                            Intent.createChooser(shareIntent, YuyuStrings.t("Share")).apply {
                                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                            },
                                        )
                                    }
                                }
                            },
                            modifier = Modifier.weight(1f),
                        )
                        YuyuButton(
                            text = YuyuStrings.t("Copy"),
                            icon = YuyuIcon.Copy,
                            style = YuyuButtonStyle.Subtle,
                            enabled = !sending,
                            onClick = {
                                scope.launch {
                                    val summary = buildExportSummary()
                                    clipboard.setText(AnnotatedString(summary))
                                    app.showToast(YuyuStrings.t("Copied"))
                                }
                            },
                        )
                    }
                }
            }
        }
    }

    if (showExport) {
        val includeLog = withDeviceLog
        val includeStack = withCrash && hasCrashFile
        val attached = screenshots
        DiagnosticExportSheet(
            app = app,
            owner = reportOwner,
            online = onlineHosts,
            initialHost = chosenOnlineHost?.first?.takeIf { attachHostLogs },
            initialRange = selectedRange,
            description = description,
            packPhone = {
                app.crashReports.packBundle(
                    includeLog = includeLog,
                    includeCrash = includeStack,
                    screenshots = attached.map { it.toDiagnosticScreenshot() },
                )
            },
            onDismiss = { showExport = false },
        )
    }
    val activePreviewIndex = previewScreenshotIndex
    if (activePreviewIndex != null && screenshots.isNotEmpty()) {
        val viewerImages = remember(screenshots, langVersion) {
            screenshots.mapIndexed { index, shot ->
                ViewerImage(
                    id = "screenshot:${shot.id}",
                    mimeType = shot.mimeType,
                    bytes = shot.bytes,
                    title = YuyuStrings.tf("Screenshot %lld", index + 1),
                    previewBytes = shot.thumbnailBytes,
                    load = { shot.bytes },
                )
            }
        }
        ImageViewerDialog(
            images = viewerImages,
            startIndex = activePreviewIndex.coerceIn(0, viewerImages.lastIndex),
            onDismiss = { previewScreenshotIndex = null },
        )
    }
}

/** 报告提交成功页面：大号绿勾 + KR-XXXXXX 编号 + 一键复制。 */
@Composable
private fun ReportSubmittedSuccessView(
    reportId: String,
    hostReportId: String?,
    onCopyId: (String) -> Unit,
    onDone: () -> Unit,
) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        YuyuCard(
            modifier = Modifier.fillMaxWidth(),
            cornerRadius = 18.dp,
            padding = PaddingValues(24.dp),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(CircleShape)
                        .background(colors.successTint),
                    contentAlignment = Alignment.Center,
                ) {
                    YuyuIconView(icon = YuyuIcon.CheckCircle, size = 30.dp, tint = colors.ok)
                }
                Text(
                    text = if (YuyuStrings.isChinese()) "报告已发送" else "Report sent",
                    style = YuyuType.pageTitle.copy(fontSize = 21.sp),
                    color = colors.ink,
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.line, RoundedCornerShape(10.dp))
                        .padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    Text(
                        text = reportId,
                        style = YuyuType.mono.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                    )
                }
                if (!hostReportId.isNullOrBlank()) {
                    Text(
                        text = if (YuyuStrings.isChinese()) "电脑日志编号：$hostReportId" else "Computer report ID: $hostReportId",
                        style = YuyuType.code,
                        color = colors.ink3,
                    )
                }
                Text(
                    text = YuyuStrings.t("Name this id in an issue so it can be found."),
                    style = YuyuType.facts.copy(fontSize = 14.sp),
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    YuyuButton(
                        text = YuyuStrings.t("Copy id"),
                        icon = YuyuIcon.Copy,
                        style = YuyuButtonStyle.Subtle,
                        onClick = { onCopyId(reportId) },
                        modifier = Modifier.weight(1f),
                    )
                    YuyuButton(
                        text = YuyuStrings.t("Done"),
                        style = YuyuButtonStyle.Primary,
                        onClick = onDone,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

internal fun formatReportFailure(error: Throwable, hostName: String? = null): String = when (error) {
    is ReportNotBuiltException,
    is ReportNotSubmittedException,
    is HostRpcException,
    -> formatProblemReportFailure(error, hostName ?: YuyuStrings.t("Computer"))
    is AccountServiceException -> when (error.code) {
        "rate_limited" -> YuyuStrings.t("Too many reports for now. Try again later.")
        "report_quota_exceeded" -> reportQuotaMessage(error.message)
        "report_too_large" -> YuyuStrings.t("The bundle is too large to send.")
        else -> YuyuStrings.t("The report wasn't sent. Try again.")
    }
    is AccountNotSignedInException -> if (YuyuStrings.isChinese()) {
        "请先在「你 › 账号」登录鱼鱼 Code 后再从这台设备发送报告。"
    } else {
        "Sign in to Yuyu Code under You to send a report from this device."
    }
    is AccountNetworkException -> YuyuStrings.t("Couldn't reach Kettu. Try again.")
    else -> error.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("The report wasn't sent. Try again.")
}

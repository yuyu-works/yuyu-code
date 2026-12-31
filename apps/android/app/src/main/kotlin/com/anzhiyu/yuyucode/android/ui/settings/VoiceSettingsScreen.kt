package com.anzhiyu.yuyucode.android.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicSecureTextField
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.voice.VolcengineAsrClient
import com.anzhiyu.yuyucode.kit.voice.VolcengineAsrException
import com.anzhiyu.yuyucode.kit.voice.VolcengineAuthMode
import com.anzhiyu.yuyucode.kit.voice.VolcengineCredentials
import com.anzhiyu.yuyucode.kit.voice.VolcengineCredentials.Companion.DEFAULT_RESOURCE_ID
import com.anzhiyu.yuyucode.kit.voice.VolcengineErrorKind
import com.anzhiyu.yuyucode.kit.voice.VolcenginePolishOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun voiceLabel(english: String, chinese: String) = if (YuyuStrings.isChinese()) chinese else english

private fun testFailure(kind: VolcengineErrorKind) = when (kind) {
    VolcengineErrorKind.CREDENTIALS -> voiceLabel(
        "Check your Volcengine credentials and Resource ID.", "请检查火山引擎凭据和资源 ID。",
    )
    VolcengineErrorKind.QUOTA -> voiceLabel(
        "Check the balance and quota on your Volcengine account.", "请检查火山引擎账号的余额和可用额度。",
    )
    VolcengineErrorKind.NETWORK -> voiceLabel(
        "Couldn’t reach Volcengine. Check your connection and try again.", "无法连接火山引擎，请检查网络后重试。",
    )
    VolcengineErrorKind.AUDIO -> voiceLabel(
        "Volcengine couldn’t process the test audio.", "火山引擎无法处理测试音频。",
    )
    VolcengineErrorKind.SERVER -> voiceLabel(
        "Volcengine is temporarily unavailable. Try again later.", "火山引擎暂时不可用，请稍后重试。",
    )
}

// Keep edits out of saved instance state. Saved secrets never populate an editable text field.
private class VoiceEditor(val saved: VolcengineCredentials? = null) {
    val key = TextFieldState()
    val appId = TextFieldState()
    val token = TextFieldState()
    var legacy by mutableStateOf(saved?.authMode == VolcengineAuthMode.APP_AND_TOKEN)
    var resourceId by mutableStateOf(saved?.resourceId ?: DEFAULT_RESOURCE_ID)

    fun credentials() = if (legacy) {
        VolcengineCredentials(
            authMode = VolcengineAuthMode.APP_AND_TOKEN,
            appId = appId.text.toString().trim().ifEmpty { saved?.appId.orEmpty() },
            accessToken = token.text.toString().trim().ifEmpty { saved?.accessToken.orEmpty() },
            resourceId = resourceId,
        )
    } else {
        VolcengineCredentials(
            apiKey = key.text.toString().trim().ifEmpty { saved?.apiKey.orEmpty() },
            resourceId = resourceId,
        )
    }
}

private enum class CredentialAction { Save, Test, Clear }

@Composable
internal fun VoiceSettingsScreen(model: AppModel, preview: Boolean = false, onBack: () -> Unit = {}) {
    val ui by model.state.collectAsState()
    val account = model.account
    val session = key(ui.activeInstance.key, account) { account.voiceSessions.collectAsState().value }
    // A different profile can use the same login generation. Do not carry over its editor.
    key(session) { VoiceSettingsContent(model, preview, session, session.allowsCloudVoice, onBack) }
}

@Composable
private fun VoiceSettingsContent(
    model: AppModel,
    preview: Boolean,
    session: YuyuAccount.Session,
    cloudAllowed: Boolean,
    onBack: () -> Unit,
) {
    val account = model.account
    val secrets = model.voiceSecrets
    val language = LocalLanguageVersion.current
    val scope = rememberCoroutineScope()
    val demo = preview || model.isDemoMode
    var volcengine by remember(demo) { mutableStateOf(preview || (!demo && model.voiceInputUsesVolcengine())) }
    var polish by remember(demo) { mutableStateOf(if (demo) VolcenginePolishOptions() else model.voicePolish()) }
    var editor by remember(demo, volcengine) { mutableStateOf<VoiceEditor?>(null) }
    var readFailed by remember(demo, volcengine) { mutableStateOf(false) }
    var action by remember { mutableStateOf<CredentialAction?>(null) }
    var confirmingClear by remember { mutableStateOf(false) }
    val pending = editor?.credentials()
    var feedback by remember(language, pending, polish) { mutableStateOf<String?>(null) }
    var failure by remember(language, pending, polish) { mutableStateOf<String?>(null) }
    val storageError = voiceLabel(
        "Couldn’t access encrypted credentials. Unlock this device and try again.",
        "无法访问加密凭据，请解锁设备后重试。",
    )

    fun isCurrent() = session.isCurrent && model.account.voiceSessions.value === session

    LaunchedEffect(demo, volcengine) {
        if (!volcengine) return@LaunchedEffect
        try {
            val saved = when {
                preview -> VolcengineCredentials(apiKey = "demo")
                demo -> null
                else -> withContext(Dispatchers.IO) { secrets.load() }
            }
            if (isCurrent()) editor = VoiceEditor(saved)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (isCurrent()) readFailed = true
        }
    }

    fun updatePolish(value: VolcenginePolishOptions) {
        if (demo || action != null || !isCurrent()) return
        polish = value
        model.setVoicePolish(value)
    }

    fun perform(next: CredentialAction) {
        if (demo || action != null || pending == null || !isCurrent()) return
        if (next == CredentialAction.Test && !session.allowsCloudVoice) return
        if (next != CredentialAction.Clear && !pending.isConfigured) return
        action = next
        feedback = null
        failure = null
        val options = polish
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    when (next) {
                        CredentialAction.Save -> account.commitVoiceIfCurrent(session) {
                            secrets.save(pending)
                        } ?: throw CancellationException()
                        CredentialAction.Test -> VolcengineAsrClient(pending, options).test(session)
                        CredentialAction.Clear -> account.commitVoiceIfCurrent(session) {
                            secrets.clear()
                        } ?: throw CancellationException()
                    }
                }
                if (!isCurrent()) return@launch
                when (next) {
                    CredentialAction.Save -> {
                        editor = VoiceEditor(pending)
                        feedback = voiceLabel("Credentials saved on this device.", "凭据已保存在本机。")
                    }
                    CredentialAction.Test -> feedback = YuyuStrings.t("Connection verified")
                    CredentialAction.Clear -> editor = VoiceEditor()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: VolcengineAsrException) {
                if (isCurrent()) failure = testFailure(e.kind)
            } catch (_: Exception) {
                if (isCurrent()) failure = if (next == CredentialAction.Test) testFailure(VolcengineErrorKind.NETWORK) else storageError
            } finally {
                action = null
            }
        }
    }

    val editable = !demo && action == null
    SettingsLazyPage(title = voiceLabel("Voice input", "语音输入"), onBack = onBack) {
        item {
            SettingsGroupSection(
                header = voiceLabel("Recognition engine", "识别方式"),
                footer = when {
                    demo && !preview -> voiceLabel("Volcengine is disabled in demo mode.", "示例模式下无法使用火山引擎。")
                    !cloudAllowed -> YuyuStrings.t("Your company’s settings don’t allow cloud speech recognition.")
                    volcengine -> voiceLabel(
                        "Audio goes directly to Volcengine and is billed to your Volcengine account.",
                        "音频从手机直连火山引擎，费用由你的火山引擎账号支付。",
                    )
                    else -> voiceLabel(
                        "Recognition follows the app language. When on-device recognition is unavailable, the system service may process audio online.",
                        "识别跟随应用语言。优先在手机上识别，设备不支持时，系统语音服务可能在线处理音频。",
                    )
                },
                contentPadding = PaddingValues(12.dp),
            ) {
                YuyuSegmentedControl(
                    options = listOf(
                        false to voiceLabel("System recognition", "系统识别"),
                        true to voiceLabel("Volcengine", "火山引擎"),
                    ),
                    selected = volcengine,
                    onSelect = { selected ->
                        if (editable && isCurrent()) {
                            volcengine = selected
                            model.setVoiceInputUsesVolcengine(selected)
                        }
                    },
                )
            }
        }
        if (!volcengine) return@SettingsLazyPage
        val fields = editor
        item {
            SettingsGroupSection(
                header = voiceLabel("Volcengine credentials", "火山引擎凭据"),
                footer = if (!cloudAllowed) null else voiceLabel(
                    "Credentials are encrypted on this phone and never synced. Test sends 0.6 seconds of built-in audio without saving your edits.",
                    "凭据仅在本机加密保存，不会同步。测试将发送 0.6 秒内置音频，不保存本次编辑。",
                ),
                contentPadding = PaddingValues(14.dp),
            ) {
                when {
                    readFailed -> Text(storageError, color = Palette.colors.dangerStrong)
                    fields == null -> Text(YuyuStrings.t("Checking…"), color = Palette.colors.ink3)
                    else -> {
                        VoiceCredentialFields(fields, editable)
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (fields.saved != null) {
                                YuyuButton(
                                    text = YuyuStrings.t("Clear"),
                                    onClick = { confirmingClear = true },
                                    style = YuyuButtonStyle.Danger,
                                    enabled = editable,
                                    loading = action == CredentialAction.Clear,
                                )
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Test"),
                                onClick = { perform(CredentialAction.Test) },
                                style = YuyuButtonStyle.Subtle,
                                modifier = Modifier.weight(1f),
                                enabled = editable && cloudAllowed && pending?.isConfigured == true,
                                loading = action == CredentialAction.Test,
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Save"),
                                onClick = { perform(CredentialAction.Save) },
                                modifier = Modifier.weight(1f),
                                enabled = editable && pending?.isConfigured == true && pending != fields.saved,
                                loading = action == CredentialAction.Save,
                            )
                        }
                        val status = failure ?: feedback
                        if (status != null) {
                            Text(
                                text = status,
                                style = YuyuType.facts,
                                color = if (failure != null) Palette.colors.dangerStrong else Palette.colors.primaryInk,
                                modifier = Modifier.padding(top = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
                            )
                        }
                    }
                }
            }
        }
        item {
            SettingsGroupSection(header = voiceLabel("Polish and correction", "润色与校正")) {
                SettingsToggleRow(voiceLabel("Automatic punctuation", "自动添加标点"), checked = polish.enablePunctuation, enabled = editable) {
                    updatePolish(polish.copy(enablePunctuation = it))
                }
                SettingsRowDivider(14.dp)
                SettingsToggleRow(voiceLabel("Format numbers and dates", "规整数字与日期"), checked = polish.enableItn, enabled = editable) {
                    updatePolish(polish.copy(enableItn = it))
                }
                SettingsRowDivider(14.dp)
                SettingsToggleRow(voiceLabel("Remove fillers and repetitions", "去除口头禅和重复"), checked = polish.enableDisfluencyCorrection, enabled = editable) {
                    updatePolish(polish.copy(enableDisfluencyCorrection = it))
                }
                SettingsRowDivider(14.dp)
                SettingsToggleRow(voiceLabel("Two-pass recognition", "二遍识别"), checked = polish.enableTwoPass, enabled = editable) {
                    updatePolish(polish.copy(enableTwoPass = it))
                }
            }
        }
    }
    if (confirmingClear) {
        AlertDialog(
            onDismissRequest = { confirmingClear = false },
            title = { Text(voiceLabel("Clear saved Volcengine credentials?", "清除已保存的火山引擎凭据？")) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmingClear = false
                        perform(CredentialAction.Clear)
                    },
                ) {
                    Text(YuyuStrings.t("Clear"), color = Palette.colors.dangerStrong)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmingClear = false }) { Text(YuyuStrings.t("Cancel")) }
            },
        )
    }
}

@Composable
private fun VoiceCredentialFields(fields: VoiceEditor, editable: Boolean) {
    YuyuSegmentedControl(
        options = listOf(
            false to "API Key",
            true to "App ID + Token",
        ),
        selected = fields.legacy,
        onSelect = { if (editable) fields.legacy = it },
    )
    if (fields.legacy) {
        VoiceSecretField("App ID", fields.appId, !fields.saved?.appId.isNullOrEmpty(), editable)
        VoiceSecretField("Access Token", fields.token, !fields.saved?.accessToken.isNullOrEmpty(), editable)
    } else {
        VoiceSecretField("API Key", fields.key, !fields.saved?.apiKey.isNullOrEmpty(), editable)
    }
    val plans = mapOf(
        DEFAULT_RESOURCE_ID to voiceLabel("Doubao 2.0 · Hourly", "豆包 2.0 · 按时长"),
        "volc.seedasr.sauc.concurrent" to voiceLabel("Doubao 2.0 · Concurrent", "豆包 2.0 · 按并发"),
        "volc.bigasr.sauc.duration" to voiceLabel("Doubao 1.0 · Hourly", "豆包 1.0 · 按时长"),
        "volc.bigasr.sauc.concurrent" to voiceLabel("Doubao 1.0 · Concurrent", "豆包 1.0 · 按并发"),
    )
    var expanded by remember { mutableStateOf(false) }
    Box {
        SettingsItemRow(
            title = plans[fields.resourceId] ?: voiceLabel("Resource ID", "资源 ID"),
            subtitle = fields.resourceId,
            showChevron = true,
            enabled = editable,
            onClick = { expanded = true },
        )
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            plans.forEach { (id, name) ->
                DropdownMenuItem(
                    text = { Text(name) },
                    onClick = {
                        fields.resourceId = id
                        expanded = false
                    },
                )
            }
        }
    }
}

@Composable
private fun VoiceSecretField(label: String, field: TextFieldState, saved: Boolean, enabled: Boolean) {
    val colors = Palette.colors
    val description = if (saved) voiceLabel("$label saved and masked", "$label 已保存并隐藏") else label
    Text(label, style = YuyuType.facts, color = colors.ink2, modifier = Modifier.padding(top = 12.dp, bottom = 5.dp))
    Box(
        modifier = Modifier.fillMaxWidth().background(colors.subtle, RoundedCornerShape(12.dp)),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (field.text.isEmpty() && saved) {
            Text("••••••••", color = colors.ink2, modifier = Modifier.padding(horizontal = 12.dp))
        }
        BasicSecureTextField(
            state = field,
            enabled = enabled,
            textObfuscationMode = TextObfuscationMode.Hidden,
            textStyle = YuyuType.body.copy(color = colors.ink),
            cursorBrush = SolidColor(colors.control),
            modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)
                .semantics { contentDescription = description }.padding(horizontal = 12.dp, vertical = 10.dp),
        )
    }
}

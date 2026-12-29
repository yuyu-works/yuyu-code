package com.anzhiyu.yuyucode.android.share
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import com.anzhiyu.yuyucode.android.app.AppLockGate
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuApplication
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuTheme
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.SystemBarsFollowTheme
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.composer.MAX_ATTACHMENTS_PER_MESSAGE
import com.anzhiyu.yuyucode.android.app.ShareLogin
import com.anzhiyu.yuyucode.android.ui.newsession.resolveConfiguredDefaultAgentId
import com.anzhiyu.yuyucode.android.ui.newsession.sessionLoginId
import com.anzhiyu.yuyucode.android.ui.settings.createSecureScreenObserver
import com.anzhiyu.yuyucode.android.ui.usage.formatInteger
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.BotView
import java.io.File
import java.net.URI

/**
 * System share target (Android counterpart of the iOS YuyuShare extension).
 * Receives text, links, images, and files from other apps. When any paired host advertises
 * `personal-agent-v1`, defaults to the Personal Agent segment with "Hand over" and "Save to draft"
 * actions (queueing locally when the target computer is offline). Otherwise hides Personal Agent UI
 * completely and preserves the legacy Recent / New session flow.
 */
class ShareActivity : AppCompatActivity() {
    private val copies: SharedCopiesModel by viewModels()
    private val secureScreen by lazy { createSecureScreenObserver(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        secureScreen.sync()
        val app = (application as YuyuApplication).appModel
        val sharedUris = extractSharedUris(intent)
        val payload = extractSharePayload(intent, sharedUris)
        copies.bindInitial(payload, sharedUris)
        lifecycleScope.launch {
            copies.handOver.state.first { it is ShareHandOverState.Done }
            finish()
        }

        setContent {
            val ui by app.state.collectAsState()
            val shared by copies.copies.collectAsState()
            val activePayload by copies.payload.collectAsState()
            val formState by copies.form.collectAsState()
            YuyuTheme(
                appearance = ui.appearance,
                textSizeStep = ui.textSizeStep,
                languageVersion = ui.languageVersion,
                appIcon = ui.appIcon,
                themeStore = app.themeStore,
            ) {
                SystemBarsFollowTheme(this@ShareActivity)
                AppLockGate(lock = app.lock, activity = this@ShareActivity) {
                    ShareSheetScreen(
                        app = app,
                        payload = activePayload,
                        form = formState,
                        copies = shared,
                        handOver = copies.handOver,
                        onUpdateForm = copies::updateForm,
                        onCancel = { finish() },
                        onOpenMainApp = {
                            startActivity(
                                Intent(this@ShareActivity, MainActivity::class.java).apply {
                                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                                },
                            )
                            finish()
                        },
                        onAddToDraft = { route ->
                            copies.handedOff = true
                            app.navigateTo(route)
                            startActivity(
                                Intent(this@ShareActivity, MainActivity::class.java).apply {
                                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                                },
                            )
                            finish()
                        },
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // A Bot may still need the previous copies. Give the new share its own model.
        if (copies.handOver.state.value == ShareHandOverState.Sending ||
            copies.handOver.state.value == ShareHandOverState.Done
        ) {
            startActivity(Intent(intent).apply {
                setClass(this@ShareActivity, ShareActivity::class.java)
                flags = flags and Intent.FLAG_GRANT_READ_URI_PERMISSION
            })
            return
        }
        copies.handOver.dismissFailure()
        setIntent(intent)
        val sharedUris = extractSharedUris(intent)
        val payload = extractSharePayload(intent, sharedUris)
        copies.replaceWithNewShare(payload, sharedUris)
    }

    private fun extractSharePayload(intent: Intent?, uris: List<Uri>): ShareIncomingPayload =
        ShareIncomingPayload(
            action = intent?.action.orEmpty(),
            subject = (intent?.getStringExtra(Intent.EXTRA_SUBJECT)
                ?: intent?.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString())
                ?.trim()
                .orEmpty(),
            text = (intent?.getStringExtra(Intent.EXTRA_TEXT)
                ?: intent?.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
                .orEmpty(),
            uriStrings = uris.map { it.toString() },
        )

    override fun onStart() {
        super.onStart()
        secureScreen.start()
        copies.handOver.onPageShown()
    }

    override fun onResume() {
        super.onResume()
        secureScreen.sync()
    }

    override fun onPause() {
        // A page on its way out still counts as shown until onStop, which can take a while to come.
        if (isFinishing) copies.handOver.onPageHidden()
        super.onPause()
    }

    override fun onStop() {
        copies.handOver.onPageHidden()
        secureScreen.stop()
        super.onStop()
    }

    @Suppress("DEPRECATION")
    private fun extractSharedUris(intent: Intent?): List<Uri> {
        if (intent == null) return emptyList()
        return when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                listOfNotNull(uri)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                list.orEmpty()
            }
            else -> emptyList()
        }
    }
}

/**
 * Holds incoming shared file copies and share form state across configuration changes and
 * background process death.
 *
 * The grant to read a shared URI ends with the share screen, so copies are staged in cache while
 * the screen is open and discarded if no draft claims them. Form fields are saved via
 * [SavedStateHandle], with long notes spilled to a private disk file so Binder saved state stays
 * small.
 */
class SharedCopiesModel(
    application: Application,
    private val savedStateHandle: SavedStateHandle,
) : AndroidViewModel(application) {
    private val spillStore = ShareNoteSpillStore.forContext(application)
    private val persistence = ShareDraftPersistence(
        store = SavedStateHandleShareStore(savedStateHandle),
        spillStore = spillStore,
    )

    private val appModel = (application as YuyuApplication).appModel
    private val page = appModel.openShareCopies.Page()
    private val _copies = MutableStateFlow<SharedCopies?>(null)

    /** Null while what was shared is read. */
    val copies: StateFlow<SharedCopies?> = _copies.asStateFlow()

    private val _payload = MutableStateFlow(ShareIncomingPayload("", "", "", emptyList()))
    internal val payload: StateFlow<ShareIncomingPayload> = _payload.asStateFlow()

    private val _form = MutableStateFlow(ShareFormState())
    internal val form: StateFlow<ShareFormState> = _form.asStateFlow()

    /** Set once a draft took the copies, which then removes each as it is sent. */
    var handedOff = false

    /** Kept with the copies it sends, so the page finds it again after the screen turned. */
    internal val handOver = appModel.let { app ->
        ShareHandOver(
            launch = app::launchPersistentAction,
            submit = { share -> app.submitShareToBot(share.hostId, share.botId, share.text, share.files) },
            takeBack = { shareId, stillNeeded -> app.takeBackBotShare(shareId, stillNeeded) },
            tell = { message -> Toast.makeText(application, message, Toast.LENGTH_LONG).show() },
        )
    }

    private var bound = false
    private var draftId: String? = null
    private var payloadSignature: String = ""
    private var copyJob: Job? = null
    private var spillWriteJob: Job? = null

    init {
        savedStateHandle.setSavedStateProvider(KEY_SPILL_FLUSH_PROVIDER) {
            persistence.flushPendingSpillSync()
            Bundle.EMPTY
        }
    }

    internal fun bindInitial(incoming: ShareIncomingPayload, uris: List<Uri>) {
        if (bound) return
        bound = true
        val sig = incoming.signature()
        payloadSignature = sig
        _payload.value = incoming

        val restored = persistence.restoreOrInitialize(incoming)
        draftId = restored.draftId
        _form.value = restored.form
        viewModelScope.launch(Dispatchers.IO) { spillStore.pruneStale() }

        val restoredCopies = if (restored.restoredFromSavedState) restoreSavedCopies(sig) else null
        if (restoredCopies != null) {
            page.hold(restoredCopies.files)
            _copies.value = restoredCopies
        } else {
            startCopying(uris, sig)
        }
    }

    internal fun replaceWithNewShare(incoming: ShareIncomingPayload, uris: List<Uri>) {
        bound = true
        copyJob?.cancel()
        spillWriteJob?.cancel()
        releaseCopies()
        handedOff = false
        clearSavedCopies()

        val sig = incoming.signature()
        payloadSignature = sig
        _payload.value = incoming
        val fresh = persistence.resetForNewShare(draftId, incoming)
        draftId = fresh.draftId
        _form.value = fresh.form
        startCopying(uris, sig)
    }

    internal fun updateForm(transform: (ShareFormState) -> ShareFormState) {
        val current = _form.value
        val next = transform(current)
        if (next == current) return
        _form.value = next
        val activeDraftId = draftId ?: return
        val persist = persistence.prepareSave(activeDraftId, payloadSignature, next)
        spillWriteJob?.cancel()
        spillWriteJob = viewModelScope.launch(Dispatchers.IO) { persist() }
    }

    private fun startCopying(uris: List<Uri>, sig: String) {
        if (uris.isEmpty()) {
            val empty = SharedCopies()
            _copies.value = empty
            saveCopies(sig, empty)
            return
        }
        _copies.value = null
        copyJob = viewModelScope.launch {
            val result = withContext(Dispatchers.IO) {
                copySharedFiles(getApplication(), uris, protectedPaths = appModel::protectedShareCopyPaths)
            }
            if (payloadSignature == sig) {
                page.hold(result.files)
                _copies.value = result
                saveCopies(sig, result)
            } else {
                val ctx = getApplication<Application>()
                withContext(Dispatchers.IO) {
                    result.files.forEach { runCatching { it.discard(ctx) } }
                }
            }
        }
    }

    private fun saveCopies(sig: String, copies: SharedCopies) {
        savedStateHandle[KEY_COPIES_SIG] = sig
        savedStateHandle[KEY_COPIES_FILES] = copiesJson.encodeToString(copies.files)
        savedStateHandle[KEY_COPIES_TOO_LARGE] = ArrayList(copies.tooLarge)
        savedStateHandle[KEY_COPIES_UNREADABLE] = ArrayList(copies.unreadable)
        savedStateHandle[KEY_COPIES_SKIPPED] = copies.skippedOverLimit
    }

    private fun clearSavedCopies() {
        savedStateHandle.remove<String>(KEY_COPIES_SIG)
        savedStateHandle.remove<String>(KEY_COPIES_FILES)
        savedStateHandle.remove<ArrayList<String>>(KEY_COPIES_TOO_LARGE)
        savedStateHandle.remove<ArrayList<String>>(KEY_COPIES_UNREADABLE)
        savedStateHandle.remove<Int>(KEY_COPIES_SKIPPED)
    }

    private fun restoreSavedCopies(expectedSig: String): SharedCopies? {
        if (savedStateHandle.get<String>(KEY_COPIES_SIG) != expectedSig) return null
        val filesJson = savedStateHandle.get<String>(KEY_COPIES_FILES) ?: return null
        val files = runCatching { copiesJson.decodeFromString<List<SharedFile>>(filesJson) }.getOrNull()
            ?: return null
        val root = runCatching {
            sharedCopyRoot(getApplication()).canonicalPath + File.separator
        }.getOrNull() ?: return null
        if (files.any { sf ->
                val f = File(sf.path)
                !f.isFile || !runCatching { f.canonicalPath.startsWith(root) }.getOrDefault(false)
            }
        ) {
            return null
        }
        val tooLarge = savedStateHandle.get<ArrayList<String>>(KEY_COPIES_TOO_LARGE).orEmpty()
        val unreadable = savedStateHandle.get<ArrayList<String>>(KEY_COPIES_UNREADABLE).orEmpty()
        val skipped = savedStateHandle.get<Int>(KEY_COPIES_SKIPPED) ?: 0
        return SharedCopies(
            files = files,
            tooLarge = tooLarge,
            unreadable = unreadable,
            skippedOverLimit = skipped,
        )
    }

    private fun releaseCopies() {
        val files = page.release()
        if (!handedOff) appModel.discardUnusedShareCopies(files)
    }

    override fun onCleared() {
        persistence.clearSpill(draftId)
        handOver.whenSettled { releaseCopies() }
    }

    private companion object {
        const val KEY_SPILL_FLUSH_PROVIDER = "kettu_share_note_spill_flush"
        const val KEY_COPIES_SIG = "kettu_share_copies_sig"
        const val KEY_COPIES_FILES = "kettu_share_copies_files"
        const val KEY_COPIES_TOO_LARGE = "kettu_share_copies_too_large"
        const val KEY_COPIES_UNREADABLE = "kettu_share_copies_unreadable"
        const val KEY_COPIES_SKIPPED = "kettu_share_copies_skipped"
        val copiesJson = Json { ignoreUnknownKeys = true }
    }
}

/** Parsed link preview extracted from a shared URL payload. */
internal data class SharedLinkPreview(
    val url: String,
    val title: String,
    val subtitle: String,
    val subject: String = "",
)

/** Destination segment inside [ShareActivity]. */
internal enum class ShareTargetSegment {
    PERSONAL_AGENT,
    RECENT_SESSION,
    NEW_SESSION,
}

/** Bot destination selectable from the Personal Agent share segment. */
internal data class ShareBotTarget(
    val hostId: String,
    val hostName: String,
    val hostOnline: Boolean,
    val bot: BotView,
    val isPersonalAgent: Boolean,
    val hostConnecting: Boolean = false,
    val hostVersion: String? = null,
) {
    val takesLongText: Boolean get() = takesLongHandOver(hostVersion)

    val stableKey: String get() = "$hostId/${bot.id}"
}

/** Still being reached, as in the first seconds after a cold start, so not known to be offline. */
private val HostUiState.isConnecting: Boolean
    get() = effectiveLinkVisual().let { it == HostLinkVisual.Connecting || it == HostLinkVisual.Reconnecting }

/**
 * Collects selectable Personal Agent and persistent Bot targets from hosts advertising
 * `personal-agent-v1`. Personal Agents come first (online ahead of offline), followed by other
 * unpaused Bots. Returns empty when no host supports `personal-agent-v1`.
 */
internal fun resolveShareBotTargets(
    hosts: List<Pair<HostUiState, Boolean>>,
): List<ShareBotTarget> {
    val eligible = hosts.filter { (st, _) -> st.supportsPersonalAgent }
    if (eligible.isEmpty()) return emptyList()
    val raw = eligible.flatMap { (st, online) ->
        val personalId = st.effectivePersonalBotId
        st.bots.map { bot ->
            ShareBotTarget(
                hostId = st.id,
                hostName = st.name,
                hostOnline = online,
                bot = bot,
                isPersonalAgent = personalId != null && bot.id == personalId,
                hostConnecting = !online && st.isConnecting,
                hostVersion = st.version,
            )
        }
    }
    return raw.sortedWith(
        compareByDescending<ShareBotTarget> { it.isPersonalAgent }
            .thenByDescending { it.hostOnline }
            .thenBy { it.bot.paused }
            .thenByDescending { it.bot.sortTimestamp }
            .thenBy { it.bot.name.lowercase() },
    )
}

/** A computer that cannot be reached has the Bots it had; one that can be has still to say. */
private val HostUiState.knowsItsBots: Boolean
    get() = hasSyncedBots || (loaded && !isConnecting && effectiveLinkVisual() != HostLinkVisual.Online)

/** What the share page says of Bots before, or instead of, letting one be picked. */
internal enum class ShareBotNote {
    /** The computers' Bots are not known yet, which is not the same as there being none. */
    LOADING,
    NO_BOTS,
    NO_ASSISTANT,
}

/** The note for [hosts], null when a Personal Assistant can be picked. */
internal fun shareBotNote(hosts: List<HostUiState>): ShareBotNote? {
    val eligible = hosts.filter { it.supportsPersonalAgent }
    return when {
        eligible.any { it.personalBot != null } -> null
        eligible.any { it.bots.isNotEmpty() } -> ShareBotNote.NO_ASSISTANT
        eligible.any { !it.knowsItsBots } -> ShareBotNote.LOADING
        else -> ShareBotNote.NO_BOTS
    }
}

/** Returns whether any host supports `personal-agent-v1` so the Personal Agent share segment should show. */
internal fun shouldShowPersonalAgentShareSegment(
    hosts: List<HostUiState>,
): Boolean = hosts.any { it.supportsPersonalAgent }

/** Extracts a standalone HTTP(S) URL when another app shares a link. */
internal fun extractSharedLinkPreview(rawText: String, subject: String): SharedLinkPreview? {
    val trimmed = rawText.trim()
    if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return null
    val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase()
    if (scheme != "http" && scheme != "https") return null
    val host = uri.host?.takeIf { it.isNotBlank() } ?: return null
    val path = uri.rawPath?.trimEnd('/').orEmpty()
    val subtitle = (host + path).ifBlank { trimmed }
    val cleanSubject = subject.trim()
    val title = cleanSubject.ifBlank { host }
    return SharedLinkPreview(
        url = trimmed,
        title = title,
        subtitle = subtitle,
        subject = cleanSubject,
    )
}

/**
 * Prepends [subject] on the first line before [text] when [subject] is non-blank and not already
 * contained in [text]. Returns [subject] alone when [text] is blank.
 */
internal fun combineSharedSubjectAndText(subject: String, text: String): String {
    val trimmedSubject = subject.trim()
    if (trimmedSubject.isEmpty()) return text
    if (text.isBlank()) return trimmedSubject
    if (containsSharedSubject(haystack = text, subject = trimmedSubject)) return text
    val body = text.trimStart('\r', '\n')
    return if (body.isBlank()) trimmedSubject else "$trimmedSubject\n$body"
}

private fun containsSharedSubject(haystack: String, subject: String): Boolean {
    if (subject.isEmpty()) return true
    val normalizedHaystack = haystack.replace("\r\n", "\n").replace('\r', '\n')
    val normalizedSubject = subject.replace("\r\n", "\n").replace('\r', '\n')
    return normalizedHaystack.contains(normalizedSubject) ||
        normalizedHaystack.trim().equals(normalizedSubject, ignoreCase = true)
}

/** Combines an optional user note with a shared link or shared text snippet into the final payload. */
internal fun buildSharedDraftText(
    note: String,
    sharedLink: SharedLinkPreview?,
    sharedQuote: String? = null,
): String {
    val trimmedNote = note.trim()
    val quote = sharedQuote?.trim()?.takeIf { it.isNotEmpty() }
    val base = when {
        quote != null && trimmedNote.isNotEmpty() && !trimmedNote.contains(quote) -> "$trimmedNote\n\n$quote"
        quote != null && trimmedNote.isEmpty() -> quote
        else -> trimmedNote
    }
    val link = sharedLink ?: return base
    val url = link.url
    val trimmedSubject = link.subject.trim()
    val includeSubject = trimmedSubject.isNotEmpty() &&
        !containsSharedSubject(haystack = url, subject = trimmedSubject) &&
        !containsSharedSubject(haystack = base, subject = trimmedSubject)
    return when {
        base.isEmpty() -> if (includeSubject) "$trimmedSubject\n$url" else url
        base.contains(url) -> if (includeSubject) "$trimmedSubject\n$base" else base
        else -> if (includeSubject) "$base\n$trimmedSubject\n$url" else "$base\n$url"
    }
}

/**
 * Resolves the final text payload across all share segments so switching out of Personal Agent
 * into Recent session or New session never drops shared plain text.
 */
internal fun resolveSharedSubmissionText(
    segment: ShareTargetSegment,
    note: String,
    sharedLink: SharedLinkPreview?,
    initialText: String,
    personalSegmentVisible: Boolean,
): String {
    val hasTextQuote = sharedLink == null && initialText.isNotBlank()
    val quote = if (hasTextQuote && (personalSegmentVisible || segment == ShareTargetSegment.PERSONAL_AGENT)) {
        initialText
    } else {
        null
    }
    return buildSharedDraftText(
        note = note,
        sharedLink = sharedLink,
        sharedQuote = quote,
    )
}

/** Formats the share footer describing offline computers and draft-only handoff for legacy tabs. */
internal fun formatShareFooter(offlineHostNames: List<String>): String {
    val draftHint = YuyuStrings.t("Kettu puts this in the session's draft; you send it from there.")
    val offlineLine = when (offlineHostNames.size) {
        0 -> null
        1 -> YuyuStrings.tf("%@ is offline, so it isn't listed.", offlineHostNames.first())
        else -> {
            val separator = if (YuyuStrings.isChinese()) "、" else ", "
            YuyuStrings.tf("%@ are offline, so they aren't listed.", offlineHostNames.joinToString(separator))
        }
    }
    return listOfNotNull(offlineLine, draftHint).joinToString(" ")
}

/** Returns agents eligible for selection when creating a new session from Share. */
internal fun selectableShareAgents(agents: List<AgentStatus>): List<AgentStatus> {
    return agents.menuAgents().filter { it.uninstalled != true && it.state != "uninstalled" }
}

/** Localized summary lines shown under the note field while reading or after copying shared files. */
internal fun sharedFileSummaryLines(copies: SharedCopies?): List<String> = when (copies) {
    null -> listOf(YuyuStrings.t("Reading what you shared…"))
    else -> buildList {
        if (copies.files.isNotEmpty()) {
            add(YuyuStrings.tf("^[%lld attachment](inflect: true)", copies.files.size))
        }
        if (copies.skippedOverLimit > 0) {
            add(YuyuStrings.tf("Up to %lld attachments per message.", MAX_ATTACHMENTS_PER_MESSAGE))
        }
        copies.tooLarge.forEach { name ->
            add(YuyuStrings.tf("%@ is larger than 20 MB, so it stays out.", name))
        }
        copies.unreadable.forEach { name ->
            add(YuyuStrings.tf("Kettu couldn't read %@, so it stays out.", name))
        }
    }
}

/** Legacy 2-segment overload retained for compatibility. */
internal fun canSubmitShare(
    copies: SharedCopies?,
    targetMode: Int,
    selectedSession: SessionRef?,
    selectedHostId: String?,
): Boolean = copies != null && (if (targetMode == 0) selectedSession != null else selectedHostId != null)

/** Whether the share form is ready to submit across all 3 segments (including offline Bot queueing). */
internal fun canSubmitShareSegment(
    copies: SharedCopies?,
    segment: ShareTargetSegment,
    selectedBot: ShareBotTarget?,
    selectedSession: SessionRef?,
    selectedHostId: String?,
    hasPayload: Boolean,
    submitting: Boolean = false,
): Boolean {
    if (copies == null || submitting) return false
    return when (segment) {
        ShareTargetSegment.PERSONAL_AGENT -> selectedBot != null && hasPayload
        ShareTargetSegment.RECENT_SESSION -> selectedSession != null
        ShareTargetSegment.NEW_SESSION -> selectedHostId != null
    }
}

@Composable
private fun ShareSheetScreen(
    app: AppModel,
    payload: ShareIncomingPayload,
    form: ShareFormState,
    copies: SharedCopies?,
    handOver: ShareHandOver,
    onUpdateForm: ((ShareFormState) -> ShareFormState) -> Unit,
    onCancel: () -> Unit,
    onOpenMainApp: () -> Unit,
    onAddToDraft: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val appContext = LocalContext.current.applicationContext
    val appState by app.state.collectAsState()
    val hostStates = appState.hosts.map { host ->
        key(host.id) { host to host.state.collectAsState().value }
    }
    val onlineHostStates = hostStates.filter { (host, _) -> host.isOnline }
    val personalSegmentVisible = remember(hostStates) {
        shouldShowPersonalAgentShareSegment(hostStates.map { it.second })
    }
    val offlineHostNames = hostStates
        .filter { (host, state) -> !host.isOnline && !(personalSegmentVisible && state.isConnecting) }
        .map { (_, state) -> state.name }

    val botTargets = remember(hostStates) {
        resolveShareBotTargets(hostStates.map { (host, st) -> st to host.isOnline })
    }
    val botNote = remember(hostStates) { shareBotNote(hostStates.map { it.second }) }
    val multiBotHosts = remember(botTargets) {
        botTargets.mapTo(HashSet()) { it.hostId }.size > 1
    }
    val connectingHostIds = hostStates
        .filter { (_, state) ->
            val visual = state.effectiveLinkVisual()
            visual == HostLinkVisual.Connecting || visual == HostLinkVisual.Reconnecting
        }
        .mapTo(HashSet()) { (host, _) -> host.id }
    val projectsReady = onlineHostStates.filter { it.first.hasLiveListsSnapshot }.mapTo(HashSet()) { it.first.id }
    val agentsReady = onlineHostStates.filter { it.first.hasAuthoritativeAgents }.mapTo(HashSet()) { it.first.id }

    val linkPreview = remember(payload) { payload.linkPreview }
    val sharesFiles = payload.sharesFiles
    val initialText = remember(payload) { payload.defaultNote }
    val hasSharedTextQuote = linkPreview == null && initialText.isNotBlank()

    val recentSessions = remember(onlineHostStates) {
        onlineHostStates
            .flatMap { (host, hostState) ->
                hostState.visibleSessions.map { Triple(host, hostState, it) }
            }
            .sortedByDescending { (_, _, session) -> session.updatedAt }
            .take(6)
    }

    val destinationSnapshot = remember(onlineHostStates, connectingHostIds, projectsReady, agentsReady, recentSessions) {
        shareDestinations(
            online = onlineHostStates.map { it.second },
            connectingHostIds = connectingHostIds,
            recentSessions = recentSessions.map { (host, _, session) -> SessionRef(host.id, session.id) },
            projectsReady = projectsReady,
            agentsReady = agentsReady,
        )
    }
    val reconciled = remember(form, destinationSnapshot) {
        reconcileShareFormState(form, destinationSnapshot)
    }
    LaunchedEffect(reconciled.state, destinationSnapshot) {
        if (reconciled.state != form) {
            onUpdateForm { current ->
                reconcileShareFormState(current, destinationSnapshot).state
            }
        }
    }

    val targetMode = reconciled.state.targetMode
    val selectedSession = reconciled.effectiveSession
    val selectedHostId = reconciled.effectiveHostId
    val selectedProjectPath = reconciled.state.selectedProjectPath
    val selectedAgentId = reconciled.state.selectedAgentId
    var toPersonalAgent by rememberSaveable(payload) { mutableStateOf(true) }
    val selectedSegment = when {
        personalSegmentVisible && toPersonalAgent -> ShareTargetSegment.PERSONAL_AGENT
        targetMode == 1 -> ShareTargetSegment.NEW_SESSION
        else -> ShareTargetSegment.RECENT_SESSION
    }
    var selectedBotKey by rememberSaveable(payload) { mutableStateOf(botTargets.firstOrNull()?.stableKey) }
    val note = if (personalSegmentVisible && form.note == initialText) "" else form.note
    val handOverState by handOver.state.collectAsState()
    val submitting = handOverState is ShareHandOverState.Sending || handOverState is ShareHandOverState.Done
    val submitError = (handOverState as? ShareHandOverState.Failed)?.reason

    LaunchedEffect(botTargets) {
        if (botTargets.isNotEmpty() && botTargets.none { it.stableKey == selectedBotKey }) {
            selectedBotKey = botTargets.first().stableKey
        }
    }
    val selectedBot = remember(botTargets, selectedBotKey) {
        botTargets.firstOrNull { it.stableKey == selectedBotKey } ?: botTargets.firstOrNull()
    }
    val hostByIdMap = remember(hostStates) { hostStates.associate { (h, _) -> h.id to h } }

    val selectedOnlineHost = onlineHostStates.firstOrNull { (host, _) -> host.id == selectedHostId }
    LaunchedEffect(selectedOnlineHost?.first?.id, selectedOnlineHost?.second?.hostSettingsLoaded) {
        val (host, hostState) = selectedOnlineHost ?: return@LaunchedEffect
        if (host.isOnline && !hostState.hostSettingsLoaded) {
            host.refreshHostSettings()
        }
    }
    val activeProjects = remember(selectedOnlineHost) {
        selectedOnlineHost?.second?.projects
            ?.filter { it.archivedAt == null && !it.missing }
            ?.sortedByDescending { it.lastOpenedAt }
            .orEmpty()
    }
    val activeAgents = selectedHostId?.let { destinationSnapshot.agentsByHost[it] }.orEmpty()
    val finalText = resolveSharedSubmissionText(
        segment = selectedSegment,
        note = note,
        sharedLink = linkPreview,
        initialText = initialText,
        personalSegmentVisible = personalSegmentVisible,
    )
    val excess = selectedBot?.let { handOverTextExcess(finalText, it.takesLongText) } ?: 0
    val hasPayload = finalText.isNotBlank() || !copies?.files.isNullOrEmpty()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.desk)
            .topSafeInsetPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        // Sheet grabber + clean top bar matching v2 mobile mockup
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = Modifier
                    .size(width = 36.dp, height = 4.dp)
                    .clip(CircleShape)
                    .background(colors.lineStrong),
            )
        }
        if (personalSegmentVisible) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuType.body,
                    color = colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(enabled = !submitting, onClick = onCancel)
                        .padding(horizontal = 4.dp, vertical = 4.dp),
                )
                Text(
                    text = YuyuStrings.t("Share to Kettu"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = 8.dp),
                )
                Spacer(Modifier.size(width = 36.dp, height = 1.dp))
            }
        } else {
            Text(
                text = YuyuStrings.t("Share to Kettu"),
                style = YuyuType.navTitle,
                color = colors.ink,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
            )
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Segment switcher: Personal Agent (default when supported) / Recent session / New session
            val segmentOptions = remember(personalSegmentVisible) {
                if (personalSegmentVisible) {
                    listOf(
                        ShareTargetSegment.PERSONAL_AGENT to YuyuStrings.t("Personal Assistant (tab)"),
                        ShareTargetSegment.RECENT_SESSION to YuyuStrings.t("Recent session"),
                        ShareTargetSegment.NEW_SESSION to YuyuStrings.t("New session"),
                    )
                } else {
                    listOf(
                        ShareTargetSegment.RECENT_SESSION to YuyuStrings.t("Recent session"),
                        ShareTargetSegment.NEW_SESSION to YuyuStrings.t("New session"),
                    )
                }
            }
            val segments: @Composable () -> Unit = {
                YuyuSegmentedControl(
                    options = segmentOptions,
                    selected = selectedSegment,
                    onSelect = {
                        handOver.dismissFailure()
                        toPersonalAgent = it == ShareTargetSegment.PERSONAL_AGENT
                        if (!toPersonalAgent) {
                            val mode = if (it == ShareTargetSegment.NEW_SESSION) 1 else 0
                            onUpdateForm { current -> current.copy(targetMode = mode) }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (personalSegmentVisible) segments()

            // Personal Agent / Bot horizontal chip selector (v2 mockup 21-phone-share)
            if (selectedSegment == ShareTargetSegment.PERSONAL_AGENT) {
                if (appState.hosts.isEmpty()) {
                    YuyuCard {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(
                                text = YuyuStrings.t("Pair a computer in Yuyu Code first"),
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                            Text(
                                text = YuyuStrings.t("Open Kettu and add a computer first, then share to one of its sessions."),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Open Yuyu Code"),
                                style = YuyuButtonStyle.Primary,
                                compact = true,
                                onClick = onOpenMainApp,
                            )
                        }
                    }
                } else if (botNote != null) {
                    YuyuCard {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = when (botNote) {
                                    ShareBotNote.LOADING -> YuyuStrings.t("Loading…")
                                    ShareBotNote.NO_BOTS -> YuyuStrings.t("No Bots yet")
                                    ShareBotNote.NO_ASSISTANT -> YuyuStrings.t("No Personal Assistant set up yet")
                                },
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                            )
                            when (botNote) {
                                ShareBotNote.LOADING -> null
                                ShareBotNote.NO_BOTS -> YuyuStrings.t("Create a Bot on your computer to coordinate work")
                                ShareBotNote.NO_ASSISTANT ->
                                    YuyuStrings.t("Pick a Bot below, or set a Personal Assistant in Bot settings.")
                            }?.let { hint ->
                                Text(text = hint, style = YuyuType.facts, color = colors.ink3)
                            }
                        }
                    }
                }
                if (botTargets.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            text = YuyuStrings.t("Hand over to"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 2.dp),
                        )
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            botTargets.forEach { target ->
                                val isPicked = target.stableKey == selectedBot?.stableKey
                                val chipLabel = if (multiBotHosts) {
                                    "${target.bot.name} · ${target.hostName}"
                                } else {
                                    target.bot.name
                                }
                                Row(
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(if (isPicked) colors.controlTint else colors.card)
                                        .border(
                                            width = if (isPicked) 1.5.dp else 0.5.dp,
                                            color = if (isPicked) colors.control else colors.line,
                                            shape = CircleShape,
                                        )
                                        .semantics(mergeDescendants = true) {
                                            role = Role.RadioButton
                                            selected = isPicked
                                            contentDescription = chipLabel
                                        }
                                        .clickable(enabled = !submitting) {
                                            handOver.dismissFailure()
                                            selectedBotKey = target.stableKey
                                        }
                                        .padding(start = 8.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                                ) {
                                    BotAvatarView(
                                        avatar = target.bot.avatar,
                                        name = target.bot.name,
                                        size = 22.dp,
                                        botId = target.bot.id,
                                        host = hostByIdMap[target.hostId],
                                        offline = !target.hostOnline && !target.hostConnecting,
                                        showStatusDot = false,
                                    )
                                    Text(
                                        text = chipLabel,
                                        style = YuyuType.body.copy(
                                            fontSize = 14.sp,
                                            fontWeight = if (isPicked) FontWeight.SemiBold else FontWeight.Medium,
                                        ),
                                        color = if (isPicked) colors.control else colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.widthIn(max = 180.dp),
                                    )
                                }
                            }
                        }
                        selectedBot?.let { picked ->
                            Text(
                                text = if (picked.isPersonalAgent) {
                                    YuyuStrings.t("It picks the right Bot and notifies you when done.")
                                } else {
                                    YuyuStrings.t("Handles it directly and notifies you when done.")
                                },
                                style = YuyuType.facts,
                                color = colors.ink3,
                                modifier = Modifier.padding(horizontal = 2.dp),
                            )
                        }
                    }
                }
            }

            // Shared link preview card
            if (linkPreview != null) {
                YuyuCard(padding = PaddingValues(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(34.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.subtle)
                                .border(0.5.dp, colors.line, RoundedCornerShape(10.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(icon = YuyuIcon.Link, size = 16.dp, tint = colors.ink)
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = linkPreview.title,
                                style = YuyuType.rowTitle,
                                color = colors.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = linkPreview.subtitle,
                                style = YuyuType.facts,
                                color = colors.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }

            // Shared chat / text preview card (kept visible across segments when Personal Agent mode is active)
            if ((personalSegmentVisible || selectedSegment == ShareTargetSegment.PERSONAL_AGENT) && hasSharedTextQuote) {
                YuyuCard(
                    modifier = Modifier.fillMaxWidth(),
                    padding = PaddingValues(12.dp),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        // The draft already combines the subject and body without repeating the title.
                        Text(
                            text = initialText.trim(),
                            style = YuyuType.body,
                            color = colors.ink,
                            maxLines = 4,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // Shared files attachment preview card (loading, ready, or skipped warnings)
            if (sharesFiles) {
                YuyuCard(padding = PaddingValues(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(34.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.subtle)
                                .border(0.5.dp, colors.line, RoundedCornerShape(10.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (copies == null) {
                                DotMatrix(size = 15.dp, color = colors.ink3, animated = true)
                            } else {
                                YuyuIconView(icon = YuyuIcon.Attach, size = 16.dp, tint = colors.ink)
                            }
                        }
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            sharedFileSummaryLines(copies).forEachIndexed { idx, line ->
                                Text(
                                    text = line,
                                    style = if (idx == 0) YuyuType.rowTitle else YuyuType.facts,
                                    color = if (idx == 0) colors.ink else colors.ink3,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }

            // Note input field
            YuyuCard(padding = PaddingValues(horizontal = 14.dp, vertical = 12.dp)) {
                BasicTextField(
                    value = note,
                    onValueChange = { updated -> onUpdateForm { it.copy(note = updated) } },
                    textStyle = YuyuType.body.copy(color = colors.ink),
                    cursorBrush = SolidColor(colors.control),
                    modifier = Modifier.fillMaxWidth(),
                    decorationBox = { inner ->
                        if (note.isEmpty()) {
                            Text(
                                text = if (selectedSegment == ShareTargetSegment.PERSONAL_AGENT) {
                                    YuyuStrings.t("Add a note (optional)…")
                                } else {
                                    YuyuStrings.t("Add a note…")
                                },
                                style = YuyuType.body,
                                color = colors.faint,
                            )
                        }
                        inner()
                    },
                )
            }

            if (!personalSegmentVisible) segments()

            if (selectedSegment == ShareTargetSegment.PERSONAL_AGENT && selectedBot != null && excess > 0) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.AlertCircle, size = 15.dp, tint = colors.dangerStrong)
                    Text(
                        text = YuyuStrings.tf(
                            "%@ characters too long. Before version 0.2.7, Yuyu Code on %@ takes at most %@ at once: update it, or save this to the draft and shorten it there.",
                            formatInteger(excess),
                            selectedBot.hostName,
                            formatInteger(MAX_HAND_OVER_TEXT),
                        ),
                        style = YuyuType.facts,
                        color = colors.dangerStrong,
                    )
                }
            }

            // Connection line in Personal Agent mode. Handing over works either way: it waits in the local outbox.
            if (selectedSegment == ShareTargetSegment.PERSONAL_AGENT && selectedBot != null && !selectedBot.hostOnline) {
                val connecting = selectedBot.hostConnecting
                val lineColor = if (connecting) colors.ink3 else colors.warning
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (connecting) {
                        DotMatrix(size = 13.dp, color = lineColor, animated = true)
                    } else {
                        YuyuIconView(icon = YuyuIcon.Clock, size = 15.dp, tint = lineColor)
                    }
                    Text(
                        text = when {
                            connecting -> YuyuStrings.tf("Connecting to %@…", selectedBot.hostName)
                            onlineHostStates.isEmpty() -> YuyuStrings.t(
                                "Computers are offline. It will send next time you open Yuyu Code when a computer is online.",
                            )
                            else -> YuyuStrings.tf(
                                "%@ is offline. It will send next time you open Yuyu Code when it is online.",
                                selectedBot.hostName,
                            )
                        },
                        style = YuyuType.facts,
                        color = lineColor,
                    )
                }
            }

            // Explicit inline error card with retry context when direct send fails
            if (submitError != null) {
                YuyuCard(
                    borderColor = colors.dangerStrong.copy(alpha = 0.45f),
                    padding = PaddingValues(12.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        YuyuIconView(icon = YuyuIcon.AlertCircle, size = 16.dp, tint = colors.dangerStrong)
                        Text(
                            text = submitError,
                            style = YuyuType.facts,
                            color = colors.dangerStrong,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }

            // Legacy Recent / New session pickers
            if (selectedSegment != ShareTargetSegment.PERSONAL_AGENT) {
                if (onlineHostStates.isEmpty()) {
                    YuyuCard {
                        Text(
                            text = when {
                                appState.hosts.isEmpty() ->
                                    YuyuStrings.t("Open Kettu and add a computer first, then share to one of its sessions.")
                                personalSegmentVisible && hostStates.any { (_, state) -> state.isConnecting } ->
                                    YuyuStrings.t("Connecting to your computer…")
                                else -> YuyuStrings.t("No computers are online right now. Come back when one is connected.")
                            },
                            style = YuyuType.facts,
                            color = colors.ink3,
                        )
                    }
                } else if (selectedSegment == ShareTargetSegment.RECENT_SESSION) {
                    if (recentSessions.isEmpty()) {
                        YuyuCard {
                            Text(
                                text = YuyuStrings.t("No sessions yet"),
                                style = YuyuType.facts,
                                color = colors.ink3,
                            )
                        }
                    } else {
                        YuyuCard(padding = PaddingValues(0.dp)) {
                            recentSessions.forEachIndexed { idx, (host, hostState, session) ->
                                if (idx > 0) HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)
                                val ref = SessionRef(host.id, session.id)
                                val picked = selectedSession == ref
                                val projectName = if (session.scratch) {
                                    null
                                } else {
                                    hostState.projects.firstOrNull { it.path == session.projectPath }?.name
                                        ?: session.projectPath.substringAfterLast('/').takeIf { it.isNotBlank() }
                                }
                                val subtitle = listOfNotNull(projectName, hostState.name).joinToString(" · ")
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(if (picked) colors.controlTint else colors.card)
                                        .clickable { onUpdateForm { it.copy(selectedSession = ref) } }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    ShareRadioDot(selected = picked)
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = session.title.orEmpty().ifBlank { YuyuStrings.t("Untitled session") },
                                            style = YuyuType.rowTitle,
                                            color = colors.ink,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        ) {
                                            AgentMark(session.agentId, size = 13.dp)
                                            Text(
                                                text = subtitle,
                                                style = YuyuType.facts,
                                                color = colors.ink3,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    var hostMenuOpen by remember { mutableStateOf(false) }
                    var projectMenuOpen by remember { mutableStateOf(false) }
                    var agentMenuOpen by remember { mutableStateOf(false) }

                    val currentHostState = selectedOnlineHost?.second
                        ?: hostStates.firstOrNull { (host, _) -> host.id == reconciled.state.selectedHostId }?.second
                    val currentProject = activeProjects.firstOrNull { it.path == selectedProjectPath }
                    val currentAgent = if (reconciled.state.agentUserSelected) {
                        activeAgents.firstOrNull {
                            it.id == selectedAgentId && reconciled.state.shareLogin?.accountId == it.sessionLoginId()
                        }
                    } else {
                        // A suggested fallback in the restored form isn't a configured account.
                        val configured = resolveConfiguredDefaultAgentId(
                            activeAgents, currentHostState?.defaultAgentId, currentHostState?.disabledAgentIds.orEmpty(),
                        )
                        activeAgents.firstOrNull { it.id == configured }
                    }

                    YuyuCard(padding = PaddingValues(0.dp)) {
                        // Computer row
                        Box {
                            SharePickerRow(
                                label = YuyuStrings.t("Computer"),
                                value = currentHostState?.name.orEmpty(),
                                leading = {
                                    HostSystemIcon(currentHostState?.platform, size = 15.dp, tint = colors.ink2)
                                },
                                enabled = onlineHostStates.size > 1 || (selectedHostId == null && onlineHostStates.isNotEmpty()),
                                onClick = { hostMenuOpen = true },
                            )
                            DropdownMenu(
                                expanded = hostMenuOpen,
                                onDismissRequest = { hostMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                onlineHostStates.forEach { (host, state) ->
                                    DropdownMenuItem(
                                        text = {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                HostSystemIcon(state.platform, size = 15.dp, tint = colors.ink2)
                                                Text(
                                                    text = state.name,
                                                    style = YuyuType.body,
                                                    color = colors.ink,
                                                    modifier = Modifier.weight(1f),
                                                )
                                                if (host.id == selectedHostId) {
                                                    YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                                                }
                                            }
                                        },
                                        onClick = {
                                            hostMenuOpen = false
                                            onUpdateForm {
                                                it.copy(
                                                    selectedHostId = host.id,
                                                    selectedProjectPath = null,
                                                    projectUserSelected = false,
                                                    selectedAgentId = null,
                                                    agentUserSelected = false,
                                                    shareLogin = null,
                                                )
                                            }
                                        },
                                    )
                                }
                            }
                        }

                        HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)

                        // Project row ("No project" matches New Session v21)
                        Box {
                            SharePickerRow(
                                label = YuyuStrings.t("Project"),
                                value = currentProject?.name ?: selectedProjectPath ?: YuyuStrings.t("No project"),
                                leading = {
                                    YuyuIconView(icon = YuyuIcon.Folder, size = 15.dp, tint = colors.ink2)
                                },
                                enabled = activeProjects.isNotEmpty(),
                                onClick = { projectMenuOpen = true },
                            )
                            DropdownMenu(
                                expanded = projectMenuOpen,
                                onDismissRequest = { projectMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                DropdownMenuItem(
                                    text = {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Text(
                                                text = YuyuStrings.t("No project"),
                                                style = YuyuType.body,
                                                color = colors.ink,
                                                modifier = Modifier.weight(1f),
                                            )
                                            if (selectedProjectPath == null) {
                                                YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                                            }
                                        }
                                    },
                                    onClick = {
                                        projectMenuOpen = false
                                        onUpdateForm {
                                            it.copy(
                                                selectedProjectPath = null,
                                                projectUserSelected = true,
                                            )
                                        }
                                    },
                                )
                                activeProjects.forEach { project ->
                                    DropdownMenuItem(
                                        text = {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                YuyuIconView(icon = YuyuIcon.Folder, size = 15.dp, tint = colors.ink2)
                                                Text(
                                                    text = project.name,
                                                    style = YuyuType.body,
                                                    color = colors.ink,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    modifier = Modifier.weight(1f),
                                                )
                                                if (project.path == selectedProjectPath) {
                                                    YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                                                }
                                            }
                                        },
                                        onClick = {
                                            projectMenuOpen = false
                                            onUpdateForm {
                                                it.copy(
                                                    selectedProjectPath = project.path,
                                                    projectUserSelected = true,
                                                )
                                            }
                                        },
                                    )
                                }
                            }
                        }

                        if (activeAgents.isNotEmpty()) {
                            HorizontalDivider(color = colors.lineSubtle, thickness = 0.5.dp)

                            // Agent row
                            Box {
                                SharePickerRow(
                                    label = YuyuStrings.t("Agent"),
                                    value = currentAgent?.name ?: YuyuStrings.t("Choose agent"),
                                    leading = {
                                        if (currentAgent != null) AgentMark(currentAgent.id, size = 15.dp)
                                    },
                                    enabled = activeAgents.size > 1 || currentAgent == null,
                                    onClick = { agentMenuOpen = true },
                                )
                                DropdownMenu(
                                    expanded = agentMenuOpen,
                                    onDismissRequest = { agentMenuOpen = false },
                                    containerColor = colors.raised,
                                ) {
                                    activeAgents.forEach { agent ->
                                        DropdownMenuItem(
                                            text = {
                                                Row(
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                ) {
                                                    AgentMark(agent.id, size = 15.dp)
                                                    Text(
                                                        text = agent.name,
                                                        style = YuyuType.body,
                                                        color = colors.ink,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                        modifier = Modifier.weight(1f),
                                                    )
                                                    if (agent.id == currentAgent?.id) {
                                                        YuyuIconView(icon = YuyuIcon.Check, size = 16.dp, tint = colors.control)
                                                    }
                                                }
                                            },
                                            onClick = {
                                                agentMenuOpen = false
                                                onUpdateForm {
                                                    it.copy(
                                                        selectedAgentId = agent.id,
                                                        agentUserSelected = true,
                                                        shareLogin = ShareLogin(agent.sessionLoginId()),
                                                    )
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                Text(
                    text = formatShareFooter(offlineHostNames),
                    style = YuyuType.facts,
                    color = colors.ink3,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            }
            Spacer(Modifier.height(4.dp))
        }

        // Bottom action bar:
        // - Personal Agent segment: "Save to draft" (secondary) + "Hand over" (primary)
        // - Legacy segments: "Cancel" + "Add to draft"
        val newSessionTarget = if (selectedSegment == ShareTargetSegment.NEW_SESSION) {
            reconciled.newSessionTarget(destinationSnapshot, finalText, copies?.files.orEmpty())
        } else {
            null
        }
        val canSubmit = canSubmitShareSegment(
            copies = copies,
            segment = selectedSegment,
            selectedBot = selectedBot,
            selectedSession = selectedSession,
            selectedHostId = newSessionTarget?.hostId,
            hasPayload = hasPayload,
            submitting = submitting,
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (selectedSegment == ShareTargetSegment.PERSONAL_AGENT) {
                YuyuButton(
                    text = YuyuStrings.t("Save to draft"),
                    style = YuyuButtonStyle.Subtle,
                    enabled = canSubmit,
                    onClick = {
                        val target = selectedBot ?: return@YuyuButton
                        app.saveBotDraft(
                            hostId = target.hostId,
                            botId = target.bot.id,
                            text = finalText,
                            sharedFiles = copies?.files.orEmpty(),
                        )
                        val chatId = target.bot.defaultChat?.id ?: "main"
                        onAddToDraft(AppRoute.BotChat(target.hostId, target.bot.id, chatId))
                    },
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = if (submitting) YuyuStrings.t("Sending… (assistant)") else YuyuStrings.t("Hand over"),
                    style = YuyuButtonStyle.Primary,
                    enabled = canSubmit && excess == 0,
                    onClick = {
                        val target = selectedBot ?: return@YuyuButton
                        handOver.start(
                            ShareToBot(
                                hostId = target.hostId,
                                botId = target.bot.id,
                                botName = target.bot.name,
                                text = finalText,
                                files = copies?.files.orEmpty(),
                                takesLongText = target.takesLongText,
                            ),
                        )
                    },
                    modifier = Modifier.weight(1f),
                )
            } else {
                YuyuButton(
                    text = YuyuStrings.t("Cancel"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onCancel,
                    modifier = Modifier.weight(1f),
                )
                YuyuButton(
                    text = YuyuStrings.t("Add to draft"),
                    style = YuyuButtonStyle.Primary,
                    enabled = canSubmit,
                    onClick = {
                        val files = copies?.files.orEmpty()
                        val legacyText = finalText
                        if (selectedSegment == ShareTargetSegment.RECENT_SESSION && selectedSession != null) {
                            val ref = selectedSession
                            val sm = app.hostById(ref.hostId)?.sessionModel(ref.sessionId) ?: return@YuyuButton
                            if (legacyText.isNotBlank()) sm.appendToDraft(legacyText)
                            sm.attachShared(files.map { it.toAttachmentUpload(appContext) })
                            onAddToDraft(AppRoute.Session(ref))
                        } else if (newSessionTarget != null) {
                            onAddToDraft(AppRoute.NewSession(newSessionTarget))
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun ShareRadioDot(selected: Boolean) {
    val colors = Palette.colors
    Box(
        modifier = Modifier
            .size(20.dp)
            .clip(CircleShape)
            .background(if (selected) colors.control else Color.Transparent)
            .border(
                width = if (selected) 0.dp else 1.5.dp,
                color = if (selected) Color.Transparent else colors.lineStrong,
                shape = CircleShape,
            ),
        contentAlignment = Alignment.Center,
    ) {
        if (selected) {
            YuyuIconView(icon = YuyuIcon.Check, size = 12.dp, tint = colors.onFill)
        }
    }
}

@Composable
private fun SharePickerRow(
    label: String,
    value: String,
    leading: @Composable () -> Unit,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val colors = Palette.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = label,
            style = YuyuType.rowTitle,
            color = colors.ink,
            modifier = Modifier.weight(1f),
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            leading()
            Text(
                text = value,
                style = YuyuType.body,
                color = colors.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (enabled) {
                YuyuIconView(icon = YuyuIcon.UpDown, size = 14.dp, tint = colors.faint)
            }
        }
    }
}

package com.anzhiyu.yuyucode.android.ui.newsession

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.PreSignInLocalState
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.model.NewSessionDraft
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftFile
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftStore
import com.anzhiyu.yuyucode.kit.model.NewSessionMode
import com.anzhiyu.yuyucode.kit.model.NewSessionPlace
import com.anzhiyu.yuyucode.kit.model.PluginMentionRef
import java.util.UUID

/** The draft a New session page opened with. */
internal data class OpenedNewSessionDraft(
    val draft: NewSessionDraft,
    /** It was kept from before, rather than begun by this page. */
    val restored: Boolean,
)

/**
 * What New session holds, kept until it is sent or emptied. Attachments belong to the draft and not
 * to the page, so one still being read when the page closes is not lost.
 */
internal class NewSessionDrafts(
    val store: NewSessionDraftStore,
    private val storage: NewSessionAttachmentStorage,
    private val scope: CoroutineScope,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    var accountId by mutableStateOf<String?>(null)
        private set
    private val owners = HashMap<String, String?>()
    private val controllers = HashMap<Pair<String, String?>, NewSessionAttachmentsController>()
    private val editors = mutableSetOf<() -> Unit>()

    fun beforeAccountChange(save: () -> Unit): () -> Unit {
        editors.add(save)
        return { editors.remove(save) }
    }

    fun selectAccount(transition: PreSignInLocalState.TransitionAction, hosts: KnownHostStore) {
        if (transition.ignoreTransitional) return
        val next = transition.nextSettledAccountId
        val changed = next != accountId
        if (changed) {
            editors.toList().forEach { it() }
            editors.clear()
        }
        if (next != null && hosts.readout.value.complete) {
            val paired = hosts.hosts.filter { it.belongsToOtherAccount(next) }
                .associate { it.id to requireNotNull(it.accountId) }
            for ((id, owner) in store.claim(next, paired)) {
                owners[id] = owner
                controllers.remove(id to null)?.let { controllers[id to owner] = it }
            }
        }
        if (changed) store.flush()
        accountId = next
    }

    /**
     * The draft a page edits: the one it had before ([savedId]) when it is shown again, a new one for
     * a page opened with something to send, else the last one written where [target] leads.
     */
    fun open(savedId: String?, target: NewSessionTarget): OpenedNewSessionDraft {
        val prefilled = target.draft.isNotEmpty() || target.sharedFiles.isNotEmpty() || target.carried != null
        val incoming = if (target.sharedFiles.isEmpty()) null else storage.sharedCopies?.pendingImport(target)
        val had = savedId?.let { store.read(it, accountId) }
        if (had != null && (prefilled || !had.isEmpty)) {
            owners[had.id] = accountId
            incoming?.release()
            return OpenedNewSessionDraft(had, restored = true)
        }
        val latest = if (prefilled) null else store.latest(target.hostId, target.projectPath, target.noProject, accountId)
        if (latest != null) {
            owners[latest.id] = accountId
            return OpenedNewSessionDraft(latest, restored = true)
        }
        val id = had?.id ?: UUID.randomUUID().toString()
        owners[id] = accountId
        if (incoming != null) attachments(id).pendingImport = incoming
        val draft = NewSessionDraft(id = id, text = target.draft, documents = target.carried.orEmpty(), ownerId = accountId)
        return OpenedNewSessionDraft(draft, restored = false)
    }

    /** The attachments of a draft, the same for every page that shows it. */
    fun attachments(id: String): NewSessionAttachmentsController = controllers.getOrPut(id to accountId) {
        val openedBy = accountId
        val followsClaim = openedBy == null && owners[id] == null
        val kept = store.read(id, openedBy)?.files.orEmpty().map { file ->
            NewSessionPendingAttachment(
                id = file.attachment.id,
                preview = file.attachment,
                source = NewSessionPendingAttachment.LocalFile(
                    path = file.path,
                    mimeType = file.attachment.mimeType.orEmpty(),
                    name = file.attachment.name,
                ),
            )
        }
        NewSessionAttachmentsController(scope, storage, ioDispatcher, initial = kept).also { controller ->
            scope.launch {
                controller.state.map { it.items }.distinctUntilChanged().drop(1).collect { items ->
                    val files = items.map { NewSessionDraftFile(attachment = it.preview, path = it.source.path) }
                    store.edit(id, if (followsClaim) owners[id] else openedBy) { it.copy(files = files) }
                }
            }
        }
    }

    /**
     * Keeps what the composer holds. Text a page was opened with is not a draft until the user
     * changes it or adds something ([adding]), unless they wrote it ([NewSessionTarget.draftIsTyped]).
     */
    fun keep(
        id: String,
        target: NewSessionTarget,
        text: String,
        mentions: List<PluginMentionRef>,
        documents: List<NewSessionDraftDocument>,
        place: NewSessionPlace?,
        adding: Boolean,
        mode: NewSessionMode? = null,
    ) {
        val offered = text.isNotEmpty() && text == target.draft && !target.draftIsTyped &&
            documents == target.carried.orEmpty()
        if (offered && !adding && store.read(id, owners[id]) == null) return
        store.edit(id, owners[id]) {
            it.copy(
                text = text, pluginMentions = mentions, documents = documents, place = place ?: it.place, mode = mode,
            )
        }
    }

    /** Voice may edit and submit in one frame, before the page saves the new text. */
    fun submission(id: String, keepEditor: () -> Unit): NewSessionDraft? {
        keepEditor()
        return store.read(id, accountId)
    }

    /** Retire only the submitted version, before releasing files can suspend and let a new edit in. */
    suspend fun sent(id: String, submitted: NewSessionDraft? = store.read(id, owners[id]), clearEditor: () -> Unit = {}) {
        val owner = owners[id]
        if (store.read(id, owner) !== submitted) return
        if (owner == accountId) clearEditor()
        store.edit(id, owner) { NewSessionDraft(id = id) }
        controllers[id to owner]?.let { controller ->
            controller.markSent(controller.state.value.items.mapTo(HashSet()) { it.id })
        }
    }
}

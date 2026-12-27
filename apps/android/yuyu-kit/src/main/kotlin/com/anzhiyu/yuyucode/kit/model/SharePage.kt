package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/** Controls for one confirmed publication or a draft. No UI or transport dependencies. */
data class SharePage(
    val scene: Scene? = null,
    val head: Head? = null,
    val sub: List<List<Sub>> = emptyList(),
    val notice: Notice? = null,
    val refreshProblem: Notice? = null,
    val link: Boolean = false,
    val open: Boolean = false,
    val publishTo: Boolean = false,
    val levels: Control = Control.None,
    val selected: ShareAccess? = null,
    val spinner: ShareAccess? = null,
    val code: Boolean = false,
    val note: Note? = null,
    val buttons: List<Button> = emptyList(),
    val unpublish: Control = Control.None,
) {
    sealed interface Action {
        data object Publish : Action
        data object Update : Action
        data class Access(val level: ShareAccess) : Action
        data object NewCode : Action
        data object Unpublish : Action
    }

    data class Failure(val what: Action, val error: SharingFailureException)
    enum class Scene { Private, Code, Public, New, Busy, Fail, None }
    enum class Head {
        Private, Code, Public, New, Publishing, PublishFailed, UpdateFailed, TakenDown, Nowhere,
        AccessUnconfirmed, PublishUnconfirmed,
    }
    enum class Sub { Version, Auto, Watching, OnCloudflare, NewHint, WillBePrivate, WillBeCode, WillBePublic, Reason, StillOld }
    enum class Notice {
        Failed, Closed, CloudOff, OtherAccount, CompanyOff, CodeLocked, Newer, NearlyFull, Reason,
        Unmatched, AccessUnconfirmed, DestinationChanged, Unreached, CheckFailed,
    }
    enum class Note { Cdn, CloudflarePublic, TakenDown, SignInOrCloudflare, CloudOffOrCloudflare, ClosedOrCloudflare, CompanyOff }
    enum class Button { CopyLink, CopyLinkAndCode, Send, Publish, Publishing, Retry, OpenSharingSettings }
    enum class Control { On, Off, None }

    data class Item(val url: String, val code: String?, val canSend: Boolean) {
        override fun toString() = "Item(withCode=${code != null}, canSend=$canSend)"
    }

    val canSend get() = Button.Send in buttons && spinner == null && (!code || Button.CopyLinkAndCode in buttons)
    val canRefresh get() = notice == Notice.AccessUnconfirmed || refreshProblem != null

    fun item(page: PublishedArtifact): Item? = when (buttons.firstOrNull()) {
        Button.CopyLinkAndCode -> Item(page.url, page.code, canSend)
        Button.CopyLink -> Item(page.url, null, canSend)
        else -> if (open) Item(page.url, null, false) else null
    }

    fun accessChange(level: ShareAccess, ended: Boolean): Action.Access? =
        if (levels == Control.On && selected != level && (!link || ended)) Action.Access(level) else null

    private fun failure(error: SharingFailureException, updating: Boolean): SharePage {
        val short = error.reason in setOf("network", "rate_limited", "unavailable")
        return copy(
            scene = Scene.Fail,
            head = when {
                updating -> Head.UpdateFailed
                error.reason == "unconfirmed" -> Head.PublishUnconfirmed
                else -> Head.PublishFailed
            },
            sub = buildList {
                if (short) add(listOf(Sub.Reason))
                if (updating) add(listOf(Sub.StillOld))
            },
            notice = if (short) null else Notice.Reason,
            buttons = listOf(Button.Retry),
        )
    }

    companion object {
        fun targets(status: SharingStatus?, cloudEnabled: Boolean) = buildList {
            if (status == null) return@buildList
            if (YuyuBrand.CLOUD_SHARING && cloudEnabled && (status.kettu.canShare || status.kettu.serviceUnavailable)) {
                add(SharingTarget.KETTU)
            }
            if (status.cloudflare != null) add(SharingTarget.CLOUDFLARE)
        }

        fun destination(selected: SharingTarget?, status: SharingStatus?, cloudEnabled: Boolean): SharingTarget? {
            val options = targets(status, cloudEnabled)
            return selected?.takeIf { it in options } ?: options.firstOrNull()
        }

        fun plan(
            page: PublishedArtifact?, status: SharingStatus?, head: Int?, cloudEnabled: Boolean, visitors: Int?,
            doing: Action?, failed: Failure?, target: SharingTarget?, choice: ShareAccess,
            unmatched: Boolean = false, destinationChanged: Boolean = false, checkFailed: Boolean = false,
            companyOff: Boolean = false,
        ): SharePage {
            if (status == null) return SharePage()
            val problem = when {
                cloudEnabled && status.kettu.serviceUnavailable && (page == null || page.target == SharingTarget.KETTU) ->
                    Notice.Unreached
                checkFailed -> Notice.CheckFailed
                else -> null
            }
            val result = if (page == null) {
                draft(status, cloudEnabled, doing, failed, target, choice, unmatched, destinationChanged, companyOff)
            } else {
                published(page, status, head, cloudEnabled, visitors, doing, failed, companyOff)
            }
            val checking = checkFailed || failed?.error?.reason == "unconfirmed"
            return result.copy(
                refreshProblem = problem, notice = result.notice ?: problem.takeIf { doing == null },
                levels = if (checking && result.levels == Control.On) Control.Off else result.levels,
                unpublish = if (checkFailed && result.unpublish == Control.On) Control.Off else result.unpublish,
            )
        }

        private fun draft(
            status: SharingStatus, cloudEnabled: Boolean, doing: Action?, failed: Failure?,
            target: SharingTarget?, choice: ShareAccess, unmatched: Boolean, changed: Boolean, companyOff: Boolean,
        ): SharePage {
            val destination = destination(target, status, cloudEnabled)
            val warning = when {
                doing != null -> null
                unmatched -> Notice.Unmatched
                changed -> Notice.DestinationChanged
                else -> null
            }
            if (companyOff || destination == null) {
                return SharePage(
                    Scene.None, Head.Nowhere, notice = warning,
                    note = when {
                        companyOff -> Note.CompanyOff
                        status.kettu.offered == false -> Note.ClosedOrCloudflare
                        !cloudEnabled -> Note.CloudOffOrCloudflare
                        else -> Note.SignInOrCloudflare
                    },
                    buttons = if (companyOff) emptyList() else listOf(Button.OpenSharingSettings),
                )
            }
            val hosted = destination == SharingTarget.KETTU
            val draft = SharePage(
                publishTo = targets(status, cloudEnabled).size > 1,
                levels = if (!hosted) Control.None else if (doing != null) Control.Off else Control.On,
                selected = choice.takeIf { hosted },
                note = if (hosted) Note.Cdn else Note.CloudflarePublic,
            )
            if (doing == Action.Publish) {
                val audience = when (if (hosted) choice else ShareAccess.PUBLIC) {
                    ShareAccess.PRIVATE -> Sub.WillBePrivate
                    ShareAccess.CODE -> Sub.WillBeCode
                    ShareAccess.PUBLIC -> Sub.WillBePublic
                }
                return draft.copy(
                    scene = Scene.Busy, head = Head.Publishing, sub = listOf(listOf(audience)),
                    buttons = listOf(Button.Publishing),
                )
            }
            if (failed?.what == Action.Publish && (target == null || destination == target)) {
                return draft.failure(failed.error, updating = false)
            }
            return draft.copy(
                scene = Scene.New, head = Head.New, notice = warning,
                sub = if (unmatched) emptyList() else listOf(listOf(Sub.NewHint)),
                buttons = listOf(Button.Publish),
            )
        }

        private fun published(
            page: PublishedArtifact, status: SharingStatus, head: Int?, cloudEnabled: Boolean, visitors: Int?,
            doing: Action?, failed: Failure?, companyOff: Boolean,
        ): SharePage {
            val hosted = page.target == SharingTarget.KETTU
            val closed = hosted && status.kettu.offered == false
            val locked = page.otherAccount || closed || (hosted && !cloudEnabled) || page.target == SharingTarget.OTHER
            val access = if (hosted) page.access else ShareAccess.PUBLIC
            val base = SharePage(
                link = true, open = !page.takenDown,
                unpublish = if (locked || doing != null || page.unconfirmed != null) Control.Off else Control.On,
            )
            if (page.takenDown) return base.copy(
                scene = Scene.Fail, head = Head.TakenDown, note = Note.TakenDown,
                notice = Notice.Failed.takeIf { failed?.what == Action.Unpublish },
            )
            val (scene, heading) = when (access) {
                ShareAccess.PRIVATE -> Scene.Private to Head.Private
                ShareAccess.CODE -> Scene.Code to Head.Code
                ShareAccess.PUBLIC -> Scene.Public to Head.Public
            }
            if (page.unconfirmed != null) return base.copy(
                scene = scene, head = Head.AccessUnconfirmed, notice = Notice.AccessUnconfirmed,
                buttons = listOf(Button.CopyLink),
            )
            if (failed?.what == Action.Update && !locked && !companyOff) return base.failure(failed.error, true)

            val follows = hosted && status.auto?.enabled == true
            val watching = access != ShareAccess.PRIVATE && (visitors ?: 0) > 0
            val rows = when {
                !hosted -> listOf(listOf(Sub.OnCloudflare))
                access == ShareAccess.PUBLIC -> listOf(buildList {
                    add(Sub.Version)
                    if (watching) add(Sub.Watching) else if (follows) add(Sub.Auto)
                })
                else -> buildList {
                    add(listOf(Sub.Version))
                    if (follows) add(listOf(Sub.Auto))
                    if (watching) add(listOf(Sub.Watching))
                }
            }
            val storage = status.kettu.storage
            val notice = when {
                failed != null && failed.what != Action.Update && failed.what != Action.Publish -> Notice.Failed
                closed -> Notice.Closed
                hosted && !cloudEnabled -> Notice.CloudOff
                page.otherAccount -> Notice.OtherAccount
                companyOff -> Notice.CompanyOff
                access == ShareAccess.CODE && page.codeLocked -> Notice.CodeLocked
                !follows && head != null && head > page.version -> Notice.Newer
                hosted && storage != null && storage.limit > 0 && storage.used / storage.limit >= 0.9 -> Notice.NearlyFull
                else -> null
            }
            val code = access == ShareAccess.CODE && !page.code.isNullOrBlank()
            val spinner = (doing as? Action.Access)?.level
            val changing = spinner != null || doing == Action.NewCode || doing == Action.Unpublish
            return base.copy(
                scene = scene, head = heading, sub = rows, notice = notice,
                levels = if (!hosted) Control.None else if (companyOff) Control.Off else base.unpublish,
                selected = access.takeIf { hosted }, spinner = spinner, code = code,
                buttons = buildList {
                    add(if (code && !changing) Button.CopyLinkAndCode else Button.CopyLink)
                    if (code || (access != ShareAccess.PRIVATE && doing != Action.Unpublish && doing != Action.NewCode)) {
                        add(Button.Send)
                    }
                },
            )
        }
    }
}

package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.client.REMOVE_CODEX_ACCOUNTS_FIRST
import com.anzhiyu.yuyucode.kit.model.AgentStatus

/** Presentation state for one install method option in the harness install sheet. */
internal data class InstallMethodPresentation(
    val unavailableBadge: String?,
    val isClickable: Boolean,
)

/**
 * Returns the badge text and enabled state for [method]. Unavailable methods display a localized
 * "not found" badge explaining why the option cannot be tapped.
 */
internal fun installMethodPresentation(method: AgentStatus.InstallMethod): InstallMethodPresentation =
    InstallMethodPresentation(
        unavailableBadge = if (method.available) null else YuyuStrings.t("not found"),
        isClickable = method.available,
    )

/** Exposes button role, disabled state, and unavailability reason to screen readers. */
internal fun SemanticsPropertyReceiver.installMethodSemantics(
    method: AgentStatus.InstallMethod,
) {
    val presentation = installMethodPresentation(method)
    role = Role.Button
    if (!presentation.isClickable) {
        disabled()
        presentation.unavailableBadge?.let { stateDescription = it }
    }
}

/** The uninstall button can be far below the error banner. */
internal fun AppModel.harnessError(message: String?): String? {
    if (message != REMOVE_CODEX_ACCOUNTS_FIRST) return message
    return YuyuStrings.t(REMOVE_CODEX_ACCOUNTS_FIRST).also { showToast(it) }
}

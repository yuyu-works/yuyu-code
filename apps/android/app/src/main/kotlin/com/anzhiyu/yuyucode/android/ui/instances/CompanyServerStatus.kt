package com.anzhiyu.yuyucode.android.ui.instances

import com.anzhiyu.yuyucode.android.app.AppUiState
import com.anzhiyu.yuyucode.android.app.CompanyServerWatch
import com.anzhiyu.yuyucode.android.app.CompanySignIn
import com.anzhiyu.yuyucode.android.app.InstanceManager
import com.anzhiyu.yuyucode.android.app.ServerReach
import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuTeamStrings
import com.anzhiyu.yuyucode.android.app.activeLocale
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.marketplace.formatRelativeMillis
import com.anzhiyu.yuyucode.android.ui.settings.localizedNotice
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.RenewalTrouble
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.account.SignInRenewal
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.instance.CertificateInfo
import com.anzhiyu.yuyucode.kit.instance.CertificateProblem
import com.anzhiyu.yuyucode.kit.instance.CertificateVerifier
import com.anzhiyu.yuyucode.kit.instance.EffectiveInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyBlock
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import java.text.DateFormat
import java.util.Date

/** How a server is doing for the user: the first of these that applies. */
internal sealed interface ServerCondition {
    /** This device's management settings cannot be followed, so nothing may be reached. */
    data class DeviceSettings(val expired: Boolean) : ServerCondition

    /** The saved servers could not be read, so nothing is reached before the user chooses one. */
    data object ServersLost : ServerCondition

    /** The company that manages this device allows another server only. */
    data object NotAllowed : ServerCondition
    data object CertificateChanged : ServerCondition
    data class BadCertificate(val certificate: CertificateInfo) : ServerCondition
    data object DifferentServer : ServerCondition

    /** [minimum] is null when the server only said that this version is too old. */
    data class UpdateRequired(val minimum: String?, val current: String) : ServerCondition
    data object MissingFeature : ServerCondition
    data object SettingsOutdated : ServerCondition
    data object DeviceOffline : ServerCondition
    data object Unreachable : ServerCondition

    /** [canSignInAgain] where the server is there and only does not renew the sign-in. */
    data class Failing(val canSignInAgain: Boolean = false) : ServerCondition
    data object AccountOff : ServerCondition

    /** The company lets the account use the server no more. */
    data object NoAccess : ServerCondition
    data object SignInExpired : ServerCondition

    /** The server ended the sign-in to be safe, as after a connection that broke while it was renewed. */
    data object SignedOutForSafety : ServerCondition

    /** The user ended the sign-in on another device. */
    data object SignedOutElsewhere : ServerCondition
    data object SignedOutByAdmin : ServerCondition

    /** The server cannot reach the company's sign-in service, which has to confirm the sign-in. */
    data object Unconfirmed : ServerCondition
    data object SignedOut : ServerCondition

    /** Signed in, and the server has not answered since the app started. */
    data object Connecting : ServerCondition
    data object Ready : ServerCondition
}

/** The condition of [instance]. [reach], [account] and [renewal] are known for the server in use only. */
internal fun serverCondition(
    instance: ServerInstance,
    policy: EffectiveInstancePolicy,
    hasNewCertificate: Boolean = false,
    reach: ServerReach = ServerReach.Unknown,
    account: AccountStatus? = null,
    renewal: SignInRenewal = SignInRenewal(),
): ServerCondition {
    val blocks = policy.blocks
    val upgrade = policy.upgradeRequired
    val signedOut = account as? AccountStatus.SignedOut
    return when {
        InstancePolicyBlock.ManagedSettingsUnreadable in blocks -> ServerCondition.DeviceSettings(expired = false)
        blocks.any { it is InstancePolicyBlock.PolicyExpired && it.managed } ->
            ServerCondition.DeviceSettings(expired = true)
        blocks.any { it is InstancePolicyBlock.UnsupportedPolicyFeature && it.managed } -> ServerCondition.MissingFeature
        instance.isRecoveryBlocked -> ServerCondition.ServersLost
        blocks.any { it is InstancePolicyBlock.ManagedLockViolation } -> ServerCondition.NotAllowed
        hasNewCertificate || reach == ServerReach.CertificateChanged ||
            blocks.any { it is InstancePolicyBlock.ManagedCertificateMismatch } -> ServerCondition.CertificateChanged
        reach is ServerReach.BadCertificate -> ServerCondition.BadCertificate(reach.certificate)
        reach == ServerReach.DifferentServer -> ServerCondition.DifferentServer
        upgrade != null -> ServerCondition.UpdateRequired(upgrade.minimumVersion, upgrade.currentVersion)
        blocks.any { it is InstancePolicyBlock.UnsupportedPolicyFeature } -> ServerCondition.MissingFeature
        blocks.isNotEmpty() -> ServerCondition.SettingsOutdated
        reach == ServerReach.DeviceOffline -> ServerCondition.DeviceOffline
        reach == ServerReach.Unreachable -> ServerCondition.Unreachable
        reach == ServerReach.Failing -> ServerCondition.Failing()
        account is AccountStatus.SignedIn -> when (val trouble = renewal.trouble) {
            null -> if (reach == ServerReach.Unknown) ServerCondition.Connecting else ServerCondition.Ready
            RenewalTrouble.Unreachable -> ServerCondition.Unreachable
            RenewalTrouble.ServerError -> ServerCondition.Failing(canSignInAgain = true)
            RenewalTrouble.Unconfirmed -> ServerCondition.Unconfirmed
            is RenewalTrouble.UpdateRequired ->
                ServerCondition.UpdateRequired(trouble.minimum, InstanceManager.effectiveClientVersion())
        }
        else -> when (signedOut?.reason) {
            SignedOutReason.DISABLED -> ServerCondition.AccountOff
            SignedOutReason.NO_ACCESS -> ServerCondition.NoAccess
            SignedOutReason.EXPIRED, SignedOutReason.INVALID -> ServerCondition.SignInExpired
            SignedOutReason.REUSED -> ServerCondition.SignedOutForSafety
            SignedOutReason.ACCOUNT_PAGE -> ServerCondition.SignedOutElsewhere
            SignedOutReason.ADMIN -> ServerCondition.SignedOutByAdmin
            null -> ServerCondition.SignedOut
        }
    }
}

/** The condition of the server in use. */
internal fun AppUiState.activeServerCondition(
    watch: CompanyServerWatch,
    account: AccountStatus,
    renewal: SignInRenewal,
): ServerCondition = serverCondition(
    instance = activeInstance,
    policy = instancePolicy,
    hasNewCertificate = pendingCertificateChange?.instanceKey == activeInstance.key,
    reach = when {
        watch.instanceKey == activeInstance.key -> watch.reach
        // The official service has no company monitor target. Only the phone's connectivity applies.
        activeInstance.isOfficial && watch.instanceKey == null && watch.reach == ServerReach.DeviceOffline ->
            ServerReach.DeviceOffline
        else -> ServerReach.Unknown
    },
    account = account,
    renewal = renewal,
)

/** The condition of any saved [server], in use or not. */
internal fun AppUiState.conditionOf(
    server: ServerInstance,
    manager: InstanceManager,
    watch: CompanyServerWatch,
    account: AccountStatus,
    renewal: SignInRenewal,
): ServerCondition = if (server.key == activeInstance.key) {
    activeServerCondition(watch, account, renewal)
} else {
    serverCondition(
        instance = server,
        policy = manager.evaluatePolicy(server),
        hasNewCertificate = pendingCertificateChange?.instanceKey == server.key,
    )
}

/** What the second line of a server's row says, and whether that is a problem. */
internal fun ServerCondition.rowStatus(server: ServerInstance): Pair<String, Boolean> {
    val t = YuyuInstanceStrings::t
    return when (this) {
        ServerCondition.Ready -> t("Company server · No teams yet") to false
        ServerCondition.SignedOut -> t("Company server · Not signed in") to false
        ServerCondition.Connecting -> t("Connecting…") to false
        ServerCondition.SignInExpired,
        ServerCondition.SignedOutForSafety,
        ServerCondition.SignedOutElsewhere,
        ServerCondition.SignedOutByAdmin,
        -> t("Sign in again") to true
        ServerCondition.AccountOff -> t("Account turned off") to true
        ServerCondition.NoAccess -> t("No access") to true
        ServerCondition.Unconfirmed -> t("Can’t confirm sign-in") to true
        ServerCondition.DeviceOffline -> t("This device is offline") to true
        ServerCondition.Unreachable -> {
            val ago = lastConnected(server)
            (if (ago == null) t("Can’t connect") else YuyuInstanceStrings.tf("Can’t connect · %@", ago)) to true
        }
        is ServerCondition.Failing -> t("Something went wrong") to true
        ServerCondition.CertificateChanged -> t("Certificate changed · Check again") to true
        is ServerCondition.BadCertificate -> t("Certificate problem") to true
        ServerCondition.DifferentServer -> t("Now a different server") to true
        is ServerCondition.UpdateRequired -> YuyuInstanceStrings.updateFirstStatus to true
        ServerCondition.NotAllowed -> t("Not allowed by your company") to true
        ServerCondition.MissingFeature,
        ServerCondition.SettingsOutdated,
        ServerCondition.ServersLost,
        is ServerCondition.DeviceSettings,
        -> t("Company settings need an update") to true
    }
}

/** Whether a sign-in there still counts: the server is well, or only out of reach for now. */
internal val ServerCondition.keepsSignIn: Boolean
    get() = when (this) {
        ServerCondition.Ready,
        ServerCondition.Connecting,
        ServerCondition.DeviceOffline,
        ServerCondition.Unreachable,
        is ServerCondition.Failing,
        ServerCondition.Unconfirmed,
        -> true
        else -> false
    }

/** What the user can do about a server's condition. */
internal enum class ServerAction(private val key: String) {
    SignIn("Sign in"),
    SignInAgain("Sign in again"),
    TryAgain("Try again"),
    CheckAgain("Check again"),
    CheckForUpdates("Check for updates"),
    CheckCertificate("Check certificate"),
    ChangeAddress("Change address"),
    CopyDetails("Copy details"),
    ChooseServer("Choose a server"),
    AddServer("Add company server"),
    RemoveServer("Remove this server…"),
    SignOut("Sign out of company account"),
    BackToMyComputer("Back to my computer"),
    OpenBrowserAgain("Open browser again"),
    CopyAddress("Copy address"),
    CancelSignIn("Cancel"),
    NotNow("Not now"),
    JoinTeam("Join with invite link…"),
    ;

    val label: String
        get() = when (this) {
            SignInAgain -> YuyuInstanceStrings.signInAgainAction
            JoinTeam -> YuyuTeamStrings.t(key)
            else -> YuyuInstanceStrings.t(key)
        }
}

/** One thing to say about a server, and what to do next. */
internal data class ServerPage(
    val title: String,
    val body: String,
    val status: String? = null,
    val note: String? = null,
    val icon: YuyuIcon = YuyuIcon.ServerStack,
    val isAlarming: Boolean = false,
    val primary: ServerAction? = null,
    val secondary: ServerAction? = null,
    val tertiary: ServerAction? = null,
    /** The main button is at work already. */
    val isConnecting: Boolean = false,
)

/** What a page says as running text, where there is no room for the page. */
internal val ServerPage.text: String
    get() = sentences(title + if (YuyuStrings.isChinese()) "。" else ".", body)

/** The page for a [server] in [condition] under the limits in force, [policy]. */
internal fun serverPage(
    condition: ServerCondition,
    server: ServerInstance,
    policy: EffectiveInstancePolicy,
): ServerPage {
    val t = YuyuInstanceStrings::t
    val back = ServerAction.BackToMyComputer.takeIf { policy.allowPersonalOfficialInstance }
    return when (condition) {
        ServerCondition.Ready, ServerCondition.Connecting -> ServerPage(
            title = t("No teams here yet"),
            body = YuyuTeamStrings.t("When someone sends you an invite link, open it to join."),
            status = "${t("Signed in")} · ${t("Internet off")}",
            note = back?.let {
                t("Your own computers keep running. Switch back to see them. You won’t get their notifications here.")
            },
            primary = ServerAction.JoinTeam,
            secondary = back,
        )
        ServerCondition.SignedOut -> ServerPage(
            title = YuyuInstanceStrings.tf("Sign in to %@", server.name),
            body = t("Use your company account, in your browser."),
            primary = ServerAction.SignIn,
            secondary = back,
        )
        ServerCondition.SignInExpired -> ServerPage(
            title = YuyuInstanceStrings.tf("Your %@ sign-in expired", server.name),
            body = t(
                "Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser.",
            ),
            primary = ServerAction.SignIn,
            secondary = back,
        )
        ServerCondition.SignedOutForSafety -> ServerPage(
            title = YuyuInstanceStrings.tf("This device was signed out of %@ to stay safe", server.name),
            body = t(
                "This usually means the connection dropped at a bad moment. Sign in to pick up where you left off, and tell IT if it keeps happening.",
            ),
            primary = ServerAction.SignIn,
            secondary = back,
        )
        ServerCondition.SignedOutElsewhere -> ServerPage(
            title = YuyuInstanceStrings.tf("This device was signed out of %@", server.name),
            body = t(
                "It was done from another of your devices. Sign in to keep using it. If that wasn’t you, tell your company’s IT.",
            ),
            primary = ServerAction.SignIn,
            secondary = back,
        )
        ServerCondition.SignedOutByAdmin -> ServerPage(
            title = YuyuInstanceStrings.tf("An admin signed you out of %@", server.name),
            body = t("Sign in to keep using it. Ask your company’s IT if you’re not sure why."),
            primary = ServerAction.SignIn,
            secondary = back,
        )
        ServerCondition.NoAccess -> ServerPage(
            title = YuyuInstanceStrings.tf("Your company account can’t use %@ anymore", server.name),
            body = t(
                "Your team or access may have changed. Ask your company’s IT. Your own computers and sessions aren’t affected.",
            ),
            primary = back ?: ServerAction.SignInAgain,
            secondary = ServerAction.SignInAgain.takeIf { back != null },
        )
        ServerCondition.Unconfirmed -> ServerPage(
            title = t("Can’t confirm your sign-in right now"),
            body = YuyuInstanceStrings.tf(
                "%@ can’t reach your company’s sign-in service. It keeps trying on its own, so you don’t need to sign in again.",
                server.name,
            ),
            primary = ServerAction.TryAgain,
            // The browser helps where the company changed its sign-in service.
            secondary = ServerAction.SignInAgain,
            tertiary = back,
        )
        ServerCondition.AccountOff -> accountOffPage(server.name, back)
        ServerCondition.Unreachable -> ServerPage(
            title = YuyuInstanceStrings.tf("Can’t connect to %@", server.name),
            body = sentences(
                lastConnected(server)?.let { YuyuInstanceStrings.tf("Last connected %@.", it) },
                t(
                    "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
                ),
            ),
            note = t("Keeps trying on its own."),
            primary = ServerAction.TryAgain,
            secondary = back,
        )
        ServerCondition.DeviceOffline -> ServerPage(
            title = t("This device is offline"),
            body = YuyuInstanceStrings.tf("It reconnects to %@ once you’re back online.", server.name),
            primary = ServerAction.TryAgain,
            secondary = back,
        )
        is ServerCondition.Failing -> if (condition.canSignInAgain) {
            // The browser helps where the sign-in is over after all.
            failingPage(server.name, ServerAction.SignInAgain).copy(tertiary = back)
        } else {
            failingPage(server.name, back)
        }
        ServerCondition.DifferentServer -> ServerPage(
            title = YuyuInstanceStrings.tf("%@ is now a different server", server.hostLabel),
            body = t(
                "It isn’t the one you trusted, so Yuyu Code stopped and sent nothing. Check with IT, then remove it and add it again.",
            ),
            icon = YuyuIcon.Alert,
            isAlarming = true,
            primary = ServerAction.RemoveServer,
            secondary = back,
        )
        ServerCondition.CertificateChanged -> certificateChangedPage(server.name, back)
        is ServerCondition.BadCertificate -> badCertificatePage(condition.certificate, server.name, server.hostLabel)
        is ServerCondition.UpdateRequired -> updatePage(
            title = t("Update Yuyu Code first"),
            body = if (condition.minimum == null) {
                t("Update Yuyu Code, then try again.")
            } else {
                YuyuInstanceStrings.tf(
                    "%@ needs version %@ or later. This device has %@. Your own computers and sessions aren’t affected.",
                    server.name,
                    condition.minimum,
                    condition.current,
                )
            },
            policy = policy,
            back = back,
        )
        ServerCondition.MissingFeature -> updatePage(
            title = t("This version is missing a safety feature your company requires"),
            body = t("Update Yuyu Code, then try again."),
            policy = policy,
            back = back,
        )
        ServerCondition.SettingsOutdated -> settingsOutdatedPage(server.name, ServerAction.CheckAgain, back)
        ServerCondition.NotAllowed -> ServerPage(
            title = t("Connect to your company server"),
            body = t("This device is managed by your company and can only use its company server."),
            primary = if (server.isOfficial) ServerAction.AddServer else ServerAction.ChooseServer,
        )
        ServerCondition.ServersLost -> ServerPage(
            title = t("Can’t read your saved servers"),
            body = t(
                "To stay safe, nothing is connected until you choose a server. Your own computers and sign-in are still saved.",
            ),
            icon = YuyuIcon.Alert,
            primary = ServerAction.ChooseServer,
            secondary = back,
        )
        is ServerCondition.DeviceSettings -> ServerPage(
            title = if (condition.expired) {
                t("Your company’s settings for this device have expired")
            } else {
                t("Can’t read your company’s settings for this device")
            },
            body = t("To stay safe, nothing is connected for now. Ask IT to check this device."),
            icon = YuyuIcon.Alert,
            primary = ServerAction.CheckAgain,
        )
    }
}

/** The page for a browser sign-in to [server], under way or failed. [policy] is what is in force now. */
internal fun signInPage(
    signIn: CompanySignIn,
    server: ServerInstance,
    policy: EffectiveInstancePolicy,
    isInUse: Boolean,
): ServerPage {
    val t = YuyuInstanceStrings::t
    val back = ServerAction.BackToMyComputer.takeIf { policy.allowPersonalOfficialInstance }
    fun unfinished(body: String) = ServerPage(
        title = t("Sign-in didn’t finish"),
        body = body,
        primary = ServerAction.TryAgain,
        secondary = ServerAction.NotNow,
    )
    return when (val phase = signIn.phase) {
        CompanySignIn.Phase.Starting -> ServerPage(
            title = YuyuInstanceStrings.tf("Sign in to %@", server.name),
            body = t("Use your company account, in your browser."),
            primary = ServerAction.SignIn,
            secondary = ServerAction.CancelSignIn,
            isConnecting = true,
        )
        is CompanySignIn.Phase.Waiting -> if (phase.hasBrowser) {
            ServerPage(
                title = t("Sign in to your company account in your browser"),
                body = server.discovery?.oidcIssuerHost?.takeIf(String::isNotBlank)
                    ?.let { YuyuInstanceStrings.tf("Your browser opened %@. You’ll come back here when you’re done.", it) }
                    ?: t("Your browser opened your company’s sign-in page. You’ll come back here when you’re done."),
                note = if (isInUse) {
                    null
                } else {
                    YuyuInstanceStrings.tf(
                        "Signing in switches you to %@. Your own computers keep running, and you can switch back any time.",
                        server.name,
                    )
                },
                icon = YuyuIcon.Globe,
                primary = ServerAction.OpenBrowserAgain,
                secondary = ServerAction.CancelSignIn,
            )
        } else {
            ServerPage(
                title = t("Couldn’t open your browser"),
                body = t("Copy this address into your browser."),
                icon = YuyuIcon.Globe,
                primary = ServerAction.CopyAddress,
                secondary = ServerAction.CancelSignIn,
            )
        }
        CompanySignIn.Phase.TimedOut -> unfinished(t("Your browser didn’t come back within 10 minutes."))
        is CompanySignIn.Phase.Failed -> when (phase.failure) {
            SignInFailure.DISABLED -> accountOffPage(server.name, back ?: ServerAction.NotNow)
                .copy(secondary = null)
            SignInFailure.NOT_ALLOWED -> ServerPage(
                title = t("Your company account isn’t set up for Yuyu Code"),
                body = t("Ask IT to give your account access, then try again."),
                primary = ServerAction.TryAgain,
                secondary = ServerAction.NotNow,
            )
            SignInFailure.PROVIDER_FAILED -> unfinished(
                t("Your company’s sign-in service couldn’t finish. Try again in a bit, or ask IT if it keeps happening."),
            )
            SignInFailure.NETWORK -> ServerPage(
                title = YuyuInstanceStrings.tf("Can’t connect to %@", server.name),
                body = t(
                    "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
                ),
                primary = ServerAction.TryAgain,
                secondary = ServerAction.NotNow,
            )
            SignInFailure.UPGRADE_REQUIRED -> updatePage(
                title = t("Update Yuyu Code first"),
                body = t("Update Yuyu Code, then try again."),
                policy = policy,
                back = back,
            ).copy(secondary = ServerAction.NotNow)
            SignInFailure.SERVER_ERROR -> failingPage(server.name, ServerAction.NotNow)
            SignInFailure.WRONG_SERVER -> ServerPage(
                title = t("Couldn’t sign in"),
                body = t("Try again."),
                primary = ServerAction.TryAgain,
                secondary = ServerAction.NotNow,
            )
            SignInFailure.CERTIFICATE_CHANGED -> certificateChangedPage(server.name, ServerAction.NotNow)
            SignInFailure.POLICY_BLOCKED ->
                settingsOutdatedPage(server.name, ServerAction.TryAgain, ServerAction.NotNow)
            SignInFailure.SERVICE, SignInFailure.DEVICE_LIMIT -> unfinished(
                YuyuInstanceStrings.tf(
                    "%@ didn’t accept this sign-in. Try again, and ask IT if it keeps happening.",
                    server.name,
                ),
            )
            SignInFailure.LOCAL -> unfinished(t("Something went wrong on this device. Try again."))
        }
    }
}

/** How a sign-in failed on whichever server is in use, for pages with room for a sentence or two. */
internal fun signInFailureText(
    failure: SignInFailure,
    server: ServerInstance,
    policy: EffectiveInstancePolicy,
): String = if (server.isOfficial) {
    failure.localizedNotice()
} else {
    signInPage(CompanySignIn(server.key, CompanySignIn.Phase.Failed(failure)), server, policy, isInUse = true).text
}

internal fun certificateProblems(certificate: CertificateInfo): List<CertificateProblem> =
    CertificateVerifier.evaluate(certificate, previousTrust = null, nowMs = System.currentTimeMillis()).problems

/** Why the certificate of the server at [host] cannot be used at all, whoever vouches for it. */
internal fun badCertificatePage(certificate: CertificateInfo, serverName: String, host: String): ServerPage {
    val t = YuyuInstanceStrings::t
    val problems = certificateProblems(certificate)
    return when {
        CertificateProblem.INVALID_FINGERPRINT in problems -> ServerPage(
            title = t("Couldn’t read this certificate"),
            body = t("Yuyu Code couldn’t read the server’s certificate and stopped before sending anything."),
            primary = ServerAction.TryAgain,
            secondary = ServerAction.CopyDetails,
        )
        CertificateProblem.HOSTNAME_MISMATCH in problems -> ServerPage(
            title = t("This certificate isn’t for this address"),
            body = YuyuInstanceStrings.tf(
                "It’s issued to %@, but you’re connecting to %@. This may be the wrong server, so Yuyu Code stopped and sent nothing.",
                certificate.subjectDisplayName,
                host,
            ),
            primary = ServerAction.CopyDetails,
        )
        CertificateProblem.NOT_YET_VALID in problems -> ServerPage(
            title = YuyuInstanceStrings.tf("%@’s certificate isn’t valid yet", serverName),
            body = t("This device’s clock may be wrong. Check the date and time, then try again."),
            primary = ServerAction.TryAgain,
        )
        else -> ServerPage(
            title = YuyuInstanceStrings.tf("%@’s certificate has expired", serverName),
            body = YuyuInstanceStrings.tf(
                "It expired on %@. Ask IT to renew it, then try again. Yuyu Code stopped and sent nothing.",
                serverDate(certificate.notAfterMs),
            ),
            primary = ServerAction.TryAgain,
            secondary = ServerAction.CopyDetails,
        )
    }.copy(icon = YuyuIcon.Alert, isAlarming = true)
}

internal fun failingPage(serverName: String, secondary: ServerAction? = null): ServerPage = ServerPage(
    title = YuyuInstanceStrings.tf("Something went wrong on %@", serverName),
    body = YuyuInstanceStrings.t("It’s not on your side. Try again in a bit, and tell IT if it keeps happening."),
    primary = ServerAction.TryAgain,
    secondary = secondary,
)

private fun accountOffPage(serverName: String, back: ServerAction?): ServerPage = ServerPage(
    title = YuyuInstanceStrings.tf("Your %@ account is turned off", serverName),
    body = YuyuInstanceStrings.t("Ask your company’s IT. Your own computers and sessions aren’t affected."),
    primary = back ?: ServerAction.SignOut,
    secondary = ServerAction.SignOut.takeIf { back != null },
)

private fun certificateChangedPage(serverName: String, secondary: ServerAction?): ServerPage = ServerPage(
    title = YuyuInstanceStrings.tf("%@’s certificate changed", serverName),
    body = sentences(
        YuyuInstanceStrings.t(
            "Your company may have replaced it, or someone may be pretending to be the server. Yuyu Code stopped and sent nothing.",
        ),
        YuyuInstanceStrings.t("Get the new fingerprint from IT. You can go on only if it matches."),
    ),
    icon = YuyuIcon.Alert,
    isAlarming = true,
    primary = ServerAction.CheckCertificate,
    secondary = secondary,
)

private fun settingsOutdatedPage(serverName: String, primary: ServerAction, secondary: ServerAction?): ServerPage =
    ServerPage(
        title = YuyuInstanceStrings.tf("%@’s settings need an update", serverName),
        body = YuyuInstanceStrings.t(
            "To stay safe, team actions are paused. Your own computers and sessions still work. Ask IT to fix it.",
        ),
        primary = primary,
        secondary = secondary,
    )

/** A page that a newer app settles, with the way to it unless the company hands out versions itself. */
private fun updatePage(title: String, body: String, policy: EffectiveInstancePolicy, back: ServerAction?): ServerPage {
    val canCheck = policy.allowUpdateChecks
    return ServerPage(
        title = title,
        body = body,
        note = if (canCheck) {
            null
        } else {
            YuyuInstanceStrings.t("Your company manages updates on this device. Ask IT for the new version.")
        },
        icon = YuyuIcon.Refresh,
        primary = if (canCheck) ServerAction.CheckForUpdates else back,
        secondary = back.takeIf { canCheck },
    )
}

/** When [server] last answered, or null when that is not known. */
private fun lastConnected(server: ServerInstance): String? =
    server.lastVerifiedAtMs.takeIf { it > 0L }?.let { formatRelativeMillis(it.toDouble()) }

internal fun serverDate(epochMs: Long): String =
    DateFormat.getDateInstance(DateFormat.MEDIUM, YuyuStrings.activeLocale()).format(Date(epochMs))

/** Says when the browser is needed again for the sign-in to [server]. */
internal fun signInEndsText(server: ServerInstance, atMs: Long): String = YuyuInstanceStrings.tf(
    "You’ll need to sign in to %@ again at %@",
    server.name,
    DateFormat.getTimeInstance(DateFormat.SHORT, YuyuStrings.activeLocale()).format(Date(atMs)),
)

/** Joins sentences the way the language in use writes them. */
internal fun sentences(vararg parts: String?): String =
    parts.filterNotNull().joinToString(if (YuyuStrings.isChinese()) "" else " ")

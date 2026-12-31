package com.anzhiyu.yuyucode.kit.push

/** The nine per-computer alert kinds controlled by the computer's master notification switch. */
enum class NotificationAlertKind(val key: String) {
    PERMISSION("permission"),
    TURN_ENDED("turnEnded"),
    ERRORS("errors"),
    ROUTINES("routines"),
    TASKS("tasks"),
    PLAN_LIMITS("planLimits"),
    SUBSCRIPTION_EXPIRY("subscriptionExpiry"),
    UPDATES("updates"),
    DEVICE("device");

    companion object {
        val coreKeys: Set<String> = setOf(
            PERMISSION.key,
            TURN_ENDED.key,
            ERRORS.key,
            ROUTINES.key,
        )

        val fallbackOnKeys: Set<String> = setOf(
            PERMISSION.key,
            TURN_ENDED.key,
            ERRORS.key,
        )
    }
}

private fun NotificationChoices.valueOf(kind: NotificationAlertKind): Boolean? = when (kind) {
    NotificationAlertKind.PERMISSION -> permission
    NotificationAlertKind.TURN_ENDED -> turnEnded
    NotificationAlertKind.ERRORS -> errors
    NotificationAlertKind.ROUTINES -> routines
    NotificationAlertKind.TASKS -> tasks
    NotificationAlertKind.PLAN_LIMITS -> planLimits
    NotificationAlertKind.SUBSCRIPTION_EXPIRY -> subscriptionExpiry
    NotificationAlertKind.UPDATES -> updates
    NotificationAlertKind.DEVICE -> device
}

/** Alert kinds offered by this computer: the four core kinds always, the other five only when reported. */
fun NotificationChoices.offeredAlertKinds(): List<NotificationAlertKind> =
    NotificationAlertKind.entries.filter { valueOf(it) != null }

/**
 * Whether any alert kind shown for this computer is turned on.
 *
 * When [subscriptionExpiryVisible] is false (for example 0.2.14-0.2.17 hosts that report the
 * field while reminder scheduling is dormant), `subscriptionExpiry` does not count as turning
 * the master switch on.
 */
fun NotificationChoices.isMasterAlertOn(subscriptionExpiryVisible: Boolean): Boolean =
    offeredAlertKinds().any { kind ->
        if (kind == NotificationAlertKind.SUBSCRIPTION_EXPIRY && !subscriptionExpiryVisible) {
            false
        } else {
            valueOf(kind) == true
        }
    }

/**
 * Records the key of every currently enabled alert kind before turning the master switch off,
 * including a hidden `subscriptionExpiry` so turning the switch back on can restore it.
 */
fun NotificationChoices.rememberedAlertKindsBeforeMasterOff(): Set<String> =
    offeredAlertKinds()
        .filter { valueOf(it) == true }
        .mapTo(LinkedHashSet()) { it.key }

/**
 * Builds the `NotificationsUpdate` for turning the master switch off: every alert kind reported
 * by this computer is set to `false`, and unreported kinds are omitted.
 *
 * `subscriptionExpiry` is set to `false` whenever the host reported it, even if its row is
 * hidden on this host version (0.2.14-0.2.17), so upgrading the host later does not suddenly
 * start delivering subscription expiry alerts after the user turned notifications off.
 */
fun NotificationChoices.masterOffUpdate(): NotificationsUpdate = NotificationsUpdate(
    permission = false,
    turnEnded = false,
    errors = false,
    routines = false,
    tasks = if (tasks != null) false else null,
    planLimits = if (planLimits != null) false else null,
    subscriptionExpiry = if (subscriptionExpiry != null) false else null,
    updates = if (updates != null) false else null,
    device = if (device != null) false else null,
)

/**
 * Builds the `NotificationsUpdate` for turning the master switch back on:
 * - Every kind in [rememberedKeys] that the host still reports is set to `true`.
 * - If none of the four core kinds (`permission`, `turnEnded`, `errors`, `routines`) were
 *   remembered (or nothing was remembered), `permission`, `turnEnded`, and `errors` are also
 *   set to `true`.
 * - All other kinds are omitted so their host values remain untouched.
 */
fun NotificationChoices.masterOnUpdate(rememberedKeys: Set<String>): NotificationsUpdate {
    val offeredKeys = offeredAlertKinds().mapTo(HashSet()) { it.key }
    val activeKeys = HashSet<String>()
    for (key in rememberedKeys) {
        if (key in offeredKeys) activeKeys.add(key)
    }
    if (rememberedKeys.none { it in NotificationAlertKind.coreKeys }) {
        activeKeys.addAll(NotificationAlertKind.fallbackOnKeys)
    }
    fun enableIfSelected(kind: NotificationAlertKind): Boolean? =
        if (kind.key in activeKeys) true else null

    return NotificationsUpdate(
        permission = enableIfSelected(NotificationAlertKind.PERMISSION),
        turnEnded = enableIfSelected(NotificationAlertKind.TURN_ENDED),
        errors = enableIfSelected(NotificationAlertKind.ERRORS),
        routines = enableIfSelected(NotificationAlertKind.ROUTINES),
        tasks = enableIfSelected(NotificationAlertKind.TASKS),
        planLimits = enableIfSelected(NotificationAlertKind.PLAN_LIMITS),
        subscriptionExpiry = enableIfSelected(NotificationAlertKind.SUBSCRIPTION_EXPIRY),
        updates = enableIfSelected(NotificationAlertKind.UPDATES),
        device = enableIfSelected(NotificationAlertKind.DEVICE),
    )
}

/** Applies a partial [NotificationsUpdate] onto this [NotificationChoices] for optimistic UI state. */
fun NotificationChoices.applying(update: NotificationsUpdate): NotificationChoices = copy(
    permission = update.permission ?: permission,
    turnEnded = update.turnEnded ?: turnEnded,
    errors = update.errors ?: errors,
    routines = update.routines ?: routines,
    onlyAway = update.onlyAway ?: onlyAway,
    details = update.details ?: details,
    muted = update.muted ?: muted,
    updates = update.updates ?: updates,
    planLimits = update.planLimits ?: planLimits,
    tasks = update.tasks ?: tasks,
    subscriptionExpiry = update.subscriptionExpiry ?: subscriptionExpiry,
    device = update.device ?: device,
)

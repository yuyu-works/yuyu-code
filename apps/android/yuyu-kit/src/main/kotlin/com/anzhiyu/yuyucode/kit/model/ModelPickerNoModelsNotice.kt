package com.anzhiyu.yuyucode.kit.model

/** What the model picker shows in the model area when an agent lists no selectable models. */
enum class ModelPickerNoModelsNotice {
    NONE,
    AGENT_MANAGED,
    UPDATE_HOST,
}

/** Minimum desktop host version that lists selectable models for OpenClaw. */
const val OPENCLAW_MODELS_MIN_HOST_VERSION: String = "0.2.19"

private val SEMVER_CORE_REGEX = Regex("""^[vV]?(\d+\.\d+\.\d+)(?:[-+].*)?$""")

/**
 * Returns true only when [hostVersion] is a known non-zero semver strictly older than [floor].
 * Null, blank, malformed, and `0.0.0` dev versions return false.
 */
fun isHostVersionKnownOlderThan(hostVersion: String?, floor: String): Boolean {
    val raw = hostVersion?.trim() ?: return false
    val core = SEMVER_CORE_REGEX.matchEntire(raw)?.groupValues?.get(1) ?: return false
    return FleetUpdateCoordinator.compareVersions(core, "0.0.0") > 0 &&
        FleetUpdateCoordinator.compareVersions(core, floor) < 0
}

/**
 * Resolves whether the model picker should show an explanation when no models are listed.
 * Never shows while loading, offline, signed out, when official sources are turned off,
 * when loading the list or session failed, or when selectable models exist.
 */
fun resolveModelPickerNoModelsNotice(
    hasModels: Boolean,
    loading: Boolean = false,
    isOnline: Boolean = true,
    signedOut: Boolean = false,
    officialDisabled: Boolean = false,
    loadFailed: Boolean = false,
    agentId: String,
    harnessId: String? = null,
    hostVersion: String?,
): ModelPickerNoModelsNotice {
    if (hasModels || loading || !isOnline || signedOut || officialDisabled || loadFailed) {
        return ModelPickerNoModelsNotice.NONE
    }
    val rawHarness = harnessId?.trim()?.takeIf { it.isNotEmpty() } ?: agentId
    val resolvedHarness = harnessOf(rawHarness)
    if (resolvedHarness.equals("openclaw", ignoreCase = true) &&
        isHostVersionKnownOlderThan(hostVersion, OPENCLAW_MODELS_MIN_HOST_VERSION)
    ) {
        return ModelPickerNoModelsNotice.UPDATE_HOST
    }
    return ModelPickerNoModelsNotice.AGENT_MANAGED
}

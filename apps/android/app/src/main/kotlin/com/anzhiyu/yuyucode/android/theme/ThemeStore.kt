package com.anzhiyu.yuyucode.android.theme

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.themeCacheErrorWords
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.addTheme
import com.anzhiyu.yuyucode.kit.client.addThemeZip
import com.anzhiyu.yuyucode.kit.client.hostThemes
import com.anzhiyu.yuyucode.kit.client.installMarketplaceTheme
import com.anzhiyu.yuyucode.kit.client.removeTheme
import com.anzhiyu.yuyucode.kit.client.replaceTheme
import com.anzhiyu.yuyucode.kit.client.themeAsset
import com.anzhiyu.yuyucode.kit.model.FailedPluginTheme
import com.anzhiyu.yuyucode.kit.model.FailedThemeEntry
import com.anzhiyu.yuyucode.kit.model.HostThemes
import com.anzhiyu.yuyucode.kit.model.InstalledTheme
import com.anzhiyu.yuyucode.kit.model.YuyuResolvedRadii
import com.anzhiyu.yuyucode.kit.model.YuyuResolvedTheme
import com.anzhiyu.yuyucode.kit.model.YuyuThemeCache
import com.anzhiyu.yuyucode.kit.model.YuyuThemeConstants
import com.anzhiyu.yuyucode.kit.model.YuyuThemeManifestParser
import com.anzhiyu.yuyucode.kit.model.YuyuThemeMode
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOptionValue
import com.anzhiyu.yuyucode.kit.model.YuyuThemeOptions
import com.anzhiyu.yuyucode.kit.model.YuyuThemePackageResult
import com.anzhiyu.yuyucode.kit.model.YuyuThemeParseResult
import com.anzhiyu.yuyucode.kit.model.YuyuThemePath
import com.anzhiyu.yuyucode.kit.model.YuyuThemeResolver
import com.anzhiyu.yuyucode.kit.model.YuyuThemeSelectionRecord
import com.anzhiyu.yuyucode.kit.model.MarketThemeSummary
import com.anzhiyu.yuyucode.kit.model.ThemeColorRGBA
import com.anzhiyu.yuyucode.kit.model.ThemeFileError
import com.anzhiyu.yuyucode.kit.model.ThemeInstallResponse
import com.anzhiyu.yuyucode.kit.model.ThemeLoadFailure
import com.anzhiyu.yuyucode.kit.model.ThemeMarketplaceSource
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import java.io.File
import java.util.Base64
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/**
 * Local typography preference on this device.
 * [Default] follows the active theme (or built-in system sans-serif UI + Frost UI Serif editorial
 * greetings + JetBrains Mono code), while explicit selections ([Serif] / [Monospace]) override UI,
 * prose, and heading typography across the app.
 */
enum class ThemeFontPreference(val key: String) {
    Default("default"),
    Serif("serif"),
    Monospace("mono");

    fun resolveBodyFontFamily(): FontFamily? = when (this) {
        Default -> null
        Serif -> YuyuSerifFont
        Monospace -> YuyuMonoFont
    }

    companion object {
        fun fromKey(key: String?): ThemeFontPreference =
            entries.firstOrNull { it.key == key } ?: Default
    }
}

/** Persistence abstraction for lightweight preferences (font preference and v1 migration). */
interface ThemePersistence {
    fun getString(key: String): String?
    fun putString(key: String, value: String?)
}

private class SharedPreferencesThemePersistence(context: Context) : ThemePersistence {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String?) {
        prefs.edit().apply {
            if (value == null) remove(key) else putString(key, value)
        }.apply()
    }

    companion object {
        private const val PREFS_NAME = "kettu_themes_store_v1"
    }
}

/** Details about a chosen theme that failed to load, powering the protected recovery banner. */
@Immutable
data class BrokenThemeNotice(
    val id: String,
    val name: String,
    val reason: String,
    val marketplace: ThemeMarketplaceSource? = null,
)

/** Immutable snapshot of the local theme package engine state on this Android device. */
@Immutable
data class ThemeStoreState(
    val selectedId: String = YuyuThemeConstants.BUILTIN_ID,
    val installed: List<InstalledTheme> = emptyList(),
    val failed: List<FailedThemeEntry> = emptyList(),
    val failedPlugins: List<FailedPluginTheme> = emptyList(),
    val activeSnapshot: InstalledTheme? = null,
    val brokenActiveTheme: BrokenThemeNotice? = null,
    val cachedAssets: Map<String, File> = emptyMap(),
    val loadingThemes: Boolean = false,
    val installingListingId: String? = null,
    val sourceHostId: String? = null,
    val sourceHostName: String? = null,
    val fontPreference: ThemeFontPreference = ThemeFontPreference.Default,
    val optionValuesByTheme: Map<String, Map<String, YuyuThemeOptionValue>> = emptyMap(),
    val generation: Int = 0,
) {
    /** Currently active installed theme, or `null` when built-in Kettu is active or broken. */
    val activeInstalledTheme: InstalledTheme?
        get() {
            if (selectedId == YuyuThemeConstants.BUILTIN_ID || brokenActiveTheme != null) return null
            installed.firstOrNull { it.id == selectedId }?.let { return it }
            val snapshot = activeSnapshot
            if (snapshot != null && snapshot.id == selectedId) return snapshot
            return null
        }

    /** Human-readable name of the active theme (`"Kettu"` when built-in or broken). */
    val activeThemeName: String
        get() = activeInstalledTheme?.theme?.name ?: YuyuBrand.shownName(YuyuStrings.isChinese())

    val isDefaultTheme: Boolean
        get() = activeInstalledTheme == null

    val isBuiltin: Boolean
        get() = selectedId == YuyuThemeConstants.BUILTIN_ID

    /** Color mode pinned by an active single-mode theme, or `null` for dual-mode or built-in Kettu. */
    val pinnedMode: YuyuThemeMode?
        get() = activeInstalledTheme?.theme?.pinnedMode

    /** Finds an installed theme originating from Marketplace listing [listingId]. */
    fun installedForListing(listingId: String): InstalledTheme? =
        installed.firstOrNull { it.marketplace?.listingId == listingId }

    /** Returns persisted option overrides for [themeId], or an empty map when defaults apply. */
    fun optionValuesFor(themeId: String): Map<String, YuyuThemeOptionValue> =
        optionValuesByTheme[themeId].orEmpty()

    /** Resolves complete mapped theme tokens, radii, fonts, backgrounds, and sounds for [isDark]. */
    fun resolveTheme(
        isDark: Boolean,
        reduceTransparency: Boolean = false,
        reduceMotion: Boolean = false,
    ): YuyuResolvedTheme {
        val active = activeInstalledTheme
        return YuyuThemeResolver.resolve(
            installed = active,
            mode = if (isDark) YuyuThemeMode.DARK else YuyuThemeMode.LIGHT,
            reduceTransparency = reduceTransparency,
            reduceMotion = reduceMotion,
            optionValues = active?.let { optionValuesFor(it.id) }.orEmpty(),
        )
    }

    /** Resolves the effective [YuyuColors] palette for light or dark mode. */
    fun resolveColors(isDark: Boolean): YuyuColors {
        val base = if (isDark) DarkYuyuColors else LightYuyuColors
        val active = activeInstalledTheme ?: return base
        val resolved = resolveTheme(isDark = isDark)
        return base.withThemeOverrides(resolved.colors)
    }

    /** Resolves clamped radii for the active theme, or built-in radii when omitted. */
    fun resolveRadii(isDark: Boolean): YuyuResolvedRadii =
        resolveTheme(isDark = isDark).radii
}

/**
 * Manages Kettu theme packages on this Android device:
 * - Stores each device's chosen theme ID independently (`kettu` or an installed theme ID).
 * - Persists a disk-backed offline cache ([YuyuThemeCache]) of the chosen theme snapshot and
 *   mapped package assets (backgrounds, `.ttf`/`.otf` fonts, notification sounds) so the theme
 *   applies cleanly offline and on cold launch before any host connects.
 * - Syncs installed themes via `themes.get` / `themes.changed`, fetches assets via `themes.asset`,
 *   installs Marketplace themes via `themes.installMarketplace`, and imports `.json` / `.zip` files.
 * - Recovers cleanly to the built-in Kettu palette when a chosen theme fails to load.
 */
class ThemeStore(
    private val persistence: ThemePersistence,
    private val cache: YuyuThemeCache? = null,
    val soundManager: ThemeSoundManager = ThemeSoundManager(),
    ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val ioScope = CoroutineScope(SupervisorJob() + ioDispatcher)
    @Volatile
    private var assetSyncJob: Job? = null
    private val assetCacheEpoch = AtomicLong(0L)
    private val _state: MutableStateFlow<ThemeStoreState>

    val state: StateFlow<ThemeStoreState>
        get() = _state.asStateFlow()

    init {
        val savedFont = ThemeFontPreference.fromKey(persistence.getString(KEY_FONT_PREF))
        val savedOptions = loadPersistedOptionValues()
        if (cache != null) {
            var loaded = cache.load()
            // One-time migration from v1 SharedPreferences storage when the disk cache is empty.
            val diskCache = cache
            if (loaded.selection.selectedId == YuyuThemeConstants.BUILTIN_ID) {
                val legacyId = persistence.getString(KEY_SELECTED_ID)
                if (!legacyId.isNullOrBlank() && legacyId != YuyuThemeConstants.BUILTIN_ID) {
                    val legacyHostName = persistence.getString(KEY_SOURCE_HOST_NAME)
                    val legacyInstalled = persistence.getString(KEY_INSTALLED_CACHE)?.let { raw ->
                        runCatching { ThemeJson.decodeFromString<List<InstalledTheme>>(raw) }.getOrNull()
                    } ?: emptyList()
                    val nextSelection = YuyuThemeSelectionRecord(
                        selectedId = legacyId,
                        sourceHostName = legacyHostName,
                        updatedAt = System.currentTimeMillis(),
                    )
                    val nextHostThemes = if (loaded.hostThemes.installed.isEmpty() && legacyInstalled.isNotEmpty()) {
                        HostThemes(installed = legacyInstalled).also {
                            runCatching { diskCache.saveHostThemes(it) }
                        }
                    } else {
                        loaded.hostThemes
                    }
                    val active = nextHostThemes.installed.firstOrNull { it.id == legacyId }
                    if (active != null) {
                        runCatching { diskCache.saveThemeSnapshot(active) }
                    }
                    runCatching { diskCache.saveSelection(nextSelection) }
                    loaded = loaded.copy(
                        selection = nextSelection,
                        hostThemes = nextHostThemes,
                        activeSnapshot = active ?: loaded.activeSnapshot,
                    )
                }
            }

            val selectedId = loaded.selection.selectedId
            val cacheReason = loaded.cacheErrorCode?.let(::themeCacheErrorWords) ?: loaded.cacheError
            val broken = if (cacheReason != null && selectedId != YuyuThemeConstants.BUILTIN_ID) {
                BrokenThemeNotice(
                    id = selectedId,
                    name = selectedId,
                    reason = cacheReason,
                    marketplace = null,
                )
            } else {
                null
            }
            val initialActive = if (broken == null) loaded.resolvedActiveTheme else null
            if (initialActive != null) {
                val storedRevision = runCatching { diskCache.assetRevision(initialActive.id) }.getOrNull()
                if (storedRevision != null && storedRevision != YuyuThemeCache.revisionFor(initialActive)) {
                    runCatching { diskCache.clearAssets(initialActive.id) }
                }
            }
            val initialAssets = if (initialActive != null) {
                diskCache.cachedAssets(initialActive.id, initialActive.theme.androidApplicableAssetPaths())
            } else {
                emptyMap()
            }
            _state = MutableStateFlow(
                ThemeStoreState(
                    selectedId = selectedId,
                    installed = loaded.hostThemes.installed,
                    failed = loaded.hostThemes.failed,
                    failedPlugins = loaded.hostThemes.failedPlugins,
                    activeSnapshot = loaded.activeSnapshot,
                    brokenActiveTheme = broken,
                    cachedAssets = initialAssets,
                    sourceHostId = loaded.selection.sourceHostId,
                    sourceHostName = loaded.selection.sourceHostName,
                    fontPreference = savedFont,
                    optionValuesByTheme = savedOptions,
                ),
            )
            applyAudioForCurrentState()
        } else {
            // Pure in-memory persistence mode (used by lightweight JVM unit tests without disk).
            val savedId = persistence.getString(KEY_SELECTED_ID) ?: YuyuThemeConstants.BUILTIN_ID
            val savedHostName = persistence.getString(KEY_SOURCE_HOST_NAME)
            val cachedInstalled = persistence.getString(KEY_INSTALLED_CACHE)?.let { raw ->
                runCatching { ThemeJson.decodeFromString<List<InstalledTheme>>(raw) }.getOrNull()
            } ?: emptyList()
            val effectiveId = if (savedId == YuyuThemeConstants.BUILTIN_ID || cachedInstalled.any { it.id == savedId }) {
                savedId
            } else {
                YuyuThemeConstants.BUILTIN_ID
            }
            _state = MutableStateFlow(
                ThemeStoreState(
                    selectedId = effectiveId,
                    installed = cachedInstalled,
                    activeSnapshot = cachedInstalled.firstOrNull { it.id == effectiveId },
                    sourceHostName = savedHostName,
                    fontPreference = savedFont,
                    optionValuesByTheme = savedOptions,
                ),
            )
        }
    }

    /**
     * Resolves which computer stores and fetches themes: the selected computer filter if online,
     * otherwise the first online computer owned by this user, otherwise any online computer.
     */
    fun targetHost(app: AppModel): HostModel? {
        val hosts = app.state.value.hosts
        val filterId = app.state.value.hostFilter
        if (filterId != null) {
            val preferred = hosts.firstOrNull { it.id == filterId && it.state.value.linkVisual == HostLinkVisual.Online }
            if (preferred != null) return preferred
        }
        return hosts.firstOrNull { it.state.value.linkVisual == HostLinkVisual.Online }
    }

    private val refreshSequence = AtomicLong()
    private val installSequence = AtomicLong()

    /** Fetches installed themes from [host], updates the offline cache, and syncs active assets. */
    suspend fun refresh(host: HostModel?, isCurrent: () -> Boolean = { true }) {
        if (host == null || !host.isOnline) return
        val request = refreshSequence.incrementAndGet()
        _state.update { it.copy(loadingThemes = true) }
        try {
            val result = host.client.hostThemes()
            if (!isCurrent()) return
            applyHostThemesSnapshot(result, hostId = host.id, hostName = host.state.value.name)
            assetSyncJob?.cancel()
            fetchMissingAssetsForActiveTheme(host, isCurrent)
        } catch (_: Throwable) {
            currentCoroutineContext().ensureActive()
            // Older hosts without `themes.get` keep the local offline cache intact.
        } finally {
            if (request == refreshSequence.get()) _state.update { it.copy(loadingThemes = false) }
        }
    }

    /** Applies a live `themes.changed` push event from [host] and downloads missing assets. */
    fun receive(themes: HostThemes, host: HostModel) {
        applyHostThemesSnapshot(themes, hostId = host.id, hostName = host.state.value.name)
        syncActiveAssetsInBackground(host)
    }

    /** Applies a newly received [HostThemes] snapshot (from `themes.get` or `themes.changed`). */
    fun applyHostThemesSnapshot(
        themes: HostThemes,
        hostId: String? = _state.value.sourceHostId,
        hostName: String? = _state.value.sourceHostName,
    ) {
        val installed = themes.installed
        val failed = themes.failed
        val failedPlugins = themes.failedPlugins
        val current = _state.value
        val currentSelected = current.selectedId
        val previousById = current.installed.associateBy { it.id }
        val previousFailedIds = buildSet {
            current.failed.forEach { add(it.id) }
            current.failedPlugins.forEach { add(it.id) }
        }

        // Invalidate cached assets for any installed theme whose version/revision changed or that
        // recovered from a failed state before persisting the updated host snapshot.
        var invalidatedActiveOrCached = false
        val diskCache = cache
        if (diskCache != null) {
            for (nextTheme in installed) {
                val previousTheme = previousById[nextTheme.id]
                    ?: current.activeSnapshot?.takeIf { it.id == nextTheme.id }
                val recoveredFromFailure = nextTheme.id in previousFailedIds
                val invalidated = if (recoveredFromFailure) {
                    val removed = runCatching { diskCache.clearAssets(nextTheme.id) }.getOrDefault(false)
                    if (nextTheme.id != currentSelected) {
                        runCatching { diskCache.removePackage(nextTheme.id) }
                    }
                    removed || nextTheme.id == currentSelected
                } else {
                    val hadAssets = runCatching { diskCache.hasCachedAssets(nextTheme.id) }.getOrDefault(false)
                    val changed = runCatching {
                        diskCache.invalidateAssetsIfChanged(nextTheme, previous = previousTheme)
                    }.getOrDefault(false)
                    if (changed && nextTheme.id != currentSelected) {
                        runCatching { diskCache.removePackage(nextTheme.id) }
                    }
                    changed && (hadAssets || nextTheme.id == currentSelected)
                }
                if (invalidated) {
                    invalidatedActiveOrCached = true
                }
            }
        }
        if (invalidatedActiveOrCached) {
            assetCacheEpoch.incrementAndGet()
            assetSyncJob?.cancel()
            ThemeBackgroundImageCache.clear()
            ThemeFontLoader.clear()
        }

        persistHostThemes(themes)
        if (!hostName.isNullOrBlank()) {
            persistence.putString(KEY_SOURCE_HOST_NAME, hostName)
        }

        var nextSelected = currentSelected
        var nextSnapshot = current.activeSnapshot
        var nextBroken: BrokenThemeNotice? = null

        if (currentSelected != YuyuThemeConstants.BUILTIN_ID) {
            val matched = installed.firstOrNull { it.id == currentSelected }
            if (matched != null) {
                nextSnapshot = matched
                runCatching { cache?.saveThemeSnapshot(matched) }
            } else {
                val failedEntry = failed.firstOrNull { it.id == currentSelected }
                val failedPlugin = failedPlugins.firstOrNull { it.id == currentSelected }
                when {
                    failedEntry != null -> {
                        nextBroken = BrokenThemeNotice(
                            id = failedEntry.id,
                            name = current.activeSnapshot?.theme?.name ?: failedEntry.id,
                            reason = describeLoadFailure(failedEntry.failure),
                            marketplace = failedEntry.marketplace ?: current.activeSnapshot?.marketplace,
                        )
                    }
                    failedPlugin != null -> {
                        nextBroken = BrokenThemeNotice(
                            id = failedPlugin.id,
                            name = current.activeSnapshot?.theme?.name ?: failedPlugin.id,
                            reason = describeLoadFailure(failedPlugin.failure),
                            marketplace = null,
                        )
                    }
                    else -> {
                        // Theme was removed from this computer: fall back cleanly to built-in Kettu.
                        nextSelected = YuyuThemeConstants.BUILTIN_ID
                        nextSnapshot = null
                        persistSelection(nextSelected, hostId ?: current.sourceHostId, hostName ?: current.sourceHostName)
                    }
                }
            }
        }

        // Prune orphaned cached package folders while keeping the active snapshot intact.
        val keepIds = installed.map { it.id }.toMutableSet()
        if (nextSelected != YuyuThemeConstants.BUILTIN_ID) keepIds.add(nextSelected)
        runCatching { cache?.prunePackages(keepIds) }
        if (nextSelected == YuyuThemeConstants.BUILTIN_ID && currentSelected != YuyuThemeConstants.BUILTIN_ID) {
            assetCacheEpoch.incrementAndGet()
            assetSyncJob?.cancel()
            ThemeBackgroundImageCache.clear()
            ThemeFontLoader.clear()
        }

        val activeForAssets = if (nextBroken == null && nextSelected != YuyuThemeConstants.BUILTIN_ID) {
            installed.firstOrNull { it.id == nextSelected } ?: nextSnapshot
        } else {
            null
        }
        val nextAssets = loadCachedAssetsFor(activeForAssets)

        _state.update { cur ->
            cur.copy(
                selectedId = nextSelected,
                installed = installed,
                failed = failed,
                failedPlugins = failedPlugins,
                activeSnapshot = nextSnapshot,
                brokenActiveTheme = nextBroken,
                cachedAssets = nextAssets,
                sourceHostId = hostId ?: cur.sourceHostId,
                sourceHostName = hostName ?: cur.sourceHostName,
                generation = cur.generation + 1,
            )
        }
        applyAudioForCurrentState()
    }

    /** Selects a theme locally on this device (`kettu` or an installed theme ID) and updates UI immediately. */
    fun select(id: String, host: HostModel? = null) = select(id, host, syncInBackground = true)

    private fun select(id: String, host: HostModel?, syncInBackground: Boolean) {
        val cur = _state.value
        if (id == YuyuThemeConstants.BUILTIN_ID) {
            assetCacheEpoch.incrementAndGet()
            assetSyncJob?.cancel()
            persistSelection(YuyuThemeConstants.BUILTIN_ID, cur.sourceHostId, cur.sourceHostName)
            _state.update {
                it.copy(
                    selectedId = YuyuThemeConstants.BUILTIN_ID,
                    activeSnapshot = null,
                    brokenActiveTheme = null,
                    cachedAssets = emptyMap(),
                    generation = it.generation + 1,
                )
            }
            soundManager.clear()
            return
        }

        val match = cur.installed.firstOrNull { it.id == id }
            ?: cur.activeSnapshot?.takeIf { it.id == id }
        if (match == null) {
            select(YuyuThemeConstants.BUILTIN_ID)
            return
        }
        if (match.id != cur.selectedId) {
            assetSyncJob?.cancel()
        }
        val diskCache = cache
        if (diskCache != null) {
            val invalidated = runCatching { diskCache.invalidateAssetsIfChanged(match) }.getOrDefault(false)
            if (invalidated) {
                assetCacheEpoch.incrementAndGet()
                assetSyncJob?.cancel()
                ThemeBackgroundImageCache.clear()
                ThemeFontLoader.clear()
            }
            runCatching { diskCache.saveThemeSnapshot(match) }
        }
        val nextHostId = host?.id ?: cur.sourceHostId
        val nextHostName = host?.state?.value?.name ?: cur.sourceHostName
        persistSelection(match.id, nextHostId, nextHostName)
        val cached = loadCachedAssetsFor(match)
        _state.update {
            it.copy(
                selectedId = match.id,
                activeSnapshot = match,
                brokenActiveTheme = null,
                cachedAssets = cached,
                sourceHostId = nextHostId,
                sourceHostName = nextHostName,
                generation = it.generation + 1,
            )
        }
        applyAudioForCurrentState()
        if (syncInBackground && host != null && host.isOnline) {
            syncActiveAssetsInBackground(host)
        }
    }

    /** Resets the local device theme back to built-in Kettu. */
    fun resetToDefault() {
        select(YuyuThemeConstants.BUILTIN_ID)
    }

    /** Sets the local reading font preference and persists it across restarts. */
    fun setFontPreference(preference: ThemeFontPreference) {
        persistence.putString(KEY_FONT_PREF, preference.key)
        _state.update { it.copy(fontPreference = preference, generation = it.generation + 1) }
    }

    /** Updates one declarative theme option value for [themeId], persists it, and applies immediately. */
    fun setThemeOption(themeId: String, optionId: String, value: YuyuThemeOptionValue) {
        if (themeId.isBlank() || optionId.isBlank()) return
        val nextAll = LinkedHashMap(_state.value.optionValuesByTheme)
        val nextForTheme = LinkedHashMap(nextAll[themeId].orEmpty())
        nextForTheme[optionId] = value
        nextAll[themeId] = nextForTheme.toMap()
        val immutable = nextAll.toMap()
        persistOptionValues(immutable)
        _state.update { cur ->
            cur.copy(
                optionValuesByTheme = immutable,
                generation = cur.generation + 1,
            )
        }
        if (_state.value.selectedId == themeId) {
            applyAudioForCurrentState()
        }
    }

    /** Resets all persisted declarative option overrides for [themeId] back to their theme defaults. */
    fun resetThemeOptions(themeId: String) {
        if (themeId !in _state.value.optionValuesByTheme) return
        val nextAll = LinkedHashMap(_state.value.optionValuesByTheme).apply { remove(themeId) }.toMap()
        persistOptionValues(nextAll)
        _state.update { cur ->
            cur.copy(
                optionValuesByTheme = nextAll,
                generation = cur.generation + 1,
            )
        }
        if (_state.value.selectedId == themeId) {
            applyAudioForCurrentState()
        }
    }

    /** Installs or updates a Marketplace theme package on [host] (`themes.installMarketplace`). */
    suspend fun installMarketplace(
        listingId: String,
        host: HostModel,
        update: Boolean = false,
        use: Boolean = true,
        isCurrent: (() -> Boolean)? = null,
    ): ThemeInstallResponse {
        val current = isCurrent ?: { true }
        val request = installSequence.incrementAndGet()
        _state.update { it.copy(installingListingId = listingId) }
        return try {
            val response = host.client.installMarketplaceTheme(
                listingId = listingId,
                update = update,
                use = use,
            )
            if (current() && response.status == "installed" && !response.id.isNullOrBlank()) {
                val installedId = response.id!!
                invalidateCachedAssets(installedId)
                refresh(host, current)
                if (!current()) return response
                val shouldActivate = use || response.show == true
                if (shouldActivate) {
                    select(installedId, host, syncInBackground = isCurrent == null)
                    // Keep any missing assets in the batch coroutine, including after activation.
                    if (isCurrent != null && current()) fetchMissingAssetsForActiveTheme(host, current)
                }
            }
            response
        } finally {
            if (request == installSequence.get()) _state.update { it.copy(installingListingId = null) }
        }
    }

    /** Installs a `.json` theme file onto [host] (`themes.add`). */
    suspend fun installFile(
        fileName: String,
        text: String,
        host: HostModel,
        activate: Boolean = true,
    ): ThemeInstallResponse {
        val parsed = YuyuThemeManifestParser.parseManifest(text, fileName = fileName)
        if (parsed is YuyuThemeParseResult.Error) {
            return ThemeInstallResponse(status = "failed", file = fileName, error = parsed.error)
        }
        val response = host.client.addTheme(file = fileName, text = text)
        if (response.status == "installed" && !response.id.isNullOrBlank()) {
            val installedId = response.id!!
            invalidateCachedAssets(installedId)
            refresh(host)
            if (activate) {
                select(installedId, host = host)
            }
        }
        return response
    }

    /** Installs either a `.json` manifest or a format 2 `.zip` theme package onto [host] (`themes.add`). */
    suspend fun installPackageBytes(
        fileName: String,
        bytes: ByteArray,
        host: HostModel,
        activate: Boolean = true,
    ): ThemeInstallResponse {
        val isZip = fileName.endsWith(".zip", ignoreCase = true) ||
            (bytes.size >= 4 && bytes[0] == 0x50.toByte() && bytes[1] == 0x4B.toByte())
        if (!isZip) {
            if (bytes.size > YuyuThemeConstants.MAX_BYTES) {
                return ThemeInstallResponse(
                    status = "failed",
                    file = fileName,
                    error = ThemeFileError("too-large", file = fileName, line = 1),
                )
            }
            val text = YuyuThemePath.decodeUtf8Strict(bytes)
                ?: return ThemeInstallResponse(
                    status = "failed",
                    file = fileName,
                    error = ThemeFileError("not-json", file = fileName, line = 1),
                )
            return installFile(fileName = fileName, text = text, host = host, activate = activate)
        }

        if (bytes.size > YuyuThemeConstants.MAX_PACKAGE_BYTES) {
            return ThemeInstallResponse(
                status = "failed",
                file = fileName,
                error = ThemeFileError("too-large", file = fileName, line = 1),
            )
        }
        val (files, extractErr) = withContext(Dispatchers.Default) {
            YuyuThemeManifestParser.extractZipPackage(bytes)
        }
        if (extractErr != null || files == null) {
            return ThemeInstallResponse(
                status = "failed",
                file = fileName,
                error = extractErr ?: ThemeFileError("not-package", file = fileName, line = 1),
            )
        }
        val checked = withContext(Dispatchers.Default) {
            YuyuThemeManifestParser.validatePackage(files)
        }
        if (checked is YuyuThemePackageResult.Error) {
            return ThemeInstallResponse(status = "failed", file = fileName, error = checked.error)
        }

        val encoded = withContext(Dispatchers.Default) {
            Base64.getEncoder().encodeToString(bytes)
        }
        val response = host.client.addThemeZip(file = fileName, zipBase64 = encoded)
        if (response.status == "installed" && !response.id.isNullOrBlank()) {
            // Seed offline cache immediately with extracted applicable assets before host roundtrip.
            val installedId = response.id!!
            invalidateCachedAssets(installedId)
            val diskCache = cache
            if (diskCache != null) {
                val byPath = files.associate { it.path to it.data }
                val okPkg = (checked as YuyuThemePackageResult.Ok).pkg
                for (assetPath in okPkg.theme.androidApplicableAssetPaths()) {
                    val data = byPath[assetPath] ?: continue
                    runCatching { diskCache.saveAsset(data, installedId, assetPath) }
                }
            }
            refresh(host)
            if (activate) {
                select(installedId, host = host)
            }
        }
        return response
    }

    /** Confirms replacing an existing theme after `themes.add` or `themes.installMarketplace` returned `conflict`. */
    suspend fun replaceConflict(
        token: String,
        host: HostModel,
        activate: Boolean = true,
    ): ThemeInstallResponse {
        val response = host.client.replaceTheme(token = token)
        if (response.status == "installed" && !response.id.isNullOrBlank()) {
            val installedId = response.id!!
            invalidateCachedAssets(installedId)
            refresh(host)
            if (activate) {
                select(installedId, host = host)
            }
        }
        return response
    }

    /** Removes an installed theme from [host] (`themes.remove`) and falls back to Kettu if selected. */
    suspend fun remove(theme: InstalledTheme, host: HostModel) {
        host.client.removeTheme(id = theme.id)
        val remaining = _state.value.installed.filterNot { it.id == theme.id }
        val nextHostThemes = HostThemes(
            installed = remaining,
            failed = _state.value.failed.filterNot { it.id == theme.id },
            failedPlugins = _state.value.failedPlugins,
        )
        persistHostThemes(nextHostThemes)
        val wasSelected = _state.value.selectedId == theme.id
        assetCacheEpoch.incrementAndGet()
        if (wasSelected) {
            assetSyncJob?.cancel()
        }
        runCatching { cache?.removePackage(theme.id) }
        ThemeBackgroundImageCache.clear()
        ThemeFontLoader.clear()

        val nextSelected = if (wasSelected) YuyuThemeConstants.BUILTIN_ID else _state.value.selectedId
        if (wasSelected) {
            persistSelection(nextSelected, _state.value.sourceHostId, _state.value.sourceHostName)
            soundManager.clear()
        }
        val nextOptions = if (theme.id in _state.value.optionValuesByTheme) {
            LinkedHashMap(_state.value.optionValuesByTheme).apply { remove(theme.id) }.toMap().also {
                persistOptionValues(it)
            }
        } else {
            _state.value.optionValuesByTheme
        }
        _state.update { cur ->
            cur.copy(
                selectedId = nextSelected,
                installed = remaining,
                failed = nextHostThemes.failed,
                activeSnapshot = if (wasSelected) null else cur.activeSnapshot,
                brokenActiveTheme = if (cur.brokenActiveTheme?.id == theme.id) null else cur.brokenActiveTheme,
                cachedAssets = if (wasSelected) emptyMap() else cur.cachedAssets,
                optionValuesByTheme = nextOptions,
                generation = cur.generation + 1,
            )
        }
    }

    /**
     * Invalidates cached assets for [themeId] on disk and in memory so the next refresh or
     * selection downloads fresh package assets from the host.
     */
    internal fun invalidateCachedAssets(themeId: String) {
        assetCacheEpoch.incrementAndGet()
        assetSyncJob?.cancel()
        runCatching { cache?.clearAssets(themeId) }
        ThemeBackgroundImageCache.clear()
        ThemeFontLoader.clear()
        if (_state.value.selectedId == themeId) {
            _state.update { cur ->
                if (cur.selectedId != themeId) {
                    cur
                } else {
                    cur.copy(
                        cachedAssets = emptyMap(),
                        generation = cur.generation + 1,
                    )
                }
            }
            soundManager.clear()
        }
    }

    private fun syncActiveAssetsInBackground(host: HostModel) {
        assetSyncJob?.cancel()
        assetSyncJob = ioScope.launch {
            fetchMissingAssetsForActiveTheme(host)
        }
    }

    /** Downloads any missing applicable assets (backgrounds, fonts, sounds) for the active theme. */
    suspend fun fetchMissingAssetsForActiveTheme(host: HostModel, isCurrent: () -> Boolean = { true }) {
        val diskCache = cache ?: return
        if (!host.isOnline) return
        val active = _state.value.activeInstalledTheme ?: return
        val requiredPaths = active.theme.androidApplicableAssetPaths()
        if (requiredPaths.isEmpty()) return

        val startEpoch = assetCacheEpoch.get()
        val expectedRevision = YuyuThemeCache.revisionFor(active)
        val existing = diskCache.cachedAssets(active.id, requiredPaths).toMutableMap()
        var downloadedAny = false
        for (assetPath in requiredPaths) {
            currentCoroutineContext().ensureActive()
            if (!isCurrent()) return
            if (assetCacheEpoch.get() != startEpoch || _state.value.selectedId != active.id) return
            if (assetPath in existing) continue
            val classified = YuyuThemePath.classifyAsset(assetPath) ?: continue
            val payload = runCatching { host.client.themeAsset(active.id, assetPath) }.getOrNull()
            currentCoroutineContext().ensureActive()
            if (!isCurrent()) return
            if (payload == null) continue
            if (assetCacheEpoch.get() != startEpoch || _state.value.selectedId != active.id) return
            val bytes = payload.decodedBytes() ?: continue
            if (bytes.size > YuyuThemePath.maxBytes(classified.first)) continue
            if (!YuyuThemePath.validAssetMagic(classified.first, classified.second, bytes)) continue
            val saved = runCatching {
                diskCache.saveAsset(bytes, active.id, assetPath, revision = expectedRevision)
            }.getOrNull() ?: continue
            existing[assetPath] = saved
            downloadedAny = true
        }
        if (downloadedAny && isCurrent() && assetCacheEpoch.get() == startEpoch && _state.value.selectedId == active.id) {
            ThemeBackgroundImageCache.clear()
            ThemeFontLoader.clear()
            _state.update { cur ->
                if (cur.selectedId != active.id || assetCacheEpoch.get() != startEpoch) {
                    cur
                } else {
                    cur.copy(
                        cachedAssets = existing.toMap(),
                        generation = cur.generation + 1,
                    )
                }
            }
            applyAudioForCurrentState()
        }
    }

    private fun loadCachedAssetsFor(theme: InstalledTheme?): Map<String, File> {
        if (theme == null || cache == null) return emptyMap()
        return cache.cachedAssets(theme.id, theme.theme.androidApplicableAssetPaths())
    }

    private fun applyAudioForCurrentState() {
        val snap = _state.value
        val active = snap.activeInstalledTheme
        if (active == null) {
            soundManager.clear()
            return
        }
        val resolved = snap.resolveTheme(isDark = false)
        soundManager.apply(
            themeId = active.id,
            sounds = resolved.sounds,
            cachedAssets = snap.cachedAssets,
        )
    }

    private fun persistSelection(id: String, hostId: String?, hostName: String?) {
        persistence.putString(KEY_SELECTED_ID, id)
        if (!hostName.isNullOrBlank()) {
            persistence.putString(KEY_SOURCE_HOST_NAME, hostName)
        }
        runCatching {
            cache?.saveSelection(
                YuyuThemeSelectionRecord(
                    selectedId = id,
                    sourceHostId = hostId,
                    sourceHostName = hostName,
                    updatedAt = System.currentTimeMillis(),
                ),
            )
        }
    }

    private fun persistHostThemes(themes: HostThemes) {
        val encoded = runCatching { ThemeJson.encodeToString(themes.installed) }.getOrNull()
        persistence.putString(KEY_INSTALLED_CACHE, encoded)
        runCatching { cache?.saveHostThemes(themes) }
    }

    private fun loadPersistedOptionValues(): Map<String, Map<String, YuyuThemeOptionValue>> {
        val raw = persistence.getString(KEY_THEME_OPTIONS) ?: return emptyMap()
        return runCatching {
            ThemeJson.decodeFromString<Map<String, Map<String, YuyuThemeOptionValue>>>(raw)
        }.getOrDefault(emptyMap())
    }

    private fun persistOptionValues(values: Map<String, Map<String, YuyuThemeOptionValue>>) {
        if (values.isEmpty()) {
            persistence.putString(KEY_THEME_OPTIONS, null)
            return
        }
        val encoded = runCatching { ThemeJson.encodeToString(values) }.getOrNull()
        persistence.putString(KEY_THEME_OPTIONS, encoded)
    }

    companion object {
        private val ThemeJson = Json {
            ignoreUnknownKeys = true
            encodeDefaults = false
        }
        private const val KEY_SELECTED_ID = "kettu.theme.selectedId.v1"
        private const val KEY_INSTALLED_CACHE = "kettu.theme.installedCache.v1"
        private const val KEY_SOURCE_HOST_NAME = "kettu.theme.sourceHostName.v1"
        private const val KEY_FONT_PREF = "kettu.theme.fontPref.v1"
        private const val KEY_THEME_OPTIONS = "kettu.theme.options.v1"

        @Volatile
        private var instance: ThemeStore? = null

        /** Returns the app-wide singleton [ThemeStore] backed by disk cache and SharedPreferences. */
        fun getInstance(context: Context): ThemeStore =
            instance ?: synchronized(this) {
                val appContext = context.applicationContext
                instance ?: ThemeStore(
                    persistence = SharedPreferencesThemePersistence(appContext),
                    cache = YuyuThemeCache(File(appContext.filesDir, "themes_cache")),
                    soundManager = ThemeSoundManager(appContext),
                ).also {
                    instance = it
                }
            }

        /** Formats a user-facing description for a [ThemeLoadFailure] or [ThemeFileError]. */
        fun describeLoadFailure(failure: ThemeLoadFailure): String = when (failure.code) {
            "missing" -> YuyuStrings.t("The theme files are missing on your computer.")
            "unreadable" -> YuyuStrings.t("The theme files could not be read.")
            "invalid" -> failure.error?.let { describeThemeError(it) }
                ?: YuyuStrings.t("The theme package failed validation.")
            else -> YuyuStrings.t("The theme could not be loaded.")
        }

        fun describeThemeError(error: ThemeFileError): String = when (error.code) {
            "too-large", "file-too-large" -> YuyuStrings.t("This theme package exceeds the size limit.")
            "not-json" -> YuyuStrings.t("theme.json is not valid JSON.")
            "not-theme", "not-package" -> YuyuStrings.t("This file is not a valid Kettu theme package.")
            "newer-format" -> YuyuStrings.t("This theme needs a newer version of Kettu.")
            "reserved-name" -> YuyuStrings.t("The theme name \"Kettu\" is reserved.")
            "missing-variant" -> YuyuStrings.t("This theme is missing a required Light or Dark color palette.")
            "invalid-color" -> error.path?.let { YuyuStrings.tf("Invalid color at %@.", it) }
                ?: YuyuStrings.t("This theme contains an invalid color value.")
            "invalid-field" -> error.path?.let { YuyuStrings.tf("Invalid field at %@.", it) }
                ?: YuyuStrings.t("This theme contains an invalid field.")
            "unsafe-path", "disallowed-file" -> YuyuStrings.t("This theme package contains a disallowed file or path.")
            "invalid-font" -> YuyuStrings.t("This theme package contains an unsupported or invalid font file.")
            "unsafe-svg", "invalid-asset" -> YuyuStrings.t("This theme package contains an invalid or unsafe asset.")
            "missing-asset" -> error.asset?.let { YuyuStrings.tf("Missing referenced asset: %@", it) }
                ?: YuyuStrings.t("A referenced asset is missing from this theme package.")
            "unreachable" -> YuyuStrings.t("Could not reach the Kettu Marketplace. Check your connection and try again.")
            "cloud-off", "signed-out" -> YuyuStrings.t("Sign in to Kettu on your computer to install Marketplace themes.")
            "not-found", "taken-down" -> YuyuStrings.t("This theme listing is no longer available.")
            else -> error.code
        }
    }
}

/** CompositionLocal exposing the active [ThemeStore] throughout the Compose tree. */
val LocalThemeStore = staticCompositionLocalOf<ThemeStore?> { null }

/** CompositionLocal exposing the active [ThemeFontPreference]. */
val LocalFontPreference = staticCompositionLocalOf { ThemeFontPreference.Default }

/** Returns the active [ThemeStore] from composition or lazily initializes the singleton. */
@Composable
fun rememberThemeStore(): ThemeStore {
    val provided = LocalThemeStore.current
    if (provided != null) return provided
    val context = LocalContext.current
    return ThemeStore.getInstance(context)
}

/** Preview colors extracted for a built-in, installed, or Marketplace theme in one color mode. */
@Immutable
data class ThemePreviewColors(
    val bg: Color,
    val card: Color,
    val subtle: Color,
    val ink: Color,
    val line: Color,
    val accent: Color,
    val bar: Color,
    val edge: Color,
) {
    companion object {
        fun kettu(dark: Boolean): ThemePreviewColors = ThemePreviewColors(
            bg = if (dark) Color(0xFF141416) else Color(0xFFFFFFFF),
            card = if (dark) Color(0xFF212124) else Color(0xFFFFFFFF),
            subtle = if (dark) Color(0xFF2A2A2D) else Color(0xFFEEEEF0),
            ink = if (dark) Color.White.copy(alpha = 0.86f) else Color.Black.copy(alpha = 0.78f),
            line = if (dark) Color.White.copy(alpha = 0.17f) else Color.Black.copy(alpha = 0.13f),
            accent = Color(0xFFF2581B),
            bar = if (dark) Color(0xFF343438).copy(alpha = 0.90f) else Color.White.copy(alpha = 0.85f),
            edge = if (dark) Color.White.copy(alpha = 0.14f) else Color.Black.copy(alpha = 0.10f),
        )

        fun from(colors: Map<String, String>, dark: Boolean): ThemePreviewColors {
            val base = kettu(dark)
            fun pick(vararg keys: String): Color? {
                for (key in keys) {
                    val css = colors[key] ?: continue
                    val rgba = ThemeColorRGBA.parseOrGradientFallback(css) ?: continue
                    return rgba.toComposeColor()
                }
                return null
            }
            val bg = pick("bg-app") ?: base.bg
            val card = pick("bg-surface") ?: bg
            val subtle = pick("bg-subtle", "bg-sidebar") ?: base.subtle
            val ink = pick("text-primary") ?: base.ink
            val line = pick("border-default") ?: base.line
            val accent = pick("primary-from", "attention-dot", "attention", "control-on") ?: base.accent
            val bar = pick("bg-raised", "bg-surface") ?: base.bar
            val edge = pick("border-strong", "border-default") ?: base.edge
            return ThemePreviewColors(
                bg = bg,
                card = card,
                subtle = subtle,
                ink = ink,
                line = line,
                accent = accent,
                bar = bar,
                edge = edge,
            )
        }

        fun from(
            installed: InstalledTheme?,
            dark: Boolean,
            optionValues: Map<String, YuyuThemeOptionValue> = emptyMap(),
        ): ThemePreviewColors {
            if (installed == null) return kettu(dark)
            val mode = if (dark) YuyuThemeMode.DARK else YuyuThemeMode.LIGHT
            val effective = YuyuThemeOptions.applyOptions(installed.theme, optionValues)
            return from(effective.resolvedColors(mode), dark)
        }

        fun from(summary: MarketThemeSummary?, dark: Boolean): ThemePreviewColors {
            if (summary == null) return kettu(dark)
            val mode = if (dark) YuyuThemeMode.DARK else YuyuThemeMode.LIGHT
            return from(summary.previewColors(mode), dark)
        }
    }
}

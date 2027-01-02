import Foundation
import Testing

@testable import YuyuKit
@testable import YuyuP2P

@Suite("LaunchDeferral")
struct LaunchDeferralTests {
  @MainActor
  @Test func queuesBeforeFirstFrameAndFlushesInOrderOnce() {
    let deferral = LaunchDeferral()
    var order: [String] = []

    deferral.enqueue { order.append("own-relay") }
    deferral.enqueue { order.append("app-group") }
    deferral.enqueue { order.append("crash-reports") }

    #expect(!deferral.isFlushed)
    #expect(deferral.pendingCount == 3)
    #expect(order.isEmpty)

    deferral.markFirstFrameRendered()
    #expect(deferral.isFlushed)
    #expect(deferral.pendingCount == 0)
    #expect(order == ["own-relay", "app-group", "crash-reports"])

    // Calling markFirstFrameRendered again is a no-op; enqueuing after flush executes immediately.
    deferral.markFirstFrameRendered()
    deferral.enqueue { order.append("after-first-frame") }
    #expect(order == ["own-relay", "app-group", "crash-reports", "after-first-frame"])
  }

  @MainActor
  @Test func fallbackTimerFlushesForHeadlessOrBackgroundWakes() async throws {
    let deferral = LaunchDeferral()
    var ran = false
    deferral.enqueue { ran = true }
    deferral.armFallback(after: .milliseconds(25))
    #expect(!ran)

    for _ in 0..<40 where !ran {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(ran)
    #expect(deferral.isFlushed)
  }

  @Test func fontFilterExcludesInfoPlistFontsIncludingNerdFont() {
    let bundled = [
      "SymbolsNerdFontMono-Regular.ttf",
      "outfit-regular.ttf",
      "outfit-semibold.ttf",
      "FrostUISerif-Latin.ttf",
      "FrostUISerif-Latin-Italic.ttf",
      "JetBrainsMono-Latin.ttf",
    ]
    let infoPlist = [
      "SymbolsNerdFontMono-Regular.ttf",
      "outfit-regular.ttf",
      "outfit-semibold.ttf",
    ]

    let remaining = LaunchFontFilter.fontsToRegister(bundleFontNames: bundled, infoPlistFonts: infoPlist)
    #expect(remaining == ["FrostUISerif-Latin.ttf", "FrostUISerif-Latin-Italic.ttf", "JetBrainsMono-Latin.ttf"])

    // Handles path prefixes and case differences cleanly.
    let mixed = LaunchFontFilter.fontsToRegister(
      bundleFontNames: ["Fonts/SYMBOLSnerdfontmono-regular.ttf", "FrostUISerif-Latin.ttf"],
      infoPlistFonts: ["SymbolsNerdFontMono-Regular.ttf"]
    )
    #expect(mixed == ["FrostUISerif-Latin.ttf"])
  }

  @Test func fontDeferralDisabledWhenThemeOverridesFonts() {
    // Returning default launch defers extra bundled fonts off the main thread.
    #expect(
      LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: true, isBench: false, hasThemeFontOverrides: false))
    #expect(
      LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: false, isBench: true, hasThemeFontOverrides: false))

    // First run (Welcome uses Frost UI Serif) never defers.
    #expect(
      !LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: false, isBench: false, hasThemeFontOverrides: false))

    // Any active theme specifying custom/bundled font families (e.g. JetBrains Mono, Frost UI Serif)
    // registers bundled fonts before the first frame so scaledFonts never caches a system fallback.
    #expect(
      !LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: true, isBench: false, hasThemeFontOverrides: true))
    #expect(
      !LaunchFontFilter.shouldDeferExtraFonts(
        welcomeFinished: true, isBench: true, hasThemeFontOverrides: true))
  }

  @Test func themeBootPolicySkipsFullCatalogAndSoundWriteForDefaultTheme() throws {
    #expect(
      !ThemeBootPolicy.needsFullCatalogBeforeFirstFrame(
        selectedId: YuyuThemeConstants.builtinId, legacySelectedId: nil))
    #expect(
      !ThemeBootPolicy.needsFullCatalogBeforeFirstFrame(
        selectedId: YuyuThemeConstants.builtinId, legacySelectedId: YuyuThemeConstants.builtinId))
    #expect(
      ThemeBootPolicy.needsFullCatalogBeforeFirstFrame(
        selectedId: "custom-ocean", legacySelectedId: nil))
    #expect(
      ThemeBootPolicy.needsFullCatalogBeforeFirstFrame(
        selectedId: YuyuThemeConstants.builtinId, legacySelectedId: "legacy-theme"))

    #expect(!ThemeBootPolicy.needsSoundCleanupOnDisk(existingSnapshot: nil, hasStagedThemeFiles: false))
    #expect(
      !ThemeBootPolicy.needsSoundCleanupOnDisk(
        existingSnapshot: ThemeNotificationSoundsSnapshot(), hasStagedThemeFiles: false))
    #expect(
      ThemeBootPolicy.needsSoundCleanupOnDisk(
        existingSnapshot: ThemeNotificationSoundsSnapshot(), hasStagedThemeFiles: true))
    #expect(
      ThemeBootPolicy.needsSoundCleanupOnDisk(
        existingSnapshot: ThemeNotificationSoundsSnapshot(themeId: "custom-ocean", files: [:]),
        hasStagedThemeFiles: false))

    let dir = FileManager.default.temporaryDirectory.appending(path: "theme-boot-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = YuyuThemeCache(rootDirectory: dir)
    // Missing selection defaults to built-in without creating files.
    #expect(cache.loadSelection().selectedId == YuyuThemeConstants.builtinId)
    #expect(cache.loadHostThemes() == .empty)

    try cache.saveSelection(YuyuThemeSelectionRecord(selectedId: "custom-ocean", sourceHostId: "mac-1", updatedAt: 42))
    let loaded = cache.loadSelection()
    #expect(loaded.selectedId == "custom-ocean")
    #expect(loaded.sourceHostId == "mac-1")
  }

  @Test func peerSystemConstructsWithoutEagerPreload() async {
    let system = LibDataChannelPeerSystem { ["stun:example.invalid:3478"] }
    #expect(await system.stunServers() == ["stun:example.invalid:3478"])
  }
}

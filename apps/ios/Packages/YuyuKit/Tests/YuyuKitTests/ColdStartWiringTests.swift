import Foundation
import Testing

@Suite("ColdStartWiring")
struct ColdStartWiringTests {
  private static func iosRoot() -> URL {
    URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
  }

  private static func read(_ relativePath: String) throws -> String {
    try String(contentsOf: iosRoot().appending(path: relativePath), encoding: .utf8)
  }

  @Test func accountChangeReloadsStillConnectedHostsAndPurgesOldCacheAfterReset() throws {
    let appModel = try Self.read("YuyuCode/App/AppModel.swift")
    let followStart = try #require(appModel.range(of: "private func followAccount()"))
    let pruneStart = try #require(appModel[followStart.upperBound...].range(of: "func pruneFilteredHostNavigation("))
    let followBody = String(appModel[followStart.lowerBound..<pruneStart.lowerBound])

    // Old account's cached lists must be purged AFTER `await account.regions.setActive` and AFTER
    // every host switches off the old account via `resetForAccountChange`.
    let regionsAwait = try #require(followBody.range(of: "await account.regions.setActive("))
    let resetCall = try #require(followBody.range(of: "host.resetForAccountChange("))
    let removeListsCall = try #require(followBody.range(of: "deviceCache.removeLists(accountId:"))
    #expect(removeListsCall.lowerBound > regionsAwait.upperBound)
    #expect(removeListsCall.lowerBound > resetCall.upperBound)
    #expect(!followBody[..<regionsAwait.lowerBound].contains("deviceCache.removeLists("))

    // Connected hosts must not hydrate concurrently during account change, and must run
    // `completeAccountChange` after `await host.remote?.accountChanged()`.
    #expect(followBody.contains("let wasConnected = host.state.isConnected"))
    #expect(followBody.contains("let shouldHydrate = !host.belongsElsewhere(signedIn: id) && !wasConnected"))
    #expect(followBody.contains("host.resetForAccountChange(to: id, hydrate: shouldHydrate)"))
    let accountChangedCall = try #require(followBody.range(of: "await host.remote?.accountChanged()"))
    let completeCall = try #require(followBody.range(of: "host.completeAccountChange("))
    #expect(completeCall.lowerBound > accountChangedCall.upperBound)

    let hostModel = try Self.read("YuyuCode/App/HostModel.swift")
    let resetStart = try #require(hostModel.range(of: "func resetForAccountChange("))
    let clearStart = try #require(hostModel[resetStart.upperBound...].range(of: "private func clearCachedListsInMemory()"))
    let accountChangeSlice = String(hostModel[resetStart.lowerBound..<clearStart.lowerBound])
    #expect(accountChangeSlice.contains("connectionRecovery.invalidateInFlightReload()"))
    #expect(accountChangeSlice.contains("func completeAccountChange("))
    #expect(accountChangeSlice.contains("connectionRecovery.requestReload()"))
    #expect(accountChangeSlice.contains("startReload(generation: generation, inPlace: true)"))
  }

  @Test func resumedReconnectReRunsOwedSecondaryReloadAndReadListsSplitsPhases() throws {
    let hostModel = try Self.read("YuyuCode/App/HostModel.swift")

    let refreshStart = try #require(hostModel.range(of: "private func refreshAfterWelcome("))
    let resumedSettingsStart = try #require(
      hostModel[refreshStart.upperBound...].range(of: "private func readResumedSettings()"))
    let refreshBody = String(hostModel[refreshStart.lowerBound..<resumedSettingsStart.lowerBound])
    #expect(refreshBody.contains("connectionRecovery.resumedSecondaryReloadGeneration()"))
    #expect(refreshBody.contains("startSecondaryReload(generation: secondaryGeneration)"))

    let readListsStart = try #require(hostModel.range(of: "private func readLists(generation: Int, inPlace: Bool) async"))
    let secondaryStart = try #require(
      hostModel[readListsStart.upperBound...].range(of: "private func readSecondaryLists(generation: Int) async"))
    let noteStart = try #require(hostModel[secondaryStart.upperBound...].range(of: "private func note("))
    let phase1Body = String(hostModel[readListsStart.lowerBound..<secondaryStart.lowerBound])
    let phase2Body = String(hostModel[secondaryStart.lowerBound..<noteStart.lowerBound])

    // Phase 1 runs Home-critical RPCs in one batch, clears cachedAt, and starts Phase 2.
    #expect(phase1Body.contains("client.lists(since: syncToken.since)"))
    #expect(phase1Body.contains("client.work()"))
    #expect(phase1Body.contains("client.noProject()"))
    #expect(phase1Body.contains("batchCache {"))
    #expect(phase1Body.contains("if sessionsRead { cachedAt = nil }"))
    #expect(phase1Body.contains("startSecondaryReload(generation: generation)"))
    #expect(!phase1Body.contains("refreshOverviewMessages()"))
    #expect(!phase1Body.contains("client.listProviders()"))

    // Phase 2 runs secondary RPCs and marks secondary reload complete on HostConnectionRecovery.
    #expect(phase2Body.contains("client.botTargets()"))
    #expect(phase2Body.contains("client.sessionSettingsRead()"))
    #expect(phase2Body.contains("refreshOverviewMessages()"))
    #expect(phase2Body.contains("client.listProviders()"))
    #expect(phase2Body.contains("client.listAllAgentProviders()"))
    #expect(phase2Body.contains("client.remoteStatus()"))
    #expect(phase2Body.contains("refreshRemoteDesktopStatus()"))
    #expect(phase2Body.contains("connectionRecovery.secondaryReloadSucceeded(generation: generation)"))
  }

  @Test func lateHydrationChecksReloadingListsAndDeferredWorkSweepsLegacyFiles() throws {
    let hostModel = try Self.read("YuyuCode/App/HostModel.swift")
    let hydrateStart = try #require(hostModel.range(of: "func hydrateCachedLists(accountId: String?)"))
    let applyStart = try #require(
      hostModel[hydrateStart.upperBound...].range(of: "private func applyPreparedCache("))
    let hydrateBody = String(hostModel[hydrateStart.lowerBound..<applyStart.lowerBound])
    #expect(hydrateBody.contains("isReloadingLists:"))
    #expect(hydrateBody.contains("self.reloadTask != nil"))
    #expect(hydrateBody.contains("self.readingLists"))

    let appModel = try Self.read("YuyuCode/App/AppModel.swift")
    let deferredStart = try #require(appModel.range(of: "private func scheduleDeferredLaunchWork()"))
    let relayLoadStart = try #require(
      appModel[deferredStart.upperBound...].range(of: "private func loadOwnRelayDiscoveriesAsync()"))
    let deferredBody = String(appModel[deferredStart.lowerBound..<relayLoadStart.lowerBound])
    #expect(deferredBody.contains("self.deviceCache.removeLegacyUnscopedLists()"))
    #expect(deferredBody.contains("ThemeStore.shared.notifyFontsRegistered()"))
  }

  @Test func customThemeFontOverridesDisableFontDeferralAndDeferredRegistrationInvalidatesCache() throws {
    let appEntry = try Self.read("YuyuCode/YuyuCodeApp.swift")
    #expect(appEntry.contains("LaunchFontFilter.shouldDeferExtraFonts("))
    #expect(appEntry.contains("hasThemeFontOverrides: Typography.hasThemeFontOverrides"))

    let typography = try Self.read("YuyuCode/Theme/Typography.swift")
    let deferredStart = try #require(typography.range(of: "static func registerDeferredFonts("))
    let nowStart = try #require(
      typography[deferredStart.upperBound...].range(of: "private static func registerExtraBundledFontsNow()"))
    let deferredBody = String(typography[deferredStart.lowerBound..<nowStart.lowerBound])
    #expect(deferredBody.contains("clearScaledFonts()"))
    #expect(deferredBody.contains("onComplete()"))

    let registrar = try Self.read("YuyuCode/Theme/ThemeFontRegistrar.swift")
    #expect(registrar.contains("Typography.ensureExtraBundledFontsRegisteredNow()"))
  }
}

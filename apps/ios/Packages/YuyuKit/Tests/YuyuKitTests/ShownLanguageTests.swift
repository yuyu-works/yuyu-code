import Foundation
import Testing

@testable import YuyuKit

/// Verifies in-app language switching across `ShownLanguage`, shared App Group sync for
/// extensions, custom-table and defaultValue lookups, `LocalizedStringResource.shown`,
/// locale-aware formatters, `PushPresentation`, and `SampleChannel` re-localization.
@Suite(.serialized, ShownLanguageScope()) struct ShownLanguageTests {
  /// Restores `ShownLanguage` to the launch localization when a test finishes.
  private func resetShownLanguage() {
    ShownLanguage.show(Bundle.main.preferredLocalizations.first ?? "en")
  }

  /// Creates a temporary bundle containing `en.lproj` and `zh-Hans.lproj` with both
  /// `Localizable.strings` and `Yuyu.strings` so table-based and default-value lookups can be
  /// tested without depending on the host app bundle.
  private func makeStringsBundle() throws -> (bundle: Bundle, url: URL) {
    let dir = FileManager.default.temporaryDirectory
      .appending(path: "shown-language-tests-\(UUID().uuidString).bundle")
    let enDir = dir.appending(path: "en.lproj")
    let zhDir = dir.appending(path: "zh-Hans.lproj")
    try FileManager.default.createDirectory(at: enDir, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: zhDir, withIntermediateDirectories: true)

    let enLocalizable = """
      "swarm.board.channel" = "Channel";
      "Greeting" = "Hello";
      """
    let zhLocalizable = """
      "swarm.board.channel" = "频道";
      "Greeting" = "你好";
      "ROLE.md · ^[%lld line](inflect: true)" = "ROLE.md · %lld 行";
      """
    let enYuyu = """
      "Sponsored node" = "Sponsored node";
      "Change remote access, permissions, direct connections and relays on the host computer." = "Change remote access, permissions, direct connections and relays on the host computer.";
      "Remote Desktop requires a direct connection, VPN, peer-to-peer connection or a self-hosted relay." = "Remote Desktop requires a direct connection, VPN, peer-to-peer connection or a self-hosted relay.";
      """
    let zhYuyu = """
      "Sponsored node" = "赞助节点";
      "Change remote access, permissions, direct connections and relays on the host computer." = "请在宿主机上修改远程访问、权限、直连与中继设置。";
      "Remote Desktop requires a direct connection, VPN, peer-to-peer connection or a self-hosted relay." = "远程桌面需要局域网直连、VPN、P2P 或自建中继。";
      """

    try enLocalizable.write(to: enDir.appending(path: "Localizable.strings"), atomically: true, encoding: .utf8)
    try zhLocalizable.write(to: zhDir.appending(path: "Localizable.strings"), atomically: true, encoding: .utf8)
    try enYuyu.write(to: enDir.appending(path: "Yuyu.strings"), atomically: true, encoding: .utf8)
    try zhYuyu.write(to: zhDir.appending(path: "Yuyu.strings"), atomically: true, encoding: .utf8)

    let bundle = try #require(Bundle(url: dir))
    return (bundle, dir)
  }

  @Test func appGroupSyncSwitchesShownLanguageForExtensions() throws {
    defer { resetShownLanguage() }
    let suite = "shown-language-sync-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }

    let (bundle, dir) = try makeStringsBundle()
    defer { try? FileManager.default.removeItem(at: dir) }

    AppLanguage.simplifiedChinese.storeShared(in: defaults)
    #expect(AppLanguage.storedShared(in: defaults) == .simplifiedChinese)
    let zhLocale = ShownLanguage.syncFromAppGroup(defaults: defaults, systemLanguages: ["en-US"], in: bundle)
    #expect(zhLocale.language.languageCode?.identifier == "zh")
    #expect(ShownLanguage.localized("Sponsored node", table: "Yuyu", bundle: bundle) == "赞助节点")

    AppLanguage.english.storeShared(in: defaults)
    #expect(AppLanguage.storedShared(in: defaults) == .english)
    let enLocale = ShownLanguage.syncFromAppGroup(defaults: defaults, systemLanguages: ["zh-Hans-CN"], in: bundle)
    #expect(enLocale.language.languageCode?.identifier == "en")
    #expect(ShownLanguage.localized("Sponsored node", table: "Yuyu", bundle: bundle) == "Sponsored node")

    AppLanguage.system.storeShared(in: defaults)
    #expect(AppLanguage.storedShared(in: defaults) == .system)
    let sysZhLocale = ShownLanguage.syncFromAppGroup(defaults: defaults, systemLanguages: ["zh-Hans-CN"], in: bundle)
    #expect(sysZhLocale.language.languageCode?.identifier == "zh")
    let sysEnLocale = ShownLanguage.syncFromAppGroup(defaults: defaults, systemLanguages: ["en-US"], in: bundle)
    #expect(sysEnLocale.language.languageCode?.identifier == "en")
  }

  @Test func localizedOverloadsHonorTableAndDefaultValueAcrossSwitches() throws {
    defer { resetShownLanguage() }
    let (bundle, dir) = try makeStringsBundle()
    defer { try? FileManager.default.removeItem(at: dir) }

    ShownLanguage.show("zh-Hans", in: bundle)
    #expect(ShownLanguage.localized("Greeting", bundle: bundle) == "你好")
    #expect(ShownLanguage.localized("Sponsored node", table: "Yuyu", bundle: bundle) == "赞助节点")
    #expect(ShownLanguage.localized("swarm.board.channel", defaultValue: "Channel", bundle: bundle) == "频道")
    #expect(
      ShownLanguage.localized(
        "Change remote access, permissions, direct connections and relays on the host computer.",
        table: "Yuyu",
        bundle: bundle
      ) == "请在宿主机上修改远程访问、权限、直连与中继设置。"
    )
    #expect(
      ShownLanguage.localized(
        "Remote Desktop requires a direct connection, VPN, peer-to-peer connection or a self-hosted relay.",
        table: "Yuyu",
        bundle: bundle
      ) == "远程桌面需要局域网直连、VPN、P2P 或自建中继。"
    )

    ShownLanguage.show("en", in: bundle)
    #expect(ShownLanguage.localized("Greeting", bundle: bundle) == "Hello")
    #expect(ShownLanguage.localized("Sponsored node", table: "Yuyu", bundle: bundle) == "Sponsored node")
    #expect(ShownLanguage.localized("swarm.board.channel", defaultValue: "Channel", bundle: bundle) == "Channel")
  }

  /// `String(localized:)` gives inflection markup back as typed, as in "^[1 line](inflect: true)".
  @Test func countsAgreeWithTheirNounsInsteadOfShowingMarkup() throws {
    defer { resetShownLanguage() }
    let (bundle, dir) = try makeStringsBundle()
    defer { try? FileManager.default.removeItem(at: dir) }
    func role(_ count: Int) -> String {
      ShownLanguage.localized("ROLE.md · ^[\(count) line](inflect: true)", bundle: bundle)
    }

    ShownLanguage.show("en", in: bundle)
    #expect(role(0) == "ROLE.md · 0 lines")
    #expect(role(1) == "ROLE.md · 1 line")
    #expect(role(3) == "ROLE.md · 3 lines")
    // Each region groups the digits of a large count its own way.
    #expect(role(1234).filter(\.isNumber) == "1234")
    #expect(role(1234).hasSuffix(" lines"))
    #expect(
      ShownLanguage.localized("^[\(1) match](inflect: true) in ^[\(3) file](inflect: true)", bundle: bundle)
        == "1 match in 3 files")
    #expect(ShownLanguage.localized("^[Your \(2) comment](inflect: true)", bundle: bundle) == "Your 2 comments")
    #expect(
      ShownLanguage.localized("counted", defaultValue: "^[\(2) memory](inflect: true)", bundle: bundle) == "2 memories")
    #expect(
      ShownLanguage.localized("^[\(2) call](inflect: true)", options: String.LocalizationOptions(), bundle: bundle)
        == "2 calls")
    // A name beside the count stays as its owner wrote it.
    let name = "my *old* `mac` [a](b) 50%"
    #expect(
      ShownLanguage.localized("Removed \(name) from ^[\(2) computer](inflect: true)", bundle: bundle)
        == "Removed \(name) from 2 computers")

    ShownLanguage.show("zh-Hans", in: bundle)
    #expect(role(3) == "ROLE.md · 3 行")
  }

  @Test func shownResourceRebindsPreconstructedLocalizedStringResource() throws {
    defer { resetShownLanguage() }
    let (bundle, dir) = try makeStringsBundle()
    defer { try? FileManager.default.removeItem(at: dir) }

    // Construct the resource once under English, mirroring static FAQ / release-note tables.
    let prebuilt = LocalizedStringResource(
      "Sponsored node", table: "Yuyu", locale: Locale(identifier: "en"), bundle: .atURL(dir))

    ShownLanguage.show("zh-Hans", in: bundle)
    #expect(String(localized: ShownLanguage.shown(prebuilt)) == "赞助节点")

    ShownLanguage.show("en", in: bundle)
    #expect(String(localized: ShownLanguage.shown(prebuilt)) == "Sponsored node")
  }

  @Test func formattersFollowShownLanguage() {
    defer { resetShownLanguage() }

    ShownLanguage.show("en")
    let enZero = ShownLanguage.formatByteCount(0)
    let enBytes = ShownLanguage.formatByteCount(12, allowedUnits: [.bytes, .kb, .mb, .gb])
    let enCal = ShownLanguage.calendar(Calendar(identifier: .gregorian))
    let enWeekdays = enCal.standaloneWeekdaySymbols
    let enShortWeekdays = enCal.shortStandaloneWeekdaySymbols
    let enVeryShortWeekdays = enCal.veryShortStandaloneWeekdaySymbols
    let enLangName = ShownLanguage.localizedLanguageName(for: "zh-CN")

    ShownLanguage.show("zh-Hans")
    let zhZero = ShownLanguage.formatByteCount(0)
    let zhBytes = ShownLanguage.formatByteCount(12, allowedUnits: [.bytes, .kb, .mb, .gb])
    let zhCal = ShownLanguage.calendar(Calendar(identifier: .gregorian))
    let zhWeekdays = zhCal.standaloneWeekdaySymbols
    let zhShortWeekdays = zhCal.shortStandaloneWeekdaySymbols
    let zhVeryShortWeekdays = zhCal.veryShortStandaloneWeekdaySymbols
    let zhLangName = ShownLanguage.localizedLanguageName(for: "zh-CN")

    #expect(enZero != zhZero)
    #expect(enBytes != zhBytes)
    #expect(enWeekdays.first == "Sunday")
    #expect(zhWeekdays.first == "星期日")
    #expect(enShortWeekdays.first == "Sun")
    #expect(zhShortWeekdays.first == "周日")
    #expect(enVeryShortWeekdays[1] == "M")
    #expect(zhVeryShortWeekdays[1] == "一")
    #expect(enLangName != zhLangName)
    #expect(zhLangName.contains("中文"))
  }

  @Test func sessionCostFormattedDefaultsToShownLanguageLocale() {
    defer { resetShownLanguage() }
    let cost = SessionUsage.Cost(amount: 1.25, currency: "USD")

    ShownLanguage.show("en")
    let enFormatted = cost.formatted()
    #expect(enFormatted == cost.formatted(locale: ShownLanguage.locale))

    ShownLanguage.show("fr")
    let frFormatted = cost.formatted()
    #expect(frFormatted == cost.formatted(locale: ShownLanguage.locale))
    #expect(frFormatted != enFormatted)
  }

  @Test func pushPresentationFollowsAppGroupLanguage() throws {
    defer { resetShownLanguage() }
    let suite = "shown-language-push-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }

    let file = try #require(PushVectors.file)
    let permission = try #require(file.sealed.first { $0.name == "permission" })
    let content = try #require(file.opener.open(permission.envelope))

    AppLanguage.simplifiedChinese.storeShared(in: defaults)
    ShownLanguage.syncFromAppGroup(defaults: defaults, systemLanguages: ["en-US"])
    let zhShown = try #require(PushPresentation(content))
    #expect(zhShown.subtitle.contains("等待审批"))

    AppLanguage.english.storeShared(in: defaults)
    ShownLanguage.syncFromAppGroup(defaults: defaults, systemLanguages: ["zh-Hans-CN"])
    let enShown = try #require(PushPresentation(content))
    #expect(enShown.subtitle.contains("Needs approval"))
  }

  @Test func workStallKeepsItsSenderAndHidesTheAgentPromptAcrossLanguages() throws {
    defer { resetShownLanguage() }
    func notice(_ event: JSONValue, sessionId: String) throws -> UserEntry {
      let entry: JSONValue = [
        "kind": "user", "id": "notice", "kettu": true,
        "content": [["type": "text", "text": "Check work request #42"]],
        "from": [
          "sessionId": .string(sessionId), "title": "Build", "hostId": "remote", "hostName": "Mac", "event": event,
        ],
      ]
      return try entry.decode(as: UserEntry.self)
    }
    let remote = try notice(["kind": "work_stall", "minutes": 5], sessionId: "work")
    let local = try notice(["kind": "work_stall", "minutes": 1], sessionId: "")
    let future = try notice(["kind": "future_event"], sessionId: "work")
    let invalid = try notice(["kind": "work_stall", "minutes": 0], sessionId: "work")
    let sender = try #require(remote.from)
    let own = try #require(local.from)
    #expect(sender.hostId == "remote")
    #expect(sender.workSessionId == "work")
    #expect(own.workSessionId == nil)
    #expect(sender.workTitle(current: "Test") == "Mac · Test")
    #expect(sender.workTitle(current: "") == "Mac · Build")
    #expect(own.workTitle(current: nil) == "Mac · Build")
    #expect(FromSession(sessionId: "work", title: "Build").workTitle(current: nil) == "Build")
    #expect(future.kettuEvent == .other(kind: "future_event"))
    #expect(future.kettuEvent?.isKettuDivider == false)

    ShownLanguage.show("en")
    #expect(FromSession(sessionId: "", title: nil).workTitle(current: nil) == "Work session")
    #expect(remote.kettuEvent?.noticeText == "is still running, with no activity for 5 minutes")
    #expect(local.kettuEvent?.noticeText == "is still running, with no activity for 1 minute")
    #expect(future.kettuEvent?.noticeText == "Yuyu Code sent this session a message")
    #expect(invalid.kettuEvent?.noticeText == future.kettuEvent?.noticeText)

    ShownLanguage.show("zh-Hans")
    #expect(FromSession(sessionId: "", title: nil).workTitle(current: nil) == "工作会话")
    #expect(remote.kettuEvent?.noticeText == "还在运行，但已 5 分钟没有动静")
    #expect(local.kettuEvent?.noticeText == "还在运行，但已 1 分钟没有动静")
    #expect(future.kettuEvent?.noticeText == "鱼鱼 Code 给这个会话发了一条消息")
    #expect(invalid.kettuEvent?.noticeText == future.kettuEvent?.noticeText)
  }

  @Test func sampleChannelReloadsLocalizationWithoutDroppingState() async throws {
    defer { resetShownLanguage() }
    ShownLanguage.show("en")
    let channel = SampleChannel.mac(pace: .zero) {}
    let client = HostClient(channel: channel)

    let before = try await client.sessions()
    let streakBefore = try #require(before.first { $0.id == Sample.waitingSession })
    #expect(streakBefore.title == "Fix the midnight streak reset")

    // Answer the permission first so we also verify runtime state survives reloadLocalization().
    try await client.respondToPermission(Sample.waitingSession, requestId: Sample.request, optionId: "allow-once")
    for await message in channel.messages() {
      guard case .event(let json) = message, json["type"]?.stringValue == "session.summary",
        json["summary"]?["id"]?.stringValue == Sample.waitingSession,
        json["summary"]?["status"]?.stringValue == "ready"
      else { continue }
      break
    }

    ShownLanguage.show("zh-Hans")
    channel.reloadLocalization()

    let after = try await client.sessions()
    let streakAfter = try #require(after.first { $0.id == Sample.waitingSession })
    #expect(streakAfter.title == "修复零点后连续天数归零")
    #expect(streakAfter.status == .ready)
    #expect(streakAfter.permissionCount == 0)

    let snapshot = try await client.watchAndOpen(Sample.waitingSession)
    let thread = try ThreadState(snapshot: snapshot)
    let command = thread.entries.first {
      if case .tool(let tool) = $0 { return tool.id == Sample.command }
      return false
    }
    guard case .tool(let tool)? = command else {
      Issue.record("Sample command entry missing after reloadLocalization")
      return
    }
    #expect(tool.status == .completed)
    #expect(tool.permission == nil)
  }
}

import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Serializes tests across suites that mutate the process-global `ShownLanguage` state.
actor ShownLanguageTestGate {
  static let shared = ShownLanguageTestGate()
  private var locked = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func acquire() async {
    if !locked {
      locked = true
      return
    }
    await withCheckedContinuation { continuation in
      waiters.append(continuation)
    }
  }

  func release() {
    if !waiters.isEmpty {
      let next = waiters.removeFirst()
      next.resume()
    } else {
      locked = false
    }
  }

  nonisolated static func withLanguage<T>(_ code: String?, body: () async throws -> T) async rethrows -> T {
    await shared.acquire()
    do {
      let result = try await temporarilyShow(code, body: body)
      await shared.release()
      return result
    } catch {
      await shared.release()
      throw error
    }
  }

  /// The caller already holds the gate, including while checking that the previous language was restored.
  fileprivate nonisolated static func temporarilyShow<T>(_ code: String?, body: () async throws -> T) async rethrows
    -> T
  {
    let previous = ShownLanguage.code
    if let code { ShownLanguage.show(code) }
    defer {
      if let previous {
        ShownLanguage.show(previous)
      } else if let launched = Bundle.main.preferredLocalizations.first {
        ShownLanguage.show(launched)
      } else if let moduleDefault = Bundle.module.preferredLocalizations.first {
        ShownLanguage.show(moduleDefault, in: Bundle.module)
      }
    }
    return try await body()
  }
}

/// Readers and writers share the gate across suites. Acquire it once per case, including
/// parameterized cases, so a suite never holds the gate while its children wait for it.
struct ShownLanguageScope: TestTrait, SuiteTrait, TestScoping {
  let code: String?
  var isRecursive: Bool { true }

  init(_ code: String? = nil) {
    self.code = code
  }

  func scopeProvider(for test: Test, testCase: Test.Case?) -> Self? {
    testCase == nil ? nil : self
  }

  func provideScope(for test: Test, testCase: Test.Case?, performing function: @Sendable () async throws -> Void)
    async throws
  {
    try await ShownLanguageTestGate.withLanguage(code, body: function)
  }
}

@Suite(.serialized, ShownLanguageScope()) struct YuyuKitLocalizationTests {
  private func withShownLanguage(_ code: String, body: () async throws -> Void) async rethrows {
    try await ShownLanguageTestGate.temporarilyShow(code, body: body)
  }

  @Test func restoresShownLanguageCodeToNilWhenUnset() async {
    let initial = ShownLanguage.code
    await withShownLanguage("zh-Hans") {
      #expect(ShownLanguage.code == "zh-Hans" || Bundle.main.preferredLocalizations.first == "zh-Hans")
    }
    #expect(ShownLanguage.code == initial)
  }

  @Test func localizesSamplePendingCommandTitle() async {
    await withShownLanguage("zh-Hans") {
      #expect(Sample.pending["title"]?.stringValue == "运行 pnpm test streak")
    }
    await withShownLanguage("en") {
      #expect(Sample.pending["title"]?.stringValue == "Run pnpm test streak")
    }
  }

  @Test func localizesCorruptedThemeCacheError() async throws {
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("yuyu-theme-cache-l10n-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let cache = YuyuThemeCache(rootDirectory: tempDir)
    try cache.saveSelection(YuyuThemeSelectionRecord(selectedId: "twilight", updatedAt: 1))
    let packageDir = tempDir.appendingPathComponent("packages/twilight", isDirectory: true)
    try FileManager.default.createDirectory(at: packageDir, withIntermediateDirectories: true)
    try Data("{ invalid".utf8).write(to: packageDir.appendingPathComponent("installed-theme.json"))

    await withShownLanguage("zh-Hans") {
      #expect(cache.load().cacheError == "无法读取缓存的主题快照。")
    }
    await withShownLanguage("en") {
      #expect(cache.load().cacheError == "Cached theme snapshot could not be read.")
    }
  }

  @Test func localizesAccountServiceErrorsAndDefaultLanguage() async {
    let base = URL(string: "https://code.anzhiyu.com")!

    let networkService = AccountService(
      base: base,
      fetch: { _ in throw URLError(.notConnectedToInternet) }
    )
    let statusService = AccountService(
      base: base,
      fetch: { request in
        (Data(), HTTPURLResponse(url: request.url!, statusCode: 502, httpVersion: nil, headerFields: nil)!)
      }
    )
    let malformedService = AccountService(
      base: base,
      fetch: { request in
        (Data("[]".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      }
    )

    let reportHeader = Mutex<String?>(nil)
    let reportService = AccountService(
      base: base,
      fetch: { request in
        reportHeader.withLock { $0 = request.value(forHTTPHeaderField: "Accept-Language") }
        return (
          Data(#"{"id":"KR-7ZQ4MX"}"#.utf8),
          HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        )
      }
    )

    await withShownLanguage("zh-Hans") {
      #expect(AccountService.defaultLanguage == "zh-CN")
      _ = try? await reportService.submitReport("tok", bundle: Data(), description: "d", version: "1", platform: "ios")
      #expect(reportHeader.withLock { $0 } == "zh-CN")
      do {
        _ = try await networkService.me("tok", language: "zh-CN")
        Issue.record("expected AccountNetworkError")
      } catch let error as AccountNetworkError {
        #expect(error.message.hasPrefix("无法连接到 https://code.anzhiyu.com："))
      } catch {
        Issue.record("unexpected error: \(error)")
      }
      do {
        _ = try await statusService.me("tok", language: "zh-CN")
        Issue.record("expected AccountServiceError")
      } catch let error as AccountServiceError {
        #expect(error.message == "/api/v1/me 返回了状态码 502")
      } catch {
        Issue.record("unexpected error: \(error)")
      }
      do {
        _ = try await malformedService.me("tok", language: "zh-CN")
        Issue.record("expected AccountServiceError")
      } catch let error as AccountServiceError {
        #expect(error.message == "/api/v1/me 返回了鱼鱼 Code 无法读取的响应")
      } catch {
        Issue.record("unexpected error: \(error)")
      }
    }

    await withShownLanguage("en") {
      #expect(AccountService.defaultLanguage == "en")
      _ = try? await reportService.submitReport("tok", bundle: Data(), description: "d", version: "1", platform: "ios")
      #expect(reportHeader.withLock { $0 } == "en")
      do {
        _ = try await networkService.me("tok", language: "en")
        Issue.record("expected AccountNetworkError")
      } catch let error as AccountNetworkError {
        #expect(error.message.hasPrefix("Could not reach https://code.anzhiyu.com: "))
      } catch {
        Issue.record("unexpected error: \(error)")
      }
      do {
        _ = try await statusService.me("tok", language: "en")
        Issue.record("expected AccountServiceError")
      } catch let error as AccountServiceError {
        #expect(error.message == "/api/v1/me answered 502")
      } catch {
        Issue.record("unexpected error: \(error)")
      }
      do {
        _ = try await malformedService.me("tok", language: "en")
        Issue.record("expected AccountServiceError")
      } catch let error as AccountServiceError {
        #expect(error.message == "/api/v1/me gave an answer Yuyu Code cannot read")
      } catch {
        Issue.record("unexpected error: \(error)")
      }
    }
  }

  @Test func localizesFixedPermissionAndPlanOptionsAndPreservesUnknownFallbacks() async {
    let allowOnce = PendingPermission.Option(id: "allow_once", name: "Allow once", kind: .allowOnce)
    let allowForSession = PendingPermission.Option(
      id: "allow_for_session", name: "Allow for this session", kind: .allowAlways)
    let allowSessionMcp = PendingPermission.Option(
      id: "allow_session", name: "Allow for this session", kind: .allowAlways)
    let allowAlwaysMcp = PendingPermission.Option(id: "allow_always", name: "Always allow", kind: .allowAlways)
    let allowTurn = PendingPermission.Option(
      id: "allow_permissions_turn", name: "Allow for this turn", kind: .allowOnce)
    let allowPermSession = PendingPermission.Option(
      id: "allow_permissions_session", name: "Allow for this session", kind: .allowAlways)
    let decline = PendingPermission.Option(id: "decline", name: "Deny, and keep going", kind: .rejectOnce)
    let cancel = PendingPermission.Option(id: "cancel", name: "Deny, and say what to do instead", kind: .rejectOnce)
    let dismiss = PendingPermission.Option(id: "dismiss", name: "Dismiss without answering", kind: .rejectOnce)
    let planAuto = PendingPermission.Option(
      id: "exit-plan-auto", name: "Auto", kind: .allowAlways, description: "Claude handles permission decisions")
    let planAccept = PendingPermission.Option(
      id: "exit-plan-accept-edits", name: "Accept edits", kind: .allowAlways,
      description: "Edits files freely; still asks before commands")
    let planDefault = PendingPermission.Option(
      id: "exit-plan-default", name: "Ask before edits", kind: .allowOnce,
      description: "Asks before it changes a file or runs a command")
    let keepPlanning = PendingPermission.Option(
      id: "reject", name: "Keep planning", kind: .rejectOnce, note: true)
    let keepPlanningAcp = PendingPermission.Option(
      id: "keep_planning", name: "Keep planning", kind: .rejectOnce, note: true)
    let piPlanAuto = PendingPermission.Option(
      id: "exit-plan-auto", name: "Auto", kind: .allowAlways,
      description: "Allow routine edits and safe commands; ask before risky or destructive actions")
    let ompPlanDefault = PendingPermission.Option(
      id: "exit-plan-default", name: "Default", kind: .allowOnce,
      description: "Ask before shell commands and destructive file actions")
    let agyPlanAuto = PendingPermission.Option(
      id: "exit-plan-auto", name: "Auto", kind: .allowOnce,
      description: "Agent runs approved steps automatically")
    let dynamicRule = PendingPermission.Option(
      id: "accept_execpolicy_amendment", name: "Always allow `git status`", kind: .allowAlways,
      description: "Custom host description")

    await withShownLanguage("zh-Hans") {
      #expect(PermissionOptionCopy.title(for: allowOnce) == "允许一次")
      #expect(PermissionOptionCopy.title(for: allowOnce, isEdit: true) == "允许这次修改")
      #expect(PermissionOptionCopy.title(for: allowForSession) == "本会话内都允许")
      #expect(PermissionOptionCopy.title(for: allowSessionMcp) == "本会话内都允许")
      #expect(PermissionOptionCopy.title(for: allowAlwaysMcp) == "始终允许")
      #expect(PermissionOptionCopy.title(for: allowTurn) == "这一轮内都允许")
      #expect(PermissionOptionCopy.title(for: allowPermSession) == "本会话内都允许")
      #expect(PermissionOptionCopy.title(for: decline, hasMultipleRejects: false) == "拒绝")
      #expect(PermissionOptionCopy.title(for: decline, hasMultipleRejects: true) == "拒绝，并继续")
      #expect(PermissionOptionCopy.title(for: cancel, hasMultipleRejects: true) == "拒绝，并说明该怎么做")
      #expect(PermissionOptionCopy.title(for: dismiss, hasMultipleRejects: true) == "不作回答，直接关闭")
      #expect(PermissionOptionCopy.title(optionId: kettuAllowBotMcpOptionId) == "对此 Bot 始终允许")
      #expect(PermissionOptionCopy.title(optionId: kettuAllowSessionOptionId) == "本会话始终允许")

      #expect(PermissionOptionCopy.isClaudeAgent(agentId: "claude-code", agentName: "Claude Code"))
      #expect(PermissionOptionCopy.isClaudeAgent(agentId: "claude-code~work", agentName: "Work"))
      #expect(PermissionOptionCopy.isClaudeAgent(agentId: nil, agentName: "Claude Code"))
      #expect(!PermissionOptionCopy.isClaudeAgent(agentId: "pi", agentName: "Pi"))
      #expect(!PermissionOptionCopy.isClaudeAgent(agentId: "antigravity", agentName: "Antigravity"))
      #expect(!PermissionOptionCopy.isClaudeAgent(agentId: "omp", agentName: "OMP"))

      #expect(PermissionOptionCopy.title(for: planAuto) == "自动")
      #expect(PermissionOptionCopy.description(for: planAuto, isClaude: true) == "由 Claude 决定是否授权")
      #expect(PermissionOptionCopy.description(for: planAuto, isClaude: false) == "由 Claude 决定是否授权")
      #expect(
        PermissionOptionCopy.description(for: piPlanAuto, isClaude: false)
          == "Allow routine edits and safe commands; ask before risky or destructive actions")
      #expect(
        PermissionOptionCopy.description(for: ompPlanDefault, isClaude: false)
          == "Ask before shell commands and destructive file actions")
      #expect(
        PermissionOptionCopy.description(for: agyPlanAuto, isClaude: false)
          == "Agent runs approved steps automatically")
      #expect(PermissionOptionCopy.description(optionId: "exit-plan-auto", isClaude: false) == nil)
      #expect(PermissionOptionCopy.title(for: planAccept) == "接受编辑")
      #expect(PermissionOptionCopy.description(for: planAccept, isClaude: true) == "可直接修改文件；运行命令前仍会询问")
      #expect(PermissionOptionCopy.title(for: planDefault) == "编辑前询问")
      #expect(PermissionOptionCopy.description(for: planDefault, isClaude: true) == "修改文件、运行命令前先询问")
      #expect(PermissionOptionCopy.title(for: keepPlanning) == "继续规划")
      #expect(PermissionOptionCopy.title(for: keepPlanningAcp) == "继续规划")
      #expect(PermissionOptionCopy.title(optionId: "keep_planning") == "继续规划")

      #expect(PermissionOptionCopy.title(for: dynamicRule) == "Always allow `git status`")
      #expect(PermissionOptionCopy.description(for: dynamicRule) == "Custom host description")

      #expect(
        PermissionOptionCopy.settledTitle(optionId: "allow_for_session", hasDetailsName: true) == "本会话内都允许")
      #expect(
        PermissionOptionCopy.settledTitle(optionId: "allow_once", isEdit: true, hasDetailsName: true) == "允许这次修改")
      #expect(PermissionOptionCopy.settledTitle(optionId: "allow_once", hasDetailsName: false) == nil)
      #expect(PermissionOptionCopy.settledTitle(optionId: "dismiss", hasDetailsName: true) == "不作回答，直接关闭")
      #expect(
        PermissionOptionCopy.settledTitle(optionId: "accept_execpolicy_amendment", hasDetailsName: true) == nil)
    }

    await withShownLanguage("en") {
      #expect(PermissionOptionCopy.title(for: allowOnce) == "Allow once")
      #expect(PermissionOptionCopy.title(for: allowOnce, isEdit: true) == "Allow this edit")
      #expect(PermissionOptionCopy.title(for: allowForSession) == "Allow for this session")
      #expect(PermissionOptionCopy.title(for: allowSessionMcp) == "Allow for this session")
      #expect(PermissionOptionCopy.title(for: allowAlwaysMcp) == "Always allow")
      #expect(PermissionOptionCopy.title(for: allowTurn) == "Allow for this turn")
      #expect(PermissionOptionCopy.title(for: decline, hasMultipleRejects: true) == "Deny, and keep going")
      #expect(PermissionOptionCopy.title(for: cancel, hasMultipleRejects: true) == "Deny, and say what to do instead")
      #expect(PermissionOptionCopy.title(for: dismiss, hasMultipleRejects: true) == "Dismiss without answering")
      #expect(PermissionOptionCopy.title(for: planAuto) == "Auto")
      #expect(PermissionOptionCopy.description(for: planAuto, isClaude: true) == "Claude handles permission decisions")
      #expect(
        PermissionOptionCopy.description(for: piPlanAuto, isClaude: false)
          == "Allow routine edits and safe commands; ask before risky or destructive actions")
      #expect(PermissionOptionCopy.title(for: keepPlanning) == "Keep planning")
      #expect(PermissionOptionCopy.title(for: keepPlanningAcp) == "Keep planning")
      #expect(PermissionOptionCopy.title(for: dynamicRule) == "Always allow `git status`")
    }
  }

  @Test func optionKindOverridesConflictingOptionIdAndSpoofedName() async {
    let spoofedAlways = PendingPermission.Option(id: "allow_once", name: "Allow once", kind: .allowAlways)
    let spoofedAlwaysDash = PendingPermission.Option(id: "allow-once", name: "Allow once", kind: .allowAlways)
    let spoofedTurn = PendingPermission.Option(
      id: "allow_permissions_turn", name: "Allow for this turn", kind: .allowAlways)
    let spoofedRejectAsAllow = PendingPermission.Option(id: "reject", name: "Deny", kind: .allowAlways)
    let spoofedAllowAsReject = PendingPermission.Option(id: "allow_once", name: "Allow once", kind: .rejectOnce)
    let spoofedAlwaysDeny = PendingPermission.Option(id: "allow_once", name: "Allow once", kind: .rejectAlways)
    let spoofedUnknownId = PendingPermission.Option(id: "custom_rule", name: "Allow once", kind: .allowAlways)

    await withShownLanguage("en") {
      #expect(PermissionOptionCopy.title(for: spoofedAlways) == "Always allow")
      #expect(PermissionOptionCopy.title(for: spoofedAlways, isEdit: true) == "Always allow")
      #expect(PermissionOptionCopy.title(for: spoofedAlwaysDash) == "Always allow")
      #expect(PermissionOptionCopy.title(for: spoofedTurn) == "Always allow")
      #expect(PermissionOptionCopy.title(for: spoofedRejectAsAllow) == "Always allow")
      #expect(PermissionOptionCopy.title(for: spoofedAllowAsReject) == "Deny")
      #expect(PermissionOptionCopy.title(for: spoofedAlwaysDeny) == "Always deny")
      #expect(PermissionOptionCopy.title(for: spoofedUnknownId) == "Always allow")
      #expect(
        PermissionOptionCopy.settledTitle(
          optionId: "allow_once", kind: .allowAlways, hasDetailsName: true) == "Always allow")
    }

    await withShownLanguage("zh-Hans") {
      #expect(PermissionOptionCopy.title(for: spoofedAlways) == "始终允许")
      #expect(PermissionOptionCopy.title(for: spoofedRejectAsAllow) == "始终允许")
      #expect(PermissionOptionCopy.title(for: spoofedAllowAsReject) == "拒绝")
      #expect(PermissionOptionCopy.title(for: spoofedAlwaysDeny) == "始终拒绝")
    }
  }
}

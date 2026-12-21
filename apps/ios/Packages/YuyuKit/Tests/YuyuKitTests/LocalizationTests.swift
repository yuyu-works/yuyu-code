import Foundation
import Testing

@testable import YuyuKit

@Suite(.serialized) struct YuyuKitLocalizationTests {
  private func withShownLanguage(_ code: String, body: () async throws -> Void) async rethrows {
    let previous = ShownLanguage.code ?? Bundle.main.preferredLocalizations.first ?? "en"
    ShownLanguage.show(code)
    defer { ShownLanguage.show(previous) }
    try await body()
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

    await withShownLanguage("zh-Hans") {
      #expect(AccountService.defaultLanguage == "zh-CN")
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
}

import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct ServerCertificateViewTests {
  @Test func aNewerServerCheckLeavesTheCertificatePageReadyToRetry() throws {
    let order = CompanyDiscoveryOrder()
    let origin = "https://company.example"
    let page = order.begin(origin: origin)
    let monitor = order.begin(origin: origin)
    var settings = "original"
    order.accept(monitor) { settings = "new" }
    #expect(!order.isCurrent(page))
    order.accept(page) { settings = "stale" }
    #expect(settings == "new")

    // The SwiftUI page is in the app target. The discarded reply must end its placeholder
    // without applying the old certificate or launching another request.
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let file = root.appending(path: "YuyuCode/CompanyServer/ServerCertificateView.swift")
    let source = try String(contentsOf: file, encoding: .utf8)
    let stale = try #require(source.range(of: "guard app.companyReads.isCurrent(request) else {"))
    let discarded = source[stale.upperBound...].prefix { $0 != "}" }
    #expect(discarded.contains("answer = .superseded"))
    #expect(discarded.contains("trusted = nil") && discarded.contains("fingerprint = \"\""))
    #expect(!discarded.contains("take(") && !discarded.contains("await "))
    let retry = #"case\s+\.superseded:\s*return\s+retry\("#
    #expect(source.range(of: retry, options: .regularExpression) != nil)
  }
}

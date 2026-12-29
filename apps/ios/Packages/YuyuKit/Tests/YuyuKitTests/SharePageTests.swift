import Foundation
import Testing
import YuyuKit

@Suite struct SharePageTests {
  private struct Examples: Decodable {
    let cases: [JSONValue]
  }

  private struct Example: Decodable {
    struct Page: Decodable {
      let target: SharingTarget
      let access: ShareAccess
      let auto: Bool
      let version: Int
      let head: Int
      let visitors: Int
      let codeLocked: Bool
      let otherAccount: Bool
      let email: String?
      let cloudOff: Bool
      let closed: Bool
      let used: Double
      let takenDown: Bool
    }

    struct New: Decodable {
      let targets: [SharingTarget]
      let target: SharingTarget?
      let choice: ShareAccess
      let cloudOff: Bool
      let closed: Bool
      let signedIn: Bool
    }

    struct Failed: Decodable {
      let what: String
      let reason: String
    }

    let id: String
    let loaded: Bool
    let page: Page?
    let new: New?
    let doing: String?
    let failed: Failed?
    let want: SharePage

    func status() throws -> SharingStatus? {
      guard loaded else { return nil }
      let destinations = new?.targets ?? []
      let cloudflare = destinations.contains(.cloudflare) || page?.target == .cloudflare
      let account: JSONValue = ["email": "owner@example.com"]
      // Being signed in alone does not mean that the host offers publishing.
      let closed = page?.closed ?? new?.closed ?? false
      let offered = page != nil || destinations.contains(.kettu)
      let kettu: JSONValue = [
        "account": new?.signedIn == false ? .null : account,
        "offered": closed ? .bool(false) : offered ? .bool(true) : .null,
        "storage": ["used": .double(page?.used ?? 0), "limit": 1],
      ]
      let published: [JSONValue] =
        page.map { page in
          [
            [
              "id": "a", "url": "https://example.com", "publishedAt": 0, "version": .int(page.version),
              "target": .string(page.target.rawValue), "access": .string(page.access.rawValue),
              "otherAccount": .bool(page.otherAccount), "accountEmail": page.email.map(JSONValue.string) ?? .null,
              "code": page.access == .code ? "7k4m" : .null, "codeLocked": .bool(page.codeLocked),
              "takenDown": .bool(page.takenDown),
            ]
          ]
        } ?? []
      let data: JSONValue = [
        "published": .array(published), "kettu": kettu, "auto": ["enabled": .bool(page?.auto ?? false)],
        "cloudflare": cloudflare ? ["accountId": "account", "subdomain": "test"] : .null,
      ]
      return try data.decode()
    }
  }

  private func action(_ name: String) throws -> SharePage.Action {
    switch name {
    case "publish": return .publish
    case "update": return .update
    case "unpublish": return .unpublish
    case "newCode": return .newCode
    default:
      try #require(name.hasPrefix("access:"))
      return .access(try #require(ShareAccess(rawValue: String(name.dropFirst("access:".count)))))
    }
  }

  @Test(arguments: 0..<32)
  func sharePage(_ index: Int) throws {
    let url = try #require(Bundle.module.url(forResource: "cases", withExtension: "json", subdirectory: "Resources"))
    let examples = try JSONDecoder().decode(Examples.self, from: Data(contentsOf: url)).cases.filter {
      $0["only"] == nil
    }
    try #require(examples.count == 32)
    let example = try examples[index].decode(as: Example.self)
    let status = try example.status()
    let failure = try example.failed.map {
      SharePage.Failure(what: try action($0.what), error: SharingFailure(reason: $0.reason, message: nil))
    }
    let result = SharePage(
      page: status?.page("a"), status: status, head: example.page?.head,
      cloudEnabled: !(example.page?.cloudOff ?? example.new?.cloudOff ?? false),
      visitors: example.page?.visitors, doing: try example.doing.map(action), failed: failure,
      target: example.new?.target, choice: example.new?.choice ?? .private)
    #expect(result == example.want, "\(example.id)")
  }
}

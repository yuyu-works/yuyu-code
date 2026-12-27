import Foundation
import Testing

@testable import YuyuKit

private struct ListingChannel: HostChannel {
  let answer: @Sendable (String, JSONValue) throws -> JSONValue

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    try answer(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

@Suite struct MarketplaceLinkTests {
  @Test func decodeOnceAfterSplitting() throws {
    for path in ["@alex/weekly-report", "%40alex/weekly%2Dreport", "@%41lex/weekly-repor%74"] {
      let url = try #require(URL(string: "yuyu://marketplace/\(path)"))
      #expect(MarketplaceLink.recognizes(url))
      #expect(MarketplaceLink(url)?.address == "@alex/weekly-report")
    }
    for path in [
      "", "@alex", "alex/report", "@alex/report/", "@alex//report", "@-alex/report", "@alex/report-",
      "@alex/" + String(repeating: "x", count: 33), "%2540alex/report", "@alex/report%", "@alex/%FF",
      "@alex/%E2%84%AA", "@alex/%2e%2e", "@alex/%2e%2e/@other/report", "@alex/a%2Fb", "@alex%2Freport",
      "@alex/report%00", "@alex/report%3Finstall=1", "@alex/report?enable=1", "@alex/report#install",
    ] {
      if let url = URL(string: "yuyu://marketplace/\(path)") {
        #expect(MarketplaceLink(url) == nil, "\(path)")
      }
    }
    for prefix in ["https://marketplace", "yuyu://user@marketplace", "yuyu://marketplace:80", "yuyu://marketplace.dev"]
    {
      let url = try #require(URL(string: "\(prefix)/@alex/report"))
      #expect(MarketplaceLink(url) == nil)
    }
  }

  @Test func onlyReadsThePublicAddress() async throws {
    let link = try #require(MarketplaceLink(URL(string: "yuyu://marketplace/%40alex/report")!))
    for (state, expected) in [
      ("found", MarketplaceLinkResult.found("abcdefgh23")), ("taken-down", .takenDown), ("newer", .newer),
    ] {
      let client = HostClient(
        channel: ListingChannel { method, params in
          #expect(method == "market.sharedListing")
          #expect(params == ["address": "@alex/report"])
          return ["state": .string(state), "id": "abcdefgh23"]
        })
      let result = try await client.resolveMarketplaceLink(link)
      #expect(result == expected)
    }
  }

  @Test func olderHostsUseOnlyExactPublicMatchesAcrossPages() async throws {
    let url = try #require(URL(string: "yuyu://marketplace/@alex/report"))
    let link = try #require(MarketplaceLink(url))
    for missing in [true, false] {
      let client = HostClient(
        channel: ListingChannel { method, params in
          if method == "market.sharedListing" {
            if missing { throw HostRequestError(code: "unknown_method", message: "Unavailable") }
            return ["state": "gone"]
          }
          #expect(method == "market.community")
          #expect(params["publisher"] == "alex")
          let other: JSONValue = [
            "id": "aaaaaaaaaa", "name": "report", "slug": "report", "handle": "another", "kind": "theme",
            "visibility": "public", "updatedAt": "today",
          ]
          let exact: JSONValue = [
            "id": "abcdefgh23", "name": "Weekly", "slug": "report", "handle": "alex", "kind": "theme",
            "visibility": "public", "updatedAt": "today",
          ]
          if params["cursor"] == nil {
            return ["signedIn": true, "items": [other], "yours": [exact], "next": "page2"]
          }
          #expect(params["cursor"] == "page2")
          return ["signedIn": true, "items": missing ? [] : [exact], "yours": []]
        })
      let result = try await client.resolveMarketplaceLink(link)
      #expect(result == (missing ? .gone : .found("abcdefgh23")))
    }
  }
}

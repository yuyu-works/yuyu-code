import Foundation
import Testing

@testable import YuyuKit

@Suite struct RelayResponseTests {
  private let issued = Date(timeIntervalSince1970: 1_763_200_000)
  private let date = "Sat, 15 Nov 2025 09:46:40 GMT"

  private func service(
    _ body: JSONValue, headers: [String: String], skew: TimeInterval = 0, status: Int = 200
  ) -> AccountService {
    let wall = issued + skew
    return AccountService(
      fetch: { request in
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
        return (try JSONEncoder().encode(body), response)
      }, now: { wall })
  }

  @Test func theResponseDateBoundsEachAdvertisedLifetimeEvenOnASkewedPhone() async throws {
    let end = issued + 86_400
    let body: JSONValue = [
      "token": "kr1.main", "expiresAt": 1_763_203_600_000, "validUntil": 1_763_286_400_000,
      "nodeTokens": [
        "hk-1": [
          "token": .string(nodeToken("hk-1")), "expiresAt": 1_763_203_600_000, "validUntil": 1_763_286_400_000,
        ]
      ],
    ]
    for skew in [-7200.0, -180, 180, 7200] {
      let grant = try await service(body, headers: ["Date": date], skew: skew).relayToken("access")
      #expect(grant.serverDate == issued)
      #expect(grant.validUntil == end)
      #expect(grant.nodeTokens["hk-1"]?.validUntil == end)
    }
    for headers in [[String: String](), ["Date": "unreadable"]] {
      let grant = try await service(body, headers: headers, skew: -180).relayToken("access")
      #expect(grant.serverDate == nil)
      #expect(grant.validUntil == nil)
      #expect(grant.nodeTokens["hk-1"]?.validUntil == nil)
    }
  }

  @Test func legacyAndMixedResponsesUseTheDateOnlyWithAnAdvertisedDeadline() async throws {
    let headers = ["Date": date]
    var body: JSONObject = ["token": "kr1.main", "expiresAt": 1_763_203_600_000, "nodeTokens": [:]]
    let legacy = try await service(.object(body), headers: headers).relayToken("access")
    #expect(legacy.serverDate == nil)
    #expect(legacy.emptyNodeList == true)
    body["nodeTokens"] = [
      "hk-1": [
        "token": .string(nodeToken("hk-1")), "expiresAt": 1_763_203_600_000, "validUntil": 1_763_203_600_000,
      ]
    ]
    let mixed = try await service(.object(body), headers: headers).relayToken("access")
    #expect(mixed.serverDate == issued)
    #expect(mixed.emptyNodeList == false)
    #expect(mixed.nodeTokens["hk-1"]?.validUntil == issued + 3600)
  }

  @Test func ordinaryAndDesktopResponsesKeepTheirSeparateScopes() async throws {
    let desktop = "kr2.\(Data(#"{"n":"hk-1","rd":3}"#.utf8).base64URL).sig"
    let body: JSONValue = [
      "token": "kr1.main", "expiresAt": 1_763_203_600_000, "validUntil": 1_763_243_200_000,
      "nodeTokens": [
        "hk-1": ["token": .string(desktop), "expiresAt": 1_763_203_600_000, "validUntil": 1_763_243_200_000]
      ],
    ]
    let account = service(body, headers: ["Date": date])
    let ordinary = try await account.relayToken("access")
    #expect(ordinary.emptyNodeList == false)
    #expect(ordinary.nodeTokens.isEmpty)
    let dedicated = try await account.relayToken("access", remoteDesktop: true)
    #expect(dedicated.serverDate == nil)
    #expect(dedicated.emptyNodeList == nil)
    #expect(dedicated.validUntil == nil)
    #expect(dedicated.nodeTokens["hk-1"]?.token == desktop)
    #expect(dedicated.nodeTokens["hk-1"]?.validUntil == nil)
  }

  @Test func retryAfterUsesTheServerDateEvenWithAnUnreadableErrorBody() async throws {
    let errors: [JSONValue] = [["error": "rate_limited"], .null]
    for body in errors {
      for value in ["120", "Sat, 15 Nov 2025 09:48:40 GMT"] {
        let headers = ["Date": date, "Retry-After": value]
        do {
          _ = try await service(body, headers: headers, skew: 7200, status: 429).relayToken("access")
          Issue.record("Expected a rate limit")
        } catch let error as AccountServiceError {
          #expect(error.status == 429)
          #expect(error.retryAfter == 120)
        }
      }
    }
  }
}

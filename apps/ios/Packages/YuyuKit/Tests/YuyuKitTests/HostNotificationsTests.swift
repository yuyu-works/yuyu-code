import Foundation
import Testing

@testable import YuyuKit

@Suite struct HostNotificationsTests {
  @Test func subscriptionAlertsRespectTheHostOfferExceptOnDisabledRelease() throws {
    let key = Data(repeating: 1, count: 32)
    let disabled: [String?] = ["0.2.14", "0.2.15", "0.2.16", "0.2.17", "v0.2.17+2550"]
    let versions = disabled + ["0.2.18", "0.2.19", "0.0.0", "development", nil]
    for offered: Bool? in [true, false, nil] {
      var choices: JSONObject = [
        "permission": true, "turnEnded": false, "errors": true, "routines": false, "onlyAway": true,
        "details": true, "muted": [], "planLimits": true,
      ]
      if let offered { choices["subscriptionExpiry"] = .bool(offered) }
      let reply: JSONValue = [
        "choices": .object(choices),
        "target": ["apns": true, "activityStart": false, "activityUpdate": false],
        "signedIn": true,
        "host": ["id": .string(Relay.hostId(publicKey: key)), "key": .string(key.base64URL)],
      ]
      for version in versions {
        let state = try #require(NotificationsState(json: reply, hostVersion: version))
        #expect(state.choices.subscriptionExpiry == (disabled.contains(version) ? nil : offered))
        #expect(state.choices.planLimits == true)
      }
    }
  }
}

import Foundation
import Testing

@testable import YuyuKit

@Suite struct HostNotificationsTests {
  @Test func turningOnRespectsSavedKindsEvenIfNoneAreOffered() throws {
    let key = Data(repeating: 1, count: 32)
    let reply: JSONValue = [
      "choices": [
        "permission": false, "turnEnded": false, "errors": false, "routines": false,
        "onlyAway": true, "details": true, "muted": [],
      ],
      "target": ["apns": true, "activityStart": false, "activityUpdate": false],
      "signedIn": true,
      "host": ["id": .string(Relay.hostId(publicKey: key)), "key": .string(key.base64URL)],
    ]
    let host = try #require(NotificationsState(json: reply, hostVersion: "0.2.13"))
    #expect(!host.offersPlanLimits)
    let off = NotificationsUpdate(permission: false, turnEnded: false, errors: false, routines: false)
    #expect(host.fromSwitchUpdate(off, on: true, before: ["planLimits"]) == off)
    #expect(host.fromSwitchUpdate(off, on: false, before: []) == off)
    let first = host.fromSwitchUpdate(off, on: true, before: [])
    #expect(first.permission == true && first.turnEnded == true && first.errors == true)
    #expect(first.routines == false && first.planLimits == nil)
  }

  @Test func enablingWithOnlyPlanAlertsElsewhereRestoresOrdinaryAlerts() throws {
    let key = Data(repeating: 1, count: 32)
    let reply: JSONValue = [
      "choices": [
        "permission": false, "turnEnded": false, "errors": false, "routines": false, "onlyAway": true,
        "details": true, "muted": [], "planLimits": false,
      ],
      "target": ["apns": true, "activityStart": false, "activityUpdate": false],
      "signedIn": true,
      "host": ["id": .string(Relay.hostId(publicKey: key)), "key": .string(key.base64URL)],
    ]
    let host = try #require(NotificationsState(json: reply))
    // The only sending computer offers no inheritable kinds after filtering out plan alerts.
    let empty = NotificationsUpdate(permission: false, turnEnded: false, errors: false, planLimits: false)
    let enabled = host.masterSwitchUpdate(empty, turningOn: true)
    #expect(enabled.permission == true && enabled.turnEnded == true && enabled.errors == true)
    #expect(enabled.planLimits == false)
    let saved = NotificationsUpdate(permission: false, planLimits: true)
    #expect(host.masterSwitchUpdate(saved, turningOn: true) == saved)
    #expect(host.masterSwitchUpdate(empty) == empty)
  }

  @Test func taskNoticeRequiresVisibleApprovalEntry() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let source = try String(
      contentsOf: root.appendingPathComponent("YuyuCode/Notifications/NotificationsModel.swift"), encoding: .utf8)
    let check = try #require(
      source.components(separatedBy: "func isInFront(_ notice: PushNotice)").last?.components(
        separatedBy: "func sessionSoundContext"
      ).first)
    let page = try String(contentsOf: root.appendingPathComponent("YuyuCode/Tasks/TaskScreen.swift"), encoding: .utf8)
    #expect(page.contains("panel == nil && stepOpened == nil"))
    #expect(page.contains("visibleTaskApprovals[approvalPage]"))
    #expect(check.contains("visibleTaskApprovals"))
  }

  @Test func planAlertsAreOffUntilChosenAndSurviveTheMasterSwitch() throws {
    let key = Data(repeating: 1, count: 32)
    func read(_ version: String?, _ saved: Bool?) throws -> NotificationsState {
      var choices: JSONObject = [
        "permission": true, "turnEnded": false, "errors": true, "routines": false, "onlyAway": true,
        "details": true, "muted": [],
      ]
      if let saved { choices["planLimits"] = .bool(saved) }
      let reply: JSONValue = [
        "choices": .object(choices),
        "target": ["apns": true, "activityStart": false, "activityUpdate": false],
        "signedIn": true,
        "host": ["id": .string(Relay.hostId(publicKey: key)), "key": .string(key.base64URL)],
      ]
      return try #require(NotificationsState(json: reply, hostVersion: version))
    }
    for version: String? in [nil, "0.0.0", "development", "0.2.13", "0.2.14-beta"] {
      let old = try read(version, nil)
      #expect(!old.offersPlanLimits)
      for saved in [true, false] {
        let explicit = try read(version, saved)
        #expect(explicit.offersPlanLimits)
        #expect(explicit.choices.planLimits == saved)
      }
    }
    for version in ["0.2.14", "0.2.18", "0.2.19"] {
      let fresh = try read(version, nil)
      #expect(fresh.offersPlanLimits)
      #expect(fresh.choices.planLimits == nil)
      #expect(NotificationsUpdate(planLimits: true).json == ["choices": ["planLimits": true]])
      for saved: Bool? in [nil, true, false] {
        let before = try read(version, saved)
        let off = before.masterSwitchUpdate(NotificationsUpdate(permission: false, planLimits: false))
        #expect(off.json["choices"]?["planLimits"] == saved.map { _ in JSONValue.bool(false) })
        let disabled = try read(version, off.planLimits)
        let restored = disabled.masterSwitchUpdate(NotificationsUpdate(permission: true, planLimits: saved == true))
        #expect(restored.json["choices"]?["planLimits"] == saved.map { JSONValue.bool($0) })
        #expect(restored.permission == true)
      }
    }
    let suite = "notification-choices-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let mac = "notifications.from.mac"
    let pc = "notifications.from.pc"
    defaults.set(["planLimits"], forKey: mac)
    defaults.set(["permission", "planLimits"], forKey: pc)
    func turnOn(_ host: String, state: NotificationsState) -> NotificationsUpdate {
      let kinds = defaults.stringArray(forKey: "notifications.from.\(host)") ?? []
      return state.masterSwitchUpdate(NotificationsUpdate(planLimits: kinds.contains("planLimits")))
    }
    let off = try read("0.2.18", false)
    let update = turnOn("mac", state: off)
    #expect(update.planLimits == true)
    off.consumeRestoredPlanLimit(on: "mac", defaults: defaults)
    #expect(turnOn("mac", state: off).planLimits == true)
    let restored = try read("0.2.18", update.planLimits)
    restored.consumeRestoredPlanLimit(on: "mac", defaults: defaults)
    #expect(restored.choices.planLimits == true)
    let manuallyDisabled = try read("0.2.18", false)
    #expect(turnOn("mac", state: manuallyDisabled).planLimits == false)
    #expect(turnOn("pc", state: off).planLimits == true)
    restored.consumeRestoredPlanLimit(on: "pc", defaults: defaults)
    #expect(defaults.stringArray(forKey: pc) == ["permission"])
    #expect(try turnOn("other", state: read("0.2.18", nil)).planLimits == nil)
  }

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

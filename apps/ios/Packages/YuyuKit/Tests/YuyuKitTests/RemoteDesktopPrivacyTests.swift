import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopPrivacyTests {
  typealias Privacy = RemoteDesktopPrivacy
  typealias Host = RemoteDesktopHostToViewerControl
  let supported = RemoteDesktopCapabilities(names: ["privacy.screen"])

  private func ready(_ state: Privacy.State = .off, removable: Bool = false) -> Privacy {
    var privacy = Privacy()
    privacy.ready(supported)
    privacy.changed(state, removable: removable)
    return privacy
  }

  @Test func firstReady() {
    var privacy = Privacy()
    privacy.ready(supported)
    #expect(privacy == ready())
    #expect(privacy.visible && privacy.enabled && !privacy.selected && !privacy.removable)
    #expect(!privacy.removalRestricted)
  }

  @Test func nextReadyKeepsReportButCancelsRequest() {
    var privacy = ready(.on, removable: true)
    _ = privacy.press()
    privacy.ready(supported)
    #expect(privacy == ready(.on, removable: true))
    #expect(!privacy.removalRestricted)
  }

  @Test func unsupportedReady() {
    var privacy = ready(.failed)
    _ = privacy.press()
    privacy.ready(.init())
    #expect(privacy == Privacy())
    #expect(!privacy.visible && !privacy.enabled)
    #expect(!privacy.removalRestricted)
  }

  @Test func ignoresUnadvertisedChanges() {
    var privacy = Privacy()
    privacy.changed(.on, removable: true)
    let request = privacy.press()
    #expect(request == nil && privacy == Privacy())
    #expect(!privacy.removalRestricted)
  }

  @Test func replySettlesRequestAndPermissionCanChangeAlone() {
    var privacy = ready()
    _ = privacy.press()
    privacy.changed(.on, removable: false)
    #expect(privacy.selected && !privacy.enabled)
    #expect(privacy.removalRestricted)
    privacy.changed(.on, removable: true)
    #expect(privacy.enabled)
    #expect(!privacy.removalRestricted)
  }

  @Test func coverAndRetryKeepWarningUntilReply() {
    var privacy = ready()
    let cover = privacy.press()
    #expect(cover == true && privacy.selected && !privacy.enabled)
    privacy.changed(.failed, removable: false)
    #expect(privacy.warns && !privacy.selected)
    #expect(!privacy.removalRestricted)
    let retry = privacy.press()
    #expect(retry == true && privacy.selected && privacy.warns)
    #expect(!privacy.removalRestricted)
    privacy.changed(.on, removable: true)
    #expect(!privacy.warns && privacy.selected)
    #expect(!privacy.removalRestricted)
  }

  @Test func remove() {
    var privacy = ready(.on, removable: true)
    let request = privacy.press()
    #expect(request == false && !privacy.selected && !privacy.enabled)
    #expect(!privacy.removalRestricted)
  }

  @Test func cannotRemove() {
    var privacy = ready(.on)
    let request = privacy.press()
    #expect(request == nil && privacy == ready(.on))
    #expect(privacy.removalRestricted)
    privacy.reconnecting()
    #expect(!privacy.removalRestricted)
    privacy.ready(supported)
    #expect(privacy.removalRestricted)
  }

  @Test func noSecondPress() {
    var privacy = ready()
    _ = privacy.press()
    let again = privacy.press()
    #expect(again == nil && privacy.selected && !privacy.enabled)
    #expect(!privacy.removalRestricted)
  }

  @Test func timeoutThenLateReply() {
    var privacy = ready(.on, removable: true)
    _ = privacy.press()
    privacy.timeout()
    #expect(privacy == ready(.on, removable: true))
    privacy.changed(.off, removable: false)
    #expect(privacy == ready())
    #expect(!privacy.removalRestricted)
  }

  @Test func reconnectingKeepsReport() {
    var privacy = ready(.failed)
    _ = privacy.press()
    privacy.reconnecting()
    let request = privacy.press()
    #expect(privacy.visible && !privacy.enabled && !privacy.warns && !privacy.selected && request == nil)
    privacy.ready(supported)
    #expect(privacy == ready(.failed))
    #expect(!privacy.removalRestricted)
  }

  @Test func endForgetsReport() {
    var privacy = ready(.on, removable: true)
    privacy.end()
    #expect(privacy == Privacy())
    #expect(!privacy.removalRestricted)
  }

  @Test func wireAndNoReplayOnAnotherRoute() {
    for on in [true, false] {
      let request = RemoteDesktopViewerToHostControl.sessionSetPrivacy(on: on)
      #expect(request.json == ["type": "session.setPrivacy", "on": .bool(on)])
      #expect(!request.isSetting)
    }
    for state in [Privacy.State.on, .off, .failed] {
      #expect(
        Host(json: ["type": "privacy.changed", "state": .string(state.rawValue), "removable": true])
          == .privacyChanged(state, removable: true))
    }
    #expect(Host(json: ["type": "privacy.changed", "state": "on"]) == .privacyChanged(.on, removable: false))
    #expect(
      Host(json: ["type": "privacy.changed", "state": "other", "removable": "true"])
        == .privacyChanged(.off, removable: false))
    #expect(
      Host(json: ["type": "privacy.changed", "state": true, "removable": 1])
        == .privacyChanged(.off, removable: false))
    #expect(Host(json: ["type": false]) == nil)
    #expect(RemoteDesktopCapabilities(["privacy.screen", 1]) == supported)
    #expect(RemoteDesktopCapabilities("privacy.screen").names.isEmpty)
  }

  @Test func legacyNoticesLeaveOtherWarningsAlone() {
    for name in ["privacy_uncovered", "privacy_covered"] {
      guard case .notice(let code, _, _, _)? = Host(json: ["type": "notice", "code": .string(name)]) else {
        Issue.record("Missing notice")
        return
      }
      #expect(code.effect(on: nil, message: "warning") == .keep)
      #expect(code.effect(on: .permissionLost, message: "warning") == .keep)
    }
  }
}

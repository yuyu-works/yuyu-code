import Foundation
import Testing

@testable import YuyuKit

@MainActor @Suite struct RemoteDesktopReturnTests {
  private typealias Size = RemoteDesktopViewport.Size
  private let desktop = Size(width: 3840, height: 2160)
  private let phone = Size(width: 800, height: 400)
  private let side = RemoteDesktopDisplay(id: 12, index: 2, name: "", width: 3840, height: 2160)
  private let owner = NSObject()
  private let host = NSObject()
  private let page = UUID()
  private let now = ContinuousClock.now

  private var position: RemoteDesktopPosition {
    RemoteDesktopPosition(.init(scale: 3, panX: -240, panY: -120), video: desktop, container: phone)
  }

  private func saved() -> RemoteDesktopReturn {
    let recent = RemoteDesktopReturn()
    _ = recent.enter(page, account: "me", owner: owner, pairing: host, host: "A", at: now - .seconds(600))
    recent.leave(page, (side, position, .crisp), at: now)
    return recent
  }

  @Test(arguments: [299, 300, 301])
  func expiresFromLeaving(seconds: Int) {
    let recent = saved()
    let picture = recent.enter(
      UUID(), account: "me", owner: owner, pairing: host, host: "A", at: now + .seconds(seconds))
    #expect((picture != nil) == (seconds < 300))
    if seconds == 299 {
      #expect(picture?.display == side && picture?.quality == .crisp && picture?.position == position)
      // A visit that never showed a picture cannot extend the original deadline.
      let retry = recent.enter(UUID(), account: "me", owner: owner, pairing: host, host: "A", at: now + .seconds(300))
      #expect(retry == nil)
    }
  }

  @Test func aDifferentIdentityNeverRestoresTheOldPosition() {
    for changed in ["account", "sign-in", "pairing", "computer", "process"] {
      let recent = changed == "process" ? RemoteDesktopReturn() : saved()
      let other = recent.enter(
        UUID(), account: changed == "account" ? "you" : "me", owner: changed == "sign-in" ? NSObject() : owner,
        pairing: changed == "pairing" ? NSObject() : host, host: changed == "computer" ? "B" : "A", at: now)
      #expect(other == nil)
      recent.leave(page, (side, position, .crisp), at: now)
      let back = recent.enter(UUID(), account: "me", owner: owner, pairing: host, host: "A", at: now)
      #expect(back == nil)
    }
  }

  @Test func restoresTheUnliftedCenterWithinNewBounds() throws {
    let view = RemoteDesktopViewport(scale: 3, panX: -240, panY: -120)
    let center = try #require(view.normalizedPoint(for: .init(x: 400, y: 200), videoSize: desktop, containerSize: phone))
    for (video, container) in [
      (Size(width: 1920, height: 1080), phone), (Size(width: 1440, height: 1080), phone),
      (desktop, Size(width: 400, height: 800)),
    ] {
      let restored = position.viewport(video: video, container: container, covers: .init(right: 40))
      let point = RemoteDesktopViewport.Point(x: container.width / 2, y: container.height / 2)
      let actual = try #require(restored.normalizedPoint(for: point, videoSize: video, containerSize: container))
      #expect(restored.scale == 3)
      #expect(abs(actual.x - center.x) < 0.000001)
      if container.height > container.width {
        #expect(restored.panY == 0)
      } else {
        #expect(abs(actual.y - center.y) < 0.000001)
      }
    }
  }

  @Test func keyboardLiftIsNotPartOfTheSavedPicture() {
    var view = RemoteDesktopViewport(scale: 3, panX: -240, panY: -120)
    view.covers = .init(top: 12, bottom: 64)
    let saved = RemoteDesktopPosition(view, video: desktop, container: phone)
    let restored = saved.viewport(video: desktop, container: phone, covers: view.covers)
    #expect(abs(restored.panX - view.panX) < 0.000001)
    #expect(abs(restored.panY - view.panY) < 0.000001)
  }

  @Test func reconnectingOnlyExplainsAnOfflineComputer() throws {
    let host = String(repeating: "Office Mac ", count: 12) + "二号"
    let quitting = "Yuyu Code is quitting or restarting on %@. Remote Desktop will reconnect automatically when it’s back."
    let updating = "%@ is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes."
    let offline = "%@ is offline. Remote Desktop will reconnect automatically when it’s back online."
    for (stop, update, expected) in [(true, true, quitting), (true, false, quitting), (false, true, updating),
      (false, false, offline)]
    {
      let reason = RemoteDesktopReturn.waiting(for: host, online: false, stopping: stop, updating: update)
      #expect(reason == expected.replacingOccurrences(of: "%@", with: host))
      #expect(RemoteDesktopReturn.waiting(for: host, online: true, stopping: stop, updating: update) == nil)
    }
    let other = RemoteDesktopReturn.waiting(for: "Laptop", online: false, stopping: false, updating: false)
    #expect(other == offline.replacingOccurrences(of: "%@", with: "Laptop"))

    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { root.deleteLastPathComponent() }
    let data = try Data(contentsOf: root.appendingPathComponent("YuyuCode/Resources/Yuyu.xcstrings"))
    let catalog = try JSONDecoder().decode(JSONValue.self, from: data)
    for (key, text) in [
      ("Reconnecting…", "正在重新连接"),
      (quitting, "%@ 上的鱼鱼 Code 正在退出或重启，回来后会自动接上"),
      (updating, "%@ 正在更新鱼鱼 Code，装好后会自动接上"),
      (offline, "%@ 离线了，上线后会自动接上"),
    ] {
      let values = catalog["strings"]?[key]?["localizations"]
      #expect(values?["zh-Hans"]?["stringUnit"]?["value"]?.stringValue == text)
    }
  }
}

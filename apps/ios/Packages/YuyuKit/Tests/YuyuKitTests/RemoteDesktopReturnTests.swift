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

  private func displayed(_ display: RemoteDesktopDisplay) -> RemoteDesktopDisplaySwitch {
    var screen = RemoteDesktopDisplaySwitch()
    _ = screen.receive(.displaysChanged(displays: [display], activeDisplayIndex: display.index), foreground: true)
    screen.rendered()
    return screen
  }

  private func saved() -> RemoteDesktopReturn {
    let recent = RemoteDesktopReturn()
    _ = recent.enter(page, account: "me", owner: owner, pairing: host, host: "A", at: now - .seconds(600))
    recent.leave(page, screen: displayed(side), position: position, at: now)
    return recent
  }

  @Test(arguments: [299, 300, 301])
  func expiresFromLeaving(seconds: Int) {
    let recent = saved()
    let picture = recent.enter(
      UUID(), account: "me", owner: owner, pairing: host, host: "A", at: now + .seconds(seconds))
    #expect((picture != nil) == (seconds < 300))
    if seconds == 299 {
      #expect(picture?.display == side && picture?.position == position)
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
      recent.leave(page, screen: displayed(side), position: position, at: now)
      let back = recent.enter(UUID(), account: "me", owner: owner, pairing: host, host: "A", at: now)
      #expect(back == nil)
    }
  }

  @Test(arguments: ["before", "opening", "failed", "rendered", "never", "noMetadata"], [299, 300, 301])
  func retryKeepsOnlyTheLastScreenActuallyShown(_ stage: String, seconds: Int) throws {
    let recent = saved()
    let otherPage = UUID()
    let savedPicture = recent.enter(otherPage, account: "me", owner: owner, pairing: host, host: "A", at: now)
    var screen = RemoteDesktopDisplaySwitch()
    screen.shown = try #require(savedPicture?.display)
    let main = RemoteDesktopDisplay(id: 11, index: 1, name: "", width: 1920, height: 1080, primary: true)
    let list = [main, side]
    _ = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 2), foreground: true)
    var live = RemoteDesktopPosition()
    if stage != "never" {
      screen.rendered()
      screen.begin(index: 1)
      _ = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 1), foreground: true)
      screen.rendered()
      live.record(.init(scale: 2, panX: 110, panY: 90), video: desktop, container: phone)
    }
    if stage != "before" { screen.reset() }
    if stage == "failed" || stage == "never" { screen.reset() }
    if stage == "rendered" || stage == "noMetadata" {
      let ready = try #require(RemoteDesktopHostToViewerControl(json: [
        "type": "session.ready", "viewerId": "v", "activeDisplayIndex": 1,
      ]))
      if stage == "rendered" {
        _ = screen.receive(.displaysChanged(displays: list, activeDisplayIndex: 1), foreground: true)
      } else {
        _ = screen.receive(ready, foreground: true)
      }
      screen.rendered()
    }
    let left = now + .seconds(10)
    recent.leave(otherPage, screen: screen, position: live, at: left)
    if stage == "never" {
      let original = recent.enter(UUID(), account: "me", owner: owner, pairing: host, host: "A", at: left)
      #expect(original?.display == side && original?.position == position)
    }
    let next = recent.enter(UUID(), account: "me", owner: owner, pairing: host, host: "A", at: left + .seconds(seconds))
    if seconds == 299 && stage != "never" && stage != "noMetadata" {
      #expect(next?.display == main && next?.position == live.saved)
    } else {
      #expect(next == nil)
    }
  }

  @Test func qualityOutlivesThePictureAndStaysWithItsAccountAndComputer() throws {
    let suite = "desktop-quality-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func page(_ target: HostInfo, account: String = "me", instance: String = "official") -> RemoteDesktopQualityChoice {
      .init(instance: instance, account: account, host: target.id, defaults: UserDefaults(suiteName: suite))
    }
    let a = HostInfo(id: "A", name: "Office", kind: .desktop)
    let b = HostInfo(id: "B", name: "Office", kind: .desktop)
    let first = page(a)
    #expect(first.value == nil && page(b).value == nil)
    #expect(first.select(.crisp))
    let recent = saved()
    let second = page(a)
    #expect(second.value == .crisp)
    #expect(second.select(.auto))
    #expect(!second.select(.auto))
    let returning = UUID()
    let picture = recent.enter(returning, account: "me", owner: owner, pairing: host, host: "A", at: now + .seconds(10))
    #expect(picture?.display == side && first.value == .auto)
    recent.leave(returning, screen: displayed(side), position: position, at: now + .seconds(20))
    let expired = recent.enter(UUID(), account: "me", owner: owner, pairing: host, host: "A", at: now + .seconds(321))
    #expect(expired == nil && page(a).value == .auto)
    #expect(page(b).value == nil && page(a, account: "you").value == nil && page(a, instance: "work").value == nil)
    let other = page(b)
    #expect(other.select(.native))
    #expect(page(a).value == .auto && page(b).value == .native)
  }

  @Test func invalidOrMissingQualityNeverOverridesTheComputer() throws {
    let suite = "desktop-quality-\(UUID())"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    @MainActor final class Pairing { var current = true }
    let pairing = Pairing()
    let choice = RemoteDesktopQualityChoice(instance: "work", account: "me", host: "A", defaults: defaults) {
      pairing.current
    }
    #expect(choice.select(.smooth))
    let key = try #require(defaults.persistentDomain(forName: suite)?.keys.first)
    pairing.current = false
    #expect(choice.value == nil && !choice.select(.auto))
    #expect(defaults.string(forKey: key) == "smooth")
    defaults.set("unsupported", forKey: key)
    let reopened = RemoteDesktopQualityChoice(instance: "work", account: "me", host: "A", defaults: defaults)
    #expect(reopened.value == nil)
    for (account, host) in [(String?.none, "A"), ("", "A"), ("me", "")] {
      let local = RemoteDesktopQualityChoice(instance: "work", account: account, host: host, defaults: defaults)
      #expect(local.value == nil)
      #expect(local.select(.native))
      #expect(local.value == .native)
    }
    #expect(defaults.persistentDomain(forName: suite)?.count == 1)
    let local = RemoteDesktopQualityChoice(instance: "work", account: "me", host: "A", defaults: nil)
    #expect(local.select(.auto))
    #expect(local.value == .auto)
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

  @Test(arguments: ["before", "pressed", "pending"])
  func clampedCenterIsAppliedOnlyOnce(_ resize: String) throws {
    let landscape = Size(width: 844, height: 390)
    let portrait = Size(width: 390, height: 844)
    let covers = RemoteDesktopViewport.Covers(top: 47, bottom: 98)
    var position = RemoteDesktopPosition(
      .init(scale: 3, panY: -292.5), video: desktop, container: landscape)
    var canvas = RemoteDesktopCanvasTouch()
    var context = RemoteDesktopCanvasTouch.Context(
      isTrackpad: false, canControl: true, videoSize: desktop, containerSize: portrait)
    func layout(_ video: Size) {
      context.videoSize = video
      context.viewport = position.viewport(video: video, container: portrait, covers: covers)
      position.record(context.viewport, video: video, container: portrait)
    }
    layout(desktop)
    #expect(context.viewport.scale == 3 && context.viewport.panY == 0)
    let smaller = Size(width: 1440, height: 1080)
    let finger = RemoteDesktopCanvasTouch.Finger(id: 1, point: .init(x: 195, y: 478.25))
    var pointer = RemoteDesktopHardwarePointer()
    pointer.countsClicks = true
    var sticky = RemoteDesktopStickyModifiers()
    func mouse(_ action: RemoteDesktopHardwarePointer.Action) -> [RemoteDesktopInputEvent] {
      let sample = pointer.prepare(action, at: finger.point, in: .init(
        viewport: context.viewport, video: context.videoSize, container: portrait, lift: 0, keyboardTop: nil,
        canControl: true, hasPicture: true, live: true, isMac: true, screenWidth: context.videoSize.width))
      return pointer.handle(sample, modifiers: [], sticky: &sticky)
    }
    if resize == "before" { layout(smaller) }
    let down = try #require(canvas.picturePoint(at: finger.point, in: context))
    let press = mouse(.buttons([.left], taps: 1))
    #expect(press == [.mouseButton(button: .left, action: .down, x: down.x, y: down.y, clicks: 1)])
    _ = canvas.touchesBegan([finger], at: 1, in: context)
    if resize == "pressed" { layout(smaller) }
    _ = canvas.touchesEnded([finger], at: 1.04, in: context)
    if resize == "pending" { layout(smaller) }
    let actions = canvas.settleTap(in: context)
    #expect(actions == [.directClick(point: finger.point, order: .first)])
    let up = try #require(canvas.picturePoint(at: finger.point, in: context))
    let release = mouse(.buttons([]))
    #expect(release == [.mouseButton(button: .left, action: .up, x: up.x, y: up.y, clicks: 1)])
    #expect(context.viewport.panY == 0 && abs(down.y - 0.59316) < 0.00001 && abs(up.y - down.y) < 0.00001)
  }

  @Test func updatingExpiresOnTheWaitingPage() {
    let start = Date(timeIntervalSince1970: 10)
    let update = HostUpdateTracker(restartSession: .init(fromVersion: "1", startedAt: start))
    let before = start.addingTimeInterval(299)
    let deadline = start.addingTimeInterval(300)
    let after = start.addingTimeInterval(301)
    let ticks = RemoteDesktopReturn.refreshDates(update, now: before)
    #expect(ticks == [before, deadline])
    #expect(RemoteDesktopReturn.refreshDates(update, now: after) == [after])
    func reason(_ time: Date, online: Bool = false, stopping: Bool = false) -> String? {
      RemoteDesktopReturn.waiting(for: "Mac", online: online, stopping: stopping, update: update, at: time)
    }
    #expect((ticks + [after]).map { reason($0)?.contains("is offline") } == [false, true, true])
    #expect(reason(before)?.contains("is updating") == true)
    #expect(reason(before, stopping: true)?.contains("quitting") == true)
    #expect(reason(before, online: true) == nil)
  }

  @Test func reconnectingOnlyExplainsAnOfflineComputer() throws {
    let host = String(repeating: "Office Mac ", count: 12) + "二号"
    let quitting = "Yuyu Code is quitting or restarting on %@. Remote Desktop will reconnect automatically when it’s back."
    let updating = "%@ is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes."
    let offline = "%@ is offline. Remote Desktop will reconnect automatically when it’s back online."
    for (stop, update, expected) in [(true, true, quitting), (true, false, quitting), (false, true, updating),
      (false, false, offline)]
    {
      let tracker = update ? HostUpdateTracker(restartSession: .init(fromVersion: "1", startedAt: .now)) : nil
      let reason = RemoteDesktopReturn.waiting(for: host, online: false, stopping: stop, update: tracker)
      #expect(reason == expected.replacingOccurrences(of: "%@", with: host))
      #expect(RemoteDesktopReturn.waiting(for: host, online: true, stopping: stop, update: tracker) == nil)
    }
    let other = RemoteDesktopReturn.waiting(for: "Laptop", online: false, stopping: false, update: nil)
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

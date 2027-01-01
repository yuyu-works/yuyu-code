import Foundation
import Testing

@testable import YuyuKit

@MainActor private func until(_ place: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
  let deadline = ContinuousClock.now + patience
  while !ready(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
  try #require(ready(), sourceLocation: place)
}

extension AudioDesktop {
  /// What the phone asked for so far, in order.
  fileprivate var asked: [Bool] { messages.compactMap { $0["type"] == "audio.mute" ? $0["on"]?.boolValue : nil } }
}

@MainActor @Suite(ShownLanguageScope("en")) final class RemoteDesktopMuteThereTests {
  private let domain = "DesktopMute." + UUID().uuidString
  private let output = RemoteDesktopAudioTests.Sound()
  private let access = RemoteDesktopAudioAccess()
  private var notices: [RemoteDesktopMuteThere.Notice] = []

  deinit { UserDefaults(suiteName: domain)?.removePersistentDomain(forName: domain) }

  private func phone(_ computer: String = "first", controls: Bool = true) -> RemoteDesktopAudioListener {
    access.update(AppLockState(isEnabled: false), unlocking: false)
    let phone = RemoteDesktopAudioListener(
      hostID: computer, access: access, defaults: UserDefaults(suiteName: domain)!, decoder: output,
      player: output, retryDelay: .milliseconds(30))
    phone.setWindowActive(true)
    phone.setControls(controls)
    phone.onMuteNotice = { [unowned self] in notices.append($0) }
    return phone
  }

  /// A phone that plays the computer's sound, with the switch there or not.
  private func listening(_ phone: RemoteDesktopAudioListener, offers: Bool = true) async throws -> AudioDesktop {
    let host = try AudioDesktop()
    try await host.open(phone, offersMute: offers)
    if !phone.selected { phone.toggle() }
    _ = try await host.listening(1)
    return host
  }

  @Test func anOlderComputerShowsNothingAndIsNeverAsked() async throws {
    let phone = phone()
    let host = try await listening(phone, offers: false)
    defer { host.close() }
    phone.toggleMute()
    try await host.answerMute("on", requested: true)
    try await host.exchange()
    #expect(!phone.muteThere.visible && !phone.muteThere.selected)
    #expect(host.asked.isEmpty && notices.isEmpty)
  }

  @Test func theSwitchFollowsWhatTheComputerConfirms() async throws {
    let phone = phone()
    let host = try AudioDesktop()
    defer { host.close() }
    try await host.open(phone, offersMute: true)
    #expect(!phone.muteThere.visible)
    phone.toggle()
    try await until { phone.muteThere.visible }
    #expect(!phone.muteThere.selected)
    for _ in 0..<3 { phone.toggleMute() }
    // The word it greets each listener with is no answer yet.
    try await host.answerMute("off", requested: false)
    phone.toggleMute()
    #expect(!phone.muteThere.selected)
    try await host.answerMute("off", requested: true)
    #expect(phone.muteThere.selected)
    try await host.answerMute("on", requested: true)
    #expect(phone.muteThere.selected && phone.selected)
    // The sound here, the picture and the keys go on.
    try await host.exchange()
    for _ in 0..<3 { phone.toggleMute() }
    #expect(phone.muteThere.selected)
    try await host.answerMute("off", requested: false)
    #expect(phone.muteThere.visible && !phone.muteThere.selected)
    #expect(host.asked == [true, false] && host.attempts == 1 && notices.isEmpty)
    // Another viewer's request does not light it.
    try await host.answerMute("on", requested: false)
    #expect(!phone.muteThere.selected)
  }

  @Test(arguments: ["sound", "control", "window", "connection"])
  func theSwitchGoesAndTheChoiceComesBackOnce(_ lost: String) async throws {
    let phone = phone()
    var host = try await listening(phone)
    defer { host.close() }
    try await until { phone.muteThere.visible }
    phone.toggleMute()
    try await host.answerMute("on", requested: true)
    #expect(phone.muteThere.selected)
    switch lost {
    case "sound": phone.toggle()
    case "control": phone.setControls(false)
    case "window": phone.setWindowActive(false)
    default:
      phone.update(session: nil)
      host.close()
    }
    #expect(!phone.muteThere.visible && !phone.muteThere.selected)
    phone.toggleMute()
    let before = lost == "connection" ? 0 : 1
    switch lost {
    case "sound": phone.toggle()
    case "control": phone.setControls(true)
    case "window": phone.setWindowActive(true)
    default: host = try await listening(phone)
    }
    try await until { host.asked.count == before + 1 }
    #expect(host.asked.last == true && !phone.muteThere.selected)
    try await host.answerMute("off", requested: false)
    try await host.answerMute("on", requested: true)
    #expect(phone.muteThere.selected)
    // The computer drops the request as control goes, before it says so.
    try await host.answerMute("off", requested: false)
    try await host.exchange()
    #expect(!phone.muteThere.selected)
    #expect(host.asked.count == before + 1 && notices.isEmpty)
  }

  @Test func anotherListenersLocalChangeDoesNotCancelAPendingMute() async throws {
    let first = phone()
    let host = try await listening(first)
    defer { host.close() }
    try await until { first.muteThere.visible }
    first.toggleMute()
    try await until { host.asked == [true] }
    try await host.answerMute("local", requested: false)
    #expect(!first.muteThere.selected && notices.isEmpty)
    try await host.answerMute("local", requested: true)
    #expect(first.muteThere.selected && notices.isEmpty)
    first.update(session: nil)

    let again = phone()
    let back = try await listening(again)
    defer { back.close() }
    try await until { back.asked == [true] }
    try await back.answerMute("on", requested: true)
    try await back.exchange()
    #expect(again.muteThere.selected && back.asked == [true] && notices.isEmpty)
  }

  @Test func aTouchOfTheSoundThereForgetsTheChoice() async throws {
    let phone = phone()
    let host = try await listening(phone)
    defer { host.close() }
    try await until { phone.muteThere.visible }
    phone.toggleMute()
    try await host.answerMute("on", requested: true)
    try await host.answerMute("local", requested: false)
    try await host.answerMute("local", requested: false)
    #expect(phone.muteThere.visible && !phone.muteThere.selected && notices == [.local])
    phone.setControls(false)
    phone.setControls(true)
    try await host.exchange()
    #expect(host.asked == [true])
    // Asked for again, the answer still tells of the last touch until the speakers are off.
    phone.toggleMute()
    try await host.answerMute("local", requested: true)
    try await host.answerMute("on", requested: true)
    #expect(phone.muteThere.selected && notices == [.local])
    phone.setControls(false)
    phone.setControls(true)
    try await until { host.asked == [true, true, true] }
  }

  @Test func refusalsAreToldOnce() async throws {
    let phone = phone()
    let host = try await listening(phone)
    defer { host.close() }
    try await until { phone.muteThere.visible }
    phone.toggleMute()
    try await host.answerMute("off", requested: false, denied: true)
    #expect(phone.muteThere.visible && !phone.muteThere.selected && notices == [.denied])
    phone.toggleMute()
    try await host.answerMute("unsupported", requested: false)
    try await host.answerMute("unsupported", requested: false)
    #expect(!phone.muteThere.visible && notices == [.denied, .unsupported])
    phone.setControls(false)
    phone.setControls(true)
    phone.toggleMute()
    try await host.exchange()
    #expect(host.asked == [true, true] && phone.selected)
    #expect(
      notices.map { String(localized: $0.message) } == [
        "Take control to mute that computer.", "That computer can't be muted on its own.",
      ])
  }

  @Test func nothingIsTakenInWhileTheSoundHereIsOff() async throws {
    let phone = phone()
    let host = try await listening(phone)
    defer { host.close() }
    try await until { phone.muteThere.visible }
    phone.toggleMute()
    try await host.answerMute("on", requested: true)
    phone.toggle()
    try await host.answerMute("local", requested: false)
    try await host.answerMute("off", requested: true, denied: true)
    try await host.answerMute("unsupported", requested: false)
    #expect(!phone.muteThere.visible && notices.isEmpty)
    phone.toggle()
    try await until { host.asked == [true, true] }
    #expect(phone.muteThere.visible && !phone.muteThere.selected)
  }

  @Test(arguments: [
    ("never asked", false), ("asking", true), ("turning off", true), ("remembered", true), ("watching", false),
  ])
  func onlyAPhoneThatWantedItHearsItCannotBeMuted(_ phase: String, told: Bool) async throws {
    let phone = phone()
    let host = try await listening(phone)
    defer { host.close() }
    try await until { phone.muteThere.visible }
    if phase != "never asked" { phone.toggleMute() }
    if told && phase != "asking" || phase == "watching" { try await host.answerMute("on", requested: true) }
    switch phase {
    case "turning off": phone.toggleMute()
    case "remembered": try await host.answerMute("off", requested: false)
    case "watching": phone.setControls(false)
    default: break
    }
    try await host.answerMute("unsupported", requested: false)
    #expect(notices == (told ? [.unsupported] : []))
    phone.setControls(true)
    #expect(!phone.muteThere.visible && phone.selected)
  }

  @Test(arguments: [true, false])
  func aTouchOfTheSoundThereLeavesAWatchingPhoneItsChoice(_ controls: Bool) async throws {
    let phone = phone()
    let host = try await listening(phone)
    defer { host.close() }
    try await until { phone.muteThere.visible }
    phone.toggleMute()
    try await host.answerMute("on", requested: true)
    try await host.answerMute("off", requested: false)
    phone.setControls(controls)
    try await host.answerMute("local", requested: false)
    #expect(controls || notices.isEmpty)
    phone.setControls(false)
    phone.setControls(true)
    try await host.exchange()
    #expect(host.asked == (controls ? [true] : [true, true]))
  }

  @Test func eachComputerKeepsItsOwnChoice() async throws {
    let first = phone()
    let host = try await listening(first)
    defer { host.close() }
    try await until { first.muteThere.visible }
    first.toggleMute()
    try await host.answerMute("on", requested: true)
    first.update(session: nil)

    let second = phone("second")
    let other = try await listening(second)
    defer { other.close() }
    try await until { second.muteThere.visible }
    try await other.exchange()
    #expect(other.asked.isEmpty)
    second.update(session: nil)

    // The page opened again, on a computer another device controls at first.
    let again = phone(controls: false)
    let back = try await listening(again)
    defer { back.close() }
    try await back.exchange()
    #expect(back.asked.isEmpty && !again.muteThere.visible)
    again.setControls(true)
    try await until { back.asked == [true] }
    try await back.answerMute("on", requested: true)
    again.toggleMute()
    try await back.answerMute("off", requested: false)
    again.setControls(false)
    again.setControls(true)
    try await back.exchange()
    #expect(back.asked == [true, false])
  }

  @Test func onlyAWholeAnswerIsRead() throws {
    func status(_ changes: JSONObject) -> RemoteDesktopMuteThere.Status? {
      let fields: JSONObject = ["type": "audio.mute.state", "state": "on", "requested": true]
      guard
        case .audioMute(let status)? = RemoteDesktopHostToViewerControl(json: .object(fields.merging(changes: changes)))
      else { return nil }
      return status
    }
    #expect(status(["later": 1])?.requested == true)
    #expect(status(["denied": true])?.denied == true)
    for bad: JSONObject in [
      ["state": "paused"], ["state": 1], ["requested": "true"], ["requested": 1], ["denied": false],
    ] {
      #expect(status(bad) == nil)
    }
    #expect(RemoteDesktopViewerToHostControl.audioMute(on: true).json == ["type": "audio.mute", "on": true])
  }
}

import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopClipboardTests {
  private typealias Part = RemoteDesktopClipboardPart

  @Test func whatWasCopiedHereIsPastedOnce() {
    var share = RemoteDesktopClipboardShare()
    #expect(share.paste(change: 4) { "here" } == .carry([Part(id: 0, part: 0, parts: 1, text: "here", paste: true)]))
    #expect(
      share.paste(change: 4) {
        Issue.record("read again"); return nil
      } == .shortcut)
    #expect(share.paste(change: 5) { "new" } == .carry([Part(id: 1, part: 0, parts: 1, text: "new", paste: true)]))
    #expect(
      share.paste(change: nil) {
        Issue.record("read without a text"); return nil
      } == .shortcut)
  }

  @Test func lockedPastesAreTypedUntilUnlock() {
    var share = RemoteDesktopClipboardShare()
    share.notice(.screenLocked)
    #expect(share.paste(change: 4) { "phone" } == .type(["phone"]))
    share.notice(.encoderFallback)
    #expect(share.paste(change: 4) { "phone" } == .type(["phone"]))
    share.notice(.screenUnlocked)
    #expect(share.paste(change: 4) { "phone" } == .carry(Part.parts(of: "phone", id: 0, paste: true)))
    #expect(share.paste(change: 4) { "phone" } == .shortcut)
  }

  @Test func lockingForgetsSharedAndIncompleteCopies() {
    var share = RemoteDesktopClipboardShare()
    share.took(change: 7)
    #expect(share.receive(Part(id: 1, part: 0, parts: 2, text: "start")) == nil)
    share.notice(.screenLocked)
    #expect(share.receive(Part(id: 2, part: 0, parts: 1, text: "late")) == nil)
    share.notice(.screenUnlocked)
    #expect(share.receive(Part(id: 1, part: 1, parts: 2, text: "end")) == nil)
    #expect(share.paste(change: 7) { "shared" } == .carry(Part.parts(of: "shared", id: 0, paste: true)))
  }

  @Test func aDeclinedReadWhileLockedDoesNotSkipSharingAfterUnlock() {
    var share = RemoteDesktopClipboardShare()
    share.notice(.screenLocked)
    #expect(share.paste(change: 1) { nil } == .shortcut)
    share.notice(.screenUnlocked)
    #expect(share.paste(change: 1) { "allowed" } == .carry(Part.parts(of: "allowed", id: 0, paste: true)))
  }

  @Test func aLockedPasteFitsTextEventsAndUnlockSendsAllParts() {
    var share = RemoteDesktopClipboardShare()
    let text = String(repeating: "界", count: 1_299) + "😀" + String(repeating: "界", count: 9_000)
    share.notice(.screenLocked)
    guard case .type(let pieces) = share.paste(change: 1, read: { text }) else {
      Issue.record("Expected text input while locked")
      return
    }
    #expect(pieces.joined() == text)
    #expect(pieces.allSatisfy { $0.utf8.count <= 4_096 })
    share.notice(.screenUnlocked)
    #expect(share.paste(change: 1) { text } == .carry(Part.parts(of: text, id: 0, paste: true)))
  }

  @Test func whatWasCopiedThereDoesNotGoBack() {
    var share = RemoteDesktopClipboardShare()
    #expect(share.receive(Part(id: 7, part: 0, parts: 2, text: "from ")) == nil)
    #expect(share.receive(Part(id: 7, part: 1, parts: 2, text: "there")) == "from there")
    share.took(change: 9)
    #expect(share.paste(change: 9) { "from there" } == .shortcut)
    // One that stopped half way is given up when the next begins.
    #expect(share.receive(Part(id: 8, part: 0, parts: 2, text: "half")) == nil)
    #expect(share.receive(Part(id: 9, part: 0, parts: 1, text: "whole")) == "whole")
    #expect(share.receive(Part(id: 8, part: 1, parts: 2, text: "late")) == nil)
  }

  @Test func aTextTheUserKeepsBackIsNotAskedForAgain() {
    var share = RemoteDesktopClipboardShare()
    #expect(share.paste(change: 1) { nil } == .shortcut)
    #expect(
      share.paste(change: 1) {
        Issue.record("asked again"); return nil
      } == .shortcut)
  }

  @Test func longTextsGoInWholePartsUpToTheLimit() {
    let text = String(repeating: "x", count: 9_999) + String(repeating: "😀", count: 6_000)
    let parts = Part.parts(of: text, id: 0, paste: false)
    #expect(parts.map(\.text).joined() == text)
    #expect(parts.allSatisfy { $0.text.utf16.count <= 10_000 && $0.parts == parts.count })
    var share = RemoteDesktopClipboardShare()
    #expect(share.paste(change: 1) { String(repeating: "x", count: Part.longestText + 1) } == .tooLong)
  }

  @Test func partsAreChecked() {
    #expect(Part(json: ["id": 3, "part": 1, "parts": 2, "text": "a"]) == Part(id: 3, part: 1, parts: 2, text: "a"))
    #expect(Part(json: ["id": 3, "part": 2, "parts": 2, "text": "a"]) == nil)
    #expect(Part(json: ["id": -1, "part": 0, "parts": 1, "text": "a"]) == nil)
    #expect(Part(json: ["id": 1, "part": 0, "parts": 1, "text": ""]) == nil)
    let part = Part(id: 1, part: 0, parts: 1, text: "a", paste: true)
    guard case .object(let obj) = part.json else { return #expect(Bool(false)) }
    #expect(Part(json: obj) == part)
  }

  @Test func anUnlockedComputerEndsTheLockedNotice() {
    #expect(RemoteDesktopNoticeCode.screenLocked.effect(on: nil, message: "") == .show)
    #expect(RemoteDesktopNoticeCode.screenUnlocked.effect(on: .screenLocked, message: "") == .clear)
    #expect(RemoteDesktopNoticeCode.screenUnlocked.effect(on: .permissionLost, message: "") == .keep)
  }
}

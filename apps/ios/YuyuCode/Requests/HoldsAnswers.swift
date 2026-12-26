import YuyuKit
import SwiftUI

/// What stands where the answers appear while no request is shown: a composer, most of the time.
struct AnswersPlace {
  /// The page it is on. Another page starts afresh.
  let page: String
  /// Whether the page is the one in front of the user.
  let onScreen: Bool
  /// Whether the page shows what the computer has now, so a request that comes is a new one.
  let live: Bool
  /// Whether the composer has the keyboard.
  let writing: Bool
  let keyboard: KeyboardInsetObserver
}

extension View {
  /// Holds the answers in this view back for a moment when it moved to a request by itself.
  /// `id` is the request shown, `chosen` the one the user last turned to, `answeredHere` tells
  /// whether a request that went was answered on this device, and `says` is read out once the
  /// answers work. With a `place`, a request that comes while none is shown waits as well, longer
  /// when a message was being written; one that waited as the page opened does not.
  func holdsAnswers(
    _ id: String?, chosen: String? = nil, place: AnswersPlace? = nil, answeredHere: @escaping (String) -> Bool,
    says: @escaping () -> String?
  ) -> some View {
    modifier(HoldsAnswers(id: id, chosen: chosen, place: place, answeredHere: answeredHere, says: says))
  }
}

/// Disabled, a button drops a tap or a key instead of keeping it; scrolling and swiping go on.
private struct HoldsAnswers: ViewModifier {
  let id: String?
  let chosen: String?
  let place: AnswersPlace?
  let answeredHere: (String) -> Bool
  let says: () -> String?
  @Environment(\.scenePhase) private var scenePhase
  @State private var pause = AnswerPause()
  @State private var page: String?
  /// A message was being written when the request came whose answers wait.
  @State private var wasWriting = false

  private struct Shown: Equatable {
    let id: String?
    let page: String?
    let onScreen: Bool
    let inUse: Bool
  }

  private var shown: Shown {
    Shown(
      id: id, page: place?.page, onScreen: place.map { $0.onScreen && scenePhase != .background } ?? true,
      inUse: place.map { $0.live || $0.writing } ?? false)
  }

  func body(content: Content) -> some View {
    let held = page == place?.page && pause.holds(id, chosen: chosen, answeredHere: answeredHere)
    content
      .disabled(held)
      .onChange(of: shown, initial: true) { old, new in
        if page != new.page {
          page = new.page
          pause.leave()
        }
        guard new.onScreen else { return pause.leave() }
        if new.id != nil {
          if !held {
            pause.settle(new.id)
            wasWriting = false
          } else if old.id != new.id, place?.writing == true {
            wasWriting = true
          }
        } else if new.inUse {
          pause.standEmpty()
          wasWriting = false
        }
        // With nothing shown and no place it is settled below, since the next one may come right after.
      }
      .task(id: id) {
        guard place == nil || id != nil, pause.settled != id else { return }
        let writing = wasWriting || place?.writing == true
        if writing, let keyboard = place?.keyboard {
          // Up to a point, so that the answers never stay held.
          for _ in 0..<40 where keyboard.isVisible && !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(50))
          }
        }
        try? await Task.sleep(for: pause.wait(writing: writing))
        guard !Task.isCancelled, pause.settled != id, place == nil || pause.holds(id) else { return }
        // Only this fades: the turn to the new request keeps the page's own animation.
        withAnimation(.easeOut(duration: 0.15)) { pause.settle(id) }
        wasWriting = false
        if id != nil, let words = says() { AccessibilityNotification.Announcement(words).post() }
      }
  }
}

extension OpenRequest {
  /// What it asks for, to be read out.
  func spoken(folder: String?) -> String {
    switch self {
    case .permission(let tool):
      let subject = AskedSubject(tool, folder: folder)
      return subject.isMissing ? subject.missingWords : subject.line
    case .botWorkUnshownEdit(let e):
      let subject = AskedSubject(e.syntheticToolEntry, folder: folder)
      return subject.isMissing ? subject.missingWords : subject.line
    default:
      break
    }
    return String(localized: "Request")
  }
}

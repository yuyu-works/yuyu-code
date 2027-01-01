import Foundation

/// Keeps the computer's own speakers silent while this phone plays its sound. The computer does that
/// only for a listener in control, and ends it by itself once the listening or the control ends.
public struct RemoteDesktopMuteThere: Equatable, Sendable {
  public enum Notice: String, Sendable {
    case local = "mute_local"
    case unsupported = "mute_unsupported"
    case denied = "mute_denied"

    public var message: String.LocalizationValue {
      switch self {
      case .local: "Someone there changed the sound, so it's no longer muted."
      case .unsupported: "That computer can't be muted on its own."
      case .denied: "Take control to mute that computer."
      }
    }
  }

  /// `state` is of the output every viewer shares. Only `requested` is about this one.
  public struct Status: Hashable, Sendable {
    enum State: String { case off, on, local, unsupported }

    let state: State
    let requested: Bool
    let denied: Bool

    init?(_ obj: JSONObject) {
      guard let state = obj["state"]?.stringValue.flatMap(State.init(rawValue:)),
        let requested = obj["requested"]?.boolValue, obj["denied"] == nil || obj["denied"] == true
      else { return nil }
      self.state = state
      self.requested = requested
      denied = obj["denied"] == true
    }
  }

  struct Step: Equatable {
    var send: Bool?
    var save: Bool?
    var notice: Notice?
  }

  private var offered = false
  private var listening = false
  private var controls = false
  private var saved: Bool
  private var requested = false
  private var pending: Bool?
  /// The saved choice goes out once for each time the switch appears.
  private var asked = false

  init(saved: Bool) { self.saved = saved }

  public var visible: Bool { offered && listening && controls }
  public var selected: Bool { visible && requested }

  mutating func connect(offered: Bool) -> Step {
    self.offered = offered
    return settle()
  }

  mutating func listen(_ listening: Bool) -> Step {
    self.listening = listening
    return settle()
  }

  mutating func control(_ controls: Bool) -> Step {
    self.controls = controls
    return settle()
  }

  private mutating func settle() -> Step {
    guard visible else {
      requested = false
      pending = nil
      asked = false
      return Step()
    }
    guard saved, !requested, pending == nil, !asked else { return Step() }
    return ask(true)
  }

  private mutating func ask(_ on: Bool) -> Step {
    pending = on
    asked = true
    return Step(send: on)
  }

  mutating func toggle() -> Step {
    guard visible, pending == nil else { return Step() }
    var step = ask(!requested)
    if requested, saved { step.save = false }
    saved = saved && !requested
    return step
  }

  mutating func receive(_ status: Status) -> Step {
    guard offered, listening else { return Step() }
    let wasOn = requested
    // Every listener hears of the shared output, also one that never wanted it off.
    let affected = requested || pending == true || (visible && saved)
    requested = status.requested
    if status.state == .unsupported {
      _ = connect(offered: false)
      return Step(notice: affected ? .unsupported : nil)
    }
    if status.denied {
      pending = nil
      return Step(notice: .denied)
    }
    var step = Step()
    if requested {
      asked = true
      if pending == true, !saved { step.save = true }
    } else if status.state == .local, pending == nil {
      // With a request on its way, its own answer tells whether the sound there is off again.
      if wasOn { step.notice = .local }
      if affected, saved { step.save = false }
    }
    saved = step.save ?? saved
    if pending == requested { pending = nil }
    guard step == Step() else { return step }
    return settle()
  }
}

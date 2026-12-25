import Foundation

/// Tracks folded or clipped sections inside an approval surface so tapping Allow reveals unseen
/// content first instead of approving it blind. Reject and cancel actions never consult this gate.
@MainActor
public final class RequestFoldGate {
  private struct Section {
    var isWhole: Bool
    var reveal: @MainActor () -> Void
  }

  private var sections: [String: Section] = [:]

  public init() {}

  /// Registers or updates whether section `id` currently shows all of its content.
  public func report(_ id: String, whole: Bool, reveal: @escaping @MainActor () -> Void = {}) {
    sections[id] = Section(isWhole: whole, reveal: reveal)
  }

  /// Removes a section that left the view hierarchy.
  public func remove(_ id: String) {
    sections.removeValue(forKey: id)
  }

  /// Clears all tracked sections when switching to a different request.
  public func reset() {
    sections.removeAll()
  }

  /// Clears sections from previous requests, keeping only sections whose exact request identifier
  /// matches `requestKey` (`id == requestKey` or `"<section>:\(requestKey)"`), avoiding substring
  /// collisions such as `"e:12"` matching `"e:1"`.
  public func reset(keeping requestKey: String) {
    guard !requestKey.isEmpty else {
      sections.removeAll()
      return
    }
    sections = sections.filter { id, _ in Self.belongs(sectionId: id, to: requestKey) }
  }

  private static func belongs(sectionId: String, to requestKey: String) -> Bool {
    if sectionId == requestKey { return true }
    guard let colon = sectionId.firstIndex(of: ":") else { return false }
    return sectionId[sectionId.index(after: colon)...] == requestKey
  }

  /// True when every registered section currently shows all of its content.
  public var allWhole: Bool {
    sections.values.allSatisfy(\.isWhole)
  }

  /// When any registered section is folded or clipped, invokes its `reveal` handler and returns
  /// `true` so the caller stops one-step approval until the next tap.
  @discardableResult
  public func revealIfFolded() -> Bool {
    let folded = sections.values.filter { !$0.isWhole }
    guard !folded.isEmpty else { return false }
    for section in folded {
      section.reveal()
    }
    return true
  }
}

/// Pairs a measured layout height with the request/content key it was measured for, so
/// `onGeometryChange` always re-fires across request changes (even at identical heights) and
/// stale heights from a previous request never leak into a new one.
public struct FoldHeightSample: Hashable, Sendable {
  public var key: String
  public var height: Double

  public init(key: String = "", height: Double = 0) {
    self.key = key
    self.height = height
  }

  /// Returns `height` only when this sample was measured for `expectedKey`, otherwise `0`.
  public func height(for expectedKey: String) -> Double {
    key == expectedKey ? height : 0
  }
}

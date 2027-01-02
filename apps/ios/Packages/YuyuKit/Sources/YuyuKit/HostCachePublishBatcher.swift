import Foundation

/// Coalesces nested mutations to `HostCache` during a reload into a single `publish()` pass so
/// `HomeTreeBuilder.build` and `HomeGroups` sorting run once instead of once per sub-list.
public struct HostCachePublishBatcher: Equatable, Sendable {
  private var depth = 0
  private var dirty = false

  public var isBatching: Bool { depth > 0 }

  public init() {}

  /// Begins a mutation batch (may be nested).
  public mutating func begin() {
    depth += 1
  }

  /// Marks the cache dirty. Returns `true` when the caller should publish immediately (not inside
  /// a batch), or `false` when publishing is deferred until the outermost batch ends.
  public mutating func markDirty() -> Bool {
    if depth > 0 {
      dirty = true
      return false
    }
    return true
  }

  /// Ends one batch level. Returns `true` when the outermost batch finishes and at least one
  /// mutation occurred while batching.
  public mutating func end() -> Bool {
    guard depth > 0 else { return false }
    depth -= 1
    guard depth == 0, dirty else { return false }
    dirty = false
    return true
  }
}

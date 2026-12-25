import Foundation

/// Records that the full-diff drawer actually appeared for one specific request and exact set of
/// file diffs. Closing the drawer for the same unchanged request keeps it viewed; switching to
/// another request or changing any diff content invalidates the receipt immediately.
public struct ViewedDiffReceipt: Hashable, Sendable {
  public let requestKey: String
  public let files: [ToolEntry.FileDiff]

  public init(requestKey: String, files: [ToolEntry.FileDiff]) {
    self.requestKey = requestKey
    self.files = files
  }

  /// True only when this receipt belongs to the exact same request key and unchanged file diffs.
  public func matches(requestKey: String, files: [ToolEntry.FileDiff]) -> Bool {
    self.requestKey == requestKey && self.files == files
  }
}

/// Pairs a measured diff preview height with the exact request key and file diffs it measured, so
/// stale heights never leak across requests or updated diffs.
public struct DiffHeightSample: Hashable, Sendable {
  public var requestKey: String
  public var files: [ToolEntry.FileDiff]
  public var height: Double

  public init(requestKey: String = "", files: [ToolEntry.FileDiff] = [], height: Double = 0) {
    self.requestKey = requestKey
    self.files = files
    self.height = height
  }

  /// Returns `height` only when measured for the exact same `requestKey` and `files`, else `0`.
  public func height(for requestKey: String, files: [ToolEntry.FileDiff]) -> Double {
    (self.requestKey == requestKey && self.files == files) ? height : 0
  }
}

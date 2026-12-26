import Foundation
import Observation

/// The crash reports kept for review, shared by all windows.
@MainActor @Observable
public final class CrashReportStore {
  public struct Review: Sendable {
    public let files: [URL]
    public let sent: @MainActor @Sendable () -> Void
  }

  private let folder: URL
  private let defaults: UserDefaults

  public init(folder: URL, defaults: UserDefaults) {
    self.folder = folder
    self.defaults = defaults
  }

  public func review(includingFiles: Bool) -> Review {
    Review(files: includingFiles ? files : []) { [self] in
      if includingFiles { sent() }
    }
  }

  /// The kept reports, newest first.
  public private(set) var files: [URL] = []
  /// A report came that the notice has not been closed for.
  public private(set) var notice = false

  private static let seenKey = "crashNoticeSeen"
  private static let kept: TimeInterval = 7 * 24 * 3600

  public func load() {
    let manager = FileManager.default
    let found =
      (try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]))
      ?? []
    let now = Date.now
    var kept: [(URL, Date)] = []
    for url in found where url.pathExtension == "json" {
      let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? now
      if now.timeIntervalSince(date) > Self.kept { try? manager.removeItem(at: url) } else { kept.append((url, date)) }
    }
    files = kept.sorted { $0.1 > $1.1 }.map(\.0)
    let newest = kept.map(\.1).max()
    let seen = defaults.double(forKey: Self.seenKey)
    notice = newest.map { $0.timeIntervalSince1970 > seen } ?? false
  }

  /// The notice was closed or followed: it shows again only for a later crash.
  public func closeNotice() {
    defaults.set(Date.now.timeIntervalSince1970, forKey: Self.seenKey)
    notice = false
  }

  /// The reports sent already, by file name, so iOS handing them again keeps none.
  public private(set) var sentStamps: Set<String> {
    get { Set(defaults.stringArray(forKey: "crashReportsSent") ?? []) }
    set { defaults.set(Array(newValue.suffix(50)), forKey: "crashReportsSent") }
  }

  /// Forgets the reports once they were sent.
  private func sent() {
    sentStamps.formUnion(files.map(\.lastPathComponent))
    files.forEach { try? FileManager.default.removeItem(at: $0) }
    files = []
    closeNotice()
  }
}

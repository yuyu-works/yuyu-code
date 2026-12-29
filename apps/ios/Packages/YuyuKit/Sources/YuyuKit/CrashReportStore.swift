import CryptoKit
import Foundation
import Observation

/// A sign-in or signed-out period owns its edits. Nothing here is written to the device journal.
@MainActor @Observable
public final class ReportNotes {
  public let owner: PairingAccount
  static let capacity = 16
  private struct Entry {
    let id: String
    let text: String
    let revision = UUID()
  }
  private var entries: [Entry] = []
  fileprivate var unconfirmed: Set<String> = []
  private var ended = false
  public var isCurrent: Bool { !ended && owner.isCurrent }

  public init(owner: PairingAccount) {
    self.owner = owner
    _ = owner.observeEnd(UUID()) { [weak self] in
      Task { @MainActor in self?.end() }
    }
  }

  /// Switching servers can retire a model while its credentials are still valid.
  public func end() {
    ended = true
    entries.removeAll()
    unconfirmed.removeAll()
  }

  public subscript(id: String) -> String {
    get {
      guard isCurrent else { return "" }
      return entries.first { $0.id == id }?.text ?? ""
    }
    set {
      guard isCurrent, self[id] != newValue else { return }
      entries.removeAll { $0.id == id }
      guard !newValue.isEmpty else { return }
      entries.append(Entry(id: id, text: newValue))
      if entries.count > Self.capacity { entries.removeFirst() }
    }
  }

  fileprivate func revision(for id: String) -> UUID? {
    entries.first { $0.id == id }?.revision
  }
}

/// Shared by all windows. Only coarse activity, dates and versions survive a relaunch.
@MainActor @Observable
public final class CrashReportStore {
  public enum Activity: String, Codable, Sendable {
    case foreground, artifact, webStopped
  }

  private struct Mark: Codable {
    let activity: Activity
    let date: Date
    let version: String
    let system: String
  }

  private struct Interruption: Codable {
    let id: String
    let mark: Mark
    let reopened: Date
    var sent = false

    // MetricKit gives the end of a reporting interval, not necessarily the time of exit.
    func overlaps(_ end: Date) -> Bool {
      end >= mark.date.addingTimeInterval(-1) && end <= reopened
    }
  }

  private struct Submission: Codable, Equatable {
    var id = UUID()
    var textHash: Data?
  }

  private struct Journal: Codable {
    var submissions: [String: Submission]?
    var active: Mark?
    var interruptions: [Interruption] = []
    var seen: Set<String> = []
    var reported: Set<String> = []
  }

  public struct Draft: Identifiable, Equatable, Sendable {
    public let id: String
    public let activity: Activity?
    public let date: Date
    public let diagnostics: [URL]
    let version: String
    let system: String
    let device: String

    public func description(includingFiles: Bool, note: String = "") -> String {
      var lines: [String] = []
      let stamp = date.ISO8601Format()
      if let activity {
        lines.append(ty("The previous activity may have been interrupted."))
        switch activity {
        case .foreground: lines.append(ty("The app was in the foreground at \(stamp)."))
        case .artifact: lines.append(ty("An artifact was open at \(stamp)."))
        case .webStopped: lines.append(ty("Web content stopped while viewing an artifact at \(stamp)."))
        }
      } else {
        lines.append(ty("iOS recorded a crash in the reporting period ending \(stamp)."))
      }
      lines.append(ty("Reporting device: \(device), \(system), app \(version)."))
      if diagnostics.isEmpty {
        lines.append(ty("No matching iOS crash report or stack trace is available."))
      } else if includingFiles {
        lines.append(ty("The iOS crash report for this period is attached."))
      } else {
        lines.append(ty("An iOS crash report is available. No stack trace is attached."))
      }
      let extra = note.trimmingCharacters(in: .whitespacesAndNewlines)
      if !extra.isEmpty { lines.append(extra) }
      return lines.joined(separator: "\n")
    }
  }

  public struct Review: Sendable {
    public let submissionID: UUID?
    public let files: [URL]
    public let description: String
    public let isCurrent: @MainActor @Sendable () -> Bool
    let draftID: String?
    let notes: ReportNotes?
    let sent: @MainActor @Sendable () -> Void

    @MainActor public var needsFeedbackCheck: Bool {
      guard let draftID else { return false }
      return notes?.unconfirmed.contains(draftID) == true
    }

    @MainActor public func confirmMissing() {
      guard isCurrent(), let draftID else { return }
      notes?.unconfirmed.remove(draftID)
    }

    @MainActor
    public func submit(_ upload: @MainActor () async throws -> String) async throws -> String {
      guard isCurrent() else { throw AccountNotSignedIn() }
      guard !needsFeedbackCheck else { throw ReportUnconfirmed() }
      do {
        let receipt = try await upload()
        sent()
        return receipt
      } catch let error as ReportUnconfirmed {
        if let draftID, let notes, notes.isCurrent { notes.unconfirmed.insert(draftID) }
        throw error
      }
    }

    public func writeDescription(to folder: URL) throws {
      try Data(description.utf8).write(to: folder.appending(path: "description.txt"))
    }
  }

  private let folder: URL
  private let defaults: UserDefaults
  private let now: () -> Date
  private var journal = Journal()
  private var version = ""
  private var system = ""
  private var device = ""
  private var started = false
  private var showing: String?
  private static let kept: TimeInterval = 7 * 24 * 3600
  private var journalURL: URL { folder.appending(path: "activity.plist") }
  public private(set) var files: [URL] = []

  public init(folder: URL, defaults: UserDefaults, now: @escaping () -> Date = { .now }) {
    self.folder = folder
    self.defaults = defaults
    self.now = now
  }

  /// Consume the previous process's mark only once, even when another scene connects.
  public func start(version: String, system: String, device: String) {
    guard !started else { return }
    self.version = version
    self.system = system
    self.device = device
    do {
      journal = try PropertyListDecoder().decode(Journal.self, from: Data(contentsOf: journalURL))
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      journal = Journal()
    } catch {
      // Protected data may not be available yet. Do not overwrite it.
      load()
      return
    }
    started = true
    let date = now()
    if let mark = journal.active, mark.version == version, mark.system == system,
      date >= mark.date, date.timeIntervalSince(mark.date) < Self.kept
    {
      journal.interruptions.insert(Interruption(id: UUID().uuidString, mark: mark, reopened: date), at: 0)
      journal.interruptions = Array(journal.interruptions.prefix(8))
    }
    journal.active = nil
    load()
    save()
  }

  /// Called for the aggregate app phase, never for the departure of an individual window.
  public func record(_ activity: Activity?) {
    if activity == nil, let showing, journal.seen.contains(showing) { self.showing = nil }
    guard started, journal.active?.activity != activity else { return }
    if activity == .webStopped && journal.active?.activity != .artifact { return }
    if journal.active == nil { load() }
    journal.active = activity.map { Mark(activity: $0, date: now(), version: version, system: system) }
    save()
  }

  private func save() {
    guard started else { return }
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try PropertyListEncoder().encode(journal).write(
        to: journalURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } catch {
      // Keep the last complete journal and retry on the next transition.
      return
    }
  }

  /// The optional report for this period can arrive after the draft has been opened or even sent.
  public var drafts: [Draft] {
    var pending = journal.interruptions.filter { !$0.sent }.map { event in
      Draft(
        id: event.id, activity: event.mark.activity, date: event.mark.date,
        diagnostics: files.filter { event.overlaps(Self.end($0)) },
        version: event.mark.version, system: event.mark.system, device: device)
    }
    for file in files
    where !journal.reported.contains(file.lastPathComponent)
      && !pending.contains(where: { $0.diagnostics.contains(file) })
    {
      pending.append(
        Draft(
          id: file.lastPathComponent, activity: nil, date: Self.end(file), diagnostics: [file],
          version: version, system: system, device: device))
    }
    return pending.sorted { $0.date > $1.date }
  }

  /// Diagnostics for pending events are selectable only from the corresponding summary.
  public var manualFiles: [URL] {
    files.filter { file in
      journal.reported.contains(file.lastPathComponent)
        && !journal.interruptions.contains { !$0.sent && $0.overlaps(Self.end(file)) }
    }
  }

  public var noticeDraft: Draft? { showing.flatMap { draft(id: $0) } }
  public var draft: Draft? { noticeDraft ?? drafts.first }

  public func draft(id: String) -> Draft? { drafts.first { $0.id == id } }
  public var notice: Bool { showing != nil }

  /// Mark the notice seen when visible, not while covered by the lock or waiting behind a toast.
  public func presented(for id: String? = nil) {
    guard let showing, id == nil || id == showing, !journal.seen.contains(showing) else { return }
    journal.seen.insert(showing)
    save()
  }

  public func closeNotice(for id: String? = nil) {
    guard id == nil || id == showing else { return }
    presented()
    showing = nil
  }

  public func review(
    includingFiles: Bool, draft: Draft? = nil, note: String = "", notes: ReportNotes? = nil
  ) -> Review {
    let selected = includingFiles ? (draft?.diagnostics ?? manualFiles) : []
    let id = draft?.id
    let details = id.flatMap { notes?[$0] } ?? note
    let description =
      draft?.description(includingFiles: includingFiles, note: details)
      ?? note.trimmingCharacters(in: .whitespacesAndNewlines)
    let reviewed = draft?.diagnostics.map(\.lastPathComponent) ?? []
    let revision = id.flatMap { notes?.revision(for: $0) }
    // Another window can edit the same event or sign out while packing or awaiting the receipt.
    let isCurrent: @MainActor @Sendable () -> Bool = { [self] in
      guard notes?.isCurrent != false else { return false }
      guard let id else { return true }
      return self.draft(id: id) != nil && notes?.revision(for: id) == revision
    }
    let submissionID = id.flatMap { id -> UUID? in
      guard var submission = journal.submissions?[id] else { return nil }
      let hash = Data(SHA256.hash(data: Data(description.utf8)))
      if submission.textHash != hash {
        if submission.textHash != nil { submission.id = UUID() }
        submission.textHash = hash
        journal.submissions?[id] = submission
        save()
      }
      return submission.id
    }
    return Review(
      submissionID: submissionID, files: selected, description: description, isCurrent: isCurrent, draftID: id,
      notes: notes
    ) {
      [self] in
      guard isCurrent() else { return }
      if let id { notes?[id] = "" }
      sent(id: id, reviewed: reviewed, files: selected)
    }
  }

  var sentStamps: Set<String> { Set(defaults.stringArray(forKey: "crashReportsSent") ?? []) }

  private func sent(id: String?, reviewed: [String], files selected: [URL]) {
    guard id != nil || !selected.isEmpty else { return }
    if let id { journal.submissions?.removeValue(forKey: id) }
    if let id, let index = journal.interruptions.firstIndex(where: { $0.id == id }) {
      journal.interruptions[index].sent = true
    }
    // Keep unchecked files available for manual selection without drafting the same summary again.
    if selected.isEmpty { journal.reported.formUnion(reviewed) }
    let names = selected.map(\.lastPathComponent)
    let sent = (defaults.stringArray(forKey: "crashReportsSent") ?? []).filter { !names.contains($0) }
    defaults.set(Array((sent + names).suffix(50)), forKey: "crashReportsSent")
    for file in selected where files.contains(file) { try? FileManager.default.removeItem(at: file) }
    files.removeAll { selected.contains($0) }
    if showing == id || names.contains(showing ?? "") { showing = nil }
    save()
  }

  /// Keep the original second-resolution names as aliases across upgrades.
  public func keep(ended: Date, json: Data) throws {
    let age = now().timeIntervalSince(ended)
    guard age >= 0, age < Self.kept else { return }
    let seconds = ended.timeIntervalSince1970
    let legacy = "crash-\(Int(seconds)).json"
    let name = "crash-\(seconds).json"
    let manager = FileManager.default
    guard
      ![legacy, name].contains(where: {
        sentStamps.contains($0) || manager.fileExists(atPath: folder.appending(path: $0).path)
      })
    else { return }
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    try json.write(to: folder.appending(path: name), options: .atomic)
    load()
  }

  private static func end(_ url: URL) -> Date {
    let name = url.deletingPathExtension().lastPathComponent
    return Date(timeIntervalSince1970: TimeInterval(name.dropFirst("crash-".count)) ?? 0)
  }

  func load() {
    let manager = FileManager.default
    let date = now()
    let before = journal.interruptions.count
    journal.interruptions.removeAll { date.timeIntervalSince($0.mark.date) >= Self.kept }
    if let found = try? manager.contentsOfDirectory(
      at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
    {
      let sent = sentStamps
      let previous = defaults.double(forKey: "crashNoticeSeen")
      var kept: [URL] = []
      for file in found where file.pathExtension == "json" && file.lastPathComponent.hasPrefix("crash-") {
        let end = Self.end(file)
        guard end.timeIntervalSince1970 > 0, end <= date else { continue }
        if date.timeIntervalSince(end) >= Self.kept || sent.contains(file.lastPathComponent) {
          try? manager.removeItem(at: file)
          continue
        }
        if previous > 0,
          let modified = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
          modified.timeIntervalSince1970 <= previous
        {
          journal.reported.insert(file.lastPathComponent)
        }
        kept.append(file)
      }
      files = kept.sorted { Self.end($0) > Self.end($1) }
      journal.reported.formIntersection(files.map(\.lastPathComponent))
    }
    let pending = drafts
    journal.seen.formIntersection(pending.map(\.id) + journal.interruptions.map(\.id))
    // The journal keeps one number per pending draft, never the note or the choice.
    var submissions: [String: Submission] = [:]
    for draft in pending { submissions[draft.id] = journal.submissions?[draft.id] ?? Submission() }
    if before != journal.interruptions.count || submissions != journal.submissions {
      journal.submissions = submissions
      save()
    }
    if let showing, pending.contains(where: { $0.id == showing }) { return }
    showing =
      pending.first { item in
        !journal.seen.contains(item.id)
          && (item.activity != nil || !journal.interruptions.contains { $0.overlaps(item.date) })
      }?.id
  }
}

import YuyuHighlight
import YuyuKit
import Observation
import SwiftUI

/// One file's change, compared on the device and colored on both sides, with the words a changed
/// line changed marked.
nonisolated struct DiffDocument: Sendable {
  let diff: LineDiff
  let old: [AttributedString]
  let new: [AttributedString]
  /// Pre-highlighted lines indexed by `diff.lines` when constructed from a bounded unified patch.
  private let patchLines: [AttributedString]?
  /// True when showing bounded changed hunks for a file larger than 1 MB.
  let isPartialPatch: Bool
  /// Into `diff.lines`: the stretch of a changed line, in characters, that differs from the line
  /// it replaces or is replaced by.
  let words: [Int: Range<Int>]

  init(_ file: FileDiff) {
    self.init(path: file.path, oldText: file.oldText, newText: file.newText)
  }

  init(path: String, oldText: String?, newText: String?) {
    let language = CodeLanguage(path: path)
    diff = LineDiff(old: oldText, new: newText)
    old = CodeLines(oldText ?? "", language: language).lines
    new = CodeLines(newText ?? "", language: language).lines
    patchLines = nil
    isPartialPatch = false
    words = Self.words(diff.lines)
  }

  init(path: String, patchDiff: LineDiff) {
    let language = CodeLanguage(path: path)
    diff = patchDiff
    old = []
    new = []
    isPartialPatch = true
    var removedSource: [String] = []
    var currentSource: [String] = []
    for line in patchDiff.lines {
      if line.kind == .removed {
        removedSource.append(line.text)
      } else {
        currentSource.append(line.text)
      }
    }
    let removedHighlighted = CodeLines(removedSource.joined(separator: "\n"), language: language).lines
    let currentHighlighted = CodeLines(currentSource.joined(separator: "\n"), language: language).lines
    var colored: [AttributedString] = []
    colored.reserveCapacity(patchDiff.lines.count)
    var removedIdx = 0
    var currentIdx = 0
    for line in patchDiff.lines {
      if line.kind == .removed {
        let piece = removedHighlighted.indices.contains(removedIdx)
          ? removedHighlighted[removedIdx]
          : AttributedString(line.text)
        colored.append(piece)
        removedIdx += 1
      } else {
        let piece = currentHighlighted.indices.contains(currentIdx)
          ? currentHighlighted[currentIdx]
          : AttributedString(line.text)
        colored.append(piece)
        currentIdx += 1
      }
    }
    patchLines = colored
    words = Self.words(patchDiff.lines)
  }

  /// A line's colored text, from the side it belongs to, its changed words marked.
  @MainActor func text(_ index: Int) -> AttributedString {
    let line = diff.lines[index]
    var text: AttributedString
    if let patchLines {
      text = patchLines.indices.contains(index) ? patchLines[index] : AttributedString(line.text)
    } else {
      let (side, number) = line.kind == .removed ? (old, line.oldNumber) : (new, line.newNumber)
      guard let number, side.indices.contains(number - 1) else { return AttributedString(line.text) }
      text = side[number - 1]
    }
    if let range = words[index] {
      let characters = text.characters
      // Tabs are widened in the colored text, so the stretch is found again by its characters.
      let start = characters.index(characters.startIndex, offsetBy: min(range.lowerBound, characters.count))
      let end = characters.index(characters.startIndex, offsetBy: min(range.upperBound, characters.count))
      if start < end {
        text[start..<end].backgroundColor =
          line.kind == .added ? Palette.ghOpen.opacity(0.26) : Palette.ghClosed.opacity(0.22)
      }
    }
    return text
  }

  /// Pairs each run of removed lines with the added lines after it, line by line, and marks what
  /// lies between their common start and end. A pair that shares little is left unmarked.
  private static func words(_ lines: [DiffLine]) -> [Int: Range<Int>] {
    var marks: [Int: Range<Int>] = [:]
    var index = 0
    while index < lines.count {
      guard lines[index].kind == .removed else {
        index += 1
        continue
      }
      let removedStart = index
      while index < lines.count, lines[index].kind == .removed { index += 1 }
      let addedStart = index
      while index < lines.count, lines[index].kind == .added { index += 1 }
      for offset in 0..<min(addedStart - removedStart, index - addedStart) {
        let a = Array(lines[removedStart + offset].text.replacingOccurrences(of: "\t", with: "    "))
        let b = Array(lines[addedStart + offset].text.replacingOccurrences(of: "\t", with: "    "))
        var prefix = 0
        while prefix < min(a.count, b.count), a[prefix] == b[prefix] { prefix += 1 }
        var suffix = 0
        while suffix < min(a.count, b.count) - prefix, a[a.count - 1 - suffix] == b[b.count - 1 - suffix] {
          suffix += 1
        }
        let shared = prefix + suffix
        guard shared * 2 >= max(a.count, b.count), shared > 0 else { continue }
        if a.count - suffix > prefix { marks[removedStart + offset] = prefix..<(a.count - suffix) }
        if b.count - suffix > prefix { marks[addedStart + offset] = prefix..<(b.count - suffix) }
      }
    }
    return marks
  }
}

/// The files of one change, the working tree's or a commit's, and their diffs as they are read.
@Observable
final class DiffSet {
  nonisolated enum Diff: Sendable {
    case loading
    case ready(DiffDocument)
    case binary
    case tooLarge(FileDiffTooLargeReason)
    case failed(String)
  }

  let host: HostModel
  let projectPath: String
  /// The commit compared with its first parent; nil for what is not committed.
  let commit: CommitSummary?
  private(set) var generation: UInt64 = 0
  private(set) var files: [ChangedFile] = []
  private(set) var diffs: [String: Diff] = [:]
  private var nextAttempt: UInt64 = 0
  private var attempts: [String: UInt64] = [:]
  private var commitAttempt: UInt64 = 0
  private(set) var loadingCommit = false
  /// The hidden lines shown again, by file: a hunk's index for the lines above it, or the number
  /// of hunks for those below the last.
  var revealed: [String: Set<Int>] = [:]
  private(set) var failure: String?
  private(set) var loaded = false

  init(host: HostModel, projectPath: String, commit: CommitSummary? = nil) {
    self.host = host
    self.projectPath = projectPath
    self.commit = commit
  }

  var commitLoadState: DiffLoadState {
    if loaded { return .ready }
    if loadingCommit { return .loading }
    if failure != nil { return .failed }
    return .idle
  }

  func loadState(for path: String) -> DiffLoadState {
    switch diffs[path] {
    case nil: .idle
    case .loading: .loading
    case .ready: .ready
    case .binary, .tooLarge: .terminal
    case .failed: .failed
    }
  }

  func replace(_ files: [ChangedFile]) {
    generation &+= 1
    self.files = files
    diffs = [:]
    attempts = [:]
    revealed = [:]
    loaded = true
  }

  /// Reads a commit's files; safe to call again after a failure or reconnect.
  func loadCommit(force: Bool = false) async {
    guard let commit, !loaded else { return }
    guard force || commitLoadState.shouldLoadOnOpen else { return }
    commitAttempt &+= 1
    let attempt = commitAttempt
    loadingCommit = true
    failure = nil
    defer {
      if attempt == commitAttempt { loadingCommit = false }
    }
    do {
      let files = try await host.client.gitCommit(projectPath, oid: commit.oid).files
      guard DiffLoadState.acceptsCommit(attempt: attempt, currentAttempt: commitAttempt, loaded: loaded) else {
        return
      }
      replace(files)
      failure = nil
    } catch {
      guard DiffLoadState.acceptsCommit(attempt: attempt, currentAttempt: commitAttempt, loaded: loaded) else {
        return
      }
      if let words = host.words(for: error) { failure = words }
    }
  }

  /// Reserve the path before scheduling so navigation and prefetch share one read.
  /// Retries `.failed` entries when opened again or retried explicitly.
  @discardableResult
  func open(_ file: ChangedFile, force: Bool = false) -> Task<Void, Never>? {
    guard files.contains(file) else { return nil }
    guard force || loadState(for: file.path).shouldLoadOnOpen else { return nil }
    nextAttempt &+= 1
    let attempt = nextAttempt
    attempts[file.path] = attempt
    diffs[file.path] = .loading
    return Task { [generation] in await load(file, generation: generation, attempt: attempt) }
  }

  /// Retries a failed file diff once the host reconnects, leaving ready or loading files untouched.
  @discardableResult
  func retryOnConnect(_ file: ChangedFile) -> Task<Void, Never>? {
    guard loadState(for: file.path).shouldRetryOnConnect(connected: host.state.isConnected) else { return nil }
    return open(file)
  }

  private func load(_ file: ChangedFile, generation started: UInt64, attempt: UInt64) async {
    guard file.acceptsDiff(
      from: started, current: generation, attempt: attempt, currentAttempt: attempts[file.path], files: files
    ) else { return }
    let result: Diff?
    do {
      let diff = try await host.client.fileDiff(projectPath, path: file.path, oldPath: file.oldPath, ref: commit?.oid)
      guard file.acceptsDiff(
        from: started, current: generation, attempt: attempt, currentAttempt: attempts[file.path], files: files
      ) else { return }
      // Parsing bounded unified patches, diffing full files, and syntax coloring all run off the main thread.
      result = await Task.detached(priority: .userInitiated) { () -> Diff in
        switch diff.resolvePreview() {
        case .binary:
          return .binary
        case .patch(let parsed):
          return .ready(DiffDocument(path: diff.path, patchDiff: parsed))
        case .tooLarge(let reason):
          return .tooLarge(reason)
        case .full:
          return .ready(DiffDocument(diff))
        }
      }.value
    } catch {
      // Given up as the page went: read again when it is opened next.
      result = host.words(for: error).map(Diff.failed)
    }
    guard file.acceptsDiff(
      from: started, current: generation, attempt: attempt, currentAttempt: attempts[file.path], files: files
    ) else { return }
    diffs[file.path] = result
  }

  /// A file's added and removed lines, from git or else from its diff once read.
  func counts(_ file: ChangedFile) -> (insertions: Int, deletions: Int)? {
    if let insertions = file.insertions, let deletions = file.deletions { return (insertions, deletions) }
    if case .ready(let document) = diffs[file.path] { return (document.diff.insertions, document.diff.deletions) }
    return nil
  }

  func reveal(_ gap: Int, in path: String) {
    revealed[path, default: []].insert(gap)
  }
}

/// The Changes page's state: the branch and its pull request, the uncommitted files and the
/// diffs read for them, and the fetch, pull or push under way. What it last read is kept, so the
/// page shows it, and when it was read, while the host is away.
@Observable
final class ChangesModel {
  let host: HostModel
  let projectPath: String
  private let watch: GitWatch
  private(set) var status: GitStatus?
  private(set) var pullRequest: PullRequest?
  /// git and gh on the host, to say why there is no pull request card.
  private(set) var tools: GitTools?
  let uncommitted: DiffSet
  /// A Git operation under way.
  private(set) var moving: GitMove?
  var actionError: String?
  private(set) var failure: String?
  /// When the status shown was read.
  private(set) var readAt: Date?
  /// The branch's commits as they are read, for their author and files.
  private(set) var commits: [String: CommitDetails] = [:]
  /// The files left out of the next commit; every other file is ticked, a new one included.
  var unticked: Set<String> = []

  private struct Saved {
    var status: GitStatus
    var pullRequest: PullRequest?
    var files: [ChangedFile]
    var readAt: Date
  }

  @ObservationIgnored private static var saved: [String: Saved] = [:]

  /// Diffs read at once, for their counts; the rest are read when opened.
  static let eagerDiffs = 30

  init(host: HostModel, projectPath: String) {
    self.host = host
    self.projectPath = projectPath
    watch = GitWatch(client: host.client, projectPath: projectPath)
    uncommitted = DiffSet(host: host, projectPath: projectPath)
    if let saved = Self.saved["\(host.id)\n\(projectPath)"] {
      status = saved.status
      pullRequest = saved.pullRequest
      uncommitted.replace(saved.files)
      readAt = saved.readAt
    }
  }

  var files: [ChangedFile] { uncommitted.files }

  /// The files the next commit takes, in the list's order.
  var ticked: [ChangedFile] { files.filter { !unticked.contains($0.path) } }

  func tick(_ path: String) {
    if unticked.contains(path) { unticked.remove(path) } else { unticked.insert(path) }
  }

  /// Ticks every file, or none when every file is ticked.
  func tickAll() {
    unticked = unticked.isEmpty ? Set(files.map(\.path)) : []
  }

  var gh: GitHubCLIState? { tools?.gh.state }

  /// The one thing to do next, by the desktop's table.
  var nextStep: GitNextStep? {
    guard let status, status.repo != nil else { return nil }
    return status.nextStep(pullRequest: pullRequest, gh: gh)
  }

  /// The commit message the host's lightweight model drafts from the ticked files.
  func draftMessage() async throws -> String {
    try await host.client.gitCommitMessage(projectPath, paths: ticked.map(\.path))
  }

  var offline: Bool {
    switch host.state {
    case .hostOffline, .unreachable: true
    default: false
    }
  }

  /// Reads the repository, as when the page opens or is pulled to refresh; this also shows the
  /// edits made outside an agent, which the host does not report.
  func load() async {
    do {
      try await show(watch.status())
    } catch {
      if status == nil, let words = host.words(for: error) { failure = words }
    }
    if tools == nil { tools = try? await host.client.gitTools() }
  }

  private func show(_ status: GitStatus) async throws {
    async let pullRequest = host.client.currentPullRequest(projectPath)
    let files = status.repo == nil ? [] : try await host.client.gitChanges(projectPath)
    // The pull request needs the GitHub CLI, which the rest does not.
    let current: PullRequest?
    do {
      current = status.repo == nil ? nil : try await pullRequest
    } catch let error as CancellationError {
      throw error
    } catch {
      current = nil
    }
    try Task.checkCancellation()
    self.pullRequest = current
    self.status = status
    failure = nil
    readAt = .now
    uncommitted.replace(files)
    unticked.formIntersection(files.map(\.path))
    Self.saved["\(host.id)\n\(projectPath)"] = Saved(
      status: status, pullRequest: self.pullRequest, files: files, readAt: .now)
    // 仅对缺少 git 增删统计的前少数文件异步预取，避免每次变更串行拉取 30 份全文执行双边 Tree-sitter 引发 CPU 飙升与 60 次刷屏。
    let missingCounts = files.filter { $0.insertions == nil || $0.deletions == nil }.prefix(8)
    let generation = uncommitted.generation
    for file in missingCounts {
      guard !Task.isCancelled, uncommitted.generation == generation else { break }
      await uncommitted.open(file)?.value
    }
  }

  /// Reads a commit's author and files, once.
  func loadCommit(_ oid: String) async {
    guard commits[oid] == nil, !offline else { return }
    commits[oid] = try? await host.client.gitCommit(projectPath, oid: oid)
  }

  /// Fetches, pulls or pushes; the status after it shows.
  func move(_ action: GitMove) {
    guard moving == nil, let status else { return }
    moving = action
    Task {
      defer { moving = nil }
      do {
        let next: GitStatus
        switch action {
        case .fetch: next = try await host.client.gitFetch(projectPath)
        case .pull: next = try await host.client.gitPull(projectPath)
        case .push:
          guard let push = status.push, push.kind == "remote", let remote = push.remote, let branch = push.branch
          else { return }
          next = try await host.client.gitPush(projectPath, remote: remote, branch: branch)
        case .publish, .commit, .discard, .switchBranch: return
        }
        try await show(next)
      } catch {
        actionError = host.words(for: error)
      }
    }
  }

  /// Runs a Git write and shows the status after it; false when it failed, with why in
  /// `actionError`.
  private func write(_ action: GitMove, _ work: () async throws -> GitStatus) async -> Bool {
    guard moving == nil else { return false }
    moving = action
    defer { moving = nil }
    do {
      try await show(try await work())
      return true
    } catch {
      actionError = host.words(for: error)
      return false
    }
  }

  func commit(message: String, paths: [String]) async -> Bool {
    await write(.commit) { try await host.client.gitCommitChanges(projectPath, message: message, paths: paths) }
  }

  func discard(_ paths: [String]) async -> Bool {
    await write(.discard) { try await host.client.gitDiscard(projectPath, paths: paths) }
  }

  func switchBranch(_ name: String, create: Bool) async -> Bool {
    await write(.switchBranch) { try await host.client.gitSwitchBranch(projectPath, branch: name, create: create) }
  }

  /// Pushes the branch, which has no upstream yet, where `push` says, and tracks it.
  func publish() async -> Bool {
    guard let remote = status?.push?.remote else { return false }
    return await write(.publish) { try await host.client.gitPublishBranch(projectPath, remote: remote) }
  }

  /// Makes a GitHub repository for a repository without a remote, and pushes the branch to it.
  func publishRepository(name: String, isPublic: Bool) async -> Bool {
    await write(.publish) { try await host.client.gitPublishRepository(projectPath, name: name, isPublic: isPublic) }
  }

  /// Pushes now and waits for it, as before a pull request.
  func pushNow() async -> Bool {
    guard let push = status?.push, push.kind == "remote", let remote = push.remote, let branch = push.branch else {
      return false
    }
    return await write(.push) { try await host.client.gitPush(projectPath, remote: remote, branch: branch) }
  }

  func createPullRequest(title: String, body: String, base: String, draft: Bool) async -> Bool {
    do {
      pullRequest = try await host.client.gitCreatePullRequest(
        projectPath, title: title, body: body, base: base, draft: draft)
      return true
    } catch {
      actionError = host.words(for: error)
      return false
    }
  }

  /// Follows the project's repository and pull request while the page is open, and reads the
  /// repository again after a reconnect and back in the foreground.
  func follow() async {
    for await update in host.updates() {
      if case .event(let json) = update, case .pullRequest(let path, let pullRequest)? = GitEvent(json: json) {
        if path == projectPath { self.pullRequest = pullRequest }
        continue
      }
      do {
        guard let status = try await watch.status(after: update) else { continue }
        try await show(status)
      } catch {
        if status == nil, let words = host.words(for: error) { failure = words }
      }
    }
  }

  func stopWatching() {
    let watch = watch
    Task { try? await watch.stop() }
  }
}

enum GitMove { case fetch, pull, push, publish, commit, discard, switchBranch }

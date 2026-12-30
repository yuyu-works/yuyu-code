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
  private(set) var files: [ChangedFile] = []
  private(set) var diffs: [String: Diff] = [:]
  private var commitLoad = CommitLoadTracker()
  /// The hidden lines shown again, by file: a hunk's index for the lines above it, or the number
  /// of hunks for those below the last.
  var revealed: [String: Set<Int>] = [:]
  /// Incremented on every `replace(_:)` so stale async diff/coloring tasks never overwrite a newer
  /// version and an open `DiffPage` reloads after a refresh.
  private(set) var generation: UInt64 = 0
  @ObservationIgnored private var loadTokens: [String: UInt64] = [:]
  @ObservationIgnored private var nextLoadToken: UInt64 = 0
  @ObservationIgnored private var coloringTasks: [String: Task<Diff, Never>] = [:]

  init(host: HostModel, projectPath: String, commit: CommitSummary? = nil) {
    self.host = host
    self.projectPath = projectPath
    self.commit = commit
  }

  var failure: String? { commitLoad.failure }
  var loaded: Bool { commitLoad.loaded }
  var commitLoadState: DiffLoadState { commitLoad.state }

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
    for task in coloringTasks.values { task.cancel() }
    coloringTasks = [:]
    loadTokens = [:]
    self.files = files
    diffs = [:]
    revealed = [:]
    commitLoad.markLoaded()
  }

  /// Reads a commit's files; safe to call again after a failure, reconnect, or cancelled load.
  func loadCommit(force: Bool = false) async {
    guard !Task.isCancelled,
      let commit,
      let attempt = commitLoad.begin(connected: host.state.isConnected, force: force)
    else { return }
    do {
      let files = try await host.client.gitCommit(projectPath, oid: commit.oid).files
      guard commitLoad.finishSuccess(attempt: attempt) else { return }
      replace(files)
    } catch {
      commitLoad.finishFailure(attempt: attempt, words: host.words(for: error))
    }
  }

  /// Reserve the path before scheduling so navigation and prefetch share one read.
  /// Retries `.failed` entries when opened again or retried explicitly.
  @discardableResult
  func open(_ file: ChangedFile, force: Bool = false) -> Task<Void, Never>? {
    guard files.contains(file) else { return nil }
    guard force || loadState(for: file.path).shouldLoadOnOpen else { return nil }
    nextLoadToken &+= 1
    let attempt = nextLoadToken
    loadTokens[file.path] = attempt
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
      from: started, current: generation, attempt: attempt, currentAttempt: loadTokens[file.path], files: files
    ) else { return }
    coloringTasks[file.path]?.cancel()
    coloringTasks[file.path] = nil
    let result: Diff?
    do {
      let diff = try await host.client.fileDiff(projectPath, path: file.path, oldPath: file.oldPath, ref: commit?.oid)
      guard file.acceptsDiff(
        from: started, current: generation, attempt: attempt, currentAttempt: loadTokens[file.path], files: files
      ) else { return }
      // Parsing bounded unified patches, diffing full files, and syntax coloring all run off the main thread.
      let task = Task.detached(priority: .userInitiated) { () -> Diff in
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
      }
      coloringTasks[file.path] = task
      result = await task.value
      guard isCurrent(path: file.path, generation: started, token: attempt) else { return }
      coloringTasks[file.path] = nil
    } catch {
      guard isCurrent(path: file.path, generation: started, token: attempt) else { return }
      coloringTasks[file.path] = nil
      // Given up as the page went: read again when it is opened next.
      result = host.words(for: error).map(Diff.failed)
    }
    guard file.acceptsDiff(
      from: started, current: generation, attempt: attempt, currentAttempt: loadTokens[file.path], files: files
    ) else { return }
    diffs[file.path] = result
  }

  private func isCurrent(path: String, generation loadGeneration: UInt64, token: UInt64) -> Bool {
    generation == loadGeneration && loadTokens[path] == token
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
  /// A refresh after a landed Git operation (or a retry of it) failed; cleared once a refresh
  /// succeeds.
  struct RefreshFailure: Equatable {
    let action: GitMove?
    let message: String
  }

  /// A Git operation under way.
  private(set) var moving: GitMove?
  var actionError: String?
  private(set) var refreshFailure: RefreshFailure?
  private(set) var refreshing = false
  private(set) var failure: String?
  /// When the status shown was read.
  private(set) var readAt: Date?
  /// The branch's commits as they are read, for their author and files.
  private(set) var commits: [String: CommitDetails] = [:]
  /// The files left out of the next commit; every other file is ticked, a new one included.
  var unticked: Set<String> = []
  @ObservationIgnored private var refreshOrder = GitRefreshOrder()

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
    await load(reportRefreshFailure: false)
  }

  /// Retries reading the repository after a post-write refresh failed.
  func retryRefresh() async {
    guard !refreshing else { return }
    refreshing = true
    defer { refreshing = false }
    await load(reportRefreshFailure: true)
  }

  private func load(reportRefreshFailure: Bool) async {
    let seq = refreshOrder.begin()
    do {
      try await show(watch.status(), sequence: seq)
    } catch {
      guard refreshOrder.canApply(seq) else { return }
      if status == nil, let words = host.words(for: error) {
        failure = words
      } else if reportRefreshFailure || refreshFailure != nil, let words = host.words(for: error) {
        refreshFailure = RefreshFailure(action: refreshFailure?.action, message: words)
      }
    }
    if tools == nil { tools = try? await host.client.gitTools() }
  }

  private func show(_ status: GitStatus, sequence seq: UInt64) async throws {
    guard refreshOrder.canApply(seq) else { return }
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
    guard refreshOrder.canApply(seq) else { return }
    refreshOrder.applied(seq)
    self.pullRequest = current
    self.status = status
    failure = nil
    refreshFailure = nil
    readAt = .now
    uncommitted.replace(files)
    unticked.formIntersection(files.map(\.path))
    Self.saved["\(host.id)\n\(projectPath)"] = Saved(
      status: status, pullRequest: self.pullRequest, files: files, readAt: .now)
    let generation = uncommitted.generation
    // Prefetch diffs only for a small prefix of files missing git line counts to avoid CPU spikes
    // from repeated Tree-sitter runs.
    let missingCounts = files.filter { $0.insertions == nil || $0.deletions == nil }.prefix(8)
    for file in missingCounts {
      guard !Task.isCancelled, uncommitted.generation == generation else { break }
      await uncommitted.open(file)?.value
    }
  }

  /// Applies the status returned by a landed Git write and refreshes the changed files list; a
  /// refresh failure records `refreshFailure` without falsely reporting the landed write as failed.
  private func finishWrite(_ action: GitMove, next: GitStatus) async {
    let seq = refreshOrder.begin()
    refreshOrder.applied(seq)
    applyStatusWithoutFiles(next)
    do {
      try await show(next, sequence: seq)
    } catch {
      guard refreshOrder.canApply(seq) else { return }
      if let words = host.words(for: error) {
        refreshFailure = RefreshFailure(action: action, message: words)
      }
    }
  }

  private func applyStatusWithoutFiles(_ status: GitStatus) {
    self.status = status
    failure = nil
    readAt = .now
    if status.repo == nil {
      pullRequest = nil
      uncommitted.replace([])
      unticked = []
    } else if status.changes.staged == 0 && status.changes.unstaged == 0
      && status.changes.untracked == 0 && status.changes.conflicted == 0
    {
      uncommitted.replace([])
      unticked = []
    }
    Self.saved["\(host.id)\n\(projectPath)"] = Saved(
      status: status, pullRequest: pullRequest, files: uncommitted.files, readAt: .now)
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
      let next: GitStatus
      do {
        switch action {
        case .fetch: next = try await host.client.gitFetch(projectPath)
        case .pull: next = try await host.client.gitPull(projectPath)
        case .push:
          guard let push = status.push, push.kind == "remote", let remote = push.remote, let branch = push.branch
          else { return }
          next = try await host.client.gitPush(projectPath, remote: remote, branch: branch)
        case .publish, .commit, .discard, .switchBranch: return
        }
      } catch {
        actionError = host.words(for: error)
        return
      }
      await finishWrite(action, next: next)
    }
  }

  /// Runs a Git write and shows the status after it; false only when the write itself failed, with
  /// why in `actionError`. A post-write refresh error leaves the write marked succeeded and records
  /// `refreshFailure` for retry.
  private func write(_ action: GitMove, _ work: () async throws -> GitStatus) async -> Bool {
    guard moving == nil else { return false }
    moving = action
    defer { moving = nil }
    let next: GitStatus
    do {
      next = try await work()
    } catch {
      actionError = host.words(for: error)
      return false
    }
    await finishWrite(action, next: next)
    return true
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
      let seq = refreshOrder.begin()
      do {
        guard let status = try await watch.status(after: update) else { continue }
        try await show(status, sequence: seq)
      } catch {
        guard refreshOrder.canApply(seq) else { continue }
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

import Foundation

// A project's repository and pull request, as the host's git service reports them. Times are
// milliseconds since 1970.

public struct GitStatus: Codable, Hashable, Sendable {
  public struct Repository: Codable, Hashable, Sendable {
    public var root: String
    public var gitDir: String
  }

  public struct Head: Codable, Hashable, Sendable {
    /// Nil when detached or unborn.
    public var branch: String?
    /// Nil on an unborn branch.
    public var oid: String?
    public var detached: Bool
  }

  /// Against the upstream or the default branch.
  public struct Tracking: Codable, Hashable, Sendable {
    public var name: String
    public var ahead: Int
    public var behind: Int
  }

  public struct Changes: Codable, Hashable, Sendable {
    public var staged: Int
    public var unstaged: Int
    public var untracked: Int
    public var conflicted: Int
    public var insertions: Int
    public var deletions: Int
  }

  public struct Operation: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable {
      case merge, rebase
      case cherryPick = "cherry-pick"
      case revert, other

      public init(from decoder: any Decoder) throws {
        self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
      }
    }

    public var kind: Kind
    /// The rebase's step and its number of steps.
    public var step: [Int]?
  }

  public struct GitHubRepository: Codable, Hashable, Sendable {
    public var owner: String
    public var repo: String
  }

  public struct Remote: Codable, Hashable, Sendable {
    public var name: String
    public var url: String
    public var github: GitHubRepository?
  }

  public var projectPath: String
  /// Nil when the folder is not a repository.
  public var repo: Repository?
  public var head: Head
  /// Nil when the branch is not published.
  public var upstream: Tracking?
  public var base: Tracking?
  public var changes: Changes
  public var operation: Operation?
  /// On HEAD but not on the base, newest first.
  public var commits: [CommitSummary]
  public var remote: Remote?
  public var defaultBranch: String?
  /// Where Push sends the branch; nil when HEAD is not on a branch with a commit.
  public var push: GitPushTarget?
  public var lastFetchedAt: Double?
  public var updatedAt: Double
  /// The last refresh failed; the values are the previous ones.
  public var stale: Bool
}

/// Where Push sends the branch, by git's own rules. Only `remote` can be pushed; the other kinds
/// say why not.
public struct GitPushTarget: Codable, Hashable, Sendable {
  /// "remote", "noRemote", "unknownRemote", "localUpstream" or "otherName".
  public var kind: String
  public var remote: String?
  /// The branch on the remote.
  public var branch: String?
  /// The branch has no upstream yet, so the push sets one.
  public var setUpstream: Bool?
  /// The GitHub repository `remote` names; nil when it is not on GitHub.
  public var github: GitStatus.GitHubRepository?
}

public struct CommitSummary: Codable, Hashable, Sendable {
  public var oid: String
  public var subject: String
  public var authoredAt: Double
  /// Reachable from the upstream.
  public var pushed: Bool
}

/// A commit as `git.commit` reads it, with the files it changed against its first parent.
public struct CommitDetails: Codable, Hashable, Sendable {
  public var oid: String
  public var subject: String
  /// The message after the subject line, trimmed.
  public var body: String
  public var authorName: String
  public var authorEmail: String
  public var authoredAt: Double
  public var files: [ChangedFile]
}

/// git and the GitHub CLI on the host.
public struct GitTools: Codable, Hashable, Sendable {
  public struct Git: Codable, Hashable, Sendable {
    public var found: Bool
    public var version: String?
  }

  public struct GitHub: Codable, Hashable, Sendable {
    public enum State: String, Codable, Sendable {
      case notInstalled = "not-installed"
      case signedOut = "signed-out"
      case ready

      public init(from decoder: any Decoder) throws {
        self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .notInstalled
      }
    }

    public var state: State
    public var version: String?
    public var account: String?
  }

  public var git: Git
  public var gh: GitHub
}

public struct PullRequest: Codable, Hashable, Sendable {
  public enum State: String, Codable, Sendable {
    case open, draft, merged, closed, other

    public init(from decoder: any Decoder) throws {
      self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
  }

  public struct Checks: Codable, Hashable, Sendable {
    public enum State: String, Codable, Sendable {
      case none, pending, passing, failing

      public init(from decoder: any Decoder) throws {
        self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .none
      }
    }

    public var state: State
    public var passed: Int
    public var failed: Int
    public var pending: Int
    /// Failing first, then pending, then passed, each by name.
    public var runs: [CheckRun]

    public var total: Int { passed + failed + pending }
  }

  public struct CheckRun: Codable, Hashable, Sendable {
    public enum Outcome: String, Codable, Sendable {
      case passed, failed, pending

      public init(from decoder: any Decoder) throws {
        self = Outcome(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .pending
      }
    }

    public var name: String
    public var outcome: Outcome
    public var url: String?
    public var startedAt: Double?
    public var completedAt: Double?
  }

  public enum Review: String, Codable, Sendable {
    case approved
    case changesRequested = "changes_requested"
    case reviewRequired = "review_required"
    case other

    public init(from decoder: any Decoder) throws {
      self = Review(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
  }

  public enum Mergeable: String, Codable, Sendable {
    case clean, conflicting, blocked, unknown

    public init(from decoder: any Decoder) throws {
      self = Mergeable(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
  }

  public struct Author: Codable, Hashable, Sendable {
    public var login: String
    public var name: String?
    public var bot: Bool
  }

  public var url: String
  public var owner: String
  public var repo: String
  public var number: Int
  public var title: String
  public var state: State
  public var head: String
  public var base: String
  public var checks: Checks
  public var review: Review?
  public var mergeable: Mergeable
  public var updatedAt: Double
  /// Nil for a deleted account.
  public var author: Author?
  public var createdAt: Double
  public var mergedAt: Double?
  public var closedAt: Double?
  /// Older hosts leave the size out.
  public var additions: Int?
  public var deletions: Int?
  public var changedFiles: Int?
}

public enum ChangeStatus: String, Codable, Sendable {
  case added, modified, deleted, renamed, copied, typechange, untracked, conflicted
  case other

  public init(from decoder: any Decoder) throws {
    self = ChangeStatus(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
  }

  /// A file the change brings into the repository.
  public var isNew: Bool { self == .added || self == .untracked }
}

/// A file changed in the working tree or by a commit; paths are relative to the repository root.
public struct ChangedFile: Codable, Hashable, Sendable, Identifiable {
  public var path: String
  /// The path before a rename or copy.
  public var oldPath: String?
  public var status: ChangeStatus
  /// Nil for a binary file or an untracked one.
  public var insertions: Int?
  public var deletions: Int?

  public var id: String { path }

  public init(path: String, oldPath: String? = nil, status: ChangeStatus, insertions: Int?, deletions: Int?) {
    self.path = path
    self.oldPath = oldPath
    self.status = status
    self.insertions = insertions
    self.deletions = deletions
  }

  /// A refresh can change the contents without changing the file's path or line counts.
  public func acceptsDiff(from generation: UInt64, current: UInt64, files: [ChangedFile]) -> Bool {
    generation == current && files.contains(self)
  }

  /// Also distinguishes retries of the same file within one generation so a late response cannot
  /// overwrite a newer read.
  public func acceptsDiff(
    from generation: UInt64,
    current: UInt64,
    attempt: UInt64,
    currentAttempt: UInt64?,
    files: [ChangedFile]
  ) -> Bool {
    attempt == currentAttempt && acceptsDiff(from: generation, current: current, files: files)
  }
}

/// Coarse load state of a commit file list or single-file diff, used to decide whether opening
/// or reconnecting should start a new read.
public enum DiffLoadState: Equatable, Sendable {
  case idle
  case loading
  case ready
  case terminal
  case failed

  /// Whether opening or stepping back to a file should start reading its diff.
  public var shouldLoadOnOpen: Bool {
    switch self {
    case .idle, .failed: true
    case .loading, .ready, .terminal: false
    }
  }

  /// Whether reconnecting to the host should retry a failed file read without reloading ready ones.
  public func shouldRetryOnConnect(connected: Bool) -> Bool {
    connected && self == .failed
  }

  /// Whether a commit-list task keyed by connection state should read now: initial idle read,
  /// takeover of an in-flight read cancelled when connection state changes, or retry after failure
  /// once connected.
  public func shouldLoadCommit(connected: Bool) -> Bool {
    switch self {
    case .idle, .loading: true
    case .failed: connected
    case .ready, .terminal: false
    }
  }

  /// Whether a commit-list response from `attempt` may still update state.
  public static func acceptsCommit(attempt: UInt64, currentAttempt: UInt64, loaded: Bool) -> Bool {
    attempt == currentAttempt && !loaded
  }
}

/// Tracks one commit's file-list load across reconnects and manual retries, so a newer task can
/// take over a cancelled in-flight read while late results or cancellations from earlier attempts
/// are ignored.
public struct CommitLoadTracker: Equatable, Sendable {
  public private(set) var attempt: UInt64 = 0
  public private(set) var loading = false
  public private(set) var loaded = false
  public private(set) var failure: String?

  public init() {}

  public var state: DiffLoadState {
    if loaded { return .ready }
    if loading { return .loading }
    if failure != nil { return .failed }
    return .idle
  }

  /// Marks the commit as already loaded (for example, when files are supplied directly).
  public mutating func markLoaded() {
    loading = false
    loaded = true
    failure = nil
  }

  /// Starts a commit load if allowed for the current state, returning the attempt token, or `nil`
  /// when the load should be skipped.
  public mutating func begin(connected: Bool, force: Bool = false) -> UInt64? {
    guard !loaded else { return nil }
    guard force || state.shouldLoadCommit(connected: connected) else { return nil }
    attempt &+= 1
    loading = true
    failure = nil
    return attempt
  }

  /// Records a successful commit load from `token`; returns false if superseded or already loaded.
  @discardableResult
  public mutating func finishSuccess(attempt token: UInt64) -> Bool {
    guard DiffLoadState.acceptsCommit(attempt: token, currentAttempt: attempt, loaded: loaded) else {
      return false
    }
    loading = false
    loaded = true
    failure = nil
    return true
  }

  /// Records a failed or cancelled commit load from `token`. `words` is `nil` for cancellation.
  /// Returns true if this attempt was still current.
  @discardableResult
  public mutating func finishFailure(attempt token: UInt64, words: String?) -> Bool {
    guard DiffLoadState.acceptsCommit(attempt: token, currentAttempt: attempt, loaded: loaded) else {
      return false
    }
    loading = false
    if let words { failure = words }
    return true
  }
}

/// Identifies the visible diff even when a refresh keeps the same path.
public struct DiffLoadKey: Equatable, Sendable {
  public let path: String
  public let generation: UInt64

  public init?(file: ChangedFile?, generation: UInt64) {
    guard let file else { return nil }
    path = file.path
    self.generation = generation
  }
}

/// Why a large file diff could not provide a bounded unified patch preview.
public enum FileDiffTooLargeReason: String, Codable, Hashable, Sendable {
  case fileTooLarge = "file-too-large"
  case diffTooLarge = "diff-too-large"
  case longLines = "long-lines"
}

/// The two sides of one file's change; a side is nil where the file does not exist.
public struct FileDiff: Codable, Hashable, Sendable {
  public var path: String
  public var oldText: String?
  public var newText: String?
  public var binary: Bool
  public var tooLarge: Bool
  /// Bounded git unified patch (`-U3`) for tracked text changes whose whole file exceeded 1 MB.
  public var patch: String?
  /// Specific reason why no bounded patch preview could be built when `tooLarge` is true.
  public var tooLargeReason: FileDiffTooLargeReason?

  private enum CodingKeys: String, CodingKey {
    case path, oldText, newText, binary, tooLarge, patch, tooLargeReason
  }

  public init(
    path: String,
    oldText: String?,
    newText: String?,
    binary: Bool = false,
    tooLarge: Bool = false,
    patch: String? = nil,
    tooLargeReason: FileDiffTooLargeReason? = nil
  ) {
    self.path = path
    self.oldText = oldText
    self.newText = newText
    self.binary = binary
    self.tooLarge = tooLarge
    self.patch = patch
    self.tooLargeReason = tooLargeReason
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    path = try container.decode(String.self, forKey: .path)
    oldText = try container.decodeIfPresent(String.self, forKey: .oldText)
    newText = try container.decodeIfPresent(String.self, forKey: .newText)
    binary = try container.decodeIfPresent(Bool.self, forKey: .binary) ?? false
    tooLarge = try container.decodeIfPresent(Bool.self, forKey: .tooLarge) ?? false
    let rawPatch = try container.decodeIfPresent(String.self, forKey: .patch)
    patch = rawPatch?.isEmpty == false ? rawPatch : nil
    if let rawReason = try container.decodeIfPresent(String.self, forKey: .tooLargeReason) {
      tooLargeReason = FileDiffTooLargeReason(rawValue: rawReason)
    } else {
      tooLargeReason = nil
    }
  }
}

/// The host's Git events, from `git.changed` and `git.pr`.
public enum GitEvent: Sendable {
  case changed(GitStatus)
  case pullRequest(projectPath: String, PullRequest?)

  /// Nil for any other event, or one that does not decode.
  public init?(json: JSONValue) {
    switch json["type"]?.stringValue {
    case "git.changed":
      guard let status = try? (json["status"] ?? .null).decode(as: GitStatus.self) else { return nil }
      self = .changed(status)
    case "git.pr":
      // `try?` would flatten a null pull request into a failure, so the error is caught apart.
      guard let projectPath = json["projectPath"]?.stringValue,
        case .success(let pr) = Result(catching: { try (json["pr"] ?? .null).decode(as: PullRequest?.self) })
      else { return nil }
      self = .pullRequest(projectPath: projectPath, pr)
    default: return nil
    }
  }

  public var projectPath: String {
    switch self {
    case .changed(let status): status.projectPath
    case .pullRequest(let projectPath, _): projectPath
    }
  }
}

extension GitStatus {
  /// A path the repository names, relative to the project instead; nil when it is outside it.
  public func projectRelative(_ path: String) -> String? {
    guard let root = repo?.root else { return nil }
    if root == projectPath { return path }
    let full = root + "/" + path
    let prefix = projectPath + "/"
    return full.hasPrefix(prefix) ? String(full.dropFirst(prefix.count)) : nil
  }
}

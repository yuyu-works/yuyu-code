import Foundation

/// Commits a worktree has checked out that are on no branch, tag or remote branch. Nothing keeps
/// them once the folder is gone, so the host refuses to remove it until a branch has them.
public struct LooseCommits: Codable, Hashable, Sendable {
  public var count: Int
  /// The commit checked out, where a branch for them starts.
  public var head: String

  public init(count: Int, head: String) {
    self.count = count
    self.head = head
  }
}

/// Commits on no branch, with the folder git has them checked out in.
public struct LooseWorktreeCommits: Hashable, Sendable, Identifiable {
  public var path: String
  public var count: Int
  public var head: String
  /// Repository folder name when reported inside a multi-repository task folder; nil for a single repository.
  public var repoName: String?

  public var id: String { path }

  public init(path: String, count: Int, head: String, repoName: String? = nil) {
    self.path = path
    self.count = count
    self.head = head
    self.repoName = repoName
  }

  /// Short commit hash for the new-branch prompt, falling back to `HEAD`.
  public var shortHead: String {
    head.isEmpty ? "HEAD" : String(head.prefix(7))
  }
}

extension WorktreeInspection {
  /// Whether any part of the worktree has commits checked out on no branch, tag or remote branch.
  public var hasLoose: Bool {
    if let repositories, !repositories.isEmpty {
      return repositories.contains { ($0.loose?.count ?? 0) > 0 }
    }
    return (state.loose?.count ?? 0) > 0
  }

  /// Where the worktree has commits on no branch: in its folder, or in repositories of a task folder.
  public func looseEntries(worktreePath: String) -> [LooseWorktreeCommits] {
    if let repositories, !repositories.isEmpty {
      return repositories.compactMap { part in
        guard let loose = part.loose, loose.count > 0 else { return nil }
        let name = Self.looseFolderName(part.path.isEmpty ? part.repo : part.path)
        return LooseWorktreeCommits(
          path: part.path, count: loose.count, head: loose.head, repoName: name.isEmpty ? nil : name)
      }
    }
    guard let loose = state.loose, loose.count > 0 else { return [] }
    return [LooseWorktreeCommits(path: worktreePath, count: loose.count, head: loose.head, repoName: nil)]
  }

  /// Unpushed commits that stay on a branch, excluding loose commits that are on no branch.
  public var onBranchUnpushed: Int {
    commits(droppingBranch: false, blocksLoose: true).onBranch
  }

  /// Whether removal can proceed now: never while loose commits block removal (when keeping the
  /// branch), when unreachable without discarding, on conflict, while busy, or while other sessions
  /// still work in it without confirmation.
  public func canRemove(conflict: Bool, busy: Bool, stopOthers: Bool, droppingBranch: Bool = false) -> Bool {
    let blockedByLoose = !droppingBranch && hasLoose
    let blockedByUnreachable = !droppingBranch && isUnreachable
    return !blockedByLoose && !blockedByUnreachable && !conflict && !busy && (others.isEmpty || stopOthers)
  }

  static func looseFolderName(_ path: String) -> String {
    let trimmed = path.trimmingCharacters(in: CharacterSet(charactersIn: "/\\"))
    guard !trimmed.isEmpty else { return "" }
    if let idx = trimmed.lastIndex(where: { $0 == "/" || $0 == "\\" }) {
      return String(trimmed[trimmed.index(after: idx)...])
    }
    return trimmed
  }
}

/// Plain-text copy matching the desktop wording for commits on no branch, used in tests and shared checks.
public enum WorktreeRemovalText {
  public static func looseLine(entry: LooseWorktreeCommits, chinese: Bool) -> String {
    if chinese {
      if let repo = entry.repoName, !repo.isEmpty {
        return "\(repo) 里有 \(entry.count) 个提交不在任何分支上。先给它们新建分支，才能删除工作树。"
      }
      return "\(entry.count) 个提交不在任何分支上。先给它们新建分支，才能删除工作树。"
    }
    if let repo = entry.repoName, !repo.isEmpty {
      return entry.count == 1
        ? "1 commit in \(repo) isn’t on any branch. Create a branch for it before you delete the worktree."
        : "\(entry.count) commits in \(repo) aren’t on any branch. Create a branch for them before you delete the worktree."
    }
    return entry.count == 1
      ? "1 commit isn’t on any branch. Create a branch for it before you delete the worktree."
      : "\(entry.count) commits aren’t on any branch. Create a branch for them before you delete the worktree."
  }

  public static func unpushedLine(count: Int, chinese: Bool) -> String {
    if chinese {
      return count == 1
        ? "1 个提交还没推送。它留在分支上，分支会保留。"
        : "\(count) 个提交还没推送。它们留在分支上，分支会保留。"
    }
    return count == 1
      ? "1 commit isn’t pushed. It stays on the branch, which is kept."
      : "\(count) commits aren’t pushed. They stay on the branch, which is kept."
  }

  public static func newBranchTitle(chinese: Bool) -> String {
    chinese ? "新建分支…" : "New branch…"
  }
}

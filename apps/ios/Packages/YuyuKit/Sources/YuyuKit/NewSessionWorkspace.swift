import Foundation

/// Where a project's next session works: in its folder, or in a new worktree. What was picked on the
/// page comes first, then the project's own setting, then the computer's, as on the desktop.
public enum NewSessionWorkspace {
  /// `picked` and `remembered` are true for a new worktree. A computer that doesn't ask for a new
  /// worktree leaves the place to what this phone last picked for the project.
  public static func inWorktree(picked: Bool?, project: String?, computer: String?, remembered: Bool) -> Bool {
    if let picked { return picked }
    if let own = own(project) { return own }
    return computer == "worktree" || remembered
  }

  /// Whether a pick is kept for the project's later sessions, or holds for this one alone.
  public static func keepsPick(project: String?, computer: String?) -> Bool {
    own(project) == nil && computer != "worktree"
  }

  /// What a new worktree is cut from when no branch was picked. Nil means the folder has no
  /// repository or no commit yet, so the session works in the folder. When the status could not be
  /// read, the computer decides.
  public static func base(_ status: GitStatus?) -> String? {
    guard let status else { return "HEAD" }
    if status.repo != nil, let oid = status.head.oid { return status.head.branch ?? oid }
    return status.stale ? "HEAD" : nil
  }

  /// The project's own setting; one that follows the computer, or that this app can't read, is nil.
  private static func own(_ project: String?) -> Bool? {
    switch project {
    case "local": false
    case "worktree": true
    default: nil
    }
  }
}

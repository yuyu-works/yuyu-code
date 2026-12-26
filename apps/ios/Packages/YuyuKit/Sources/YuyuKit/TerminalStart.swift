/// Where a computer's Terminal page starts a new terminal. The computer only takes folders it
/// knows, such as its projects', so the home folder is used when it is one of them.
public enum TerminalStart {
  /// `home` when it is a project; else `keeping`, the folder chosen before, while it is still a
  /// project; else the project opened last, by path when two were opened at once. Nil when there
  /// is no project to use.
  public static func folder(home: String?, projects: [Project], keeping: String? = nil) -> String? {
    let present = projects.filter { !$0.missing && !SessionLocationInfo.normalizePath($0.path).isEmpty }
    func projectPath(_ path: String) -> String? {
      let wanted = SessionLocationInfo.normalizePath(path)
      return present.first { SessionLocationInfo.normalizePath($0.path) == wanted }?.path
    }
    if let home, let match = projectPath(home) { return match }
    if let keeping, let match = projectPath(keeping) { return match }
    return present.filter { $0.archivedAt == nil }
      .min { ($1.lastOpenedAt, $0.path) < ($0.lastOpenedAt, $1.path) }?.path
  }
}

import Foundation

/// Quotes command arguments for the shell of the computer a folder is on, determined by the path's
/// form (Windows vs POSIX).
public enum ShellQuote {
  public static func isWindows(_ folder: String) -> Bool {
    folder.range(of: #"\A[a-zA-Z]:[\\/]"#, options: .regularExpression) != nil || folder.hasPrefix("\\\\")
  }

  /// Quotes `arg` for POSIX shells (`sh`/`zsh`/`bash`).
  public static func of(_ arg: String) -> String {
    quotePosix(arg)
  }

  /// Quotes `arg` for the shell matching `folder` (Windows or POSIX).
  public static func of(_ arg: String, in folder: String) -> String {
    isWindows(folder) ? quoteWindows(arg) : quotePosix(arg)
  }

  private static func quotePosix(_ arg: String) -> String {
    arg.range(of: #"\A[A-Za-z0-9_@%+=:,./-]+\z"#, options: .regularExpression) != nil
      ? arg : "'\(arg.replacingOccurrences(of: "'", with: "'\\''"))'"
  }

  private static func quoteWindows(_ arg: String) -> String {
    arg.range(of: #"\A[A-Za-z0-9_@+=:,./\\-]+\z"#, options: .regularExpression) != nil
      ? arg : "\"\(arg.replacingOccurrences(of: "\"", with: "\"\""))\""
  }
}

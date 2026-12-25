import YuyuKit
import SwiftUI

/// The command that resumes the session in its harness's own CLI, run from its folder, quoted for
/// the host's shell by the path's form; nil for a harness without one, or an added agent, whose
/// CLI reads another configuration folder.
enum ResumeCommand {
  static func of(_ summary: SessionSummary) -> String? {
    guard let id = summary.acpSessionId, !summary.agentId.contains("~") else { return nil }
    let folder = summary.folder
    let quote: (String) -> String = { ShellQuote.of($0, in: folder) }
    // cmd's cd keeps the shell's drive and refuses a network path; pushd does neither.
    let cd = "\(ShellQuote.isWindows(folder) ? "pushd" : "cd") \(quote(folder)) && "
    switch summary.agentId {
    case "claude-code": return "\(cd)claude --resume \(quote(id))"
    case "codex": return "\(cd)codex resume \(quote(id))"
    default: return nil
    }
  }
}

extension SessionSummary {
  /// Its pull requests for the menu: the host's list, or the one older hosts name.
  var menuPullRequests: [SessionPullRequest] {
    if let prs, !prs.isEmpty { return prs }
    guard let pr, let found = URL(string: pr.url).flatMap(GitHubReference.init(link:)) else { return [] }
    return [
      SessionPullRequest(
        url: pr.url, owner: found.owner, repo: found.repo, number: pr.number, state: pr.state, failing: false)
    ]
  }
}

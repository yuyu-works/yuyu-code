import Foundation

/// Core link classification and context-menu security policy for links rendered inside selectable
/// replies (`UITextView`). Ensures `http://` and `https://` links never trigger UIKit's unconfirmed
/// live web preview or bypass `LinkConfirmation`.
public enum ReplyLinkSafety {
  public enum LinkMenuPolicy: Equatable, Sendable {
    /// Suppress context menu and preview completely (e.g. artifact links, unresolved internal links,
    /// unknown schemes, or hostless web URLs).
    case suppress
    /// Custom menu for local file-path links (`Open`, `Copy path`) with no automatic web preview.
    case localFile
    /// Custom menu for `http`/`https` web links (`Open` via `LinkConfirmation`, `Copy link`) with
    /// `preview: nil` so long-pressing never initiates an unconfirmed network preview fetch.
    case confirmedWebLink
    /// System mail actions with `preview: nil` for `mailto:` links.
    case systemMail
  }

  /// Whether `url` uses the `http` or `https` scheme (case-insensitive).
  public static func isWebScheme(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased() else { return false }
    return scheme == "http" || scheme == "https"
  }

  /// Whether `url` is an `http`/`https` web link with a non-empty host that must route through
  /// `LinkConfirmation` before opening.
  public static func isConfirmableWebLink(_ url: URL) -> Bool {
    guard isWebScheme(url), let host = url.host(), !host.isEmpty else { return false }
    return true
  }

  /// Keep the app's local file and artifact destinations, and require a host for web links.
  public static func isReplyOpenable(_ url: URL) -> Bool {
    if isWebScheme(url) { return isConfirmableWebLink(url) }
    return ReplyLink.canOpen(url) || url.scheme?.lowercased() == "mailto"
  }

  /// Determines which context-menu configuration `ReplyTextCoordinator` should present for a link
  /// that does not have an in-app `ThreadRefCard` preview.
  public static func menuPolicy(for url: URL) -> LinkMenuPolicy {
    if Artifacts.id(link: url.absoluteString) != nil { return .suppress }
    if ThreadRefs.parse(link: url.absoluteString) != nil { return .suppress }
    if LocalFileLink.isLocalURL(url) { return .localFile }
    if isConfirmableWebLink(url) { return .confirmedWebLink }
    if url.scheme?.lowercased() == "mailto" { return .systemMail }
    return .suppress
  }
}

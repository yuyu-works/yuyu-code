import SwiftUI
import YuyuKit

/// The same input drives the connected sheet and the offline gallery.
struct SharePageData {
  var title: String
  var computer: String
  var page: PublishedArtifact?
  var status: SharingStatus?
  var head: Int?
  /// The publication time translated from the host's clock to the device's, in milliseconds.
  var publishedAt: Double?
  var cloudEnabled: Bool
  var visitors: Int?
  var doing: SharePage.Action?
  var failed: SharePage.Failure?
  var target: SharingTarget?
  var choice: ShareAccess
  var availability: ShareSession.Availability = .ready
  var destinationChanged = false
  var unmatched = false
  var refreshProblem: SharePage.Notice?

  var checking: Bool { doing == .publish && failed?.what == .publish }

  private var serviceMessage: String {
    if failed?.what == .publish, target == .kettu {
      return yuyuText("Can’t reach the Yuyu Code sharing service to check the publish status.")
    }
    return yuyuText("Can’t reach the Yuyu Code sharing service right now.")
  }

  private var destinationMessage: String {
    yuyuText("The publishing destination or account changed. Check your selection before publishing.")
  }

  private var unmatchedMessage: String {
    yuyuText("The last publish may have succeeded, but we couldn’t identify the page.")
  }

  private var pendingAudience: String? {
    guard let target else { return nil }
    let destination = target == .cloudflare ? "Cloudflare" : YuyuBrand.shownName
    let audience: SharePage.Sub =
      switch choice {
      case .private: .willBePrivate
      case .code: .willBeCode
      case .public: .willBePublic
      }
    return [destination, subtitle(audience)].joined(separator: " · ")
  }

  var readProblem: String? {
    switch availability {
    case .loading, .ready: nil
    case .unsupported: yuyuText("This computer doesn’t support page sharing.")
    case .forbidden: yuyuText("You don’t have permission to share this page.")
    case .failed: yuyuText("Couldn’t read sharing settings from this computer.")
    case .checkFailed(let refusal):
      [ShareSheet.failureText(refusal), primaryNotice(.checkFailed).title].joined(separator: "\n")
    case .unreached:
      [
        unmatched ? unmatchedMessage : nil, destinationChanged ? destinationMessage : nil,
        refreshProblem == .unreached
          ? serviceMessage : yuyuText("Can’t reach the sharing service right now. Refresh to try again."),
      ].compactMap { $0 }.joined(separator: "\n")
    case .pending:
      [
        yuyuText("The last publish is still unconfirmed. Refresh to check again."),
        pendingAudience,
        destinationChanged ? destinationMessage : nil, refreshProblem == .unreached ? serviceMessage : nil,
      ].compactMap { $0 }.joined(separator: "\n")
    }
  }

  var plan: SharePage {
    SharePage(
      page: page, status: status, head: head, cloudEnabled: cloudEnabled, visitors: visitors,
      doing: doing, failed: failed, target: target, choice: choice, unmatched: unmatched,
      destinationChanged: destinationChanged, checkFailed: refreshProblem == .checkFailed)
  }

  var destination: SharingTarget? {
    if doing == .publish || failed?.error.reason == "unconfirmed" { return target }
    return SharePage.destination(target, status, cloudEnabled: cloudEnabled)
  }

  func heading(_ head: SharePage.Head) -> String {
    switch head {
    case .private: yuyuText("Only you can see it")
    case .code: yuyuText("Anyone with\nthe code")
    case .public: yuyuText("Anyone with the link")
    case .new: unmatched ? yuyuText("Publish again?") : yuyuText("Not published yet")
    case .publishing: checking ? yuyuText("Checking status") : yuyuText("Publishing")
    case .accessUnconfirmed: yuyuText("Access uncertain")
    case .publishUnconfirmed: yuyuText("Publish status\nunconfirmed")
    case .publishFailed: yuyuText("It didn’t publish")
    case .updateFailed: yuyuText("Version \(self.head ?? 0)\ndidn’t go up")
    case .takenDown: yuyuText("This page\nwas taken down")
    case .nowhere: yuyuText("Nowhere to\npublish yet")
    }
  }

  func subtitle(_ part: SharePage.Sub, compact: Bool = false) -> String {
    if checking { return yuyuText("Waiting for the computer to confirm the last publish.") }
    switch part {
    case .version:
      if compact {
        let date = UsageFormat.agoShort(publishedAt ?? 0, now: .now)
        return yuyuText("v\(page?.version ?? 0) · \(date)")
      }
      let date = UsageFormat.ago(publishedAt ?? 0, now: .now)
      return yuyuText("Version \(page?.version ?? 0), \(date)")
    case .auto: return compact ? yuyuText("Auto-updates") : yuyuText("Updates itself")
    case .watching: return yuyuText("\(visitors ?? 0) viewing")
    case .onCloudflare: return yuyuText("On your own Cloudflare")
    case .newHint: return yuyuText("You get a link that\nopens in any browser")
    case .willBePrivate: return yuyuText("Only you will see it")
    case .willBeCode: return yuyuText("Anyone with the code will see it")
    case .willBePublic: return yuyuText("Anyone with the link will see it")
    case .reason:
      return failed?.error.reason == "rate_limited"
        ? yuyuText("Too many in a short time. Try again in a few minutes")
        : yuyuText("Can’t reach the sharing service")
    case .stillOld: return yuyuText("The link still shows \(page?.version ?? 0)")
    }
  }

  func notice(_ kind: SharePage.Notice) -> (title: String, detail: String?) {
    let words = primaryNotice(kind)
    guard let refreshProblem, refreshProblem != kind else { return words }
    let detail = [words.detail, primaryNotice(refreshProblem).title].compactMap { $0 }.joined(separator: "\n")
    return (words.title, detail)
  }

  private func primaryNotice(_ kind: SharePage.Notice) -> (title: String, detail: String?) {
    switch kind {
    case .accessUnconfirmed:
      let risk =
        switch page?.unconfirmed {
        case .public: yuyuText("Anyone with the link may be able to open this page.")
        case .code: yuyuText("People with an access code may be able to open this page.")
        default: yuyuText("This page may still be online.")
        }
      return (risk, yuyuText("Refresh to check before sharing."))
    case .unreached: return (serviceMessage, nil)
    case .checkFailed: return (yuyuText("Couldn’t check the publish status. Refresh to check again."), nil)
    case .destinationChanged: return (destinationMessage, nil)
    case .unmatched:
      return (
        unmatchedMessage,
        destinationChanged
          ? destinationMessage
          : yuyuText("Check Settings › Sharing on your computer before publishing again.")
      )
    case .newer: return (yuyuText("Version \(head ?? 0) is ready"), subtitle(.stillOld))
    case .codeLocked:
      return (yuyuText("Locked after too many wrong codes"), yuyuText("A new code lets people in again"))
    case .nearlyFull:
      let storage = status?.kettu.storage
      let bytes = max(0, (storage?.limit ?? 0) - (storage?.used ?? 0))
      let left = (Int64(exactly: bytes.rounded()) ?? 0).formatted(.byteCount(style: .file))
      return (
        yuyuText("Cloud storage is almost full, \(left) left"),
        yuyuText("Unpublish a few pages in Settings › Sharing")
      )
    case .otherAccount:
      let email = page?.accountEmail?.trimmingCharacters(in: .whitespacesAndNewlines)
      let title =
        if let email, !email.isEmpty {
          yuyuText("Published with \(email)")
        } else {
          yuyuText("Published with another Yuyu Code account")
        }
      return (title, yuyuText("Sign in with that account to change it"))
    case .cloudOff: return (yuyuText("Cloud is off on \(computer)"), yuyuText("You can’t change this page here"))
    case .closed: return (yuyuText("Sharing is paused"), yuyuText("This page can’t be opened or changed now"))
    case .failed, .reason:
      guard let failed else { return ("", nil) }
      let reason = ShareSheet.failureText(failed.error)
      let title =
        switch failed.what {
        case .access(.code): yuyuText("Couldn’t switch to Access code")
        case .access(.public): yuyuText("Couldn’t switch to Public")
        case .access(.private): yuyuText("Couldn’t switch to Private")
        case .newCode: yuyuText("Couldn’t change the code")
        case .unpublish: yuyuText("Couldn’t unpublish")
        case .publish, .update: reason
        }
      return (title, kind == .reason ? nil : reason)
    }
  }

  func explanation(_ note: SharePage.Note) -> Text {
    switch note {
    case .takenDown: ShareSheet.takenDownNote
    case .cdn: Text("The page loads its scripts and fonts from public CDNs.")
    case .cloudflarePublic: Text("Pages on Cloudflare are public: anyone with the link can open them.")
    case .cloudOffOrCloudflare:
      Text("Kettu cloud is off on \(computer). Connect a Cloudflare account in Settings › Sharing to publish.")
    case .closedOrCloudflare:
      Text("Sharing is paused", tableName: "Yuyu") + Text(verbatim: "\n")
        + Text("Connect a Cloudflare account in Settings › Sharing to publish.", tableName: "Yuyu")
    case .signInOrCloudflare:
      Text(
        verbatim: yuyuText("Sign in to Yuyu Code on \(computer), or connect your own Cloudflare account, to publish."))
    }
  }
}

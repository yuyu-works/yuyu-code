import SwiftUI
import YuyuKit

/// Connects the drawer to the computer that owns this artifact.
struct ShareSheet: View {
  let model: ArtifactViewerModel
  @Environment(\.openURL) private var openURL
  @Environment(\.putAway) private var putAway
  @State private var openingSettings = false
  @State private var visitors: Int?
  @State private var reload = 0
  private struct ReadKey: Equatable {
    var connection: Int?
    var allowed: Bool
    var reload: Int
  }

  private var host: HostModel { model.host }
  private var session: ShareSession { model.sharing }
  private var input: ShareSession.Input {
    ShareSession.Input(
      head: model.head, shown: model.shown?.version, cloudEnabled: host.cloudEnabled,
      connection: host.state.isConnected ? host.welcomeGeneration : nil, allowed: model.sharingAllowed)
  }
  private var page: PublishedArtifact? { model.published }
  private var state: ShareSession.Availability { session.availability(input) }
  private var status: SharingStatus? { state == .ready ? session.status : nil }

  private func data(_ snapshot: ShareSession.Snapshot) -> SharePageData {
    SharePageData(
      title: model.title, computer: host.displayName, page: page, status: status, head: model.head,
      publishedAt: page.map { host.clock.local($0.publishedAt) }, cloudEnabled: host.cloudEnabled,
      visitors: visitors, doing: session.doing, failed: snapshot.failed,
      target: state == .pending ? session.pendingTarget : snapshot.destination,
      choice: session.choice, availability: state, destinationChanged: session.destinationChanged,
      unmatched: session.unmatched, refreshProblem: snapshot.plan.refreshProblem)
  }

  var body: some View {
    let snapshot = session.snapshot(input)
    SharePageView(
      data: data(snapshot), perform: { act($0, from: snapshot) },
      confirmed: { await perform($0, confirmed: true, from: snapshot) },
      selectTarget: { session.select($0) }, open: open, settings: openSharingSettings,
      currentItem: { session.item(from: snapshot, now: input) },
      publishID: snapshot.id, refresh: { reload += 1 }
    ) {
      if let summary = model.summary {
        ArtifactThumbnail(host: host, artifact: summary)
      } else {
        Image(icon: .artifacts).foregroundStyle(Palette.ink3)
      }
    }
    .onDisappear {
      session.close()
      if openingSettings { host.app?.open(.hostSharing(host.id)) }
    }
    .task(id: ReadKey(connection: input.connection, allowed: input.allowed, reload: reload)) {
      guard input.connection != nil, input.allowed else { return }
      await session.open()
    }
    .task(id: countedPage) { await followVisitors() }
    .onChange(of: input) { session.discardStaleFailure(input) }
  }

  private func act(_ action: SharePage.Action, from snapshot: ShareSession.Snapshot) {
    if case .access(let level) = action, !snapshot.plan.link {
      guard snapshot.plan.levels == .on, page == nil else { return }
      session.select(level)
      return
    }
    Task { await perform(action, confirmed: false, from: snapshot) }
  }

  private func perform(_ action: SharePage.Action, confirmed: Bool, from snapshot: ShareSession.Snapshot) async {
    await session.perform(action, from: snapshot, confirmed: confirmed) { input }
    if session.snapshot(input).failed != nil {
      UINotificationFeedbackGenerator().notificationOccurred(.error)
    }
  }

  private func open() {
    guard let page, !page.takenDown else { return }
    Task {
      let own =
        page.target == .kettu && host.cloudEnabled && !page.otherAccount
        ? try? await host.client.openSharedLink(model.id) : nil
      if let url = own ?? URL(string: page.url) { openURL(url) }
    }
  }

  private var countedPage: String? {
    guard YuyuBrand.CLOUD_SHARING, host.cloudEnabled, let status, status.kettu.offered != false,
      let page, page.target == .kettu, !page.otherAccount, let access = page.openTo, access != .private
    else { return nil }
    return page.id
  }

  private func followVisitors() async {
    visitors = nil
    guard let id = countedPage else { return }
    while !Task.isCancelled {
      let count = try? await host.client.shareVisitors(id)
      guard !Task.isCancelled, countedPage == id else { return }
      visitors = count
      try? await Task.sleep(for: .seconds(15))
    }
  }

  private func openSharingSettings() {
    openingSettings = true
    putAway()
  }

  static var takenDownNote: Text {
    Text(
      "This page was taken down for breaking the rules, so nobody can open it. If this is a mistake, write to yu@anzhiyu.com before you unpublish it, which deletes the page.",
      tableName: "Yuyu")
  }

  /// A sharing call's failure, said for the user.
  static func failureText(_ failure: SharingFailure) -> String {
    switch failure.reason {
    case "unconfirmed":
      yuyuText("The last publish is still unconfirmed. Refresh to check again.")
    case "network": String(localized: "The sharing service could not be reached. Check your connection and try again.")
    case "signed_out": String(localized: "Sign in to Kettu to publish.")
    case "other_account": String(localized: "This page was published with another account.")
    case "storage_full":
      String(localized: "Your Kettu cloud storage is full. Unpublish a page to free space, then try again.")
    case "page_too_large": String(localized: "This page is too large to publish to Kettu.")
    case "taken_down":
      String(localized: "Kettu took this page down, so it can no longer be updated. Unpublish it to free its space.")
    case "sharing_suspended":
      String(
        localized:
          "Sharing was stopped for this account, so it cannot publish and its pages cannot be opened. If this is a mistake, write to yu@anzhiyu.com.",
        table: "Yuyu")
    case "sharing_disabled":
      String(localized: "Page sharing is closed for now. Try again later.", table: "Yuyu")
    case "unsupported_file":
      String(
        localized:
          "This page has a file that cannot be shared, such as an installer, a program or an archive. Remove it and publish again.",
        table: "Yuyu")
    case "rate_limited": String(localized: "Too many publishes in a short time. Try again in a few minutes.")
    case "not_found": String(localized: "The page is no longer online. Publish it again.")
    case "invalid_token": String(localized: "Cloudflare refused the API token. Check it in Settings › Sharing.")
    case "invalid_code": String(localized: "Use 4–16 letters (A–Z) and numbers (0–9).")
    case "no_subdomain":
      String(localized: "The account has no workers.dev subdomain. Choose one in Cloudflare's dashboard.")
    case "worker_limit":
      String(localized: "The account already has 100 Workers, the most its plan allows. Unpublish one first.")
    case "no_account": String(localized: "Connect a Cloudflare account in Settings › Sharing.")
    case "encryption": String(localized: "The system cannot encrypt the API token, so it was not saved.")
    case "unavailable": String(localized: "The host did not answer. Try again in a moment.")
    default: failure.message ?? String(localized: "Something went wrong. Try again.")
    }
  }
}

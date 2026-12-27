import SwiftUI
import YuyuKit

/// Connects the drawer to the computer that owns this artifact.
struct ShareSheet: View {
  let model: ArtifactViewerModel
  @Environment(\.openURL) private var openURL
  @Environment(\.putAway) private var putAway
  @State private var openingSettings = false
  @State private var choice: ShareAccess = .private
  @State private var target: SharingTarget?
  @State private var doing: SharePage.Action?
  @State private var failed: SharePage.Failure?
  @State private var visitors: Int?
  @State private var refreshed = false

  private var host: HostModel { model.host }
  private var page: PublishedArtifact? { model.published }
  private var status: SharingStatus? { model.publishes && refreshed ? model.sharing : nil }

  private var data: SharePageData {
    SharePageData(
      title: model.title, computer: host.displayName, page: page, status: status, head: model.head,
      publishedAt: page.map { host.clock.local($0.publishedAt) }, cloudEnabled: host.cloudEnabled,
      visitors: visitors, doing: doing, failed: failed, target: target, choice: choice)
  }

  var body: some View {
    SharePageView(
      data: data, act: act, selectTarget: selectTarget, open: open, settings: openSharingSettings
    ) {
      if let summary = model.summary {
        ArtifactThumbnail(host: host, artifact: summary)
      } else {
        Image(icon: .artifacts).foregroundStyle(Palette.ink3)
      }
    }
    .onDisappear {
      if openingSettings { host.app?.open(.hostSharing(host.id)) }
    }
    .task {
      await model.refreshSharing()
      refreshed = true
    }
    .task(id: countedPage) { await followVisitors() }
    .onChange(of: page) { failed = nil }
    .onChange(of: model.publishes) { if !model.publishes { putAway() } }
  }

  private func selectTarget(_ next: SharingTarget) {
    guard doing == nil, page == nil, data.plan.publishTo else { return }
    target = next
    failed = nil
  }

  private func act(_ action: SharePage.Action) {
    guard doing == nil, model.publishes, status != nil else { return }
    let plan = data.plan
    switch action {
    case .access(let level):
      guard plan.levels == .on, level != plan.selected else { return }
      if page == nil {
        choice = level
        failed = nil
        return
      }
    case .newCode: guard plan.levels == .on, plan.code else { return }
    case .unpublish: guard plan.unpublish == .on else { return }
    case .update: guard plan.unpublish == .on, plan.open, model.head != nil else { return }
    case .publish: guard page == nil, data.destination != nil, model.head != nil else { return }
    }

    let current = page
    let version = model.shown?.version ?? model.head
    let head = model.head
    let destination = data.destination
    let access = choice
    doing = action
    failed = nil
    Task {
      defer { doing = nil }
      guard current == page, let status else { return }
      if let current {
        guard !current.otherAccount,
          current.target != .kettu || (host.cloudEnabled && status.kettu.offered != false)
        else { return }
      }
      let error = await model.share {
        switch action {
        case .access(let level): return try await host.client.setShareAccess(model.id, level)
        case .newCode: return try await host.client.newShareCode(model.id)
        case .unpublish: return try await host.client.unpublish(model.id)
        case .update:
          guard let head else { throw CancellationError() }
          return try await host.client.updatePublished(model.id, version: head)
        case .publish:
          guard let version, let destination, destination == data.destination else { throw CancellationError() }
          return try await host.client.publish(model.id, version: version, access: access, target: destination)
        }
      }
      if let error, current == page {
        failed = SharePage.Failure(what: action, error: error)
        UINotificationFeedbackGenerator().notificationOccurred(.error)
      } else if error == nil, action == .unpublish {
        target = nil
        choice = .private
      }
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
      let page, page.target == .kettu, !page.otherAccount, !page.takenDown, page.access != .private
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

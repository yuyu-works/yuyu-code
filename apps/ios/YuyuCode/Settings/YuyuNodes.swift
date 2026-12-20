import SwiftUI
import YuyuKit

// Relay nodes the project runs and ones other people share: what tells them apart on the screens,
// the switch that leaves shared ones out, and where a Pro plan given for a shared node shows.

extension AccountModel {
  var desktopNodes: [RDNode] {
    guard showsSponsorNodes, isSignedIn, relayOn, !officialNodesOnly else { return [] }
    return regionStatus.snapshot.rdNodes
  }

  var desktopNode: RDNode? { desktopNodes.first }

  func desktopNode(for host: HostModel) -> RDNode? {
    guard host.state.isConnected, host.features.contains(rdRelayFeature),
      host.relayChain.slots.contains(where: { $0.kind == .community })
    else { return nil }
    return desktopNode
  }

  /// Whether the nodes people share show at all: some are listed, or the switch leaves them out.
  var showsSponsorNodes: Bool {
    YuyuBrand.SPONSOR_NODES && (officialNodesOnly || regionStatus.snapshot.regions.contains(where: \.isSponsor))
  }
}

extension RelayRegionStatus {
  func isSponsor(_ origin: String) -> Bool {
    snapshot.sponsorOrigins.contains(Relay.origin(of: origin) ?? origin)
  }

  /// "Sponsored node · Tokyo", nil for a node the project runs.
  func sponsorLabel(_ origin: String, main: String, region: String?, names: [String: String]) -> String? {
    guard isSponsor(origin) else { return nil }
    guard let label = regionLabel(origin, main: main, fallbackRegion: region, fallbackNames: names) else {
      return String(localized: "Sponsored node", table: "Yuyu")
    }
    return String(localized: "Sponsored node · \(label)", table: "Yuyu")
  }
}

/// "Official" or "Sponsored", beside a node's name.
struct OperatorPill: View {
  let sponsor: Bool

  var body: some View {
    Pill(sponsor ? Text("Sponsored", tableName: "Yuyu") : Text("Official", tableName: "Yuyu"), tone: .neutral)
  }
}

struct OfficialNodesOnlyToggle: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    Toggle(isOn: Binding(get: { app.account.officialNodesOnly }, set: { app.account.officialNodesOnly = $0 })) {
      TwoLineLabel(
        title: Text("Official nodes only", tableName: "Yuyu"),
        note: Text("When off, the fastest node is used, sponsored ones included", tableName: "Yuyu"),
        icon: .shieldCheck)
    }
  }
}

/// Why the account has its plan and until when, and the website's page on sharing a node.
struct PlanDetailRows: View {
  @Environment(AppModel.self) private var app
  let plan: AccountPlan

  var body: some View {
    if let source = plan.source {
      LabeledContent {
        switch source {
        case .node: Text("For sharing a node", tableName: "Yuyu")
        case .manual: Text("Granted by the maintainers", tableName: "Yuyu")
        }
      } label: {
        Text("Source", tableName: "Yuyu")
      }
    }
    if let until = plan.until {
      LabeledContent {
        Text(until, format: .dateTime.year().month().day())
      } label: {
        Text("Valid until", tableName: "Yuyu")
      }
    }
    if app.account.showsSponsorNodes || plan.source == .node {
      Link(destination: app.account.sponsorURL) {
        LabeledContent {
          Image(icon: .external).font(Typography.icon(15)).foregroundStyle(Palette.faint)
        } label: {
          Text("Share a node", tableName: "Yuyu").foregroundStyle(Palette.ink)
        }
      }
    }
  }
}

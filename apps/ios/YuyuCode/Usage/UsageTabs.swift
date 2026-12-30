import SwiftUI
import YuyuKit

/// The tabs share a line with Back and the two actions until the labels need their own row.
struct UsageBar: ViewModifier {
  let model: UsagePageModel
  let hosts: [HostModel]
  @Binding var part: UsagePart
  @Binding var hidden: Bool
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var width: CGFloat = 390
  @State private var labelWidth: CGFloat = 74
  @State private var barAtSide = false

  private var statistics: Text { Text("Statistics", tableName: "Yuyu") }
  private var quota: Text { Text("Plan quota") }

  private func font(_ selected: Bool) -> Font {
    Typography.scaled(14.5, selected ? .semibold : .medium, relativeTo: .subheadline, largest: 1.6)
  }

  private func tab(_ page: UsagePart, label: Text) -> some View {
    let selected = page == part
    return Button {
      part = page
    } label: {
      label.font(font(selected)).lineLimit(1).minimumScaleFactor(0.8)
        .foregroundStyle(selected ? Palette.ink : Palette.ink2)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(selected ? Palette.ringTrack : Color.clear, in: Capsule())
        .contentShape(Rectangle())
    }
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var tabs: some View {
    HStack(spacing: 0) {
      tab(.stats, label: statistics)
      tab(.quota, label: quota)
    }
    .padding(3)
    .frame(height: 44)
    .buttonStyle(.plain)
    .background { Color.clear.yuyuGlass(in: Capsule()) }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("Usage"))
    .sensoryFeedback(.selection, trigger: part)
  }

  func body(content: Content) -> some View {
    // Leave 20 points at each edge, two 10-point gaps and three 44-point buttons.
    let room = min(320, width - 192)
    let separate = typeSize.isAccessibilitySize || barAtSide || room < 2 * labelWidth + 24
    content
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width - $0.safeAreaInsets.leading - $0.safeAreaInsets.trailing
      } action: { width = $0 }
      .background {
        ZStack {
          statistics
          quota
        }
        .font(font(true)).fixedSize().hidden()
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { labelWidth = $0 }
      }
      .yuyuOnVerticalBarEdgeChange { barAtSide = $0 != nil }
      .safeAreaInset(edge: .top, spacing: 0) {
        if separate {
          tabs.frame(maxWidth: 400)
            .padding(.horizontal, 16).padding(.vertical, 6)
            .frame(maxWidth: .infinity).background(Palette.desk)
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .navigationTitle(Text("Usage"))
      .toolbar {
        ToolbarItem(placement: .principal) {
          if separate {
            Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
          } else {
            tabs.frame(width: room)
          }
        }.yuyuSharedBackgroundHidden()
        ToolbarItem(placement: .topBarTrailing) {
          GlassGroup {
            Button {
              withAnimation(still ? nil : .easeInOut(duration: 0.2)) { hidden.toggle() }
            } label: {
              GlassGroupIcon(hidden ? .eyeOff : .eye, size: 20)
            }
            .accessibilityLabel(Text(hidden ? "Show account names" : "Hide account names", tableName: "Yuyu"))
            .accessibilityIdentifier("usage-privacy")
            Button {
              Task { await model.refresh() }
            } label: {
              GlassGroupIcon(.refresh, size: 20).modifier(UsageSpin(on: model.busy && !still))
            }
            .disabled(model.busy || !hosts.contains { $0.state.isConnected })
            .accessibilityLabel(Text("Read again"))
          }
          .imageScale(.medium)
        }.yuyuSharedBackgroundHidden()
      }
  }
}

/// The selector and reading time scroll away together.
struct UsageScopeLine: View {
  let model: UsagePageModel
  let hosts: [HostModel]
  @Binding var hostId: String?
  let now: Date
  @Environment(AppModel.self) private var app

  @ViewBuilder var body: some View {
    if app.hosts.count > 1 {
      PopButton {
        [.row(String(localized: "All computers"), icon: .layers, on: hostId == nil) { hostId = nil }, .line]
          + app.hosts.map { host in
            .row(
              host.displayName, art: HostIcon(host.info, size: 18),
              value: host.state.isConnected ? nil : String(localized: "Offline"), on: hostId == host.id
            ) { hostId = host.id }
          }
      } label: {
        line(chevron: true).contentShape(Rectangle().inset(by: -14))
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("usage-host")
    } else {
      line(chevron: false)
    }
  }

  private func line(chevron: Bool) -> some View {
    HStack(spacing: 3) {
      Text(
        verbatim: hosts.count == 1 && hostId != nil || app.hosts.count == 1
          ? hosts.first?.displayName ?? "" : String(localized: "All computers")
      )
      .lineLimit(1).minimumScaleFactor(0.8).truncationMode(.middle)
      if chevron {
        Image(icon: .chevronDown).font(.system(size: 11, weight: .semibold)).foregroundStyle(Palette.faint)
      }
      if let at = model.readAt, model.showingSaved || (!model.busy && !model.loading) {
        let offline = !hosts.isEmpty && !hosts.contains(where: \.mayAnswer)
        Text(verbatim: "· " + UsageFormat.lastRead(at, now: now, offline: offline))
          .lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
      } else if model.busy || model.loading {
        Text("· \(String(localized: "Reading…"))").fixedSize()
      }
    }
    .font(Typography.scaled(12.5, relativeTo: .caption, largest: 1.15)).foregroundStyle(Palette.ink3).monospacedDigit()
  }
}

/// Turns the read button while the page reads.
private struct UsageSpin: ViewModifier {
  let on: Bool

  func body(content: Content) -> some View {
    if on {
      content.phaseAnimator([0.0, 360.0]) {
        $0.rotationEffect(.degrees($1))
      } animation: { angle in
        angle == 0 ? nil : .linear(duration: 0.9)
      }
    } else {
      content
    }
  }
}

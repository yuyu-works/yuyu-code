import SwiftUI
import YuyuKit

// What the pages of a team are put together from: the mark of a person or a device, a row, a card that says something
// happened, and a quiet line.

/// Somebody's initial on a color of their own, which tells people in a list apart, with a small mark on it for a
/// device of theirs.
struct TeamAvatar: View {
  let account: String
  let name: String?
  var device: TeamDeviceKind?
  var size: CGFloat = 34

  private static let fills: [UInt32] = [0x3A78B5, 0x7A52C7, 0xC4507A, 0x2F8558, 0xB8622B, 0x5C6878]

  var body: some View {
    let fill = Self.fills[account.utf8.reduce(0) { ($0 &* 31 &+ Int($1)) & 0xFFFF } % Self.fills.count]
    Circle()
      .fill(Color(light: fill, dark: fill))
      .overlay {
        if let initial = name?.first {
          Text(verbatim: initial.uppercased()).font(.system(size: size * 0.42, weight: .semibold))
        } else {
          Image(icon: .user).font(.system(size: size * 0.46))
        }
      }
      .foregroundStyle(.white)
      .frame(width: size, height: size)
      .overlay(alignment: .bottomTrailing) {
        if let device {
          Image(icon: device.icon)
            .font(.system(size: size * 0.29))
            .foregroundStyle(Palette.ink2)
            .frame(width: size * 0.47, height: size * 0.47)
            .background(Palette.card, in: Circle())
            .overlay(Circle().strokeBorder(Palette.line, lineWidth: 0.5))
            .offset(x: 3, y: 2)
        }
      }
      .accessibilityHidden(true)
  }
}

/// A device that asked to be let in: whose it is, or which kind when it is the user's own.
struct TeamDeviceMark: View {
  let team: TeamDetail
  let account: String
  let isMine: Bool
  let kind: TeamDeviceKind
  var size: CGFloat = 34

  var body: some View {
    if isMine {
      TeamTile(icon: kind.icon, size: size)
    } else {
      TeamAvatar(account: account, name: team.name(of: account), device: kind, size: size)
    }
  }
}

extension TeamDeviceMark {
  init(team: TeamDetail, device: TeamWaitingDevice, size: CGFloat = 34) {
    self.init(team: team, account: device.account, isMine: device.isMine, kind: device.kind, size: size)
  }
}

/// A line icon on a white tile, as large as the people beside it.
struct TeamTile: View {
  let icon: ImageResource
  var ink = Palette.ink2
  var size: CGFloat = 34

  var body: some View {
    Image(icon: icon)
      .font(.system(size: size * 0.5))
      .foregroundStyle(ink)
      .frame(width: size, height: size)
      .raised(.card, in: RoundedRectangle(cornerRadius: size * 0.29, style: .continuous))
      .accessibilityHidden(true)
  }
}

/// What a row says and something small after it, which goes under it with the largest text sizes.
struct TeamLine<Words: View, Trail: View>: View {
  @ViewBuilder var words: Words
  @ViewBuilder var trail: Trail
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
    layout {
      words.frame(maxWidth: .infinity, alignment: .leading)
      trail
    }
  }
}

/// A row on a team's home: its mark, a title and a line under it. Both wrap rather than end in an ellipsis at once.
struct TeamRow<Lead: View, Trail: View>: View {
  let title: String
  var note: String?
  /// A chevron, for a row that opens a page.
  var opens = false
  @ViewBuilder var lead: Lead
  /// What can be done about it.
  @ViewBuilder var trail: Trail
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    HStack(spacing: 12) {
      lead
      TeamLine {
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: title).font(Typography.body).fontWeight(.medium).foregroundStyle(Palette.ink)
          if let note { Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3) }
        }
        .lineLimit(textSize.isAccessibilitySize ? nil : 2)
      } trail: {
        trail
      }
      if opens {
        Image(icon: .chevronRight).font(Typography.icon(14, .semibold)).foregroundStyle(Palette.faint)
          .accessibilityHidden(true)
      }
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 9)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }
}

extension TeamRow where Trail == EmptyView {
  init(title: String, note: String? = nil, opens: Bool = false, @ViewBuilder lead: () -> Lead) {
    self.init(title: title, note: note, opens: opens, lead: lead, trail: { EmptyView() })
  }
}

/// Starts letting in a device that waits: by the code that one of the user's own shows, by digits for somebody else's.
struct TeamApproveButton: View {
  let team: TeamDetail
  let device: TeamWaitingDevice
  @Environment(AppModel.self) private var app

  var body: some View {
    Button {
      app.approve(device, in: team.id)
    } label: {
      Text(verbatim: device.isMine && device.check == nil ? yuyuText("Scan") : yuyuText("Check"))
    }
    .buttonStyle(.primary(.small, pill: true))
    .disabled(team.holdup(hosted: app.activeInstance.isOfficial) != nil)
  }
}

/// A row in gray, for something that is there and whose name is not known here.
struct TeamGrayRow: View {
  let index: Int

  var body: some View {
    HStack(spacing: 12) {
      TeamTile(icon: .folder, ink: Palette.faint)
      VStack(alignment: .leading, spacing: 8) {
        bar(width: [92, 70, 108][index % 3])
        bar(width: [128, 116, 104][index % 3])
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 20)
    .padding(.vertical, 12)
    .accessibilityHidden(true)
  }

  private func bar(width: CGFloat) -> some View {
    Capsule().fill(Palette.subtle).frame(width: width, height: 9)
  }
}

/// Something that happened, on a card: its mark, what it is, what to do, and the buttons.
struct TeamCard<Actions: View>: View {
  let icon: ImageResource
  var tone: Tone?
  let title: String
  let text: String?
  @ViewBuilder var actions: Actions

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(alignment: .top, spacing: 12) {
        mark.accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 3) {
          Text(verbatim: title).font(Typography.body).fontWeight(.semibold).foregroundStyle(Palette.ink)
            .accessibilityAddTraits(.isHeader)
          if let text {
            Text(verbatim: text).font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink2)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: text == nil ? 40 : nil)
      }
      if Actions.self != EmptyView.self { VStack(spacing: 10) { actions } }
    }
    // A row of a list is measured first, and its buttons would give way in the largest type.
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .background {
      let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
      if tone == .bad {
        shape.fill(Palette.dangerTint).overlay(shape.strokeBorder(Palette.dangerBorder, lineWidth: 1))
      } else {
        Color.clear.raised(.card, in: shape)
      }
    }
  }

  @ViewBuilder private var mark: some View {
    if tone == .bad {
      // The tone's own tile would not show on a card in the same tint.
      Image(icon: icon)
        .font(.system(size: 19))
        .foregroundStyle(Palette.dangerStrong)
        .frame(width: 40, height: 40)
        .background(Palette.dangerBorder, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    } else {
      Tile(icon: icon, tone: tone)
    }
  }
}

extension TeamCard where Actions == EmptyView {
  init(icon: ImageResource, tone: Tone? = nil, title: String, text: String?) {
    self.init(icon: icon, tone: tone, title: title, text: text) { EmptyView() }
  }
}

/// Something worth knowing that asks for nothing.
struct TeamRemark: View {
  let icon: ImageResource
  let title: String
  let text: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Image(icon: icon).font(Typography.icon(16)).foregroundStyle(Palette.ink3).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: title).font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink2)
        Text(verbatim: text).font(Typography.facts).foregroundStyle(Palette.ink3)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }
}

/// That a team or a project waits for new keys, and what helps once that takes long.
struct TeamUpdateRemark: View {
  let since: Date
  /// Whether it is up to them that it goes on.
  let isTheirs: Bool

  var body: some View {
    TimelineView(.periodic(from: .now, by: 60)) { context in
      if isTheirs, context.date.timeIntervalSince(since) > 3600 {
        TeamRemark(
          icon: .clock, title: yuyuText("The security update has been waiting for an hour"),
          text: yuyuText("Open an approved computer and leave it on for a few minutes. It finishes on its own."))
      } else {
        TeamRemark(
          icon: .clock, title: yuyuText("Waiting for a security update"),
          text: yuyuText("You can read, but not change anything yet. It usually takes a few minutes."))
      }
    }
  }
}

extension TeamDetail {
  /// Whether what is not known of it is on its way, so that a page may say it is loading.
  var isComing: Bool { !requiresUpdate && reach == .current && pause == nil && ending == nil }

  /// Why nothing of it can be changed for now, for the pages with buttons that would.
  func holdup(hosted: Bool) -> TeamTrouble? {
    if let pause {
      return pause.isDamagedKey ? .damagedKey : TeamObstacle.paused.trouble(in: title, hosted: hosted)
    }
    if requiresUpdate { return TeamTrouble(title: TeamAppUpdate.title) }
    return isRestoring ? TeamObstacle.restoring.trouble(in: title, hosted: hosted) : nil
  }

  /// What helps to get a key that is not here: a computer of the user's own that has it, or else somebody else's
  /// device.
  var waysToKeys: String {
    devices.contains { !$0.isThis && $0.kind == .computer }
      ? yuyuText("Open a computer you’ve already approved. It hands the key over on its own.")
      : yuyuText("It arrives once any teammate on this project is online.")
  }
}

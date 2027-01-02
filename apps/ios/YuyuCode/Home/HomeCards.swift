import SwiftUI
import UIKit
import YuyuKit

/// Shared by Home, the project list and Bot chats. The caller supplies navigation and menu actions.
/// Place a HomeCard inside the row button. Use HomeCardLabel and homeCardSurface around a group
/// instead when the same card also holds child buttons. The list owns the 12-point outside margins.
enum HomeCardMark: View {
  case agent(String?, channel: String? = nil, bot: BotAvatar? = nil)
  case workflow([StepState], ended: Bool = false)
  case grid([String?])
  case avatar(BotAvatar)

  @ViewBuilder private func logo(_ id: String?, size: CGFloat) -> some View {
    if let id, !id.isEmpty {
      AgentMark(id, size: size)
    } else {
      Image(icon: .chat).font(Typography.icon(size)).foregroundStyle(Palette.iconInk)
    }
  }

  var body: some View {
    ZStack {
      switch self {
      case .agent(let id, let channel, let bot):
        logo(id, size: 23)
          .frame(width: 40, height: 40)
          .overlay(alignment: .bottomTrailing) {
            if let channel {
              BotChannelMark(key: channel, size: 18)
                .clipShape(Circle()).background(Circle().fill(Palette.card).padding(-2))
                .offset(x: 5, y: 5)
            } else if let bot {
              BotAvatarView(avatar: bot, size: 20, showStatusDot: false, quiet: true)
                .background(RoundedRectangle(cornerRadius: 8).fill(Palette.card).padding(-2))
                .offset(x: 6, y: 6)
            }
          }
      case .workflow(let states, let ended):
        TaskRing(states: states, ended: ended, size: 20, line: 2.6)
      case .avatar(let avatar):
        BotAvatarView(avatar: avatar, size: 40, showStatusDot: false, quiet: true)
      case .grid(let ids):
        ForEach(0..<min(4, ids.count), id: \.self) { i in
          logo(ids[i], size: 15)
            .offset(x: i.isMultiple(of: 2) ? -9.5 : 9.5, y: ids.count <= 2 ? 0 : i < 2 ? -9.5 : 9.5)
        }
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.large)
    .frame(width: 40, height: 40)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .accessibilityHidden(true)
  }
}

extension HomeCardMark {
  @MainActor static func workflow(_ task: TaskSummary, on host: HostModel) -> HomeCardMark {
    .workflow(task.ringStates(away: host.isCutOff), ended: task.endedEarly)
  }
}

enum HomeCardEnd: View {
  case none, unread, running(live: Bool = true), waiting(Int)
  /// The row only leads to another page.
  case opens

  var isRunning: Bool {
    if case .running = self { return true }
    return false
  }

  var body: some View {
    ZStack {
      switch self {
      case .none: Color.clear.frame(width: 0, height: 0)
      case .unread: Circle().fill(Palette.control).frame(width: 9, height: 9).accessibilityLabel("Unread")
      case .opens: HomeDisclosure(open: false).frame(width: 20, alignment: .trailing)
      case .running(let live): DotMatrix(size: 13, tint: Palette.attDot, live: live).accessibilityLabel("Running")
      case .waiting(let count):
        Text(verbatim: OverviewBadgeState.formattedCount(count))
          .font(Typography.scaled(12, .semibold, relativeTo: .caption, largest: 1.25))
          .monospacedDigit().fixedSize().foregroundStyle(.white)
          .padding(.horizontal, 5).frame(minWidth: 20, minHeight: 20)
          .background(Palette.attDot, in: Capsule())
          .accessibilityLabel(Text("\(count) need you"))
      }
    }.frame(minWidth: 20)
  }
}

/// Reserve the same height for short and long commands. Only the text can truncate.
struct HomeCardDetail: View {
  let text: Text
  var original: Text?
  var progress: String?
  var running = false
  @Environment(\.dynamicTypeSize) private var size

  var spoken: Text {
    HomeCardStatus.joined([original ?? text, progress.map { Text(verbatim: $0) }])
  }

  static func activity(_ activity: String, in summary: SessionSummary? = nil, running: Bool = true) -> Self {
    let plan = running ? summary.flatMap { RunLine(summary: $0).plan } : nil
    return Self(
      text: Text(verbatim: homeCommand(activity)), original: Text(verbatim: activity),
      progress: plan?.counter, running: running)
  }

  var body: some View {
    let lines = size.isAccessibilitySize ? 3 : size > .large ? 2 : 1
    HStack(alignment: .firstTextBaseline, spacing: 4) {
      text.lineLimit(lines, reservesSpace: running)
        .truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
      if let progress {
        Text(verbatim: "· \(progress)").monospacedDigit().lineLimit(1).fixedSize()
      }
    }
    .multilineTextAlignment(.leading)
    .accessibilityElement(children: .ignore).accessibilityLabel(spoken)
  }
}

/// Drop the total before the computer name, keeping the full line for VoiceOver.
private struct HomeCountLine: View {
  let detail: Text
  let activity: Text?
  var computer: String?
  let open: Bool
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let full = computer.map { Text("\(detail) · \($0)") } ?? detail
    HStack(spacing: 5) {
      if size.isAccessibilitySize {
        full.fixedSize(horizontal: false, vertical: true)
      } else {
        ViewThatFits(in: .horizontal) {
          full.fixedSize()
          if let activity, let computer {
            Text("\(activity) · \(computer)").fixedSize()
          }
          activity ?? computer.map { Text(verbatim: $0) } ?? detail
        }.lineLimit(1)
      }
      HomeDisclosure(open: open)
    }
    .foregroundStyle(Palette.ink3).multilineTextAlignment(.leading)
    .accessibilityElement(children: .ignore).accessibilityLabel(full)
  }
}

struct HomeCardTag: View {
  let title: Text
  var spoken: Text?
  /// Workflow steps use the detail font and disclosure arrow, without a capsule.
  var inline = false
  let expanded: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Group {
        if inline {
          HStack(spacing: 0) {
            Text(verbatim: " · ")
            title.monospacedDigit().padding(.trailing, 3)
            HomeDisclosure(open: expanded)
          }
          .font(Typography.scaled(13.5, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3).padding(.trailing, 12)
        } else {
          HStack(spacing: 2) {
            title.font(Typography.scaled(12, relativeTo: .caption, largest: HomeTypeLimit.tag)).lineLimit(1)
            HomeDisclosure(open: expanded)
          }
          .foregroundStyle(Palette.ink2).padding(.horizontal, 7).frame(minHeight: 20)
          .background(Palette.selected, in: Capsule())
        }
      }
      .padding(.vertical, 12).contentShape(Rectangle())
    }
    .buttonStyle(.plain).padding(.vertical, -12)
    .accessibilityLabel(spoken ?? title)
    .accessibilityHint(expanded ? Text("Double-tap to collapse") : Text("Double-tap to expand"))
  }
}

struct HomeCardLabel: View {
  let mark: HomeCardMark
  let title: Text
  let detail: HomeCardDetail
  var compactDetail: Text?
  var end: HomeCardEnd = .none
  var unread = false
  var tag: HomeCardTag?
  var link = false
  var open: (() -> Void)?
  @Environment(\.dynamicTypeSize) private var size

  private var statusLine: some View {
    detail.font(Typography.scaled(13.5, relativeTo: .footnote))
      .foregroundStyle(Palette.ink3).allowsHitTesting(false).accessibilityHidden(open != nil)
  }

  var body: some View {
    HStack(spacing: 0) {
      mark.padding(.trailing, 12).allowsHitTesting(false)
      VStack(alignment: .leading, spacing: 2) {
        title.font(Typography.scaled(16, unread ? .semibold : .regular, relativeTo: .callout))
          .foregroundStyle(Palette.ink).multilineTextAlignment(.leading)
          .lineLimit(size.isAccessibilitySize ? 2 : 1).fixedSize(horizontal: false, vertical: true)
          .allowsHitTesting(false).accessibilityHidden(open != nil)
        if let tag, !tag.inline, end.isRunning {
          VStack(alignment: .leading, spacing: 5) {
            statusLine
            tag
          }
        } else if let tag, tag.inline, !size.isAccessibilitySize {
          HStack(spacing: 0) {
            detail.text.font(Typography.scaled(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.ink3).lineLimit(1).fixedSize(horizontal: false, vertical: true)
              .allowsHitTesting(false).accessibilityHidden(open != nil)
            tag.fixedSize()
          }
        } else if let tag {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 5) {
              statusLine.fixedSize()
              tag.fixedSize()
            }
            VStack(alignment: .leading, spacing: 5) {
              statusLine
              tag
            }
          }
        } else if let compactDetail {
          HomeCountLine(detail: detail.text, activity: compactDetail, open: false)
            .font(Typography.scaled(13.5, relativeTo: .footnote))
        } else {
          HStack(spacing: 5) {
            statusLine
            if link { HomeDisclosure(open: false) }
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.vertical, 10)
      end.padding(.leading, 8).allowsHitTesting(false)
    }
    .padding(.leading, 13).padding(.trailing, 16)
    .frame(minHeight: 66)
    .background {
      if let open {
        // A sibling of the tag, so opening the children never also opens the parent.
        Button(action: open) { Color.clear.contentShape(Rectangle()) }
          .buttonStyle(HomeCardPressStyle())
          .accessibilityLabel(Text("\(title), \(detail.spoken)"))
          .accessibilitySortPriority(1)
      } else {
        Color.clear.contentShape(Rectangle())
      }
    }
  }
}

struct HomeCard: View {
  let mark: HomeCardMark
  let title: Text
  let detail: HomeCardDetail
  var end: HomeCardEnd = .none
  var unread = false
  var selected = false
  var dim = false

  var body: some View {
    HomeCardLabel(mark: mark, title: title, detail: detail, end: end, unread: unread)
      .homeCardSurface(selected: selected, dim: dim)
      .accessibilityElement(children: .combine)
  }
}

struct HomeCardPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.overlay {
      if configuration.isPressed {
        RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Palette.hover).allowsHitTesting(false)
      }
    }
  }
}

/// A folded heading shares its card with a separate add button.
private nonisolated struct HomeFoldedPress: PreferenceKey {
  static let defaultValue = false
  static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

struct HomeTitlePressStyle: ButtonStyle {
  var open = true

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(open && configuration.isPressed ? 0.55 : 1)
      .preference(key: HomeFoldedPress.self, value: !open && configuration.isPressed)
  }
}

func homeCardOutline(joinedAbove: Bool, joinedBelow: Bool) -> UnevenRoundedRectangle {
  let top: CGFloat = joinedAbove ? 0 : 18
  let bottom: CGFloat = joinedBelow ? 0 : 18
  return UnevenRoundedRectangle(
    topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: top)
}

extension View {
  /// Apply to the whole face before the menu, with the pile and row margins outside it.
  func homeCardPreview(enabled: Bool = true) -> some View {
    contentShape(enabled ? .contextMenuPreview : [], RoundedRectangle(cornerRadius: 18, style: .continuous))
  }

  func homeTitleSurface(
    selected: Bool = false, dim: Bool, open: Bool, joinedAbove: Bool = false, joinedBelow: Bool = false
  ) -> some View {
    backgroundPreferenceValue(HomeFoldedPress.self) { pressed in
      if pressed && !open {
        homeCardOutline(joinedAbove: joinedAbove, joinedBelow: joinedBelow).fill(Palette.hover).allowsHitTesting(false)
      }
    }
    .homeCardSurface(selected: selected, dim: dim, open: open, joinedAbove: joinedAbove, joinedBelow: joinedBelow)
  }

  /// A joined run of closed folders has one outside border and inset separators.
  func homeCardSurface(
    selected: Bool = false, dim: Bool = false, open: Bool = false, joinedAbove: Bool = false, joinedBelow: Bool = false
  ) -> some View {
    let shape = homeCardOutline(joinedAbove: joinedAbove, joinedBelow: joinedBelow)
    return grayscale(dim ? 1 : 0).opacity(dim ? 0.62 : 1)
      .background {
        shape.fill(open ? Color.clear : Palette.card)
        if selected { shape.fill(Palette.selection) }
        shape.strokeBorder(
          selected ? Palette.control : open ? Color.clear : Palette.line, lineWidth: selected ? 1 : 0.5
        )
        .padding(.top, joinedAbove ? -1 : 0).padding(.bottom, joinedBelow ? -1 : 0).clipped()
      }
      .overlay(alignment: .top) {
        if joinedAbove { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 65) }
      }
  }

  func homeCardInsets(bottom: CGFloat = 8) -> some View {
    padding(.horizontal, 12).padding(.bottom, bottom)
  }

  func homeCardPile(reserveSpace: Bool = true) -> some View {
    background {
      ForEach([2, 1], id: \.self) { layer in
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .fill(Palette.card.opacity(layer == 1 ? 0.8 : 0.5))
          .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
          .padding(.horizontal, CGFloat(layer * 11)).offset(y: CGFloat(layer) * HomeCardStack.layerStep)
      }
    }.padding(.bottom, reserveSpace ? HomeCardStack.pileDepth : 0)
  }
}

struct HomeCardStack: View {
  static let layerStep: CGFloat = 6
  static let pileDepth = 2 * layerStep

  let mark: HomeCardMark
  let title: Text
  let detail: Text
  var compactDetail: Text?
  var end: HomeCardEnd = .none
  var dim = false
  var selected = false
  var shortened = false
  var toggle: (() -> Void)?
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      HomeCardLabel(
        mark: mark, title: title, detail: HomeCardDetail(text: detail), compactDetail: compactDetail,
        end: end, unread: true, link: true)
    }
    .buttonStyle(HomeCardPressStyle())
    .accessibilityElement(children: .combine)
    .overlay(alignment: .trailing) {
      if let toggle {
        Button(action: toggle) {
          HomeSizeArrow(shortened: shortened)
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).padding(.trailing, 4)
        .accessibilityLabel(shortened ? Text("Show more", tableName: "Yuyu") : Text("Show fewer", tableName: "Yuyu"))
      }
    }
    .homeCardSurface(selected: selected, dim: dim)
  }
}

private struct HomeSizeArrow: View {
  let shortened: Bool
  var standalone = false
  var body: some View {
    Image(icon: .chevronRight).font(Typography.icon(14)).foregroundStyle(Palette.ink2)
      .rotationEffect(.degrees(shortened ? 90 : -90))
      .frame(width: 30, height: 30).background(standalone ? Palette.card : Palette.subtle, in: Circle())
      .overlay { if standalone { Circle().strokeBorder(Palette.line, lineWidth: 0.5) } }
  }
}

struct HomeShowFewer: View {
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Text("Show fewer", tableName: "Yuyu").font(Typography.scaled(14, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink3)
        HomeSizeArrow(shortened: false, standalone: true)
      }
      .padding(.trailing, 11).frame(maxWidth: .infinity, minHeight: 44, alignment: .trailing)
      .contentShape(Rectangle())
    }.buttonStyle(.plain)
  }
}

struct HomeDisclosure: View {
  let open: Bool
  var body: some View {
    Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint)
      .rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
  }
}

/// Typography scales UIKit fonts before SwiftUI applies local Dynamic Type limits.
private enum HomeTypeLimit {
  static let count = multiplier(15, like: .subheadline, through: .xxxLarge)
  static let tag = multiplier(12, like: .caption1, through: .accessibility1)

  private static func multiplier(
    _ size: CGFloat, like style: UIFont.TextStyle, through limit: DynamicTypeSize
  ) -> CGFloat {
    let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(limit))
    let metrics = UIFontMetrics(forTextStyle: style)
    return metrics.scaledFont(for: .systemFont(ofSize: size), compatibleWith: traits).pointSize / size
  }
}

struct HomeTitleCounts: View {
  let waiting: Int
  let running: Int
  var live = true
  var body: some View {
    HStack(spacing: 10) {
      if waiting > 0 { HomeCardEnd.waiting(waiting) }
      if running > 0 {
        HStack(spacing: 6) {
          DotMatrix(size: 13, tint: Palette.attDot, live: live)
          Text(verbatim: String(running)).monospacedDigit()
            .font(Typography.scaled(15, .medium, relativeTo: .subheadline, largest: HomeTypeLimit.count))
            .foregroundStyle(Palette.ink2)
        }.accessibilityElement(children: .ignore).accessibilityLabel(Text("\(running) running"))
      }
    }.fixedSize()
  }
}

struct HomeDeviceTitle: View {
  let name: String
  let connection: Text
  let open: Bool
  let counts: HomeTitleCounts
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    HStack(spacing: 8) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) {
          title; note
        }
        VStack(alignment: .leading, spacing: 1) {
          title; note
        }
      }
      HomeDisclosure(open: open)
      Spacer(minLength: 0)
      counts
    }.frame(minHeight: 50).contentShape(Rectangle())
  }
  private var title: some View {
    Text(verbatim: name).font(Typography.scaled(22, .bold, relativeTo: .title2)).foregroundStyle(Palette.ink)
      .lineLimit(size.isAccessibilitySize ? 2 : 1)
      .minimumScaleFactor(size.isAccessibilitySize ? 0.7 : 1)
      .fixedSize(horizontal: false, vertical: true)
  }
  private var note: some View {
    connection.font(Typography.scaled(14, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
      .fixedSize(horizontal: false, vertical: true)
  }
}

struct HomeBotTitle<Avatar: View>: View {
  let name: String
  let agentId: String
  let detail: Text
  let activity: Text?
  let open: Bool
  var computer: String?
  @ViewBuilder let avatar: Avatar

  var body: some View {
    HStack(spacing: 11) {
      avatar.frame(width: 42, height: 42)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(verbatim: name).font(Typography.scaled(17, .semibold, relativeTo: .body)).lineLimit(1)
          AgentMark(agentId, size: 15)
        }.foregroundStyle(Palette.ink)
        HomeCountLine(detail: detail, activity: activity, computer: computer, open: open)
          .font(Typography.scaled(14, relativeTo: .subheadline))
      }.multilineTextAlignment(.leading).padding(.vertical, 6)
      Spacer(minLength: 0)
    }.frame(minHeight: open ? 62 : 66).contentShape(Rectangle())
  }
}

struct HomeFolderTitle<Icon: View>: View {
  let title: Text
  let count: Int
  let open: Bool
  let counts: HomeTitleCounts
  var pinned = false
  var computer: String?
  @ViewBuilder let icon: Icon

  var body: some View {
    HStack(spacing: 8) {
      icon.frame(width: 42, height: 42).padding(.trailing, 3)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          title.font(Typography.scaled(17, open ? .semibold : .medium, relativeTo: .body))
            .lineLimit(1).foregroundStyle(Palette.ink)
          if pinned {
            Image(icon: .pin).font(Typography.icon(12)).foregroundStyle(Palette.faint).accessibilityLabel("Pinned")
          }
          Text(verbatim: String(count))
            .font(Typography.scaled(15, relativeTo: .subheadline, largest: HomeTypeLimit.count))
            .foregroundStyle(Palette.ink3).fixedSize()
          if let computer {
            Text(verbatim: computer).font(Typography.facts).foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
          }
          HomeDisclosure(open: open)
        }
      }.multilineTextAlignment(.leading)
      Spacer(minLength: 0)
      counts
    }.frame(minHeight: open ? 52 : 54).contentShape(Rectangle())
  }
}

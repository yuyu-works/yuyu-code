import SwiftUI
import YuyuKit

/// Inline-expanding card for a Bot's multiple dispatched work sessions inside a project on Home.
/// Shows running sessions first, up to 5 compact 42pt rows, with an inline "Show X more / All ›"
/// footer that expands all rows in place and flips to "Show less / All ›".
struct HomeBotWorkCard: View {
  private static let initialLimit = 5

  let row: HomeRow
  var selected = false
  var drag: HomeRowDrag? = nil
  let isNodeSelected: (HomeNode) -> Bool
  let openAll: () -> Void

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var regular
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if let host = row.host, let ref = row.botRef {
      let expanded = app.folds.isOpen(key: row.id, defaultOpen: false)
      let showingAll = app.folds.isEvery(key: row.id)
      let ordered = orderedNodes
      let visible = visibleNodes(from: ordered, showingAll: showingAll)
      let remaining = max(0, ordered.count - visible.count)
      let hasFooter = ordered.count > Self.initialLimit || remaining > 0
      let bot = app.resolveBot(for: ref, fallbackHost: host)?.bot
      let waiting = row.nodes.count(where: \.needsYou)
      let running = row.homeItem.running
      let activity = HomeCardStatus.activity(running: running, waiting: waiting)
      let total = Text("\(row.nodes.count) sessions total", tableName: "Yuyu")
      let end: HomeCardEnd =
        waiting > 0
        ? .waiting(waiting)
        : running > 0
          ? .running(live: host.state.isConnected) : row.unread.isEmpty ? .none : .unread

      VStack(spacing: 0) {
        header(
          mark: bot.map { .avatar($0.avatar) } ?? .agent(row.nodes.first?.session?.agentId),
          title: row.botName(in: app),
          detail: HomeCardStatus.joined([activity, total]),
          activity: activity,
          end: end,
          expanded: expanded
        ) {
          withAnimation(reduceMotion ? nil : .homeFold) {
            app.folds.set(key: row.id, open: !expanded)
          }
        }
        if expanded {
          VStack(spacing: 0) {
            ForEach(Array(visible.enumerated()), id: \.element.id) { index, node in
              let isLastRow = !hasFooter && index == visible.count - 1
              workRow(node: node, host: host, isLast: isLastRow)
            }
            if hasFooter {
              footerRow(remaining: remaining, showingAll: showingAll, totalCount: ordered.count)
            } else {
              allOnlyFooterRow(totalCount: ordered.count)
            }
          }
          .padding(.bottom, 6)
          .transition(.identity)
        }
      }
      .homeCardSurface(selected: selected, dim: host.isOffline)
      .botWorkActions(row, on: host, open: expanded, drag: drag)
      .homeCardInsets(bottom: 0)
      .homeListRow()

      Color.clear.frame(height: 8)
        .allowsHitTesting(false).selectionDisabled().accessibilityHidden(true)
        .homeListRow()
    }
  }

  /// Running (and waiting) sessions first, preserving newest-first order within each group.
  private var orderedNodes: [HomeNode] {
    row.nodes.enumerated().sorted { a, b in
      let pa = nodePriority(a.element)
      let pb = nodePriority(b.element)
      if pa != pb { return pa < pb }
      return a.offset < b.offset
    }.map(\.element)
  }

  private func nodePriority(_ node: HomeNode) -> Int {
    if node.needsYou { return 0 }
    if HomeGroup(node) == .running { return 1 }
    return 2
  }

  private func visibleNodes(from ordered: [HomeNode], showingAll: Bool) -> [HomeNode] {
    if showingAll || ordered.count <= Self.initialLimit { return ordered }
    var shown = Array(ordered.prefix(Self.initialLimit))
    if let kept = ordered.dropFirst(Self.initialLimit).first(where: isNodeSelected) {
      shown.append(kept)
    }
    return shown
  }

  private func header(
    mark: HomeCardMark,
    title: Text,
    detail: Text,
    activity: Text?,
    end: HomeCardEnd,
    expanded: Bool,
    toggle: @escaping () -> Void
  ) -> some View {
    Button(action: toggle) {
      HStack(spacing: 0) {
        mark.padding(.trailing, 12).allowsHitTesting(false)
        VStack(alignment: .leading, spacing: 2) {
          title
            .font(Typography.scaled(16, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .multilineTextAlignment(.leading)
            .lineLimit(1)
            .fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 5) {
            ViewThatFits(in: .horizontal) {
              detail.fixedSize()
              activity ?? detail
            }
            .font(Typography.scaled(13.5, relativeTo: .footnote))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            HomeDisclosure(open: expanded)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 10)
        end.padding(.leading, 8).allowsHitTesting(false)
      }
      .padding(.leading, 13).padding(.trailing, 16)
      .frame(minHeight: 66)
      .contentShape(Rectangle())
    }
    .buttonStyle(HomeCardPressStyle())
    .accessibilityElement(children: .combine)
    .accessibilityValue(expanded ? Text("Expanded") : Text("Collapsed"))
    .accessibilityHint(expanded ? Text("Double-tap to collapse") : Text("Double-tap to expand"))
  }

  private func workRow(node: HomeNode, host: HostModel, isLast: Bool) -> some View {
    let summary = node.session
    let nodeSelected = isNodeSelected(node)
    let note = summary?.activity?.shownText.map {
      HomeCardDetail.activity($0, in: summary, running: node.running)
    }
    return HStack(spacing: 0) {
      Button {
        if let summary {
          app.open(SessionRef(hostId: host.id, sessionId: summary.id), regular: regular)
        }
      } label: {
        HStack(spacing: 0) {
          rowMark(for: node)
            .font(Typography.icon(15))
            .foregroundStyle(Palette.ink3)
            .frame(width: 24, height: 24)
            .background(nodeSelected ? Palette.selected : Palette.card)
            .padding(.leading, 21)
            .padding(.trailing, 16)
          VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: node.title)
              .font(Typography.scaled(15, node.unseen ? .semibold : .regular, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
            if let note, node.running {
              note
                .font(Typography.scaled(13, relativeTo: .footnote))
                .foregroundStyle(Palette.ink3)
            }
          }
          Spacer(minLength: 8)
        }
        .frame(minHeight: 42)
        .contentShape(Rectangle())
      }
      .buttonStyle(HomeCardPressStyle())

      rowEnd(for: node, host: host)
        .font(Typography.scaled(13, relativeTo: .footnote))
        .foregroundStyle(Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.trailing, 16)
    .frame(minHeight: 42)
    .background(alignment: .leading) {
      Rectangle()
        .fill(Palette.lineSubtle)
        .frame(width: 1.5)
        .scaleEffect(y: isLast ? 0.5 : 1, anchor: .top)
        .padding(.leading, 32.25)
    }
    .background(nodeSelected ? Palette.selected : .clear, in: RoundedRectangle(cornerRadius: 9))
  }

  @ViewBuilder private func rowMark(for node: HomeNode) -> some View {
    if let agent = node.cardAgent(in: app), !agent.isEmpty {
      AgentMark(agent, size: 16)
    } else {
      Image(icon: .chat)
    }
  }

  @ViewBuilder private func rowEnd(for node: HomeNode, host: HostModel) -> some View {
    if node.needsYou {
      HomeCardEnd.waiting(max(1, node.requests))
    } else if HomeGroup(node) == .running {
      HomeCardEnd.running(live: host.state.isConnected)
    } else if let summary = node.session, RowEnding(summary) != nil {
      Image(systemName: "exclamationmark.triangle")
        .foregroundStyle(Palette.dangerStrong)
        .accessibilityLabel("Error")
    } else if node.unseen {
      HomeCardEnd.unread
    } else {
      HomeCardStatus.time(node.updatedAt)
    }
  }

  private func footerRow(remaining: Int, showingAll: Bool, totalCount: Int) -> some View {
    let toggleAction: () -> Void = {
      withAnimation(reduceMotion ? nil : .homeFold) {
        app.folds.setEvery(key: row.id, remaining > 0)
      }
    }
    let leadLabel: Text =
      remaining > 0 ? Text("Show \(remaining) more", tableName: "Yuyu") : Text("Show less")
    let leadIcon: ImageResource = remaining > 0 ? .chevronDown : .chevronUp

    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 0) {
        toggleButton(icon: leadIcon, label: leadLabel, wrap: false, action: toggleAction)
        Spacer(minLength: 8)
        allFooterButton(showWord: true, totalCount: totalCount)
      }
      HStack(spacing: 0) {
        toggleButton(icon: leadIcon, label: leadLabel, wrap: false, action: toggleAction)
        Spacer(minLength: 8)
        allFooterButton(showWord: false, totalCount: totalCount)
      }
      VStack(alignment: .leading, spacing: 0) {
        toggleButton(icon: leadIcon, label: leadLabel, wrap: true, action: toggleAction)
        HStack(spacing: 0) {
          Spacer(minLength: 0)
          allFooterButton(showWord: true, totalCount: totalCount)
        }
      }
    }
    .padding(.trailing, 16)
    .frame(minHeight: 42)
    .background(alignment: .leading) {
      Rectangle()
        .fill(Palette.lineSubtle)
        .frame(width: 1.5)
        .scaleEffect(y: 0.5, anchor: .top)
        .padding(.leading, 32.25)
    }
  }

  private func allOnlyFooterRow(totalCount: Int) -> some View {
    HStack(spacing: 0) {
      Spacer(minLength: 0)
      allFooterButton(showWord: true, totalCount: totalCount)
    }
    .padding(.trailing, 16)
    .frame(minHeight: 42)
  }

  private func toggleButton(
    icon: ImageResource, label: Text, wrap: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 0) {
        Image(icon: icon)
          .font(Typography.icon(15))
          .foregroundStyle(Palette.ink3)
          .frame(width: 24, height: 24)
          .background(Palette.card)
          .padding(.leading, 21)
          .padding(.trailing, 16)
          .accessibilityHidden(true)
        label
          .font(Typography.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .lineLimit(wrap ? nil : 1)
          .fixedSize(horizontal: !wrap, vertical: true)
      }
      .frame(minHeight: 42)
      .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
  }

  private func allFooterButton(showWord: Bool, totalCount: Int) -> some View {
    Button(action: openAll) {
      HStack(spacing: 4) {
        if showWord {
          Text("All")
            .font(Typography.scaled(14.5, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3)
            .fixedSize()
        }
        Image(icon: .chevronRight)
          .font(Typography.icon(12))
          .foregroundStyle(Palette.faint)
      }
      .frame(minWidth: 44, minHeight: 42, alignment: .trailing)
      .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text("All \(totalCount) sessions", tableName: "Yuyu"))
  }
}

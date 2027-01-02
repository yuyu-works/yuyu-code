import Observation
import SwiftUI
import YuyuKit

/// Loads unloaded older open chats of a Bot on Home, one page of 50 at a time, kept on the page
/// rather than on recyclable List rows.
@MainActor
@Observable
final class HomeBotChatLoader {
  private(set) var loading = Set<String>()
  @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private var tokens: [String: UUID] = [:]

  func isLoading(_ key: String) -> Bool {
    loading.contains(key)
  }

  func loadAll(for item: HostBot, app: AppModel) {
    let key = item.id
    guard !loading.contains(key) else { return }
    let host = item.host
    guard host.state.isConnected else {
      app.toast = Toast(message: String(localized: "This computer is offline."), action: String(localized: "OK")) {}
      return
    }
    guard item.bot.chatCursor(archived: false) != nil else { return }
    let token = UUID()
    loading.insert(key)
    tokens[key] = token
    tasks[key] = Task { @MainActor [weak self] in
      defer {
        if self?.tokens[key] == token {
          self?.loading.remove(key)
          self?.tasks[key] = nil
          self?.tokens[key] = nil
        }
      }
      do {
        var rounds = 0
        while !Task.isCancelled, rounds < 20 {
          rounds += 1
          guard let current = item.currentHomeBot(in: app),
            let beforeCursor = current.chatCursor(archived: false)
          else { break }
          let beforeCount = current.allChats.count { !$0.archived }
          let context = BotChatContext(HostBot(host: host, bot: current))
          try await host.loadBotChats(context, archived: false)
          HomeBoard.refreshNow()
          guard let after = item.currentHomeBot(in: app) else { break }
          let afterCount = after.allChats.count { !$0.archived }
          let afterCursor = after.chatCursor(archived: false)
          if afterCursor == nil || (afterCount == beforeCount && afterCursor == beforeCursor) {
            break
          }
        }
      } catch is CancellationError {
        return
      } catch {
        if let message = host.words(for: error) {
          app.toast = Toast(message: message, action: String(localized: "OK")) {}
        }
      }
    }
  }

  func cancelAll() {
    for task in tasks.values { task.cancel() }
    tasks.removeAll()
    tokens.removeAll()
    loading.removeAll()
  }
}

extension HomePreview {
  /// Whether `HomeMoreTail` renders a List cell for this preview at `length` and `loading`.
  func showsMoreTail(length: HomeListLength, loading: Bool = false) -> Bool {
    if loading { return true }
    let remaining = length == .every ? unloadedCount : (stack(length)?.more ?? 0)
    return remaining > 0 || length == .every || plan.canShorten
  }
}

/// Inline text tail under a Bot or project on Home: Show X more / Show less, All, and the round
/// shorten/expand arrow, drawn directly on the page background with no card surface.
struct HomeMoreTail<Row: Identifiable & Equatable>: View where Row.ID == String {
  let preview: HomePreview<Row>
  let length: HomeListLength
  let allLabel: Text
  let dim: Bool
  let visibleCells: Int
  var loading = false
  var leading: () -> Int = { 0 }
  let expand: () -> Void
  let collapse: () -> Void
  let toggleShort: () -> Void
  let openAll: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var motion = HomeFoldMotion()

  var body: some View {
    let stack = preview.stack(length)
    let remaining = length == .every ? preview.unloadedCount : (stack?.more ?? 0)
    let showsShortButton = length != .every && preview.plan.canShorten
    let revealAndShorten: () -> Void = {
      if length != .shortened {
        motion.revealHeading(rows: leading() + visibleCells, reduceMotion: reduceMotion)
      }
      toggleShort()
    }
    let revealAndCollapse: () -> Void = {
      motion.revealHeading(rows: leading() + visibleCells, reduceMotion: reduceMotion)
      collapse()
    }

    if loading {
      tailRow(showsArrow: false) {
        HStack(spacing: 0) {
          HStack(spacing: 12) {
            ProgressView().controlSize(.small).frame(width: 40)
            if remaining > 0 {
              Text("Show \(remaining) more", tableName: "Yuyu").foregroundStyle(Palette.ink2)
            } else {
              Text("Reading…", tableName: "Yuyu").foregroundStyle(Palette.ink3)
            }
          }
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .frame(minHeight: 44)
          Spacer(minLength: 8)
          allButton(showWord: true)
        }
      }
    } else if remaining > 0 {
      let status = statusPart(stack)
      let spoken =
        status.map { Text("\(Text("Show \(remaining) more", tableName: "Yuyu")), \($0.spoken)") }
        ?? Text("Show \(remaining) more", tableName: "Yuyu")
      tailRow(showsArrow: showsShortButton) {
        ViewThatFits(in: .horizontal) {
          if let status {
            HStack(spacing: 0) {
              moreButton(remaining: remaining, status: status.view, spoken: spoken, wrap: false)
              Spacer(minLength: 8)
              allButton(showWord: true)
              if showsShortButton { shortButton(action: revealAndShorten) }
            }
          }
          HStack(spacing: 0) {
            moreButton(remaining: remaining, status: nil, spoken: spoken, wrap: false)
            Spacer(minLength: 8)
            allButton(showWord: true)
            if showsShortButton { shortButton(action: revealAndShorten) }
          }
          HStack(spacing: 0) {
            moreButton(remaining: remaining, status: nil, spoken: spoken, wrap: false)
            Spacer(minLength: 8)
            allButton(showWord: false)
            if showsShortButton { shortButton(action: revealAndShorten) }
          }
          VStack(alignment: .leading, spacing: 0) {
            moreButton(remaining: remaining, status: status?.view, spoken: spoken, wrap: true)
            HStack(spacing: 4) {
              Spacer(minLength: 0)
              allButton(showWord: true)
              if showsShortButton { shortButton(action: revealAndShorten) }
            }
          }
        }
      }
    } else if length == .every {
      tailRow(showsArrow: false) {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 0) {
            collapseButton(action: revealAndCollapse, wrap: false)
            Spacer(minLength: 8)
            allButton(showWord: true)
          }
          HStack(spacing: 0) {
            collapseButton(action: revealAndCollapse, wrap: false)
            Spacer(minLength: 8)
            allButton(showWord: false)
          }
          VStack(alignment: .leading, spacing: 0) {
            collapseButton(action: revealAndCollapse, wrap: true)
            HStack(spacing: 0) {
              Spacer(minLength: 0)
              allButton(showWord: true)
            }
          }
        }
      }
    } else if preview.plan.canShorten {
      tailRow(showsArrow: true) {
        HStack(spacing: 0) {
          Spacer(minLength: 0)
          shortButton(action: revealAndShorten)
        }
      }
    }
  }

  private func tailRow<Content: View>(showsArrow: Bool, @ViewBuilder _ content: () -> Content) -> some View {
    content()
      .padding(.leading, 25)
      .padding(.trailing, showsArrow ? 9 : 16)
      .frame(minHeight: 44)
      .padding(.top, -5)
      .grayscale(dim ? 1 : 0)
      .opacity(dim ? 0.62 : 1)
      .background(HomeTailAnchor(motion: motion))
      .transition(.identity)
      .zIndex(-1)
      .homeListRow()
  }

  private func moreButton(remaining: Int, status: Text?, spoken: Text, wrap: Bool) -> some View {
    Button(action: expand) {
      HStack(spacing: 12) {
        Image(icon: .chevronDown)
          .font(Typography.icon(16))
          .foregroundStyle(Palette.ink3)
          .frame(width: 40)
          .accessibilityHidden(true)
        moreLabel(remaining: remaining, status: status)
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .multilineTextAlignment(.leading)
          .lineLimit(wrap ? nil : 1)
          .fixedSize(horizontal: !wrap, vertical: true)
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(spoken)
  }

  private func moreLabel(remaining: Int, status: Text?) -> Text {
    let lead = Text("Show \(remaining) more", tableName: "Yuyu").foregroundStyle(Palette.ink2)
    guard let status else { return lead }
    return Text("\(lead)\(Text(verbatim: " · ").foregroundStyle(Palette.ink3))\(status)")
  }

  private func collapseButton(action: @escaping () -> Void, wrap: Bool) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(icon: .chevronUp)
          .font(Typography.icon(16))
          .foregroundStyle(Palette.ink3)
          .frame(width: 40)
          .accessibilityHidden(true)
        Text("Show less")
          .font(Typography.scaled(15, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .lineLimit(wrap ? nil : 1)
          .fixedSize(horizontal: !wrap, vertical: true)
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text("Show less"))
  }

  private func allButton(showWord: Bool) -> some View {
    Button(action: openAll) {
      HStack(spacing: 4) {
        if showWord {
          Text("All")
            .font(Typography.scaled(15, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3)
            .fixedSize()
        }
        Image(icon: .chevronRight)
          .font(Typography.icon(12))
          .foregroundStyle(Palette.faint)
      }
      .padding(.horizontal, showWord ? 4 : 8)
      .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
      .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(allLabel)
  }

  private func shortButton(action: @escaping () -> Void) -> some View {
    let shortened = length == .shortened
    return Button(action: action) {
      HomeSizeArrow(shortened: shortened, standalone: true)
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(shortened ? Text("Show more", tableName: "Yuyu") : Text("Show fewer", tableName: "Yuyu"))
  }

  /// Most pressing hidden state only: waiting (orange) > running > fresh.
  private func statusPart(_ stack: HomeListPlan.Stack?) -> (view: Text, spoken: Text)? {
    guard let stack else { return nil }
    if stack.waiting > 0 {
      let text = Text("\(stack.waiting) need you")
      return (text.foregroundStyle(Palette.att), text)
    }
    if stack.running > 0 {
      let text = Text("\(stack.running) running")
      return (text.foregroundStyle(Palette.ink3), text)
    }
    if stack.fresh > 0 {
      let text = Text("\(stack.fresh) new", tableName: "Yuyu")
      return (text.foregroundStyle(Palette.ink3), text)
    }
    return nil
  }
}

/// Separate text line for a Bot's dispatched sessions that are not placed inside a project.
struct HomeDispatchLine: View {
  let dispatch: HomeDispatch
  let workRunning: Int
  let dim: Bool
  let open: () -> Void

  var body: some View {
    let status = statusPart
    let spoken =
      status.map {
        Text("\(Text("\(dispatch.count) dispatched sessions", tableName: "Yuyu")), \($0.spoken)")
      } ?? Text("\(dispatch.count) dispatched sessions", tableName: "Yuyu")
    Button(action: open) {
      ViewThatFits(in: .horizontal) {
        if let status {
          row(status: status.view, wrap: false)
        }
        row(status: nil, wrap: false)
        row(status: status?.view, wrap: true)
      }
      .padding(.leading, 25)
      .padding(.trailing, 16)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .grayscale(dim ? 1 : 0)
    .opacity(dim ? 0.62 : 1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(spoken)
    .transition(.identity)
    .zIndex(-1)
    .homeListRow()
  }

  private func row(status: Text?, wrap: Bool) -> some View {
    HStack(spacing: 12) {
      Image(icon: .bot)
        .font(Typography.icon(16))
        .foregroundStyle(Palette.ink3)
        .frame(width: 40)
        .accessibilityHidden(true)
      label(status: status)
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .multilineTextAlignment(.leading)
        .lineLimit(wrap ? nil : 1)
        .fixedSize(horizontal: !wrap, vertical: true)
      Spacer(minLength: 8)
      Image(icon: .chevronRight)
        .font(Typography.icon(12))
        .foregroundStyle(Palette.faint)
    }
  }

  private func label(status: Text?) -> Text {
    let lead = Text("\(dispatch.count) dispatched sessions", tableName: "Yuyu").foregroundStyle(Palette.ink2)
    guard let status else { return lead }
    return Text("\(lead)\(Text(verbatim: " · ").foregroundStyle(Palette.ink3))\(status)")
  }

  private var statusPart: (view: Text, spoken: Text)? {
    if dispatch.waiting > 0 {
      let text = Text("\(dispatch.waiting) need you")
      return (text.foregroundStyle(Palette.att), text)
    }
    if workRunning > 0 {
      let text = Text("\(workRunning) running")
      return (text.foregroundStyle(Palette.ink3), text)
    }
    if dispatch.fresh > 0 {
      let text = Text("\(dispatch.fresh) new", tableName: "Yuyu")
      return (text.foregroundStyle(Palette.ink3), text)
    }
    return nil
  }
}

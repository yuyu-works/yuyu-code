import YuyuKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Local persistence key for the collapsed state of the Home Bots strip.
enum HomeBotsStripStorage {
  static let collapsedKey = "homeBotsCollapsed"
}

/// Home's horizontal Bots strip (12-10 hi-fi spec):
/// - Collapsible header (`Bots N` + chevron; collapsed row shows orange `N waiting` if any, keeping `+`).
/// - Direct hold-and-drag reorder in place (no separate Edit order screen); hold without moving opens preview peek + menu,
///   whose Reorder submenu makes the same moves.
/// - No computer name under avatars; in `All` view only, shows a 22pt bottom-right OS corner badge (13pt glyph).
/// - Top-right status indicator: orange dot = waiting, animated 3 dots = working, blue dot = done unseen, gray dot = waiting on offline computer.
/// - 8pt top padding on the strip so status dots are never clipped.
struct HomeBotsStrip: View {
  let hosts: [HostModel]
  /// True when viewing All across multiple paired computers (shows the bottom-right OS corner badge).
  var several = false
  /// Optional override for selecting a Bot (e.g. iPad sidebar opening a Bot beside the sidebar).
  var onOpenBot: ((BotRef) -> Void)?
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @AppStorage(HomeBotOrder.key) private var saved = ""
  @AppStorage(HomeBotsStripStorage.collapsedKey) private var collapsed = false
  @State private var idleCleanupOpen = false

  var body: some View {
    let bots = HomeBotOrder.ordered(
      hosts.flatMap { host in host.bots.map { HostBot(host: host, bot: $0) } },
      saved: saved
    )
    let onlineHosts = hosts.filter { $0.state.isConnected }
    let creator = onlineHosts.first
    let idleBots = computeIdleBots(from: bots)
    let themeGeneration = ThemeStore.shared.generation
    let localeIdentifier = ShownLanguage.locale.identifier
    let waitingTotal = bots.reduce(0) { sum, item in
      let count = max(item.bot.needsYouCount, item.host.waitingBotWorkCount(for: item.bot.id))
      if count > 0 { return sum + count }
      return sum + (item.bot.status == .needsYou ? 1 : 0)
    }

    if !bots.isEmpty || creator != nil {
      VStack(alignment: .leading, spacing: 0) {
        header(count: bots.count, waiting: waitingTotal, onlineHosts: onlineHosts)

        if !collapsed {
          if !bots.isEmpty {
            HomeBotsCollectionStrip(
              bots: bots,
              several: several,
              savedOrder: saved,
              themeGeneration: themeGeneration,
              localeIdentifier: localeIdentifier,
              dynamicTypeSize: dynamicTypeSize,
              app: app,
              onOpenBot: { item in
                openBot(item)
              },
              onStartNewChat: { item in
                startNewChat(for: item)
              },
              onOpenTasks: { item in
                app.open(.botPanel(BotPanelRoute(hostId: item.host.id, botId: item.bot.id, tab: .tasks)))
              },
              onTogglePause: { item in
                item.host.setBotPaused(item.bot.id, paused: !item.bot.paused)
              },
              onTogglePersonal: { item in
                let removing = item.isPersonal
                Task {
                  do {
                    _ = try await item.host.setPersonalBot(removing ? nil : item.bot.id)
                    app.toast = Toast(
                      message: removing
                        ? String(localized: "Personal Assistant role removed", table: "Yuyu")
                        : String(localized: "\(item.bot.name) is now your Personal Assistant", table: "Yuyu"),
                      action: String(localized: "OK")
                    ) {}
                  } catch {
                    item.host.actionError = item.host.words(for: error)
                  }
                }
              },
              onOpenSettings: { item in
                app.open(.botSettings(BotSettingsRoute(hostId: item.host.id, botId: item.bot.id, tab: .brain)))
              },
              onPersistOrder: { next in
                saved = next
                HomeBotOrder.send(next, shown: bots)
              }
            )
          } else if !onlineHosts.isEmpty {
            HStack(alignment: .top, spacing: 6) {
              newBotTile(onlineHosts: onlineHosts)
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .padding(.top, 8)
            .padding(.bottom, 2)
          }

          if !idleBots.isEmpty {
            idleBanner(idleBots)
          }
        }
      }
      .sheet(isPresented: $idleCleanupOpen) {
        HomeBotsStripIdleSheet(items: idleBots)
      }
    }
  }

  private func header(count: Int, waiting: Int, onlineHosts: [HostModel]) -> some View {
    HStack(spacing: 6) {
      Button {
        withAnimation(.snappy(duration: 0.22)) {
          collapsed.toggle()
        }
      } label: {
        HStack(spacing: 5) {
          Text("Bots")
          if count > 0 {
            Text(count, format: .number)
              .foregroundStyle(Palette.faint)
              .fontWeight(.regular)
              .monospacedDigit()
          }
          Image(icon: collapsed ? .chevronRight : .chevronDown)
            .font(Typography.icon(13, .medium))
            .foregroundStyle(Palette.faint)
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(.isHeader)
      .accessibilityValue(collapsed ? Text("Collapsed") : Text("Expanded"))

      Spacer(minLength: 4)

      if collapsed && waiting > 0 {
        HStack(spacing: 5) {
          Circle()
            .fill(Palette.attDot)
            .frame(width: 7, height: 7)
          Text("\(waiting) waiting")
            .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.att)
            .monospacedDigit()
        }
        .lineLimit(1)
        .fixedSize()
      }

      if !onlineHosts.isEmpty {
        newBotTrigger(onlineHosts: onlineHosts)
      }
    }
    .font(Typography.section)
    .foregroundStyle(Palette.ink3)
    .padding(.horizontal, 20)
    .padding(.top, 18)
    .padding(.bottom, collapsed ? 2 : 2)
  }

  @ViewBuilder private func newBotTrigger(onlineHosts: [HostModel]) -> some View {
    if onlineHosts.count == 1, let host = onlineHosts.first {
      Button {
        app.open(.newBot(NewBotRoute(hostId: host.id)))
      } label: {
        Image(icon: .plus)
          .font(Typography.icon(16))
          .frame(width: 30, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("New Bot")
    } else {
      Menu {
        ForEach(onlineHosts) { host in
          Button {
            app.open(.newBot(NewBotRoute(hostId: host.id)))
          } label: {
            Label {
              Text(verbatim: host.displayName)
            } icon: {
              Image(host: host.info)
            }
          }
        }
      } label: {
        Image(icon: .plus)
          .font(Typography.icon(16))
          .frame(width: 30, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("New Bot")
    }
  }

  @ViewBuilder private func newBotTile(onlineHosts: [HostModel]) -> some View {
    if onlineHosts.count == 1, let host = onlineHosts.first {
      Button {
        app.open(.newBot(NewBotRoute(hostId: host.id)))
      } label: {
        HomeBotsStripNewTile()
      }
      .buttonStyle(.plain)
    } else {
      Menu {
        ForEach(onlineHosts) { host in
          Button {
            app.open(.newBot(NewBotRoute(hostId: host.id)))
          } label: {
            Label {
              Text(verbatim: host.displayName)
            } icon: {
              Image(host: host.info)
            }
          }
        }
      } label: {
        HomeBotsStripNewTile()
      }
      .buttonStyle(.plain)
    }
  }

  private func openBot(_ item: HostBot) {
    let ref = BotRef(hostId: item.host.id, botId: item.bot.id)
    if let onOpenBot {
      onOpenBot(ref)
    } else {
      app.open(ref)
    }
  }

  private func startNewChat(for item: HostBot) {
    Task {
      if let result = try? await item.host.newBotChat(item.bot.id) {
        app.open(.botChat(BotChatRoute(hostId: item.host.id, botId: item.bot.id, chatId: result.chatId)))
      } else {
        openBot(item)
      }
    }
  }

  private func computeIdleBots(from bots: [HostBot]) -> [HostBot] {
    let now = Date().timeIntervalSince1970 * 1000
    return bots.filter { item in
      guard item.host.state.isConnected else { return false }
      let isChannelDefault = item.host.botChannels.contains {
        $0.config.defaultBotId == item.bot.id || $0.connection(for: item.bot.id) != nil
      }
      return item.bot.isIdleEligible(now: now, hasRoutine: false, isChannelDefault: isChannelDefault)
    }
  }

  private func idleBanner(_ idleBots: [HostBot]) -> some View {
    HStack(spacing: 10) {
      Image(icon: .bot)
        .font(Typography.icon(15))
        .foregroundStyle(Palette.ink3)
        .fixedSize()
      Text("^[\(idleBots.count) Bot](inflect: true) idle for 30+ days")
        .font(Typography.scaled(12.5, relativeTo: .footnote))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
        .truncationMode(.tail)
      Spacer(minLength: 6)
      Button("Review") {
        idleCleanupOpen = true
      }
      .font(Typography.scaled(12.5, .semibold, relativeTo: .footnote))
      .foregroundStyle(Palette.primaryInk)
      .buttonStyle(.plain)
      .fixedSize()

      Button {
        dismissIdle(idleBots)
      } label: {
        Image(icon: .close)
          .font(Typography.icon(13))
          .foregroundStyle(Palette.ink3)
          .frame(width: 22, height: 22)
      }
      .buttonStyle(.plain)
      .fixedSize()
      .accessibilityLabel("Dismiss")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .padding(.horizontal, 16)
    .padding(.top, 8)
  }

  private func dismissIdle(_ items: [HostBot]) {
    let grouped = Dictionary(grouping: items, by: \.host.id)
    for (_, group) in grouped {
      guard let host = group.first?.host else { continue }
      let ids = group.map(\.bot.id)
      Task { await host.dismissIdleBots(ids) }
    }
  }
}

/// Shared drag-and-drop session controller for horizontal Bot strips so active slot, drop target,
/// anti-jitter swap cooldown, and drag end/cancel/scene-lifecycle cleanup stay synchronized without
/// relying solely on `NSItemProvider.deinit`.
@Observable
final class BotDragSession {
  /// Bot ID currently rendering the translucent dashed drag placeholder (`nil` until an actual
  /// drag session activates, so long-press context menus never leave stuck placeholders).
  private(set) var draggingId: String?
  /// Currently highlighted target Bot ID during an active drag.
  private(set) var dropTargetId: String?
  @ObservationIgnored private var state = BotDragState()
  @ObservationIgnored private var cleanupTask: Task<Void, Never>?

  isolated deinit {
    cleanupTask?.cancel()
    cleanupTask = nil
  }

  /// Whether a local Bot drag (prepared or active) can be accepted by strip drop targets.
  var canAcceptDrop: Bool { state.canAcceptDrop }

  func begin(_ botId: String) -> NSItemProvider {
    let (token, transition) = state.begin(botId: botId)
    apply(transition)
    return BotDragItemProvider(botId: botId) { [weak self] in
      Task { @MainActor [weak self] in
        self?.providerDidDeallocate(token: token)
      }
    }
  }

  func dragSessionDidActivate() {
    apply(state.markSessionActive())
  }

  func dropEnteredTile(_ targetId: String) -> String? {
    let (movingBotId, transition) = state.dropEnteredTile(targetId)
    apply(transition)
    return movingBotId
  }

  func dropUpdatedTile(_ targetId: String) -> Bool {
    let (accepted, transition) = state.dropUpdatedTile(targetId)
    apply(transition)
    return accepted
  }

  func dropExitedTile(_ targetId: String) {
    apply(state.dropExitedTile(targetId))
  }

  func dropEnteredContainer() {
    apply(state.dropEnteredContainer())
  }

  func dropUpdatedContainer() -> Bool {
    let (accepted, transition) = state.dropUpdatedContainer()
    apply(transition)
    return accepted
  }

  func dropExitedContainer() {
    apply(state.dropExitedContainer())
  }

  func performDrop() -> Bool {
    let (handled, transition) = state.performDrop()
    apply(transition)
    return handled
  }

  func recordSwap(to targetId: String, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
    state.recordSwap(to: targetId, now: now)
  }

  func contextMenuDidAppear() {
    apply(state.contextMenuDidAppear())
  }

  func contextMenuDidDisappear() {
    apply(state.contextMenuDidDisappear())
  }

  func scrollDidBegin() {
    apply(state.scrollDidBegin())
  }

  func scenePhaseChanged(isActive: Bool) {
    apply(state.scenePhaseChanged(isActive: isActive))
  }

  func reconcileVisibleBots(_ visibleBotIds: [String]) {
    apply(state.reconcileVisibleBots(visibleBotIds))
  }

  func end() {
    apply(state.end())
  }

  private func providerDidDeallocate(token: BotDragState.Token) {
    apply(state.providerDidDeallocate(token: token))
  }

  private func expire(token: BotDragState.Token) {
    if state.activeToken == token {
      cleanupTask = nil
    }
    apply(state.expire(token: token))
  }

  private func apply(_ transition: BotDragState.Transition) {
    if transition.didActivateDrag {
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
    let nextDragging = state.visibleDraggingId
    if draggingId != nextDragging {
      draggingId = nextDragging
    }
    let nextTarget = state.dropTargetId
    if dropTargetId != nextTarget {
      dropTargetId = nextTarget
    }
    switch transition.cleanup {
    case .unchanged:
      break
    case .cancel:
      cleanupTask?.cancel()
      cleanupTask = nil
    case .schedule(let token, let delay):
      cleanupTask?.cancel()
      cleanupTask = Task { [weak self] in
        try? await Task.sleep(for: .seconds(delay))
        guard !Task.isCancelled else { return }
        self?.expire(token: token)
      }
    }
  }
}

/// Observes SwiftUI drag session phase transitions on iOS 27+ so drag end/cancel clears state
/// immediately even when a drag is cancelled or dropped outside the Bot strip.
struct BotDragLifecycleObserver: ViewModifier {
  let session: BotDragSession

  #if compiler(>=6.4)
    @ViewBuilder
    func body(content: Content) -> some View {
      if #available(iOS 27.0, *) {
        content.onDragSessionUpdated { dragSession in
          switch dragSession.phase {
          case .initial:
            break
          case .active:
            session.dragSessionDidActivate()
          case .ending, .ended, .dataTransferCompleted:
            session.end()
          @unknown default:
            break
          }
        }
      } else {
        content
      }
    }
  #else
    func body(content: Content) -> some View {
      content
    }
  #endif
}

/// Observes SwiftUI drop session lifecycle on iOS 27+ so exiting or ending a drop clears strip
/// drag visuals promptly.
struct BotDropLifecycleObserver: ViewModifier {
  let session: BotDragSession

  #if compiler(>=6.4)
    @ViewBuilder
    func body(content: Content) -> some View {
      if #available(iOS 27.0, *) {
        content.onDropSessionUpdated { dropSession in
          switch dropSession.phase {
          case .entering, .active:
            break
          case .exiting:
            session.dropExitedContainer()
          case .ended, .dataTransferCompleted:
            session.end()
          @unknown default:
            break
          }
        }
      } else {
        content
      }
    }
  #else
    func body(content: Content) -> some View {
      content
    }
  #endif
}

/// Process-local drag item provider whose token-guarded deallocation acts as a secondary fallback
/// cleanup if a drag ends outside the Bot strip.
private nonisolated final class BotDragItemProvider: NSItemProvider, @unchecked Sendable {
  private let onEnd: @Sendable () -> Void

  init(botId: String, onEnd: @escaping @Sendable () -> Void) {
    self.onEnd = onEnd
    super.init()
    registerObject(botId as NSString, visibility: .ownProcess)
  }

  deinit {
    onEnd()
  }
}

/// Live in-place drag-to-reorder delegate for Bot tiles on Home.
struct BotStripDropDelegate: DropDelegate {
  let targetId: String
  let allBots: [HostBot]
  let session: BotDragSession
  @Binding var saved: String

  func validateDrop(info: DropInfo) -> Bool {
    session.canAcceptDrop
  }

  func dropEntered(info: DropInfo) {
    guard let moving = session.dropEnteredTile(targetId), moving != targetId else { return }
    guard session.recordSwap(to: targetId) else { return }
    // Re-evaluate against the latest saved order so rapid multi-tile drags never use a stale snapshot.
    let current = HomeBotOrder.ordered(allBots, saved: saved)
    guard let next = HomeBotOrder.move(moving, to: targetId, shown: current, saved: saved) else { return }
    UISelectionFeedbackGenerator().selectionChanged()
    withAnimation(.snappy(duration: 0.2)) {
      saved = next
    }
  }

  func dropUpdated(info: DropInfo) -> DropProposal? {
    DropProposal(operation: session.dropUpdatedTile(targetId) ? .move : .cancel)
  }

  func dropExited(info: DropInfo) {
    session.dropExitedTile(targetId)
  }

  func performDrop(info: DropInfo) -> Bool {
    session.performDrop()
  }
}

/// Container-level drop delegate covering inter-tile gaps and strip padding so drops anywhere in
/// the Bot strip complete cleanly without leaving drag visuals stuck.
struct BotStripContainerDropDelegate: DropDelegate {
  let session: BotDragSession

  func validateDrop(info: DropInfo) -> Bool {
    session.canAcceptDrop
  }

  func dropEntered(info: DropInfo) {
    session.dropEnteredContainer()
  }

  func dropUpdated(info: DropInfo) -> DropProposal? {
    DropProposal(operation: session.dropUpdatedContainer() ? .move : .cancel)
  }

  func dropExited(info: DropInfo) {
    session.dropExitedContainer()
  }

  func performDrop(info: DropInfo) -> Bool {
    session.performDrop()
  }
}

/// Single Bot tile on Home's strip (12-10 spec):
/// - 54pt avatar + name only (no computer name under avatar).
/// - Bottom-right 22pt OS corner badge (13pt glyph) only when `showCornerOS` is true (`All` view).
/// - Top-right status indicator: orange dot = waiting, animated 3 dots = working, blue dot = done unseen, gray dot = waiting on offline computer.
private struct HomeBotsStripTile: View {
  let item: HostBot
  let showCornerOS: Bool

  private var bot: BotView { item.bot }
  private var host: HostModel { item.host }

  var body: some View {
    let asks = bot.needsYouCount > 0 || bot.status == .needsYou || host.waitingBotWorkCount(for: bot.id) > 0
    let runs = bot.activeCount > 0 || bot.status == .running
    let waitsOfflineHost = bot.pendingHostCount > 0
    let faded = bot.paused || host.isOffline
    let tileStatus: BotStatus =
      if bot.paused {
        .paused
      } else if asks {
        .needsYou
      } else if runs {
        .running
      } else {
        .idle
      }

    VStack(spacing: 5) {
      BotAvatarView(
        avatar: bot.avatar,
        size: 54,
        status: tileStatus,
        unread: bot.unread,
        isPrivate: bot.isPrivate,
        offline: host.isOffline,
        host: host,
        botId: bot.id,
        fallbackName: bot.name,
        showStatusDot: false
      )
      .grayscale(bot.paused ? 1 : 0)
      .opacity(faded ? 0.5 : 1)
      .overlay(alignment: .topLeading) {
        if item.isPersonal {
          Image(icon: .sparkles)
            .font(Typography.icon(10, .semibold))
            .foregroundStyle(.white)
            .frame(width: 18, height: 18)
            .background(Palette.control, in: Circle())
            .overlay(Circle().stroke(Palette.app, lineWidth: 1.5))
            .offset(x: -4, y: -4)
        }
      }
      .overlay(alignment: .topTrailing) {
        topRightStatus(asks: asks, runs: runs, waitsOfflineHost: waitsOfflineHost)
      }
      .overlay(alignment: .bottomTrailing) {
        if showCornerOS {
          HostIcon(host.info, size: 13, relativeTo: .caption2)
            .foregroundStyle(Palette.ink2)
            .frame(width: 22, height: 22)
            .raised(.control, in: Circle())
            .offset(x: 5, y: 5)
        }
      }

      Text(verbatim: bot.name)
        .font(Typography.scaled(12.5, asks ? .medium : .regular, relativeTo: .caption))
        .foregroundStyle(asks ? Palette.att : Palette.ink2)
        .lineLimit(1)
        .allowsTightening(true)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: 66)
    }
    .frame(width: 68)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Self.accessibilityLabelText(for: item, showCornerOS: showCornerOS))
    .accessibilityValue(Self.accessibilityStateText(for: item).map { Text(verbatim: $0) } ?? Text(verbatim: ""))
  }

  static func accessibilityLabelText(for item: HostBot, showCornerOS: Bool) -> String {
    var parts = [item.bot.name]
    if item.isPersonal { parts.append(String(localized: "Assistant", table: "Yuyu")) }
    if showCornerOS { parts.append(item.host.displayName) }
    return parts.joined(separator: ", ")
  }

  @ViewBuilder private func topRightStatus(asks: Bool, runs: Bool, waitsOfflineHost: Bool) -> some View {
    if asks {
      AskDot(size: 12, ground: Palette.app)
        .offset(x: 5, y: -5)
    } else if runs {
      TypingBadge(live: host.state.isConnected)
        .offset(x: 7, y: -5)
    } else if bot.unread {
      Circle()
        .fill(Palette.control)
        .frame(width: 12, height: 12)
        .overlay(Circle().stroke(Palette.app, lineWidth: 2))
        .offset(x: 5, y: -5)
    } else if waitsOfflineHost {
      Circle()
        .fill(Palette.faint)
        .frame(width: 12, height: 12)
        .overlay(Circle().stroke(Palette.app, lineWidth: 2))
        .offset(x: 5, y: -5)
    }
  }

  static func accessibilityStateText(for item: HostBot) -> String? {
    let bot = item.bot
    let host = item.host
    let asks = bot.needsYouCount > 0 || bot.status == .needsYou || host.waitingBotWorkCount(for: bot.id) > 0
    let runs = bot.activeCount > 0 || bot.status == .running
    let waitsOfflineHost = bot.pendingHostCount > 0
    if asks { return String(localized: "Needs you") }
    if runs { return String(localized: "Running") }
    if bot.paused { return String(localized: "Paused") }
    if bot.unread { return String(localized: "Done") }
    if waitsOfflineHost { return String(localized: "Waiting for a computer") }
    return nil
  }
}

/// Layout metrics for the UIKit-bridged horizontal Bots strip.
private enum HomeBotsCollectionMetrics {
  static let tileWidth: CGFloat = 68
  static let itemSpacing: CGFloat = 6
  static let horizontalInset: CGFloat = 14
  static let topPadding: CGFloat = 8
  static let bottomPadding: CGFloat = 2
  static let avatarSize: CGFloat = 54
  static let avatarNameSpacing: CGFloat = 5

  static func itemHeight() -> CGFloat {
    let font = Typography.system(12.5, .medium, like: .caption1)
    let sampleHeight = ceil(("Ag中" as NSString).size(withAttributes: [.font: font]).height)
    let labelHeight = max(ceil(font.lineHeight), sampleHeight)
    return topPadding + avatarSize + avatarNameSpacing + labelHeight + bottomPadding
  }
}

/// Horizontal flow layout that flips item order automatically in RTL locales.
private final class HomeBotsFlowLayout: UICollectionViewFlowLayout {
  override var flipsHorizontallyInOppositeLayoutDirection: Bool { true }
}

/// Custom cell for a single Bot tile inside `HomeBotsCollectionStrip`, overriding
/// `accessibilityActivate()` so VoiceOver double-tap always opens the Bot cleanly.
private final class HomeBotTileCell: UICollectionViewCell {
  var onAccessibilityActivate: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundConfiguration = .clear()
    clipsToBounds = false
    contentView.clipsToBounds = false
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func accessibilityActivate() -> Bool {
    guard let onAccessibilityActivate else {
      return super.accessibilityActivate()
    }
    onAccessibilityActivate()
    return true
  }
}

/// Strip-scoped local drag payload so `UICollectionViewDropDelegate` only accepts drags started
/// within the same Bots strip instance.
private final class BotStripDragToken {
  let stripId: UUID
  let botId: String

  init(stripId: UUID, botId: String) {
    self.stripId = stripId
    self.botId = botId
  }
}

/// UIKit-bridged horizontal `UICollectionView` for `HomeBotsStrip`.
///
/// Hosting each Bot tile in an independent `UICollectionView` keeps per-tile context menus and
/// drag-and-drop isolated from the enclosing SwiftUI `List` row (which otherwise hoists SwiftUI
/// `.contextMenu` and `.onDrag` to the row cell and binds them to `bots[0]`).
private struct HomeBotsCollectionStrip: UIViewRepresentable {
  let bots: [HostBot]
  let several: Bool
  let savedOrder: String
  let themeGeneration: Int
  let localeIdentifier: String
  let dynamicTypeSize: DynamicTypeSize
  let app: AppModel
  let onOpenBot: (HostBot) -> Void
  let onStartNewChat: (HostBot) -> Void
  let onOpenTasks: (HostBot) -> Void
  let onTogglePause: (HostBot) -> Void
  let onTogglePersonal: (HostBot) -> Void
  let onOpenSettings: (HostBot) -> Void
  let onPersistOrder: (String) -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(parent: self)
  }

  func makeUIView(context: Context) -> UICollectionView {
    let height = HomeBotsCollectionMetrics.itemHeight()
    let layout = HomeBotsFlowLayout()
    layout.scrollDirection = .horizontal
    layout.minimumLineSpacing = HomeBotsCollectionMetrics.itemSpacing
    layout.minimumInteritemSpacing = 0
    layout.sectionInset = UIEdgeInsets(
      top: 0,
      left: HomeBotsCollectionMetrics.horizontalInset,
      bottom: 0,
      right: HomeBotsCollectionMetrics.horizontalInset
    )
    layout.itemSize = CGSize(width: HomeBotsCollectionMetrics.tileWidth, height: height)

    let collectionView = UICollectionView(frame: .zero, collectionViewLayout: layout)
    collectionView.backgroundColor = .clear
    collectionView.showsHorizontalScrollIndicator = false
    collectionView.showsVerticalScrollIndicator = false
    collectionView.alwaysBounceHorizontal = true
    collectionView.alwaysBounceVertical = false
    collectionView.isDirectionalLockEnabled = true
    collectionView.contentInsetAdjustmentBehavior = .never
    collectionView.allowsSelection = true
    collectionView.allowsMultipleSelection = false
    collectionView.clipsToBounds = true
    collectionView.dragInteractionEnabled = bots.count > 1
    collectionView.reorderingCadence = .immediate
    collectionView.delegate = context.coordinator
    collectionView.dragDelegate = context.coordinator
    collectionView.dropDelegate = context.coordinator

    context.coordinator.configureDataSource(for: collectionView)
    context.coordinator.sync(from: self, into: collectionView, itemHeight: height)
    return collectionView
  }

  func updateUIView(_ collectionView: UICollectionView, context: Context) {
    let height = HomeBotsCollectionMetrics.itemHeight()
    context.coordinator.sync(from: self, into: collectionView, itemHeight: height)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UICollectionView, context: Context) -> CGSize? {
    let height = HomeBotsCollectionMetrics.itemHeight()
    let idealWidth =
      CGFloat(bots.count) * HomeBotsCollectionMetrics.tileWidth
      + CGFloat(max(0, bots.count - 1)) * HomeBotsCollectionMetrics.itemSpacing
      + HomeBotsCollectionMetrics.horizontalInset * 2
    return CGSize(width: proposal.width ?? idealWidth, height: height)
  }

  final class Coordinator: NSObject, UICollectionViewDelegateFlowLayout, UICollectionViewDragDelegate,
    UICollectionViewDropDelegate
  {
    private struct TileRenderState: Equatable {
      let bot: BotView
      let hostDisplayName: String
      let hostInfo: HostInfo
      let hostConnected: Bool
      let hostOffline: Bool
      let waitingBotWorkCount: Int
      let isPersonal: Bool
      let supportsPersonalAgent: Bool
      let showCornerOS: Bool
      let themeGeneration: Int
      let localeIdentifier: String
      let dynamicTypeSize: DynamicTypeSize
      let index: Int
      let totalCount: Int
    }

    private let stripId = UUID()
    private var parent: HomeBotsCollectionStrip
    private var bots: [HostBot] = []
    private var botsById: [String: HostBot] = [:]
    private var savedOrder: String = ""
    private var renderStates: [String: TileRenderState] = [:]
    private var itemHeight: CGFloat = HomeBotsCollectionMetrics.itemHeight()
    private var hasAppliedInitialSnapshot = false
    private var isDragging = false
    private var pendingSyncAfterDrag = false
    private var lastDropDestinationItem: Int?
    private weak var collectionView: UICollectionView?
    private var dataSource: UICollectionViewDiffableDataSource<Int, String>?

    init(parent: HomeBotsCollectionStrip) {
      self.parent = parent
    }

    func configureDataSource(for collectionView: UICollectionView) {
      self.collectionView = collectionView
      let registration = UICollectionView.CellRegistration<HomeBotTileCell, String> {
        [weak self, weak collectionView] cell, indexPath, botId in
        guard let self, let collectionView, let item = self.botsById[botId] else { return }
        self.configureCell(cell, for: item, at: indexPath, in: collectionView)
      }
      dataSource = UICollectionViewDiffableDataSource<Int, String>(collectionView: collectionView) {
        collectionView, indexPath, botId in
        collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: botId)
      }
    }

    func sync(from parent: HomeBotsCollectionStrip, into collectionView: UICollectionView, itemHeight: CGFloat) {
      self.parent = parent
      self.collectionView = collectionView
      self.savedOrder = parent.savedOrder

      if self.itemHeight != itemHeight {
        self.itemHeight = itemHeight
        if let layout = collectionView.collectionViewLayout as? UICollectionViewFlowLayout {
          layout.itemSize = CGSize(width: HomeBotsCollectionMetrics.tileWidth, height: itemHeight)
          layout.invalidateLayout()
        }
      }

      let dragAllowed = parent.bots.count > 1
      if collectionView.dragInteractionEnabled != dragAllowed {
        collectionView.dragInteractionEnabled = dragAllowed
      }

      if isDragging {
        let incomingIds = Set(parent.bots.map(\.id))
        let currentIds = Set(dataSource?.snapshot().itemIdentifiers ?? [])
        for item in parent.bots {
          botsById[item.id] = item
        }
        if incomingIds == currentIds {
          pendingSyncAfterDrag = true
          return
        }
      }

      applyIncomingBots(parent.bots, to: collectionView, animatingDifferences: hasAppliedInitialSnapshot)
    }

    private func applyIncomingBots(
      _ incomingBots: [HostBot],
      to collectionView: UICollectionView,
      animatingDifferences: Bool
    ) {
      guard let dataSource else { return }
      let nextIds = incomingBots.map(\.id)
      let nextById = Dictionary(incomingBots.map { ($0.id, $0) }) { first, _ in first }
      let nextStates = buildRenderStates(for: incomingBots)
      let previousSnapshot = dataSource.snapshot()
      let previousIds = previousSnapshot.itemIdentifiers
      let previousStates = renderStates

      bots = incomingBots
      botsById = nextById
      renderStates = nextStates

      let changedIds = nextIds.filter { id in
        previousStates[id] != nextStates[id]
      }

      if !hasAppliedInitialSnapshot {
        var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
        snapshot.appendSections([0])
        snapshot.appendItems(nextIds, toSection: 0)
        dataSource.apply(snapshot, animatingDifferences: false)
        hasAppliedInitialSnapshot = true
        return
      }

      if nextIds != previousIds {
        var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
        snapshot.appendSections([0])
        snapshot.appendItems(nextIds, toSection: 0)
        let previousSet = Set(previousIds)
        let toReconfigure = changedIds.filter { previousSet.contains($0) }
        if !toReconfigure.isEmpty {
          snapshot.reconfigureItems(toReconfigure)
        }
        dataSource.apply(snapshot, animatingDifferences: animatingDifferences)
      } else if !changedIds.isEmpty {
        var snapshot = previousSnapshot
        snapshot.reconfigureItems(changedIds)
        dataSource.apply(snapshot, animatingDifferences: false)
      }
    }

    private func buildRenderStates(for items: [HostBot]) -> [String: TileRenderState] {
      let total = items.count
      var states: [String: TileRenderState] = [:]
      states.reserveCapacity(total)
      for (index, item) in items.enumerated() {
        states[item.id] = TileRenderState(
          bot: item.bot,
          hostDisplayName: item.host.displayName,
          hostInfo: item.host.info,
          hostConnected: item.host.state.isConnected,
          hostOffline: item.host.isOffline,
          waitingBotWorkCount: item.host.waitingBotWorkCount(for: item.bot.id),
          isPersonal: item.isPersonal,
          supportsPersonalAgent: item.host.supportsPersonalAgent,
          showCornerOS: parent.several,
          themeGeneration: parent.themeGeneration,
          localeIdentifier: parent.localeIdentifier,
          dynamicTypeSize: parent.dynamicTypeSize,
          index: index,
          totalCount: total
        )
      }
      return states
    }

    private func configureCell(
      _ cell: HomeBotTileCell,
      for item: HostBot,
      at indexPath: IndexPath,
      in collectionView: UICollectionView
    ) {
      let app = parent.app
      let showCornerOS = parent.several
      cell.backgroundConfiguration = .clear()
      cell.contentConfiguration = UIHostingConfiguration {
        HomeBotsStripTile(item: item, showCornerOS: showCornerOS)
          .padding(.top, HomeBotsCollectionMetrics.topPadding)
          .padding(.bottom, HomeBotsCollectionMetrics.bottomPadding)
          .environment(app)
          .environment(\.locale, ShownLanguage.locale)
      }
      .margins(.all, 0)
      .background(.clear)

      let botId = item.id
      cell.onAccessibilityActivate = { [weak self] in
        guard let self, let liveItem = self.botsById[botId] else { return }
        self.parent.onOpenBot(liveItem)
      }
      configureAccessibility(
        for: cell,
        item: item,
        index: indexPath.item,
        totalCount: bots.count,
        in: collectionView
      )
    }

    private func configureAccessibility(
      for cell: HomeBotTileCell,
      item: HostBot,
      index: Int,
      totalCount: Int,
      in collectionView: UICollectionView
    ) {
      cell.isAccessibilityElement = true
      cell.accessibilityTraits = [.button]
      cell.accessibilityLabel = HomeBotsStripTile.accessibilityLabelText(for: item, showCornerOS: parent.several)
      cell.accessibilityValue = HomeBotsStripTile.accessibilityStateText(for: item)

      guard totalCount > 1, !item.isPersonal else {
        cell.accessibilityCustomActions = nil
        return
      }

      let isRTL = collectionView.effectiveUserInterfaceLayoutDirection == .rightToLeft
      let leftDelta = isRTL ? 1 : -1
      let rightDelta = isRTL ? -1 : 1
      let botId = item.id
      let personalIds = HomeBotOrder.personalIds(in: bots)
      let currentIds = bots.map(\.id)
      var actions: [UIAccessibilityCustomAction] = []

      let leftTarget = index + leftDelta
      if leftTarget >= 0 && leftTarget < totalCount && !personalIds.contains(currentIds[leftTarget]) {
        actions.append(
          UIAccessibilityCustomAction(name: String(localized: "Move left")) { [weak self] _ in
            self?.performShift(botId: botId, delta: leftDelta) ?? false
          }
        )
      }

      let rightTarget = index + rightDelta
      if rightTarget >= 0 && rightTarget < totalCount && !personalIds.contains(currentIds[rightTarget]) {
        actions.append(
          UIAccessibilityCustomAction(name: String(localized: "Move right")) { [weak self] _ in
            self?.performShift(botId: botId, delta: rightDelta) ?? false
          }
        )
      }

      cell.accessibilityCustomActions = actions.isEmpty ? nil : actions
    }

    private func refreshVisibleCellAccessibility(in collectionView: UICollectionView) {
      guard let dataSource else { return }
      let total = dataSource.snapshot().itemIdentifiers.count
      for indexPath in collectionView.indexPathsForVisibleItems {
        guard let cell = collectionView.cellForItem(at: indexPath) as? HomeBotTileCell,
          let botId = dataSource.itemIdentifier(for: indexPath),
          let item = botsById[botId]
        else { continue }
        configureAccessibility(for: cell, item: item, index: indexPath.item, totalCount: total, in: collectionView)
      }
    }

    private func performShift(botId: String, delta: Int) -> Bool {
      guard let collectionView, let dataSource else { return false }
      let currentIds = dataSource.snapshot().itemIdentifiers
      guard let fromIndex = currentIds.firstIndex(of: botId) else { return false }
      let toIndex = fromIndex + delta
      guard currentIds.indices.contains(toIndex) else { return false }

      let shownBots = currentIds.compactMap { botsById[$0] }
      guard let nextSaved = HomeBotOrder.shift(botId, by: delta, shown: shownBots, saved: savedOrder) else {
        return false
      }

      var snapshot = dataSource.snapshot()
      let anchorId = currentIds[toIndex]
      if toIndex > fromIndex {
        snapshot.moveItem(botId, afterItem: anchorId)
      } else {
        snapshot.moveItem(botId, beforeItem: anchorId)
      }

      var reorderedIds = currentIds
      let moved = reorderedIds.remove(at: fromIndex)
      reorderedIds.insert(moved, at: toIndex)
      bots = reorderedIds.compactMap { botsById[$0] }
      savedOrder = nextSaved
      renderStates = buildRenderStates(for: bots)

      dataSource.apply(snapshot, animatingDifferences: true)
      refreshVisibleCellAccessibility(in: collectionView)
      parent.onPersistOrder(nextSaved)

      let movedIndexPath = IndexPath(item: toIndex, section: 0)
      collectionView.scrollToItem(at: movedIndexPath, at: .centeredHorizontally, animated: true)
      if let movedCell = collectionView.cellForItem(at: movedIndexPath) {
        UIAccessibility.post(notification: .layoutChanged, argument: movedCell)
      }
      return true
    }

    // MARK: - UICollectionViewDelegateFlowLayout

    func collectionView(
      _ collectionView: UICollectionView,
      layout collectionViewLayout: UICollectionViewLayout,
      sizeForItemAt indexPath: IndexPath
    ) -> CGSize {
      let availableHeight = collectionView.bounds.height
      let height = availableHeight > 0 ? min(itemHeight, floor(availableHeight)) : itemHeight
      return CGSize(width: HomeBotsCollectionMetrics.tileWidth, height: max(1, height))
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
      collectionView.deselectItem(at: indexPath, animated: false)
      guard let botId = dataSource?.itemIdentifier(for: indexPath),
        let item = botsById[botId]
      else { return }
      parent.onOpenBot(item)
    }

    // MARK: - Context Menu

    func collectionView(
      _ collectionView: UICollectionView,
      contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
      point: CGPoint
    ) -> UIContextMenuConfiguration? {
      guard let indexPath = indexPaths.first,
        let botId = dataSource?.itemIdentifier(for: indexPath),
        let item = botsById[botId]
      else { return nil }

      return UIContextMenuConfiguration(
        identifier: botId as NSString,
        previewProvider: { [weak self, weak collectionView] in
          guard let self, let collectionView else { return nil }
          let liveItem = self.botsById[botId] ?? item
          return self.makePeekPreviewController(for: liveItem, in: collectionView)
        },
        actionProvider: { [weak self] _ in
          guard let self else { return nil }
          let liveItem = self.botsById[botId] ?? item
          return self.makeContextMenu(for: liveItem)
        }
      )
    }

    func collectionView(
      _ collectionView: UICollectionView,
      contextMenuConfiguration configuration: UIContextMenuConfiguration,
      highlightPreviewForItemAt indexPath: IndexPath
    ) -> UITargetedPreview? {
      makeTargetedPreview(in: collectionView, at: indexPath)
    }

    func collectionView(
      _ collectionView: UICollectionView,
      contextMenuConfiguration configuration: UIContextMenuConfiguration,
      dismissalPreviewForItemAt indexPath: IndexPath
    ) -> UITargetedPreview? {
      // A move from the menu may have put another Bot in the slot the menu opened from.
      let botId = configuration.identifier as? String
      return makeTargetedPreview(in: collectionView, at: botId.flatMap { dataSource?.indexPath(for: $0) } ?? indexPath)
    }

    func collectionView(
      _ collectionView: UICollectionView,
      willPerformPreviewActionForMenuWith configuration: UIContextMenuConfiguration,
      animator: any UIContextMenuInteractionCommitAnimating
    ) {
      guard let botId = configuration.identifier as? String,
        let item = botsById[botId]
      else { return }
      animator.preferredCommitStyle = .dismiss
      animator.addCompletion { [weak self] in
        guard let self else { return }
        self.parent.onOpenBot(self.botsById[botId] ?? item)
      }
    }

    private func makeTargetedPreview(
      in collectionView: UICollectionView,
      at indexPath: IndexPath
    ) -> UITargetedPreview? {
      guard let cell = collectionView.cellForItem(at: indexPath), cell.window != nil else {
        return nil
      }
      let parameters = UIPreviewParameters()
      parameters.backgroundColor = .clear
      return UITargetedPreview(view: cell, parameters: parameters)
    }

    private func makePeekPreviewController(for item: HostBot, in collectionView: UICollectionView) -> UIViewController {
      let windowWidth = collectionView.window?.bounds.width ?? collectionView.bounds.width
      let previewWidth = min(340, max(260, (windowWidth > 0 ? windowWidth : 375) - 32))
      let rootView = HomeBotsStripPeek(item: item, width: previewWidth)
        .environment(parent.app)
        .environment(\.locale, ShownLanguage.locale)
      let controller = UIHostingController(rootView: rootView)
      controller.sizingOptions = .preferredContentSize
      controller.view.backgroundColor = .clear
      let fitted = controller.sizeThatFits(
        in: CGSize(width: previewWidth, height: UIView.layoutFittingCompressedSize.height)
      )
      controller.preferredContentSize = CGSize(width: previewWidth, height: max(1, ceil(fitted.height)))
      return controller
    }

    private func makeContextMenu(for item: HostBot) -> UIMenu {
      let botId = item.id
      let live = item.host.state.isConnected
      let disabled: UIMenuElement.Attributes = live ? [] : [.disabled]

      let openAction = UIAction(title: String(localized: "Open Bot"), image: UIImage(resource: .chat)) {
        [weak self] _ in
        guard let self else { return }
        self.parent.onOpenBot(self.botsById[botId] ?? item)
      }
      let newChatAction = UIAction(
        title: String(localized: "New chat"),
        image: UIImage(resource: .newSession),
        attributes: disabled
      ) { [weak self] _ in
        guard let self else { return }
        self.parent.onStartNewChat(self.botsById[botId] ?? item)
      }
      let tasksAction = UIAction(title: String(localized: "Tasks"), image: UIImage(resource: .taskDaily)) {
        [weak self] _ in
        guard let self else { return }
        self.parent.onOpenTasks(self.botsById[botId] ?? item)
      }
      let primarySection = UIMenu(
        title: "", options: .displayInline, children: [openAction, newChatAction, tasksAction])

      let pauseTitle = item.bot.paused ? String(localized: "Resume") : String(localized: "Pause")
      let pauseIcon: ImageResource = item.bot.paused ? .play : .pause
      let pauseAction = UIAction(
        title: pauseTitle,
        image: UIImage(resource: pauseIcon),
        attributes: disabled
      ) { [weak self] _ in
        guard let self else { return }
        self.parent.onTogglePause(self.botsById[botId] ?? item)
      }
      let settingsAction = UIAction(
        title: String(localized: "Bot settings"),
        image: UIImage(resource: .settings),
        attributes: disabled
      ) { [weak self] _ in
        guard let self else { return }
        self.parent.onOpenSettings(self.botsById[botId] ?? item)
      }
      var manageChildren: [UIMenuElement] = []
      if item.host.supportsPersonalAgent {
        let isPersonal = item.isPersonal
        let personalAction = UIAction(
          title: isPersonal
            ? String(localized: "Remove Personal Assistant role", table: "Yuyu")
            : String(localized: "Set as Personal Assistant", table: "Yuyu"),
          image: UIImage(resource: isPersonal ? .star : .starFill),
          attributes: disabled
        ) { [weak self] _ in
          guard let self else { return }
          self.parent.onTogglePersonal(self.botsById[botId] ?? item)
        }
        manageChildren.append(personalAction)
      }
      manageChildren.append(contentsOf: [pauseAction, settingsAction])
      let manageSection = UIMenu(title: "", options: .displayInline, children: manageChildren)

      var sections: [UIMenuElement] = [primarySection, manageSection]
      if let reorderMenu = makeReorderMenu(for: item) {
        sections.append(UIMenu(title: "", options: .displayInline, children: [reorderMenu]))
      }
      return UIMenu(title: "", children: sections)
    }

    /// The moves dragging makes, for a user who holds an avatar and gets the menu. Personal Agents
    /// keep the front of the strip, so they have none and nothing moves ahead of them.
    private func makeReorderMenu(for item: HostBot) -> UIMenu? {
      let personalIds = HomeBotOrder.personalIds(in: bots)
      let movableIds = bots.map(\.id).filter { !personalIds.contains($0) }
      guard movableIds.count > 1, let place = movableIds.firstIndex(of: item.id) else { return nil }

      let botId = item.id
      let isRTL = collectionView?.effectiveUserInterfaceLayoutDirection == .rightToLeft
      let canMoveBack = place > 0
      let canMoveOn = place < movableIds.count - 1
      func action(_ title: String, _ image: UIImage?, enabled: Bool, delta: @escaping () -> Int?) -> UIAction {
        UIAction(title: title, image: image, attributes: enabled ? [] : [.disabled]) { [weak self] _ in
          guard let self, let delta = delta() else { return }
          _ = self.performShift(botId: botId, delta: delta)
        }
      }
      return UIMenu(
        title: String(localized: "Reorder", table: "Yuyu"),
        subtitle: String(localized: "Or hold and drag the avatar", table: "Yuyu"),
        image: UIImage(resource: .drag),
        children: [
          action(
            String(localized: "Move to front", table: "Yuyu"),
            UIImage(systemName: "arrow.backward.to.line"),
            enabled: canMoveBack
          ) { [weak self] in self?.distanceToFront(botId: botId) },
          action(
            String(localized: "Move left"),
            UIImage(resource: .arrowLeft),
            enabled: isRTL ? canMoveOn : canMoveBack
          ) { isRTL ? 1 : -1 },
          action(
            String(localized: "Move right"),
            UIImage(resource: .arrowRight),
            enabled: isRTL ? canMoveBack : canMoveOn
          ) { isRTL ? -1 : 1 },
        ]
      )
    }

    /// Read when the user chooses the move, since Bots may come and go while the menu is open.
    private func distanceToFront(botId: String) -> Int? {
      let personalIds = HomeBotOrder.personalIds(in: bots)
      let currentIds = bots.map(\.id)
      guard let from = currentIds.firstIndex(of: botId),
        let front = currentIds.firstIndex(where: { !personalIds.contains($0) })
      else { return nil }
      return front - from
    }

    // MARK: - UICollectionViewDragDelegate

    func collectionView(
      _ collectionView: UICollectionView,
      itemsForBeginning session: any UIDragSession,
      at indexPath: IndexPath
    ) -> [UIDragItem] {
      guard bots.count > 1,
        let botId = dataSource?.itemIdentifier(for: indexPath),
        botsById[botId]?.isPersonal != true
      else { return [] }

      let provider = NSItemProvider()
      provider.registerObject(botId as NSString, visibility: .ownProcess)
      let dragItem = UIDragItem(itemProvider: provider)
      dragItem.localObject = BotStripDragToken(stripId: stripId, botId: botId)
      return [dragItem]
    }

    func collectionView(
      _ collectionView: UICollectionView,
      dragPreviewParametersForItemAt indexPath: IndexPath
    ) -> UIDragPreviewParameters? {
      let parameters = UIDragPreviewParameters()
      parameters.backgroundColor = .clear
      return parameters
    }

    func collectionView(_ collectionView: UICollectionView, dragSessionWillBegin session: any UIDragSession) {
      isDragging = true
      lastDropDestinationItem = nil
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    func collectionView(_ collectionView: UICollectionView, dragSessionDidEnd session: any UIDragSession) {
      isDragging = false
      lastDropDestinationItem = nil
      if pendingSyncAfterDrag {
        pendingSyncAfterDrag = false
        applyIncomingBots(parent.bots, to: collectionView, animatingDifferences: true)
      }
    }

    func collectionView(
      _ collectionView: UICollectionView,
      dragSessionIsRestrictedToDraggingApplication session: any UIDragSession
    ) -> Bool {
      true
    }

    // MARK: - UICollectionViewDropDelegate

    func collectionView(_ collectionView: UICollectionView, canHandle session: any UIDropSession) -> Bool {
      isLocalStripDrag(session)
    }

    func collectionView(
      _ collectionView: UICollectionView,
      dropSessionDidUpdate session: any UIDropSession,
      withDestinationIndexPath destinationIndexPath: IndexPath?
    ) -> UICollectionViewDropProposal {
      guard isLocalStripDrag(session) else {
        return UICollectionViewDropProposal(operation: .cancel)
      }
      if let destItem = destinationIndexPath?.item, destItem != lastDropDestinationItem {
        if lastDropDestinationItem != nil {
          UISelectionFeedbackGenerator().selectionChanged()
        }
        lastDropDestinationItem = destItem
      }
      return UICollectionViewDropProposal(operation: .move, intent: .insertAtDestinationIndexPath)
    }

    func collectionView(_ collectionView: UICollectionView, dropSessionDidExit session: any UIDropSession) {
      lastDropDestinationItem = nil
    }

    func collectionView(
      _ collectionView: UICollectionView,
      dropPreviewParametersForItemAt indexPath: IndexPath
    ) -> UIDragPreviewParameters? {
      let parameters = UIDragPreviewParameters()
      parameters.backgroundColor = .clear
      return parameters
    }

    func collectionView(
      _ collectionView: UICollectionView,
      performDropWith coordinator: any UICollectionViewDropCoordinator
    ) {
      guard coordinator.proposal.operation == .move,
        let dropItem = coordinator.items.first,
        let dataSource
      else { return }

      let currentIds = dataSource.snapshot().itemIdentifiers
      guard currentIds.count > 1 else { return }

      let movingId: String? =
        if let token = dropItem.dragItem.localObject as? BotStripDragToken, token.stripId == stripId {
          token.botId
        } else if let sourcePath = dropItem.sourceIndexPath {
          dataSource.itemIdentifier(for: sourcePath)
        } else {
          nil
        }
      guard let movingId, let sourceIndex = currentIds.firstIndex(of: movingId) else { return }

      let destinationIndex =
        resolvedDropDestinationIndex(
          proposed: coordinator.destinationIndexPath,
          location: coordinator.session.location(in: collectionView),
          count: currentIds.count,
          in: collectionView
        ) ?? sourceIndex
      let targetIndexPath = IndexPath(item: destinationIndex, section: 0)

      guard sourceIndex != destinationIndex else {
        coordinator.drop(dropItem.dragItem, toItemAt: targetIndexPath)
        return
      }

      let shownBots = currentIds.compactMap { botsById[$0] }
      guard
        let nextSaved = HomeBotOrder.move(
          from: sourceIndex,
          to: destinationIndex,
          shown: shownBots,
          saved: savedOrder
        )
      else {
        coordinator.drop(dropItem.dragItem, toItemAt: IndexPath(item: sourceIndex, section: 0))
        return
      }

      var snapshot = dataSource.snapshot()
      let anchorId = currentIds[destinationIndex]
      if destinationIndex > sourceIndex {
        snapshot.moveItem(movingId, afterItem: anchorId)
      } else {
        snapshot.moveItem(movingId, beforeItem: anchorId)
      }

      var reorderedIds = currentIds
      let moved = reorderedIds.remove(at: sourceIndex)
      reorderedIds.insert(moved, at: destinationIndex)
      bots = reorderedIds.compactMap { botsById[$0] }
      savedOrder = nextSaved
      renderStates = buildRenderStates(for: bots)

      dataSource.apply(snapshot, animatingDifferences: true)
      coordinator.drop(dropItem.dragItem, toItemAt: targetIndexPath)
      refreshVisibleCellAccessibility(in: collectionView)
      parent.onPersistOrder(nextSaved)
    }

    private func isLocalStripDrag(_ session: any UIDropSession) -> Bool {
      guard session.localDragSession != nil,
        let token = session.items.first?.localObject as? BotStripDragToken,
        token.stripId == stripId
      else { return false }
      return true
    }

    private func resolvedDropDestinationIndex(
      proposed: IndexPath?,
      location: CGPoint,
      count: Int,
      in collectionView: UICollectionView
    ) -> Int? {
      guard count > 0 else { return nil }
      if let proposed {
        return min(max(0, proposed.item), count - 1)
      }
      guard let firstFrame = collectionView.layoutAttributesForItem(at: IndexPath(item: 0, section: 0))?.frame,
        let lastFrame = collectionView.layoutAttributesForItem(at: IndexPath(item: count - 1, section: 0))?.frame
      else {
        return nil
      }
      return abs(location.x - firstFrame.midX) < abs(location.x - lastFrame.midX) ? 0 : (count - 1)
    }
  }
}

private struct HomeBotsStripNewTile: View {
  var body: some View {
    VStack(spacing: 6) {
      RoundedRectangle(cornerRadius: 15, style: .continuous)
        .strokeBorder(Palette.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        .frame(width: 54, height: 54)
        .overlay { Image(icon: .plus).font(Typography.icon(20)).foregroundStyle(Palette.ink3) }
      Text("New Bot")
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink2)
        .lineLimit(1)
    }
    .frame(width: 68)
    .contentShape(Rectangle())
  }
}

/// Preview peek shown above a Bot's long-press context menu.
private struct HomeBotsStripPeek: View {
  let item: HostBot
  var width: CGFloat = 340

  var body: some View {
    let requests = item.host.requests(forBot: item.bot.id)
    let working = requests.filter { $0.status == .running || $0.status == .waitingUser }
    let queued = requests.filter { $0.status == .received || $0.status == .queued || $0.status == .waitingHost }
    let done = requests.filter { request in
      request.status == .delivered
        && request.endedAt.map { Calendar.current.isDateInToday(Date(timeIntervalSince1970: $0 / 1000)) } == true
    }
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 12) {
        BotAvatarView(
          avatar: item.bot.avatar,
          size: 44,
          host: item.host,
          botId: item.bot.id,
          fallbackName: item.bot.name
        )
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: item.bot.name).font(Typography.body.weight(.semibold)).foregroundStyle(Palette.ink)
          Text(verbatim: [item.host.displayName, model].compactMap { $0 }.joined(separator: " · "))
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
        }
        .lineLimit(1)
      }
      .padding(.bottom, 4)
      if working.isEmpty && queued.isEmpty && done.isEmpty {
        Text(item.bot.paused ? "Paused" : "Nothing to do right now")
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .padding(.top, 10)
      }
      group(Text("Working"), working) { request in
        if request.status == .waitingUser {
          AskDot(ground: Palette.card)
        } else {
          DotMatrix(phase: .chase, size: 13)
        }
      }
      group(Text("Queued"), queued) { _ in
        Image(icon: .clock).font(Typography.icon(14)).foregroundStyle(Palette.ink3)
      }
      group(Text("Done today"), done) { _ in
        Image(icon: .check).font(Typography.icon(14)).foregroundStyle(Palette.ok)
      }
    }
    .padding(16)
    .frame(width: width, alignment: .leading)
    .background(Palette.card)
  }

  private var model: String? {
    guard let model = item.bot.model else { return nil }
    let options = item.host.agentOptions.first { $0.agentId == item.bot.agentId }
    let choices = options?.config.first { $0.category == .model }?.choices ?? []
    return choices.first { $0.value == model }?.name ?? model
  }

  @ViewBuilder private func group<Mark: View>(
    _ title: Text, _ requests: [BotRequest], @ViewBuilder mark: @escaping (BotRequest) -> Mark
  ) -> some View {
    if !requests.isEmpty {
      title
        .font(Typography.section)
        .foregroundStyle(Palette.ink3)
        .padding(.top, 12)
        .padding(.bottom, 2)
      ForEach(requests.prefix(3)) { request in
        HStack(spacing: 10) {
          mark(request).frame(width: 18)
          Text(verbatim: request.title)
            .font(Typography.body)
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          Spacer(minLength: 8)
          Text(verbatim: request.projectName)
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .layoutPriority(-1)
        }
        .padding(.vertical, 6)
      }
    }
  }
}

private struct HomeBotsStripIdleSheet: View {
  let items: [HostBot]
  @Environment(\.dismiss) private var dismiss
  @State private var selectedIds: Set<String> = []
  @State private var working = false
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ForEach(items) { item in
            let picked = selectedIds.contains(item.id)
            Button {
              if picked { selectedIds.remove(item.id) } else { selectedIds.insert(item.id) }
            } label: {
              HStack(spacing: 12) {
                Image(icon: picked ? .checkCircle : .circle)
                  .font(Typography.icon(19))
                  .foregroundStyle(picked ? Palette.danger : Palette.ink3)
                BotAvatarView(
                  avatar: item.bot.avatar,
                  size: 36,
                  isPrivate: item.bot.isPrivate,
                  host: item.host,
                  botId: item.bot.id,
                  fallbackName: item.bot.name
                )
                VStack(alignment: .leading, spacing: 2) {
                  Text(verbatim: item.bot.name)
                    .font(Typography.scaled(15, .medium, relativeTo: .callout))
                    .foregroundStyle(Palette.ink)
                  Text(verbatim: "\(item.host.displayName) · \(lastActiveLabel(item.bot))")
                    .font(Typography.facts)
                    .foregroundStyle(Palette.ink3)
                }
                Spacer(minLength: 6)
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          }
        } header: {
          Text("Idle for 30+ days")
        } footer: {
          Text("Deleting removes the Bot and its workspace files while keeping historical work sessions.")
        }

        Section {
          Button(role: .destructive) {
            deleteSelected()
          } label: {
            HStack {
              Spacer()
              if working {
                DotMatrix(phase: .chase, size: 14)
              } else {
                Text("Delete ^[\(selectedIds.count) selected Bot](inflect: true)")
                  .fontWeight(.semibold)
              }
              Spacer()
            }
          }
          .disabled(selectedIds.isEmpty || working)

          Button {
            dismissAll()
          } label: {
            HStack {
              Spacer()
              Text("Keep all & dismiss reminder")
              Spacer()
            }
          }
          .disabled(working)
        }
      }
      .navigationTitle("Clean up idle Bots")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") { dismiss() }
        }
      }
      .failureAlert($failure, title: "Couldn't clean up Bots")
    }
    .onAppear {
      selectedIds = Set(items.map(\.id))
    }
  }

  private func lastActiveLabel(_ bot: BotView) -> String {
    if let ts = bot.lastWorkTimestamp {
      return String(localized: "Last active \(BotV2Labels.relativeTime(ts))")
    }
    return String(localized: "Never active")
  }

  private func deleteSelected() {
    let targets = items.filter { selectedIds.contains($0.id) }
    guard !targets.isEmpty else { return }
    working = true
    Task {
      defer { working = false }
      for item in targets {
        do {
          try await item.host.deleteBot(item.bot.id, keepSessions: true)
        } catch {
          failure = error.localizedDescription
          return
        }
      }
      dismiss()
    }
  }

  private func dismissAll() {
    working = true
    Task {
      defer { working = false }
      let grouped = Dictionary(grouping: items, by: \.host.id)
      for (_, group) in grouped {
        guard let host = group.first?.host else { continue }
        await host.dismissIdleBots(group.map(\.bot.id))
      }
      dismiss()
    }
  }
}

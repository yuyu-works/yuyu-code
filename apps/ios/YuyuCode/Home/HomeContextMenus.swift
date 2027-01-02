import SwiftUI
import UIKit
import YuyuKit

/// UIKit `UIMenu` builders for Home rows so long-press context menus and drag-to-reorder share the
/// same `UICollectionViewCell` interaction lifecycle, matching every item in the SwiftUI menus.
@MainActor
enum HomeContextMenus {
  // MARK: - Shared menu elements

  private static func inline(_ elements: [UIMenuElement]) -> UIMenu? {
    guard !elements.isEmpty else { return nil }
    return UIMenu(options: .displayInline, children: elements)
  }

  private static func action(
    _ title: String,
    icon: ImageResource,
    subtitle: String? = nil,
    attributes: UIMenuElement.Attributes = [],
    state: UIMenuElement.State = .off,
    handler: @escaping @MainActor () -> Void
  ) -> UIAction {
    let act = UIAction(
      title: title,
      subtitle: subtitle,
      image: UIImage(resource: icon),
      attributes: attributes,
      state: state
    ) { _ in
      MainActor.assumeIsolated { handler() }
    }
    return act
  }

  private static func pinElement(target: PinPickerTarget, disabled: Bool, app: AppModel) -> UIAction {
    switch PinMenuModel.build(target.menuInput(showsComputerLevel: app.showsComputerLevel)).style {
    case .plain(.pin(let scope)):
      return action(String(localized: "Pin"), icon: .pin, attributes: disabled ? .disabled : []) {
        app.applyPinChoice(target, scope: scope)
      }
    case .plain(.unpin):
      return action(String(localized: "Unpin"), icon: .unpin, attributes: disabled ? .disabled : []) {
        app.applyPinChoice(target, scope: nil)
      }
    case .plain(.disabled(let computer)):
      return action(
        String(localized: "Pin"),
        icon: .pin,
        subtitle: String(localized: "Update \(computer) first"),
        attributes: .disabled
      ) {}
    case .submenu:
      return action(String(localized: "Pin"), icon: .pin, attributes: disabled ? .disabled : []) {
        app.pinning = target
      }
    }
  }

  private static func followElement(subject: Follow.Subject) -> UIAction? {
    let following = Following.shared
    guard following.isAvailable else { return nil }
    let isOn = following.follows.contains(subject)
    return action(
      isOn ? String(localized: "Stop following") : String(localized: "Follow"),
      icon: isOn ? .eyeOff : .eye
    ) {
      following.toggle(subject)
    }
  }

  // MARK: - Bot menu (matches HomeBotMenu)

  static func botMenu(
    item: HostBot,
    starting: Bool,
    newChat: @escaping @MainActor () -> Void,
    app: AppModel
  ) -> UIMenu {
    let bot = item.bot
    let host = item.host
    let live = host.state.isConnected && item.currentHomeBot(in: app) != nil

    let section1: [UIMenuElement] = [
      action(String(localized: "New chat"), icon: .newSession, attributes: (!live || starting) ? .disabled : []) {
        newChat()
      },
      action(String(localized: "Tasks"), icon: .plan) {
        app.open(.botPanel(BotPanelRoute(hostId: host.id, botId: bot.id, tab: .tasks)))
      },
      action(String(localized: "About Bot %@", defaultValue: "About \(bot.name)"), icon: .info) {
        app.open(.botAbout(BotRef(hostId: host.id, botId: bot.id), chatSessionId: nil))
      },
    ]

    var section2: [UIMenuElement] = [
      pinElement(target: PinPickerTarget(subject: .bot(host, bot)), disabled: !live, app: app)
    ]
    if !host.supportsSidebarPins && !item.isPersonal {
      section2.append(
        action(String(localized: "Move to top"), icon: .arrowUp) {
          HomeBotOrder.lead(item, among: app.hosts)
        })
    }
    if host.supportsPersonalAgent {
      let isPersonal = item.isPersonal
      let title =
        isPersonal
        ? String(localized: "Remove Personal Assistant role", table: "Yuyu")
        : String(localized: "Set as Personal Assistant", table: "Yuyu")
      section2.append(
        action(title, icon: isPersonal ? .star : .starFill, attributes: live ? [] : .disabled) {
          Task {
            do {
              _ = try await host.setPersonalBot(isPersonal ? nil : bot.id)
              app.toast = Toast(
                message: isPersonal
                  ? String(localized: "Personal Assistant role removed", table: "Yuyu")
                  : String(localized: "\(bot.name) is now your Personal Assistant", table: "Yuyu"),
                action: String(localized: "OK")
              ) {}
            } catch {
              host.actionError = host.words(for: error)
            }
          }
        })
    }
    if let follow = followElement(subject: .bot(hostId: host.id, botId: bot.id)) {
      section2.append(follow)
    }
    if bot.unread {
      section2.append(
        action(String(localized: "Mark as read"), icon: .checkDouble) {
          host.markBotSeen(bot.id)
        })
    }
    section2.append(
      action(
        bot.paused ? String(localized: "Resume") : String(localized: "Pause"),
        icon: bot.paused ? .play : .pause,
        attributes: live ? [] : .disabled
      ) {
        host.setBotPaused(bot.id, paused: !bot.paused)
      })

    return UIMenu(children: [inline(section1), inline(section2)].compactMap(\.self))
  }

  // MARK: - Bot chat menu (matches BotChatRowActions)

  static func botChatMenu(target: BotChatTarget, actions: BotChatActions, app: AppModel) -> UIMenu? {
    let items = actions.items(for: target, in: app)
    var sections: [[UIMenuElement]] = [[]]
    for item in items {
      if let icon = item.icon {
        var attrs: UIMenuElement.Attributes = []
        if item.danger { attrs.insert(.destructive) }
        if item.disabled { attrs.insert(.disabled) }
        sections[sections.count - 1].append(
          action(item.name, icon: icon, attributes: attrs) {
            item.action()
          })
      } else if !sections[sections.count - 1].isEmpty {
        sections.append([])
      }
    }
    let menus = sections.compactMap(inline)
    guard !menus.isEmpty else { return nil }
    return UIMenu(children: menus)
  }

  // MARK: - Project menu (matches HomeProjectContextMenu)

  static func projectMenu(
    item: HomeProject,
    includeOpenProject: Bool,
    onEditProject: @escaping @MainActor () -> Void,
    onRequestArchive: @escaping @MainActor () -> Void,
    onRequestRemove: @escaping @MainActor () -> Void,
    app: AppModel
  ) -> UIMenu {
    let host = item.host
    let live = host.state.isConnected
    var sections: [UIMenuElement] = []

    var sec1: [UIMenuElement] = []
    if includeOpenProject {
      sec1.append(
        action(String(localized: "Open project"), icon: .folderOpen) {
          item.openProjectPage(in: app)
        })
    }
    sec1.append(
      action(String(localized: "New session"), icon: .newSession, attributes: item.canStartSession ? [] : .disabled) {
        item.startNewSession(in: app)
      })
    sec1.append(
      action(String(localized: "Mark all as read"), icon: .checkDouble, attributes: item.hasUnread ? [] : .disabled) {
        item.markAllRead()
      })
    if let m = inline(sec1) { sections.append(m) }

    var sec2: [UIMenuElement] = [
      pinElement(target: PinPickerTarget(subject: .project(host, item.project)), disabled: !live, app: app)
    ]
    if let project = item.project, let follow = followElement(subject: .project(hostId: host.id, path: project.path)) {
      sec2.append(follow)
    }
    let sortChoices: [(SessionSort, String)] = [
      (.activity, String(localized: "Recent")),
      (.created, String(localized: "Created")),
      (.name, String(localized: "Name")),
      (.custom, String(localized: "Custom")),
    ]
    let currentSortName = sortChoices.first { $0.0 == item.currentSessionSort }?.1 ?? String(localized: "Recent")
    let sortChildren = sortChoices.map { sort, name in
      UIAction(
        title: name,
        attributes: live ? [] : .disabled,
        state: item.currentSessionSort == sort ? .on : .off
      ) { _ in
        MainActor.assumeIsolated { item.setSessionSort(sort) }
      }
    }
    sec2.append(
      UIMenu(
        title: String(localized: "Sort by"),
        subtitle: currentSortName,
        image: UIImage(resource: .sort),
        children: sortChildren
      ))

    if let project = item.project {
      sec2.append(
        action(String(localized: "Edit project…"), icon: .edit, attributes: live ? [] : .disabled) {
          onEditProject()
        })
      if project.isRepository {
        sec2.append(
          action(
            String(localized: "Worktree settings…"),
            icon: .gitFork,
            attributes: (!live || project.missing) ? .disabled : []
          ) {
            app.open(.projectWorktreeSettings(hostId: host.id, path: project.path))
          })
      }
    }
    let archived = item.archivedCount
    sec2.append(
      action(
        archived > 0 ? String(localized: "Show archived (\(archived))") : String(localized: "Show archived"),
        icon: .archive
      ) {
        app.open(
          .projectArchived(hostId: host.id, path: item.project?.path, repo: item.project?.isRepository == true))
      })
    if let m = inline(sec2) { sections.append(m) }

    if let project = item.project {
      var sec3: [UIMenuElement] = []
      if let session = item.panelSession {
        sec3.append(
          action(String(localized: "Files"), icon: SessionPanel.files.icon) {
            app.open(.sessionPanel(SessionRef(hostId: host.id, sessionId: session.id), .files))
          })
        sec3.append(
          action(String(localized: "Changes"), icon: SessionPanel.changes.icon) {
            app.open(.sessionPanel(SessionRef(hostId: host.id, sessionId: session.id), .changes))
          })
      }
      if host.terminalAllowed {
        sec3.append(
          action(
            String(localized: "Open in terminal"),
            icon: .terminal,
            attributes: (!live || project.missing) ? .disabled : []
          ) {
            app.open(.projectTerminal(hostId: host.id, path: project.path, repo: project.isRepository))
          })
      }
      if let m = inline(sec3) { sections.append(m) }

      let sec4: [UIMenuElement] = [
        action(String(localized: "Archive project…"), icon: .archive, attributes: live ? [] : .disabled) {
          onRequestArchive()
        },
        action(
          String(localized: "Remove project…"),
          icon: .trash,
          attributes: live ? .destructive : [.destructive, .disabled]
        ) {
          onRequestRemove()
        },
      ]
      if let m = inline(sec4) { sections.append(m) }
    }

    return UIMenu(children: sections)
  }

  // MARK: - Session menu (matches HomeSessionMenu)

  static func sessionMenu(
    host: HostModel,
    summary: SessionSummary,
    hasKids: Bool,
    splitCanDockColumns: Bool,
    rename: @escaping @MainActor () -> Void,
    archive: @escaping @MainActor (_ subSessions: Bool) -> Void,
    delete: @escaping @MainActor () -> Void,
    app: AppModel
  ) -> UIMenu {
    var sections: [UIMenuElement] = []

    if summary.isBotWork, let botRef = summary.bot, let resolved = app.resolveBot(for: botRef, fallbackHost: host) {
      if let m = inline([
        action(String(localized: "Open Bot chat"), icon: .bot) {
          app.open(BotRef(hostId: resolved.host.id, botId: resolved.bot.id))
        }
      ]) {
        sections.append(m)
      }
    }

    if summary.working {
      if let m = inline([
        action(String(localized: "Stop"), icon: .stop) { host.stop(summary.id) }
      ]) {
        sections.append(m)
      }
    }

    var sec1: [UIMenuElement] = []
    if summary.parentId == nil && !summary.isBotWork {
      sec1.append(
        pinElement(
          target: PinPickerTarget(subject: .session(host, summary)), disabled: !host.state.isConnected, app: app))
    }
    let unread = summary.attention == .unread
    sec1.append(
      action(
        unread ? String(localized: "Mark as read") : String(localized: "Mark as unread"),
        icon: unread ? .circle : .inbox
      ) {
        host.markUnread(summary.id, !unread)
      })
    if let follow = followElement(subject: .session(hostId: host.id, sessionId: summary.id)) {
      sec1.append(follow)
    }
    if !summary.isBotWork {
      sec1.append(action(String(localized: "Rename…"), icon: .edit) { rename() })
    }
    if let muted = NotificationsModel.shared.states[host.id]?.choices.muted.contains(summary.id) {
      sec1.append(
        action(
          muted ? String(localized: "Unmute notifications") : String(localized: "Mute notifications"),
          icon: muted ? .bell : .bellOff
        ) {
          Task { try? await NotificationsModel.shared.setMuted(!muted, session: summary.id, on: host) }
        })
    }
    if let m = inline(sec1) { sections.append(m) }

    var sec2: [UIMenuElement] = [
      action(String(localized: "Fork"), icon: .gitFork) {
        Task {
          if let id = await host.fork(summary.id) {
            app.open(SessionRef(hostId: host.id, sessionId: id), regular: splitCanDockColumns)
          }
        }
      }
    ]
    if !summary.isBotWork {
      sec2.append(
        action(String(localized: "New sub-session"), icon: .subsession) {
          app.open(.newSubSession(SessionRef(hostId: host.id, sessionId: summary.id)))
        })
    }
    if let m = inline(sec2) { sections.append(m) }

    let pr = summary.pr.flatMap { pr in URL(string: pr.url).map { (pr.number, $0) } }
    let resume = ResumeCommand.of(summary)
    let started = summary.prepared == nil
    var sec3: [UIMenuElement] = []
    if let (number, url) = pr {
      sec3.append(
        action(String(localized: "Pull request #\(String(number))"), icon: .pr) {
          UIApplication.shared.open(url)
        })
    }
    if let resume {
      sec3.append(
        action(String(localized: "Copy resume command"), icon: .terminal) {
          UIPasteboard.general.string = resume
        })
    }
    if started {
      sec3.append(
        action(String(localized: "Copy session ID"), icon: .copy) {
          app.copySessionID(summary.copyableID)
        })
    }
    if let m = inline(sec3) { sections.append(m) }

    var sec4: [UIMenuElement] = []
    if summary.parentId == nil {
      if hasKids {
        sec4.append(action(String(localized: "Archive all"), icon: .archive) { archive(true) })
        sec4.append(action(String(localized: "Archive only this session"), icon: .doc) { archive(false) })
      } else {
        sec4.append(action(String(localized: "Archive"), icon: .archive) { archive(true) })
      }
    }
    sec4.append(action(String(localized: "Delete…"), icon: .trash, attributes: .destructive) { delete() })
    if let m = inline(sec4) { sections.append(m) }

    return UIMenu(children: sections)
  }

  // MARK: - Task menu (matches HomeTaskRow)

  static func taskMenu(
    host: HostModel,
    task: TaskSummary,
    toggleUnread: @escaping @MainActor () -> Void,
    archive: @escaping @MainActor () -> Void,
    delete: @escaping @MainActor () -> Void,
    app: AppModel
  ) -> UIMenu {
    let ended = task.status != .running
    var sections: [UIMenuElement] = []

    var sec1: [UIMenuElement] = [
      pinElement(target: PinPickerTarget(subject: .task(host, task)), disabled: !host.state.isConnected, app: app),
      action(
        task.unread ? String(localized: "Mark as read") : String(localized: "Mark as unread"),
        icon: task.unread ? .circle : .dot
      ) {
        toggleUnread()
      },
    ]
    if !ended, let follow = followElement(subject: .task(hostId: host.id, taskId: task.id)) {
      sec1.append(follow)
    }
    if let m = inline(sec1) { sections.append(m) }

    if ended {
      let sec2: [UIMenuElement] = [
        action(
          String(localized: "Archive"),
          icon: .archive,
          attributes: host.state.isConnected ? [] : .disabled
        ) {
          archive()
        },
        action(String(localized: "Delete…"), icon: .trash, attributes: .destructive) {
          delete()
        },
      ]
      if let m = inline(sec2) { sections.append(m) }
    }

    return UIMenu(children: sections)
  }

  // MARK: - Bot work stack menu (matches BotWorkMenu)

  static func botWorkMenu(row: HomeRow, host: HostModel, app: AppModel) -> UIMenu {
    let live = host.state.isConnected
    var sections: [UIMenuElement] = []

    if let ref = row.botRef, let found = app.resolveBot(for: ref, fallbackHost: host) {
      if let m = inline([
        action(String(localized: "Open Bot chat"), icon: .bot) {
          app.open(BotRef(hostId: found.host.id, botId: found.bot.id))
        }
      ]) {
        sections.append(m)
      }
    }

    var sec2: [UIMenuElement] = [
      action(
        String(localized: "Mark all as read"),
        icon: .checkDouble,
        attributes: row.unread.isEmpty ? .disabled : []
      ) {
        for summary in row.unread { host.markUnread(summary.id, false) }
      }
    ]
    let finished = row.finished(in: app)
    if !finished.isEmpty {
      sec2.append(
        action(
          String(localized: "Archive \(finished.count) finished"),
          icon: .archive,
          attributes: live ? [] : .disabled
        ) {
          app.archive(host, finished)
        })
    }
    if let m = inline(sec2) { sections.append(m) }

    let shown = row.nodes.compactMap(\.session).filter { $0.bot?.visibility == .project }.map(\.id)
    if !shown.isEmpty {
      if let m = inline([
        action(
          String(localized: "Move all back to Bot private"),
          icon: .lock,
          attributes: live ? [] : .disabled
        ) {
          app.keepWithBot(shown, on: host)
        }
      ]) {
        sections.append(m)
      }
    }

    return UIMenu(children: sections)
  }
}

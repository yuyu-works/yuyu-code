import SwiftUI
import YuyuKit

enum BotChatsPage: String, Identifiable {
  case chats, archived
  var id: String { rawValue }
}

struct BotChatsDrawer: View {
  let host: HostModel
  let botId: String
  let start: (() -> Void)?
  let open: (String) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.putAway) private var putAway
  @State private var actions = BotChatActions()
  @State private var page: BotChatsPage
  @State private var query = ""
  @State private var selecting = false
  @State private var chosen: Set<String> = []
  @State private var deleting: [BotChat]?

  init(
    host: HostModel, botId: String, page: BotChatsPage = .chats, start: (() -> Void)? = nil,
    open: @escaping (String) -> Void
  ) {
    self.host = host
    self.botId = botId
    self.start = start
    self.open = open
    _page = State(initialValue: page)
    #if DEBUG
      if botId == "b-many" {
        if BotsGallery.show == "archived" { _page = State(initialValue: .archived) }
        if BotsGallery.show == "pick" {
          _selecting = State(initialValue: true)
          _chosen = State(initialValue: Set([6, 9, 12, 13].map { "c-many-\($0)" }))
        }
      }
    #endif
  }

  private var online: Bool { host.state.isConnected }

  var body: some View {
    VStack(spacing: 0) {
      if let bot = host.bot(botId) {
        list(HostBot(host: host, bot: bot))
      } else {
        DrawerBar(title: Text("Chats"))
        ContentUnavailableView("Bot not found", image: .bot)
      }
    }
    .modifier(BotChatAlerts(actions: actions))
    .overlay(alignment: .bottom) {
      // The drawer covers the window's toast. Use its existing timer and action here as well.
      if let toast = app.toast {
        ToastPill(
          text: Text(verbatim: toast.message), actionTitle: toast.action.map { Text(verbatim: $0) } ?? Text("Undo")
        ) {
          toast.undo()
          app.toast = nil
        }
        .padding(.bottom, selecting ? 74 : 12)
      }
    }
    .drawerHeight(.full)
  }

  private func list(_ item: HostBot) -> some View {
    let list = BotChatList(item.bot, on: host)
    let archived = item.bot.allChats.filter(\.archived).sorted { $0.updatedAt > $1.updatedAt }
    let all = page == .chats ? list.chats : archived
    let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let shown =
      words.isEmpty
      ? all
      : all.filter { chat in
        chat.shownTitle(in: item.bot, on: host).localizedCaseInsensitiveContains(words)
          || (chat.id == list.mainId && String(localized: "Main chat").localizedCaseInsensitiveContains(words))
      }
    let picked = shown.filter { chosen.contains($0.id) }
    return VStack(spacing: 0) {
      bar(item.bot.name, chats: shown, count: picked.count)
      if !selecting {
        VStack(spacing: 10) {
          if !archived.isEmpty {
            Segmented(selection: $page, options: [.chats, .archived], track: Palette.selected, height: 36) { tab in
              if tab == .chats {
                Text("Chats \(list.chats.count)", tableName: "Yuyu")
              } else {
                Text("Archived \(archived.count)", tableName: "Yuyu")
              }
            }
          }
          SearchField(prompt: Text("Search chats"), text: $query, raised: true)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 4)
      }
      Form {
        Section {
          if page == .chats && !selecting { newChat(item).formRowInsets(insets) }
          ForEach(shown) { chat in
            row(BotChatTarget(item: item, chat: chat), main: chat.id == list.mainId)
              .formRowInsets(insets)
              .alignmentGuide(.listRowSeparatorLeading) { _ in 31 }
          }
          if shown.isEmpty && !words.isEmpty {
            ContentUnavailableView.search(text: words).formBareRow()
          }
        } footer: {
          if page == .archived {
            FormFootnoteMark { Text("What was learned in them stays in the shared memory.") }
          }
        }
      }
      .deskForm()
      .scrollDismissesKeyboard(.interactively)
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if selecting { controls(picked, of: item) }
      }
    }
    .onChange(of: archived.isEmpty && !actions.busy, initial: true) { _, empty in
      if empty && page == .archived {
        page = .chats
        finish([])
      }
    }
    .onChange(of: shown.map(\.id)) { _, ids in
      if !actions.busy { chosen.formIntersection(ids) }
    }
    .alert(
      Text("Delete \(deleting?.count ?? 0) chats?", tableName: "Yuyu"),
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting
    ) { targets in
      Button("Delete permanently", role: .destructive) { perform(.delete, targets, of: item) }.disabled(!online)
      if targets.first?.archived == false {
        Button("Archive instead") { perform(.archive, targets, of: item) }.disabled(!online)
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("They are deleted from the computer with everything in them. This cannot be undone.")
    }
  }

  private var insets: EdgeInsets { EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14) }

  private func bar(_ name: String, chats: [BotChat], count: Int) -> some View {
    let whole = count == chats.count && count > 0
    let title = selecting ? Text("\(count) chats selected", tableName: "Yuyu") : Text("\(name)’s chats")
    return DrawerBar(title: title) {
      GlassButton {
        if selecting {
          chosen = whole ? [] : Set(chats.map(\.id))
        } else {
          selecting = true
        }
      } label: {
        Group {
          if !selecting { Text("Select") } else if whole { Text("Select none") } else { Text("Select all") }
        }
        .font(Typography.scaled(16, .medium, relativeTo: .callout))
        .lineLimit(1).minimumScaleFactor(0.75)
        .padding(.horizontal, 16).frame(minHeight: 44)
      }
      .disabled(!online || chats.isEmpty || actions.busy)
    }
    .environment(
      \.putAway,
      {
        if selecting { finish([]) } else { putAway() }
      }
    )
    .disabled(actions.busy)
  }

  private func newChat(_ item: HostBot) -> some View {
    Button {
      putAway()
      if let start { start() } else { Task { await item.startNewChat(in: app) } }
    } label: {
      HStack(spacing: 11) {
        Image(icon: .newSession).font(Typography.icon(17)).frame(width: 20)
        Text("New chat").font(Typography.scaled(16, .medium, relativeTo: .callout))
      }
      .foregroundStyle(Palette.primaryInk)
      .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!online || actions.busy)
  }

  @ViewBuilder private func row(_ target: BotChatTarget, main: Bool) -> some View {
    if selecting {
      let id = target.chat.id
      let on = chosen.contains(id)
      Button {
        if on { chosen.remove(id) } else { chosen.insert(id) }
      } label: {
        HStack(spacing: 11) {
          ZStack {
            if on {
              Circle().fill(Palette.control)
              Image(icon: .check).font(Typography.icon(13, .bold)).foregroundStyle(.white)
            } else {
              Circle().strokeBorder(Palette.faint, lineWidth: 1.4)
            }
          }
          .frame(width: 22, height: 22).accessibilityHidden(true)
          BotChatRowLabel(target: target, main: main, showsIcon: false)
        }
        .frame(minHeight: 48).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(on ? .isSelected : [])
      .disabled(actions.busy)
    } else if target.chat.archived {
      archivedRow(target)
    } else {
      openButton(target, main: main)
        .modifier(BotChatRowActions(target: target, actions: actions))
    }
  }

  private func openButton(_ target: BotChatTarget, main: Bool) -> some View {
    Button {
      putAway()
      open(target.chat.id)
    } label: {
      BotChatRowLabel(target: target, main: main, spacing: 11)
        .frame(minHeight: 48).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
  }

  private func archivedRow(_ target: BotChatTarget) -> some View {
    HStack(spacing: 10) {
      openButton(target, main: false)
      Button("Restore") { actions.restore(target) }
        .buttonStyle(.secondary(.small))
        .disabled(!online || actions.busy)
    }
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if online && !actions.busy {
        SwipeButton(title: Text("Delete"), icon: .trash, color: Palette.dangerStrong) { actions.deleting = target }
      }
    }
    .contextMenu {
      Button {
        actions.restore(target)
      } label: {
        Label("Restore", image: .undo)
      }
      .disabled(!online || actions.busy)
      Button(role: .destructive) {
        actions.deleting = target
      } label: {
        Label("Delete…", image: .trash)
      }
      .destructiveMenuIcon()
      .disabled(!online || actions.busy)
    }
    .accessibilityAction(named: Text("Delete…")) {
      if online && !actions.busy { actions.deleting = target }
    }
  }

  private func controls(_ picked: [BotChat], of item: HostBot) -> some View {
    let canRemove = picked.contains { BotChatTarget(item: item, chat: $0).canRemove }
    return HStack(spacing: 0) {
      if page == .chats {
        control("Mark as read", icon: .checkDouble) { perform(.read, picked, of: item) }
          .disabled(!picked.contains { $0.sessionId?.isEmpty == false })
        control("Archive", icon: .archiveBox) { perform(.archive, picked, of: item) }
          .disabled(!canRemove)
      } else {
        control("Restore", icon: .undo) { perform(.restore, picked, of: item) }
      }
      control("Delete", icon: .trash, danger: true) { deleting = picked }
        .disabled(!canRemove)
    }
    .disabled(picked.isEmpty || !online || actions.busy)
    .frame(minHeight: 58)
    .yuyuGlass(in: Capsule(), fallback: .tray)
    .padding(.horizontal, 21)
    .padding(.bottom, 8)
  }

  private func control(
    _ title: LocalizedStringKey, icon: ImageResource, danger: Bool = false, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 7) {
          Image(icon: icon).font(Typography.icon(18))
          Text(title).font(Typography.scaled(15, .medium, relativeTo: .subheadline))
        }.fixedSize()
        Image(icon: icon).font(Typography.icon(20))
      }
      .foregroundStyle(danger ? Palette.dangerStrong : Palette.ink)
      .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(title))
  }

  private func perform(_ operation: BotChatActions.Batch, _ chats: [BotChat], of item: HostBot) {
    actions.perform(operation, on: chats, of: item, in: app, finished: finish)
  }

  private func finish(_ failed: Set<String>) {
    chosen = failed
    selecting = !failed.isEmpty
  }
}

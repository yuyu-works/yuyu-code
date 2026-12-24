import SwiftUI
import YuyuKit

/// Share to Kettu: what was shared, a note, and where it goes: a new session on a computer, in a
/// project, with an agent, or a recent session. Offline computers are left out and named under
/// the list.
struct ShareView: View {
  @Bindable var model: ShareModel
  let close: (_ saved: Bool) -> Void
  /// The Bot the share waits for now, said for a moment before the page closes.
  @State private var queuedFor: ShareChoices.Bot?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    NavigationStack {
      Group {
        if model.choices.hosts.isEmpty && !model.hasBots {
          ContentUnavailableView {
            Text(model.offline.isEmpty ? "No computer yet" : "No computer is online")
          } description: {
            Text(
              model.offline.isEmpty
                ? "Open Kettu and add a computer first, then share to one of its sessions."
                : "Kettu can add this once one of your computers is online.")
          }
        } else {
          form
        }
      }
      .background(Palette.desk)
      .navigationTitle(Text(verbatim: YuyuBrand.shownName))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { close(false) }
            .foregroundStyle(Palette.ink)
        }
        if model.selectedBot == nil {
          ToolbarItem(placement: .confirmationAction) {
            Button {
              save(.draft)
            } label: {
              if model.saving {
                ProgressView()
              } else {
                Text("Add to draft")
              }
            }
            .foregroundStyle(model.canSave ? Palette.primaryInk : Palette.faint)
            .disabled(!model.canSave)
          }
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if model.selectedBot != nil {
          botActionBar
        }
      }
      .alert(
        "Couldn't add this", isPresented: Binding(get: { model.failure != nil }, set: { _ in model.failure = nil })
      ) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(model.failure ?? "")
      }
    }
    .tint(Palette.control)
    .allowsHitTesting(queuedFor == nil)
    .accessibilityHidden(queuedFor != nil)
    .overlay {
      if let queuedFor {
        ShareQueuedNote(bot: queuedFor).transition(.opacity)
      }
    }
  }

  private var form: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if model.hasBots {
          botTargetStrip
        }
        SharedPreview(model: model)
          .padding(.leading, 10)
          .padding(.trailing, 12)
          .padding(.vertical, 9)
          .raised(.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
          .padding(.horizontal, 16)
          .padding(.top, model.hasBots ? 10 : 4)
        ForEach(model.tooLarge, id: \.self) { name in
          ShareFooter(text: Text("\(name) is larger than 20 MB, so it stays out."))
        }
        TextField(
          model.selectedBot != nil
            ? String(localized: "Tell it what you need…", table: "Yuyu")
            : String(localized: "Add a note…"),
          text: $model.note,
          axis: .vertical
        )
        .font(.system(size: 16))
        .foregroundStyle(Palette.ink)
        .lineLimit(1...6)
        .padding(.horizontal, 12)
        .padding(.vertical, 13)
        .frame(minHeight: 48, alignment: .leading)
        .raised(.control, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, 16)
        .padding(.top, 10)
        if let selectedBot = model.selectedBot, selectedBot.offline {
          offlineBotNotice(bot: selectedBot)
            .padding(.horizontal, 16)
            .padding(.top, 12)
        }
        if model.hasAssistant {
          moreDestinationsSection
        } else {
          sessionDestinations
          ShareFooter(text: footer)
        }
      }
      .padding(.bottom, 24)
    }
    .scrollDismissesKeyboard(.immediately)
    .buttonStyle(.plain)
  }

  private var botTargetStrip: some View {
    VStack(alignment: .leading, spacing: 8) {
      ShareGroupHeader(text: Text("Hand off to", tableName: "Yuyu"))
        .padding(.top, -12)
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(model.bots, id: \.selectionKey) { bot in
            let selected = model.selectedBot?.selectionKey == bot.selectionKey
            Button {
              model.selectBot(bot)
            } label: {
              ShareBotChip(bot: bot, selected: selected)
            }
            .accessibilityAddTraits(selected ? .isSelected : [])
          }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 2)
      }
      if let selectedBot = model.selectedBot {
        let hint: String =
          selectedBot.isPersonal
          ? String(localized: "Your Personal Assistant hands it to the right Bot or does it itself.", table: "Yuyu")
          : String(localized: "\(selectedBot.name) will handle this directly in its chat.", table: "Yuyu")
        Text(verbatim: hint)
          .font(.footnote)
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, 32)
      }
    }
    .padding(.top, 4)
  }

  private func offlineBotNotice(bot: ShareChoices.Bot) -> some View {
    let hostName = bot.hostName.isEmpty ? YuyuBrand.shownName : bot.hostName
    return HStack(alignment: .top, spacing: 10) {
      Image(icon: .wifiOff)
        .font(.system(size: 16, weight: .medium))
        .foregroundStyle(Palette.warning)
        .padding(.top, 1)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text("\(hostName) is offline", tableName: "Yuyu")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(Palette.ink)
        Text("It will send next time you open Yuyu Code when it is online.", tableName: "Yuyu")
          .font(.footnote)
          .foregroundStyle(Palette.ink2)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 13)
    .padding(.vertical, 11)
    .background(Palette.warningTint, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(Palette.warning.opacity(0.35), lineWidth: 0.7)
    }
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder
  private var moreDestinationsSection: some View {
    if model.canStartSession || !model.choices.sessions.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Button {
          withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) {
            model.showMoreDestinations.toggle()
          }
        } label: {
          HStack(spacing: 6) {
            Text("More destinations", tableName: "Yuyu")
              .font(.subheadline.weight(.medium))
              .foregroundStyle(Palette.ink3)
            Spacer(minLength: 8)
            Image(icon: model.showMoreDestinations ? .chevronDown : .chevronRight)
              .font(.system(size: 12, weight: .semibold))
              .foregroundStyle(Palette.faint)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 32)
          .padding(.vertical, 12)
          .contentShape(Rectangle())
        }
        .accessibilityValue(
          model.showMoreDestinations ? Text("Expanded", tableName: "Yuyu") : Text("Collapsed", tableName: "Yuyu")
        )
        .padding(.top, 10)
        if model.showMoreDestinations {
          sessionDestinations
          ShareFooter(text: footer)
        }
      }
    }
  }

  @ViewBuilder
  private var sessionDestinations: some View {
    if model.canStartSession {
      ShareGroupHeader(text: Text("Start a new session"))
      NewSessionGroup(model: model)
    }
    if !model.choices.sessions.isEmpty {
      ShareGroupHeader(text: Text("Or add it to a recent session"))
      VStack(spacing: 0) {
        ForEach(Array(model.choices.sessions.enumerated()), id: \.element.id) { index, session in
          Button {
            model.selectSession(session)
          } label: {
            SessionChoiceRow(
              session: session, host: model.choices.host(session.hostId),
              checked: model.selectedBot == nil && model.session == session)
          }
          .shareSeparator(index > 0, leading: 46)
        }
      }
      .shareGroup()
    }
  }

  private var botActionBar: some View {
    VStack(spacing: 0) {
      Rectangle().fill(Palette.line).frame(height: 0.5)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) {
          draftActionButton
          handOffActionButton
        }
        VStack(spacing: 8) {
          handOffActionButton
          draftActionButton
        }
      }
      .padding(.horizontal, 16)
      .padding(.top, 12)
      .padding(.bottom, 12)
    }
    .background(Palette.desk)
  }

  private var draftActionButton: some View {
    Button {
      save(.draft)
    } label: {
      Group {
        if model.savingAction == .draft {
          ProgressView().controlSize(.small)
        } else {
          Text("Save as draft", tableName: "Yuyu")
            .lineLimit(1)
        }
      }
      .font(.body.weight(.medium))
      .foregroundStyle(model.canSave ? Palette.ink : Palette.faint)
      .frame(maxWidth: .infinity, minHeight: 46)
      .padding(.horizontal, 14)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(Palette.lineStrong, lineWidth: 0.8)
      }
    }
    .buttonStyle(.plain)
    .disabled(!model.canSave)
  }

  private var handOffActionButton: some View {
    Button {
      save(.sendNow)
    } label: {
      Group {
        if model.savingAction == .sendNow {
          ProgressView().controlSize(.small).loadingInk(Palette.onFill)
        } else {
          Text("Hand off", tableName: "Yuyu")
            .lineLimit(1)
        }
      }
      .font(.body.weight(.semibold))
      .foregroundStyle(Palette.onFill)
      .frame(maxWidth: .infinity, minHeight: 46)
      .padding(.horizontal, 14)
      .background(
        model.canSave ? Palette.inkFill : Palette.inkFill.opacity(0.4),
        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
      )
    }
    .buttonStyle(.plain)
    .disabled(!model.canSave)
  }

  /// The computers left out, then where the share lands.
  private var footer: Text {
    let lands = Text("Kettu puts this in the session's draft; you send it from there.")
    let names = model.offline.map(\.info.displayName)
    guard let first = names.first else { return lands }
    let left =
      names.count == 1
      ? Text("\(first) is offline, so it isn't listed.")
      : Text("\(names.formatted(.list(type: .and))) are offline, so they aren't listed.")
    return Text("\(left) \(lands)")
  }

  private func save(_ action: PendingShare.Action) {
    let bot = action == .sendNow ? model.selectedBot : nil
    Task {
      guard await model.save(action: action) else { return }
      if let bot {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { queuedFor = bot }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        let spoken = UIAccessibility.isVoiceOverRunning
        if spoken { AccessibilityNotification.Announcement(ShareQueuedNote.spoken(bot)).post() }
        try? await Task.sleep(for: .seconds(spoken ? 4 : 2))
      }
      close(true)
    }
  }
}

/// Says that the share is kept for a Bot, and when it goes out: only the app can send it.
private struct ShareQueuedNote: View {
  let bot: ShareChoices.Bot

  private static func title(_ bot: ShareChoices.Bot) -> String {
    String(localized: "Queued for \(bot.name)", table: "Yuyu")
  }

  private static func detail(_ bot: ShareChoices.Bot) -> String {
    bot.offline
      ? String(localized: "It will send next time you open Yuyu Code when it is online.", table: "Yuyu")
      : String(localized: "It will send next time you open Yuyu Code.", table: "Yuyu")
  }

  static func spoken(_ bot: ShareChoices.Bot) -> String { "\(title(bot)). \(detail(bot))" }

  var body: some View {
    VStack(spacing: 6) {
      Image(icon: .check)
        .font(.system(size: 22, weight: .semibold))
        .foregroundStyle(Palette.success)
        .padding(.bottom, 4)
        .accessibilityHidden(true)
      Text(verbatim: Self.title(bot))
        .font(.headline)
        .foregroundStyle(Palette.ink)
      Text(verbatim: Self.detail(bot))
        .font(.subheadline)
        .foregroundStyle(Palette.ink2)
    }
    .multilineTextAlignment(.center)
    .padding(.horizontal, 22)
    .padding(.vertical, 20)
    .frame(maxWidth: 290)
    .raised(.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Palette.desk.opacity(0.8))
    .accessibilityElement(children: .combine)
  }
}

/// New session, then where it starts, each picked from a menu as a Settings row is.
private struct NewSessionGroup: View {
  @Bindable var model: ShareModel

  var body: some View {
    VStack(spacing: 0) {
      Button {
        model.selectNewSession()
      } label: {
        HStack(spacing: 12) {
          ShareRadio(on: model.selectedBot == nil && model.session == nil)
          Text("New session").font(.system(size: 16)).foregroundStyle(Palette.ink)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .contentShape(Rectangle())
      }
      .accessibilityAddTraits(model.selectedBot == nil && model.session == nil ? .isSelected : [])
      if let host = model.host {
        PickRow(title: "Computer") {
          Picker(
            "Computer",
            selection: Binding(
              get: { model.hostId },
              set: { next in
                model.selectNewSession()
                model.hostId = next
              }
            )
          ) {
            ForEach(model.choices.hosts.filter { !$0.projects.isEmpty }) { host in
              Text(verbatim: host.info.displayName).tag(Optional(host.id))
            }
          }
        } value: {
          HostIcon(host.info, size: 13)
          Text(verbatim: host.info.displayName)
        }
        let selectedProject = host.projects.first { $0.path == model.projectPath }
        PickRow(title: "Project") {
          Picker(
            "Project",
            selection: Binding(
              get: { model.projectPath },
              set: { next in
                model.selectNewSession()
                model.projectPath = next
              }
            )
          ) {
            ForEach(host.projects) { project in
              switch project.icon {
              case nil:
                Text(verbatim: project.name).tag(Optional(project.path))
              case .icon(let builtIn, _):
                Label {
                  Text(verbatim: project.name)
                } icon: {
                  Image(icon: builtIn.imageResource)
                }
                .tag(Optional(project.path))
              case .emoji(let emoji):
                Text(verbatim: "\(emoji) \(project.name)").tag(Optional(project.path))
              case .image(let value, let dataUrl):
                if let dataUrl,
                  let rendered = ProjectIconImageCache.menuImage(value: value, dataUrl: dataUrl, size: 18)
                {
                  Label {
                    Text(verbatim: project.name)
                  } icon: {
                    Image(uiImage: rendered)
                  }
                  .tag(Optional(project.path))
                } else {
                  Text(verbatim: project.name).tag(Optional(project.path))
                }
              }
            }
          }
        } value: {
          ProjectIconMark(
            icon: selectedProject?.icon,
            size: 15,
            fallback: .line(Palette.folder),
            defaultIconTint: Palette.iconInk,
            dynamicType: false
          )
          Text(verbatim: selectedProject?.name ?? "")
        }
        if let agents = host.agents, !agents.isEmpty {
          PickRow(title: "Agent") {
            Picker(
              "Agent",
              selection: Binding(
                get: { model.agentId },
                set: { next in
                  model.selectNewSession()
                  model.agentId = next
                }
              )
            ) {
              ForEach(agents) { agent in
                Text(verbatim: agent.name).tag(Optional(agent.id))
              }
            }
          } value: {
            if let agent = agents.first(where: { $0.id == model.agentId }) {
              AgentMark(agent.id, size: 14)
              Text(verbatim: agent.name)
            }
          }
        }
      }
    }
    .shareGroup()
  }
}

/// A row under New session: its name, and the value that opens a menu of the others.
private struct PickRow<Choices: View, Value: View>: View {
  let title: LocalizedStringKey
  @ViewBuilder let choices: Choices
  @ViewBuilder let value: Value

  var body: some View {
    Menu {
      choices
    } label: {
      HStack(spacing: 12) {
        Text(title).font(.system(size: 15)).foregroundStyle(Palette.ink2)
        Spacer(minLength: 8)
        HStack(spacing: 5) { value }
          .font(.system(size: 15))
          .foregroundStyle(Palette.ink2)
          .lineLimit(1)
        Image(icon: .upDown).font(.system(size: 15)).foregroundStyle(Palette.faint).padding(.leading, -4)
      }
      .padding(.leading, 48)
      .padding(.trailing, 14)
      .frame(minHeight: 46)
      .contentShape(Rectangle())
    }
    .shareSeparator(true, leading: 48)
  }
}

/// The kit's radio: a ring, or the blue disc with a white dot.
private struct ShareRadio: View {
  let on: Bool

  var body: some View {
    ZStack {
      if on {
        Circle().fill(Palette.control)
        Circle().fill(.white).frame(width: 8, height: 8)
      } else {
        Circle().strokeBorder(Palette.lineStrong, lineWidth: 1.5)
      }
    }
    .frame(width: 20, height: 20)
    .accessibilityHidden(true)
  }
}

/// The first item shared, or how many there are.
private struct SharedPreview: View {
  let model: ShareModel

  var body: some View {
    HStack(spacing: 10) {
      tile
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(.system(size: 14.5, weight: .medium)).foregroundStyle(Palette.ink).lineLimit(1)
        if let subtitle {
          Text(subtitle).font(.system(size: 12.5)).foregroundStyle(Palette.ink3).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
  }

  private var tile: some View {
    let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
    return Color.clear
      .frame(width: 28, height: 28)
      .raised(.card, in: shape)
      .overlay {
        if let thumbnail = model.thumbnail {
          Image(uiImage: thumbnail).resizable().scaledToFill().clipShape(shape)
        } else if model.loading {
          ProgressView().controlSize(.small)
        } else {
          Image(icon: icon).font(.system(size: 16)).accessibilityHidden(true).foregroundStyle(Palette.iconInk)
        }
      }
  }

  private var icon: ImageResource {
    switch model.items.first {
    case .link: .link
    case .text: .text
    case .image: .image
    case .file, nil: .file
    }
  }

  private var title: String {
    if model.loading { return String(localized: "Reading what you shared…") }
    switch model.items.count {
    case 0: return String(localized: "Nothing Kettu can add")
    case 1: return model.items[0].title
    default: return String(localized: "\(model.items.count) items")
    }
  }

  private var subtitle: String? {
    guard !model.loading, let first = model.items.first else { return nil }
    if model.items.count > 1 { return model.items.map(\.title).joined(separator: ", ") }
    switch first {
    case .link(let url, let title):
      return title == nil ? nil : [url.host(), url.path()].compactMap(\.self).joined().trimmingCharacters(in: ["/"])
    case .text: return String(localized: "Text")
    case .image: return String(localized: "Image")
    case .file(let url):
      let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
      return Int64(size).formatted(.byteCount(style: .file))
    }
  }
}

private struct SessionChoiceRow: View {
  let session: ShareChoices.Session
  let host: ShareChoices.Host?
  let checked: Bool

  var body: some View {
    HStack(spacing: 12) {
      ShareRadio(on: checked)
      VStack(alignment: .leading, spacing: 1) {
        Text(session.title ?? String(localized: "New session")).font(.system(size: 16)).foregroundStyle(Palette.ink)
          .lineLimit(1)
        HStack(spacing: 5) {
          AgentMark(session.agentId, size: 12)
          Text(subtitle).lineLimit(1)
        }
        .font(.system(size: 13))
        .foregroundStyle(Palette.ink3)
      }
      Spacer(minLength: 8)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 9)
    .frame(minHeight: 50)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(checked ? .isSelected : [])
  }

  private var subtitle: String {
    let status = session.waiting ? String(localized: "Waiting for you") : nil
    return [session.projectName, host.map(\.info.displayName), status].compactMap { $0 }.joined(separator: " · ")
  }
}

extension View {
  /// The kit's `.group`: a white card on the sheet's gray, 16 pt from the edges.
  fileprivate func shareGroup() -> some View {
    let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
    return clipShape(shape).raised(.card, in: shape).padding(.horizontal, 16)
  }

  fileprivate func shareSeparator(_ shown: Bool, leading: CGFloat) -> some View {
    overlay(alignment: .top) {
      if shown { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, leading) }
    }
  }
}

/// A group's title (`.group-h`).
private struct ShareGroupHeader: View {
  let text: Text

  var body: some View {
    text
      .font(.system(size: 13.5, weight: .medium))
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 32)
      .padding(.top, 22)
      .padding(.bottom, 8)
      .accessibilityAddTraits(.isHeader)
  }
}

/// A quiet line under a group (`.group-f`).
private struct ShareFooter: View {
  let text: Text

  var body: some View {
    text
      .font(.system(size: 13))
      .lineSpacing(2)
      .foregroundStyle(Palette.ink3)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 32)
      .padding(.top, 8)
  }
}

extension HostInfo {
  /// "Lin's Mac mini" for a teammate's host.
  var displayName: String {
    sharedBy.map { String(localized: "\($0)'s \(name)") } ?? name
  }
}

/// Compact selectable chip for a Bot destination in the Share Sheet.
private struct ShareBotChip: View {
  let bot: ShareChoices.Bot
  let selected: Bool

  var body: some View {
    HStack(spacing: 8) {
      ShareBotAvatarTile(avatar: bot.avatar, name: bot.name, offline: bot.offline)
      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 5) {
          Text(verbatim: bot.name)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          if bot.isPersonal {
            Text("Assistant", tableName: "Yuyu")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(Palette.primaryInk)
              .padding(.horizontal, 6)
              .padding(.vertical, 1.5)
              .background(Palette.primaryBg, in: Capsule())
          }
        }
        if bot.offline {
          Text("Offline", tableName: "Yuyu")
            .font(.caption2)
            .foregroundStyle(Palette.warning)
            .lineLimit(1)
        } else if !bot.hostName.isEmpty {
          Text(verbatim: bot.hostName)
            .font(.caption2)
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
      }
    }
    .padding(.leading, 8)
    .padding(.trailing, 12)
    .padding(.vertical, 8)
    .background(selected ? Palette.card : Palette.subtle, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(selected ? Palette.control : Palette.line, lineWidth: selected ? 1.5 : 0.7)
    }
    .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

/// Lightweight Bot avatar tile for the Share Extension (no network/disk image cache needed).
private struct ShareBotAvatarTile: View {
  let avatar: BotAvatar
  let name: String
  let offline: Bool

  private var palette: BotAvatarPalette {
    switch avatar {
    case .preset(_, let palette, _, _), .monogram(_, let palette): palette
    case .image: .slate
    case .pack(let pack): pack.palette ?? .slate
    }
  }

  private var initials: String {
    if case .monogram(let text, _) = avatar {
      let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty { return String(trimmed.prefix(2)).uppercased() }
    }
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.first.map { String($0).uppercased() } ?? "B"
  }

  private var tileBg: Color {
    switch palette {
    case .fox: Color(light: 0xFFF0E8, dark: 0x362219)
    case .slate: Color(light: 0xEFF1F5, dark: 0x252A32)
    case .sage: Color(light: 0xEAF4EE, dark: 0x1C2E24)
    case .indigo: Color(light: 0xEEF0FF, dark: 0x22253A)
    case .amber: Color(light: 0xFDF5E4, dark: 0x312819)
    case .rose: Color(light: 0xFDEEF2, dark: 0x361F27)
    case .cyan: Color(light: 0xE8F5F8, dark: 0x192D33)
    case .plum: Color(light: 0xF5EFFA, dark: 0x2C2136)
    }
  }

  private var tileInk: Color {
    switch palette {
    case .fox: Color(light: 0xC2410C, dark: 0xFF9A6C)
    case .slate: Color(light: 0x3B4656, dark: 0xC2CBD6)
    case .sage: Color(light: 0x266945, dark: 0x7FD4A0)
    case .indigo: Color(light: 0x3E47B8, dark: 0x9CA8FF)
    case .amber: Color(light: 0x8C5C00, dark: 0xEBBD62)
    case .rose: Color(light: 0xAB2E52, dark: 0xF08CA9)
    case .cyan: Color(light: 0x146375, dark: 0x72CFE0)
    case .plum: Color(light: 0x6B3D96, dark: 0xCCA2F0)
    }
  }

  var body: some View {
    ZStack {
      tileBg
      Text(verbatim: initials)
        .font(.system(size: 13, weight: .bold, design: .rounded))
        .foregroundStyle(tileInk)
    }
    .frame(width: 30, height: 30)
    .clipShape(RoundedRectangle(cornerRadius: 8.5, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 8.5, style: .continuous)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    }
    .saturation(offline ? 0.3 : 1)
    .opacity(offline ? 0.7 : 1)
    .overlay(alignment: .bottomTrailing) {
      if offline {
        Circle()
          .fill(Palette.warning)
          .frame(width: 8, height: 8)
          .padding(1.5)
          .background(Palette.card, in: Circle())
          .offset(x: 2, y: 2)
      }
    }
    .accessibilityHidden(true)
  }
}

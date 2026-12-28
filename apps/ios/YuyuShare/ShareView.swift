import LocalAuthentication
import SwiftUI
import UIKit
import YuyuKit

struct ShareView: View {
  let items: [NSExtensionItem]
  let close: (_ saved: Bool) -> Void
  @State private var model: ShareModel?
  @State private var closed = false
  @State private var inBackground = false
  @State private var request = UUID()

  var body: some View {
    ZStack {
      if let model, !model.accessExpired {
        ShareForm(model: model, close: finish)
      } else {
        Button("Cancel", role: .cancel) { finish(false) }
          .buttonStyle(ShareBarButton())
          .foregroundStyle(Palette.primaryInk)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Palette.app)
      }
    }
    .task(id: request) {
      let current = request
      guard !inBackground, !closed, model?.accessExpired != false,
        let access = await ShareSheetAccess.authorize(authenticate: authenticate),
        !Task.isCancelled, current == request, !inBackground, !closed, access.isValid
      else { return }
      if let model {
        model.renewAccess(access)
        return
      }
      let choices = AppGroup.container.flatMap { AppGroupFile.shareChoices(in: $0).read() }
      model = ShareModel(choices: choices ?? ShareChoices(hosts: [], sessions: []), access: access)
    }
    .task(id: model != nil) { [model] in await model?.load(items) }
    .onReceive(NotificationCenter.default.publisher(for: .NSExtensionHostDidEnterBackground)) { _ in
      inBackground = true
      model?.enterBackground()
    }
    .onReceive(NotificationCenter.default.publisher(for: .NSExtensionHostDidBecomeActive)) { _ in
      guard inBackground else { return }
      model?.enterForeground()
      inBackground = false
      request = UUID()
    }
    .onChange(of: model?.accessExpired) { _, expired in
      if expired == true && !inBackground { request = UUID() }
    }
  }

  private func authenticate() async -> Bool {
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return false }
    let reason = ShownLanguage.localized("Unlock Yuyu Code to share", table: "Yuyu")
    return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true
  }

  private func finish(_ saved: Bool) {
    guard !closed else { return }
    closed = true
    model?.discard()
    close(saved)
  }
}

/// Share to Kettu: what was shared, a note, and where it goes: a Bot, a new session in a project,
/// or a recent session. Offline computers are left out and named at the end.
private struct ShareForm: View {
  @Bindable var model: ShareModel
  let close: (_ saved: Bool) -> Void
  @State private var showsAll = false
  /// The Bot the share waits for now, said for a moment before the page closes.
  @State private var queuedFor: ShareChoices.Bot?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// How many projects show before the rest are asked for.
  private static let shownPlaces = 3

  var body: some View {
    VStack(spacing: 0) {
      header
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
    .background(Palette.app)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if model.selectedBot != nil {
        botActionBar
      }
    }
    .tint(Palette.control)
    .alert(
      "Couldn't add this", isPresented: Binding(get: { model.failure != nil }, set: { _ in model.failure = nil })
    ) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(model.failure ?? "")
    }
    .allowsHitTesting(queuedFor == nil)
    .accessibilityHidden(queuedFor != nil)
    .overlay {
      if let queuedFor {
        ShareQueuedNote(bot: queuedFor).transition(.opacity)
      }
    }
  }

  private var header: some View {
    ZStack {
      Text("Add to Kettu").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.ink)
        .accessibilityAddTraits(.isHeader)
      HStack {
        Button("Cancel") { close(false) }.font(.system(size: 17))
        Spacer(minLength: 0)
        if model.selectedBot == nil {
          if model.saving {
            ProgressView()
          } else {
            Button("Add") { save(.draft) }.font(.system(size: 17, weight: .semibold)).disabled(!model.canSave)
          }
        }
      }
      .foregroundStyle(Palette.primaryInk)
      .buttonStyle(ShareBarButton())
    }
    .frame(minHeight: 44)
    .padding(.horizontal, 20)
    .padding(.top, 14)
  }

  private var form: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        SharedPreview(model: model)
          .padding(10)
          .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
          .padding(.top, 8)
        if model.tooLarge.count == 1, let name = model.tooLarge.first {
          ShareWarningNote(text: Text("Skipped 1 item because it is larger than 20 MB (\(name))."))
        } else if model.tooLarge.count > 1 {
          ShareWarningNote(text: Text("Skipped \(model.tooLarge.count) items because they are larger than 20 MB."))
        }
        if model.skippedForLimit > 0 {
          ShareWarningNote(
            text: Text(
              "Skipped \(model.skippedForLimit) items because one message holds up to \(AttachmentLimits.count) attachments."
            ))
        }
        TextField(
          model.selectedBot != nil
            ? String(localized: "Tell it what you need…", table: "Yuyu")
            : String(localized: "Add a note…"),
          text: $model.note,
          axis: .vertical
        )
        .font(.system(size: 17))
        .foregroundStyle(Palette.ink)
        .lineLimit(1...6)
        .padding(.vertical, 14)
        .padding(.horizontal, 2)
        .frame(minHeight: 50, alignment: .leading)
        if let selectedBot = model.selectedBot, selectedBot.offline {
          offlineBotNotice(bot: selectedBot)
            .padding(.bottom, 10)
        }
        if model.hasBots {
          ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: 19) {
              ForEach(model.bots, id: \.selectionKey) { bot in
                BotChoiceTile(
                  bot: bot, face: model.faces.faces[bot.faceKey], chosen: model.target == .bot(bot)
                ) {
                  model.target = .bot(bot)
                }
              }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 6)
          }
          .scrollIndicators(.hidden)
          .padding(.horizontal, -20)
          if let selectedBot = model.selectedBot {
            let hint: String =
              selectedBot.isPersonal
              ? String(localized: "Your Personal Assistant hands it to the right Bot or does it itself.", table: "Yuyu")
              : String(localized: "\(selectedBot.name) will handle this directly in its chat.", table: "Yuyu")
            ShareNote(text: Text(verbatim: hint))
              .padding(.top, -4)
              .padding(.bottom, 4)
          }
          Rectangle().fill(Palette.line).frame(height: 0.5).padding(.top, 8)
        }
        if !model.places.isEmpty {
          ShareHead(text: Text("New session in"))
          ForEach(model.places.prefix(showsAll ? model.places.count : Self.shownPlaces)) { place in
            PlaceRow(model: model, place: place)
          }
          if !showsAll, model.places.count > Self.shownPlaces {
            Button {
              showsAll = true
            } label: {
              Text("All projects").font(.system(size: 16)).foregroundStyle(Palette.primaryInk)
                .padding(.leading, 34)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
          }
        }
        if !model.choices.sessions.isEmpty {
          ShareHead(text: Text("Or add to"))
          ForEach(model.choices.sessions) { session in
            ShareRow(
              title: session.title ?? String(localized: "New session"),
              detail: session.waiting
                ? "\(session.projectName) · \(String(localized: "Waiting for you"))" : session.projectName,
              chosen: model.target == .session(session)
            ) {
              model.target = .session(session)
            } lead: {
              AgentMark(session.agentId, size: 21)
            }
          }
        }
        ShareNote(text: footer)
      }
      .padding(.horizontal, 20)
      .padding(.bottom, 24)
    }
    .scrollDismissesKeyboard(.immediately)
    .buttonStyle(.plain)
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
    .padding(12)
    .background(Palette.warningTint, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Palette.warning.opacity(0.35), lineWidth: 0.7)
    }
    .accessibilityElement(children: .combine)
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
    .background(Palette.app)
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

  /// Where the share lands, then the computers left out.
  private var footer: Text {
    let lands = Text("It waits in the draft there. You send it from Kettu.")
    let names = model.offline.map(\.info.displayName)
    guard let first = names.first else { return lands }
    let left =
      names.count == 1
      ? Text("\(first) is offline, so it isn't listed.")
      : Text("\(names.formatted(.list(type: .and))) are offline, so they aren't listed.")
    return Text("\(lands) \(left)")
  }

  private func save(_ action: PendingShare.Action = .draft) {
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
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .strokeBorder(Palette.line, lineWidth: 0.5)
    }
    .shadow(color: .black.opacity(0.12), radius: 16, y: 6)
    .padding(24)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Palette.app.opacity(0.8))
    .accessibilityElement(children: .combine)
  }
}

private struct ShareBarButton: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .frame(minWidth: 44, minHeight: 44)
      .contentShape(Rectangle())
      .opacity(isEnabled ? (configuration.isPressed ? 0.5 : 1) : 0.35)
  }
}

/// A Bot on its own color, ringed when it is the one.
private struct BotChoiceTile: View {
  let bot: ShareChoices.Bot
  let face: BotFace?
  let chosen: Bool
  let pick: () -> Void
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    Button(action: pick) {
      VStack(spacing: 9) {
        ZStack {
          LinearGradient(colors: ground, startPoint: .top, endPoint: .bottom)
          if let picture {
            Image(uiImage: picture).resizable().interpolation(.high)
              .frame(width: face?.shape == .picture ? 60 : 50, height: face?.shape == .picture ? 60 : 50)
          } else {
            Image(icon: .bot).font(.system(size: 26)).foregroundStyle(Palette.ink2)
          }
        }
        .frame(width: 60, height: 60)
        .clipShape(RoundedRectangle(cornerRadius: 17, style: .continuous))
        .opacity(bot.offline ? 0.65 : 1)
        .overlay(alignment: .bottomTrailing) {
          if bot.offline {
            Image(icon: .wifiOff)
              .font(.system(size: 10, weight: .semibold))
              .foregroundStyle(Palette.warning)
              .padding(4)
              .background(Palette.card, in: Circle())
              .overlay { Circle().strokeBorder(Palette.line, lineWidth: 0.5) }
              .offset(x: 4, y: 4)
              .accessibilityHidden(true)
          } else if bot.isPersonal {
            Image(icon: .starFill)
              .font(.system(size: 10, weight: .semibold))
              .foregroundStyle(Palette.primaryInk)
              .padding(4)
              .background(Palette.card, in: Circle())
              .overlay { Circle().strokeBorder(Palette.line, lineWidth: 0.5) }
              .offset(x: 4, y: 4)
              .accessibilityHidden(true)
          }
        }
        .overlay {
          if chosen {
            RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Palette.control, lineWidth: 2.5)
              .padding(-5)
          }
        }
        Text(verbatim: bot.name)
          .font(.system(size: 13.5, weight: chosen ? .semibold : .medium))
          .foregroundStyle(chosen ? Palette.primaryInk : Palette.ink)
          .lineLimit(1)
      }
      .frame(width: 74)
      .contentShape(Rectangle())
    }
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }

  private var ground: [Color] {
    guard let face else { return [Palette.subtle, Palette.subtle] }
    let colors = face.isNight == true ? face.color.nightGround : face.color.ground(dark: scheme == .dark)
    return colors.map { Color(red: $0.red, green: $0.green, blue: $0.blue) }
  }

  private var picture: UIImage? {
    guard let container = AppGroup.container, let file = face?.file(.idle, oneColor: false) else { return nil }
    return UIImage(contentsOfFile: BotFaces.folder(in: container).appending(path: file).path)?
      .preparingThumbnail(of: CGSize(width: 180, height: 180))
  }
}

/// A project to start in, and once it is the one, the agent to start with.
private struct PlaceRow: View {
  @Bindable var model: ShareModel
  let place: ShareModel.Place

  var body: some View {
    let chosen = model.target == place.target
    HStack(spacing: 8) {
      ShareRow(title: place.project.name, detail: place.host.info.displayName, chosen: chosen) {
        model.target = place.target
      } lead: {
        ProjectIconMark(
          icon: place.project.icon, size: 24, fallback: .folder(repo: place.project.isRepository),
          defaultIconTint: Palette.iconInk, dynamicType: false)
      }
      if chosen, let agents = place.host.agents, agents.count > 1 {
        let picked = model.agentId(on: place.host)
        Menu {
          ForEach(agents) { agent in
            Button {
              model.agents[place.host.id] = agent.id
            } label: {
              Text(verbatim: agent.name)
              if agent.id == picked { Image(icon: .check) }
            }
          }
        } label: {
          HStack(spacing: 4) {
            if let picked {
              AgentMark(picked, size: 17)
            } else {
              Image(icon: .bot).font(.system(size: 17))
            }
            Image(icon: .upDown).font(.system(size: 14)).foregroundStyle(Palette.ink3)
          }
          .padding(.horizontal, 10)
          .frame(minHeight: 44)
          .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("Agent"))
        .accessibilityValue(Text(verbatim: agents.first { $0.id == picked }?.name ?? ""))
      }
    }
  }
}

private struct ShareRow<Lead: View>: View {
  let title: String
  let detail: String
  let chosen: Bool
  let pick: () -> Void
  @ViewBuilder let lead: Lead

  var body: some View {
    Button(action: pick) {
      HStack(spacing: 11) {
        lead.frame(width: 24)
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: title).font(.system(size: 16, weight: .medium)).foregroundStyle(Palette.ink)
          Text(verbatim: detail).font(.system(size: 13)).foregroundStyle(Palette.ink3)
        }
        .lineLimit(1)
        Spacer(minLength: 8)
        if chosen {
          Image(icon: .check).font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.control)
            .accessibilityHidden(true)
        }
      }
      .frame(minHeight: 50)
      .contentShape(Rectangle())
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
  }
}

private struct ShareHead: View {
  let text: Text

  var body: some View {
    text
      .font(.system(size: 13.5, weight: .semibold))
      .foregroundStyle(Palette.ink2)
      .padding(.top, 14)
      .padding(.bottom, 4)
      .accessibilityAddTraits(.isHeader)
  }
}

private struct ShareNote: View {
  let text: Text

  var body: some View {
    text
      .font(.footnote)
      .lineSpacing(2)
      .foregroundStyle(Palette.ink3)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.top, 10)
  }
}

private struct ShareWarningNote: View {
  let text: Text

  var body: some View {
    text
      .font(.footnote)
      .lineSpacing(2)
      .foregroundStyle(Palette.warning)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.top, 10)
  }
}

/// The first item shared, or how many there are.
private struct SharedPreview: View {
  let model: ShareModel

  var body: some View {
    HStack(spacing: 12) {
      tile
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.ink).lineLimit(1)
        if let subtitle {
          Text(subtitle).font(.system(size: 13)).foregroundStyle(Palette.ink3).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
  }

  private var tile: some View {
    ZStack {
      Color(light: 0xE9EEFB, dark: 0x26304A)
      if let thumbnail = model.thumbnail {
        Image(uiImage: thumbnail).resizable().scaledToFill()
      } else if model.loading {
        ProgressView().controlSize(.small)
      } else {
        Image(icon: icon).font(.system(size: 22)).foregroundStyle(Color(light: 0x3A66C8, dark: 0x9DB8F5))
      }
    }
    .frame(width: 44, height: 44)
    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    .accessibilityHidden(true)
  }

  private var icon: ImageResource {
    switch model.items.first {
    case .link: .globe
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

extension HostInfo {
  /// "Lin's Mac mini" for a teammate's host.
  var displayName: String {
    sharedBy.map { String(localized: "\($0)'s \(name)") } ?? name
  }
}

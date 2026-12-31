import SwiftUI
import YuyuKit

enum RoutineCards {
  static let isOn: Bool = {
    #if DEBUG
      let isDebug = true
    #else
      let isDebug = false
    #endif
    return RoutineListPlan.cardsEnabled(isDebug: isDebug, arguments: ProcessInfo.processInfo.arguments)
  }()
}

/// Keep the subject and the two actions together. A main answer by itself can be a lasting grant.
struct RoutineQuickAnswer {
  let answersId: String
  let subject: AskedSubject
  let deny: RequestAnswer
  let allow: RequestAnswer

  init?(
    _ requests: [OpenRequest], suggestions: Int, folder: String?, answerer: RequestAnswerer, hostId: String,
    runId: String
  ) {
    guard suggestions == 0, requests.count == 1, let ask = requests.first,
      case .permission(let tool) = ask, tool.toolKind == .execute || tool.toolKind == .fetch,
      ask.isWholeInHeadline(folder: folder), let permission = tool.permission, !permission.requestId.isEmpty,
      RoutineQuickInput.permits(tool, isMcp: McpCall.of(tool.title) != nil),
      // A form the phone cannot draw can fall back to an ordinary permission.
      permission.elicitation == nil, permission.questions == nil, permission.plan == nil,
      tool.elicitation == nil, tool.question == nil, tool.planVersion == nil,
      let once = RoutineQuickInput.soleAllowOnce(in: permission.options),
      !once.choosesFullAccess, once.id != kettuAllowBotMcpOptionId, !once.id.lowercased().contains("session"),
      once.id != "allow_permissions_turn", !once.id.lowercased().contains("always"),
      once.note != true, once.ruleMeta == nil, !once.id.isEmpty,
      let reject = permission.options.first(where: { $0.kind == .rejectOnce }), !reject.id.isEmpty,
      Set(permission.options.map(\.id)).count == permission.options.count
    else { return nil }
    var shown = tool
    if tool.toolKind == .execute {
      shown.rawInput = tool.rawInput?.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let subject = AskedSubject(shown, folder: folder)
    guard let text = subject.text, VisibleText.marked(text, strict: true) == text else { return nil }
    if subject.kind == .address {
      // A semantic URL extracted from a larger fetch payload would leave its other fields unseen.
      guard text == tool.rawInput, let url = URL(string: text),
        let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
        let host = url.host(), !host.isEmpty
      else { return nil }
    }
    let answers = ask.answers(answerer)
    guard let deny = answers.first(where: { $0.role == .decline && $0.id == reject.id }),
      let allow = answers.first(where: { $0.role == .main && $0.id == once.id && $0.missing == nil })
    else { return nil }
    // Keep the entry ID for PendingAsks and distinguish updates to the same entry.
    answersId = "\(hostId)/run/\(runId)/\(ask.id)\t\(ask.scrollKey)"
    self.subject = subject
    self.deny = deny
    self.allow = allow
  }
}

struct RoutineCardAvatar: View {
  let host: HostModel
  let routine: Routine
  var size: CGFloat = 44
  @Environment(\.colorScheme) private var scheme
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  private var tint: Color {
    switch AgentMark.harness(routine.agentId) {
    case "claude-code", "claude": Palette.att.opacity(0.10)
    case "codex": Palette.violet.opacity(0.12)
    default: Palette.subtle
    }
  }

  var body: some View {
    let radii = Palette.radii(dark: scheme == .dark, protected: protectedSurface)
    let shape = RoundedRectangle(cornerRadius: radii.hasCustomRadius ? radii.tile : size * 0.28, style: .continuous)
    Group {
      if let bot = routine.botId.flatMap(host.bot) {
        BotAvatarView(
          avatar: bot.avatar, size: size, host: host, botId: bot.id, fallbackName: bot.name, ground: Palette.card,
          showStatusDot: false, quiet: true)
      } else {
        AgentMark(routine.agentId, size: size * 0.56)
          .frame(width: size, height: size)
          .background(tint, in: shape)
          .background(Palette.card, in: shape)
      }
    }
    .clipShape(shape)
    .accessibilityHidden(true)
  }
}

struct RoutineCardButtons: View {
  struct Action {
    let title: Text
    let perform: () -> Void
  }

  let first: Action
  var second: Action?
  var primary = true
  var height: CGFloat = 38
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    if let second {
      if type.isAccessibilitySize {
        stacked(second)
      } else {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) {
            button(first, filled: false, single: true)
            button(second, filled: primary, single: true)
          }
          stacked(second)
        }
      }
    } else {
      button(first, filled: false)
    }
  }

  private func stacked(_ second: Action) -> some View {
    VStack(spacing: 6) {
      button(first, filled: false)
      button(second, filled: primary)
    }
  }

  private func button(_ action: Action, filled: Bool, single: Bool = false) -> some View {
    Button(action: action.perform) {
      action.title
        .yuyuFont(.scaled(15, .semibold, relativeTo: .callout))
        .fixedSize(horizontal: single, vertical: true)
        .foregroundStyle(filled ? Palette.onFill : Palette.ink)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: height)
        .background(filled ? Palette.control : Palette.card, in: Capsule())
        .overlay { Capsule().strokeBorder(Palette.lineSubtle, lineWidth: filled ? 0 : 0.5) }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

struct RoutineCardLine: View {
  let text: Text
  var activity: HomeCardDetail?
  var fresh = 0
  var tint = Palette.ink3
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
    layout {
      if fresh > 0 {
        Text("\(fresh) new (routine)", tableName: "Yuyu")
          .fontWeight(.semibold).foregroundStyle(Palette.control)
          .layoutPriority(1)
      }
      if let activity {
        activity.foregroundStyle(tint)
      } else {
        text.foregroundStyle(tint)
      }
    }
    .yuyuFont(.scaled(14, relativeTo: .subheadline))
    .lineLimit(type.isAccessibilitySize ? 2 : 1)
  }
}

struct RoutineCardSide: View {
  var time: String?
  var caption: String?
  var tint = Palette.ink3
  var working = false
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    VStack(alignment: type.isAccessibilitySize ? .leading : .trailing, spacing: 3) {
      if working {
        DotMatrix(size: 15, tint: Palette.fox).accessibilityHidden(true)
      } else if let time {
        Text(verbatim: time).monospacedDigit()
          .yuyuFont(.scaled(19, .semibold, relativeTo: .headline))
          .foregroundStyle(Palette.ink)
      }
      if let caption {
        Text(verbatim: caption)
          .yuyuFont(.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(tint)
      }
    }
    .lineLimit(type.isAccessibilitySize ? nil : 1)
  }
}

struct RoutineCardSurface: ViewModifier {
  var radius: CGFloat = 20
  var fill = Palette.card
  @Environment(\.colorScheme) private var scheme
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  func body(content: Content) -> some View {
    let radii = Palette.radii(dark: scheme == .dark, protected: protectedSurface)
    let shape = RoundedRectangle(cornerRadius: radii.hasCustomRadius ? radii.card : radius, style: .continuous)
    content
      .background(fill, in: shape)
      .overlay { shape.strokeBorder(Palette.lineSubtle, lineWidth: 0.5).allowsHitTesting(false) }
      .contentShape(shape)
  }
}

/// On iPad the tab root may still be visible beside a pushed routine. Never
/// refresh just its sessions while RequestReads is reading all waiting sessions.
struct RoutineRequestReads: ViewModifier {
  let sources: [AskSource]
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var phase

  func body(content: Content) -> some View {
    let reading = app.requestReadOwner(phase).readsPage(hasSources: !sources.isEmpty)
    content.task(id: reading ? app.requests.asks.key(sources) : nil) {
      guard reading, !Task.isCancelled, app.requestReadOwner(phase) == .page else { return }
      await app.requests.asks.refresh(sources)
    }
  }
}

import YuyuKit
import SwiftUI

/// What a session's folder sets up by itself and the agent uses only once the user answers: its
/// MCP servers, or the hooks of its Claude Code settings. One look for both: the agent's ask, a
/// line for each server or command, why it asks, and Don't, all of the folder's, or these. Every
/// client that shows the session can answer, and the first answer counts.
private struct FolderRequestCard: View {
  let agentId: String
  let heading: Text
  let icon: ImageResource
  let lines: [String]
  /// Each line's own mark, where the lines are of several kinds; `icon` for every line otherwise.
  var lineIcons: [ImageResource]?
  let reason: Text
  let answers: [AnswerButtons.Answer]
  let connected: Bool
  let label: Text
  /// It does not hold the turn, so it draws without the waiting ring.
  var calm = false
  let answer: (AnswerButtons.Answer) -> Void
  @State private var answered = 0
  @Environment(\.answersInDock) private var answersInDock

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 7) {
        RequestHeading(agentId: agentId, text: heading)
        VStack(alignment: .leading, spacing: 3) {
          ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
            RequestSubject(
              icon: lineIcons.flatMap { $0.indices.contains(index) ? $0[index] : nil } ?? icon, text: line, mono: true)
          }
        }
        RequestReason(reason)
      }
      .padding(12)
      if !answersInDock {
        CardRule()
        AnswerButtons(answers: answers) { item in
          answered += 1
          answer(item)
        }
        // A saved copy shown offline can't answer; the request may be gone by now.
        .disabled(!connected)
        .padding(10)
      }
    }
    .requestCard()
    .waitingCard(answersInDock && !calm)
    .sensoryFeedback(.success, trigger: answered)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(label)
  }
}

/// The three answers of a folder's card, Don't first, then the wider one, then the ink one.
private func folderAnswers(skip: String, all: String, use: String) -> [AnswerButtons.Answer] {
  [
    .init(id: "skip", title: skip, look: .deny), .init(id: "all", title: all, look: .always),
    .init(id: "use", title: use, look: .allow),
  ]
}

/// The session's folder declares MCP servers or settings of its own, which the agent goes without
/// until the user answers. It does not hold the turn, so the card is calm. In a session that
/// answers in the dock the card only says what is asked: Codex wants to use this project's own
/// settings; a sub-agent's card lists them and answers on the card.
struct ProjectMcpCard: View {
  let entry: ProjectMcpEntry
  let agentName: String
  let model: SessionModel
  @Environment(\.answersInDock) private var answersInDock

  private var trustFolder: String? {
    let path = model.folder ?? model.session?.projectPath ?? model.summary?.projectPath
    let projectName =
      (model.summary?.projectPath ?? model.session?.projectPath).map(model.host.projectName)
    return ProjectMcpEntry.trustFolderDisplay(folderPath: path, projectName: projectName)
  }

  var body: some View {
    if answersInDock {
      HStack(alignment: .top, spacing: 9) {
        Image(icon: entry.isFolderTrust ? .shield : (entry.whole ? .folder : .mcp))
          .font(Typography.icon(19)).foregroundStyle(Palette.ink2)
          .padding(.top, 2).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 4) {
          heading
            .threadFont(16, relativeTo: .callout)
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
          if entry.isFolderTrust, let folderText = trustFolder {
            Text(verbatim: folderText)
              .font(Typography.mono(13, relativeTo: .footnote, protected: true))
              .foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      .padding(.horizontal, 14)
      .padding(.top, 13)
      .padding(.bottom, 12)
      .requestCard()
      .accessibilityElement(children: .combine)
    } else {
      let folderLines = entry.isFolderTrust ? [trustFolder].compactMap(\.self) : []
      let folderIcons = folderLines.map { _ in ImageResource.folder }
      FolderRequestCard(
        agentId: model.agentId ?? "",
        heading: heading,
        icon: entry.isFolderTrust ? .shield : .mcp,
        lines: folderLines
          + entry.servers.map { $0.target.isEmpty ? $0.name : "\($0.name) · \($0.target)" }
          + (entry.items ?? []).map(\.target),
        lineIcons: folderIcons
          + entry.servers.map { _ in ImageResource.mcp } + (entry.items ?? []).map(\.kind.icon),
        reason: entry.isFolderTrust
          ? Text(
            "Once trusted, \(agentName) may run commands without asking for each one and will load hooks and settings from this folder.",
            tableName: "Yuyu"
          )
          : entry.whole
            ? Text(
              "From the project’s \((entry.files ?? []).joined(separator: ", ")). Once used, they run on this computer as you; until then this session works without them."
            )
            : Text("Declared in the project's .mcp.json. Once used, they run on \(model.host.displayName) as you."),
        answers: entry.isFolderTrust
          ? [
            .init(id: "skip", title: String(localized: "Skip", table: "Yuyu"), look: .deny),
            .init(id: "use", title: String(localized: "Trust", table: "Yuyu"), look: .allow),
          ]
          : folderAnswers(
            skip: String(localized: "Don’t use"), all: String(localized: "Use all"), use: String(localized: "Use")),
        connected: model.host.state.isConnected,
        label: entry.isFolderTrust ? Text("Folder trust request", tableName: "Yuyu") : Text("MCP servers request"),
        calm: !entry.isFolderTrust
      ) { item in
        guard let choice = ProjectMcpEntry.Choice(rawValue: item.id) else { return }
        model.answerProjectMcp(entry.id, choice)
      }
    }
  }

  /// "Let <agent> trust this folder?", or "Codex wants to use this project's own settings".
  private var heading: Text {
    if entry.isFolderTrust {
      return Text("Let \(agentName) trust this folder?", tableName: "Yuyu")
        .fontWeight(.semibold).foregroundStyle(Palette.ink)
    }
    let agent = Text(verbatim: agentName).fontWeight(.semibold).foregroundStyle(Palette.ink)
    let what =
      entry.whole ? Text("use this project’s own settings") : Text("start MCP servers")
    return Text("\(agent) wants to \(what.fontWeight(.semibold).foregroundStyle(Palette.ink))")
  }
}

/// What a harness nothing holds back runs of the folder's own settings with its first message: a
/// muted line with nothing to answer.
struct ProjectMcpNotice: View {
  let entry: ProjectMcpEntry
  let agentName: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 7) {
      Image(icon: .info).font(Typography.icon(14)).foregroundStyle(Palette.threadFaint)
        .frame(width: Typography.iconSpace(14))
        .accessibilityHidden(true)
      Text(
        "\(Text(verbatim: agentName).fontWeight(.medium).foregroundStyle(Palette.threadText)) runs this project’s \(names) with its first message; nothing holds them back. From \(files)."
      )
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .threadFont(13.5, relativeTo: .footnote)
    .foregroundStyle(Palette.threadMuted)
    .frame(minHeight: 24)
    .accessibilityElement(children: .combine)
  }

  private var names: String {
    (entry.servers.map(\.name) + (entry.items ?? []).map(\.target)).joined(separator: ", ")
  }

  private var files: String { (entry.files ?? []).joined(separator: ", ") }
}

/// The session's folder declares hooks in its own Claude Code settings, which the agent runs only
/// once the user allows them.
struct ProjectHooksCard: View {
  let entry: ProjectHooksEntry
  let agentName: String
  let model: SessionModel

  var body: some View {
    FolderRequestCard(
      agentId: model.agentId ?? "",
      heading: Text(
        "\(Text(verbatim: agentName).fontWeight(.semibold)) wants to \(Text("run commands this project sets to run automatically").fontWeight(.semibold))"
      ),
      icon: .terminal,
      lines: entry.hooks.map { "\($0.event) · \($0.target)" },
      reason: Text(
        "This project's .claude settings run these commands by themselves, such as when a session starts, on \(model.host.displayName) as you. Until you allow them, this session runs no such commands, your own included."
      ),
      answers: folderAnswers(
        skip: String(localized: "Don't run"), all: String(localized: "Always run"), use: String(localized: "Run")),
      connected: model.host.state.isConnected,
      label: Text("Hooks request")
    ) { item in
      guard let choice = ProjectHooksEntry.Choice(rawValue: item.id) else { return }
      model.answerProjectHooks(entry.id, choice)
    }
  }
}

/// An answered request to start a folder's MCP servers, as one line.
struct ProjectMcpLine: View {
  let entry: ProjectMcpEntry
  let model: SessionModel

  var body: some View {
    let answerTitle: String =
      if entry.isFolderTrust {
        switch entry.decision {
        case .use?, .all?: String(localized: "Trusted folder", table: "Yuyu")
        case .skip?: String(localized: "Skipped folder trust", table: "Yuyu")
        case .timeout?: String(localized: "Not answered")
        case nil: ""
        }
      } else {
        entry.decision?.title ?? ""
      }
    let folderFallback = ProjectMcpEntry.trustFolderDisplay(
      folderPath: model.folder ?? model.session?.projectPath ?? model.summary?.projectPath,
      projectName: (model.summary?.projectPath ?? model.session?.projectPath).map(model.host.projectName))
    let subjectText: String =
      if entry.isFolderTrust {
        names.isEmpty ? (folderFallback ?? "") : names
      } else {
        entry.whole ? names : String(localized: "MCP servers \(names)")
      }
    AnsweredRequestLine(
      allowed ? .ok : .no, answerTitle,
      subject: subjectText,
      device: model.otherDevice(entry.device))
  }

  private var allowed: Bool { entry.decision == .use || entry.decision == .all }
  private var names: String { (entry.servers.map(\.name) + (entry.items ?? []).map(\.target)).joined(separator: ", ") }
}

/// An answered request to run a folder's hooks, as one line.
struct ProjectHooksLine: View {
  let entry: ProjectHooksEntry
  let model: SessionModel

  var body: some View {
    AnsweredRequestLine(
      allowed ? .ok : .no, entry.decision?.title ?? "", subject: String(localized: "Hooks \(events)"),
      device: model.otherDevice(entry.device))
  }

  private var allowed: Bool { entry.decision == .use || entry.decision == .all }

  /// Each event once, in the order the folder lists them.
  private var events: String {
    var seen: [String] = []
    for hook in entry.hooks where !seen.contains(hook.event) { seen.append(hook.event) }
    return seen.joined(separator: ", ")
  }
}

extension ProjectMcpEntry.Answer {
  var title: String {
    switch self {
    case .use: String(localized: "Used")
    case .all: String(localized: "All of this project’s used")
    case .skip: String(localized: "Not used")
    case .timeout: String(localized: "Not answered")
    }
  }
}

extension ProjectHooksEntry.Answer {
  var title: String {
    switch self {
    case .use: String(localized: "Allowed")
    case .all: String(localized: "All of this project's allowed")
    case .skip: String(localized: "Not run")
    case .timeout: String(localized: "Not answered")
    }
  }
}

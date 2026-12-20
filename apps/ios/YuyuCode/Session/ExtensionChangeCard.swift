import SwiftUI
import YuyuKit

extension ExtensionChangeEntry {
  var heading: Text { action == .install ? Text("Install extension") : Text("Change extensions") }

  fileprivate var summary: String {
    if let install {
      return [install.title, install.version, install.sourceLabel].compactMap { $0 }.joined(separator: " · ")
    }
    return items.map { "\($0.title) · \($0.change)" }.joined(separator: "\n")
  }
}

private extension ExtensionChangeEntry.Switch {
  var change: String {
    func value(_ v: Value) -> String {
      switch v {
      case .flag(let on): on ? String(localized: "On") : String(localized: "Off")
      case .text(let text): text
      }
    }
    let scope = field == .agents ? String(localized: "Agents") + " · " : ""
    return "\(scope)\(value(from)) → \(value(to))"
  }
}

struct ExtensionChangeCard: View {
  let entry: ExtensionChangeEntry
  let model: SessionModel
  @Environment(\.answersInDock) private var answersInDock
  @Environment(\.requestAnswerer) private var answerer

  var body: some View {
    if entry.waits {
      Group {
        if answersInDock {
          VStack(alignment: .leading, spacing: 6) {
            RequestHeading(agentId: model.agentId ?? "", text: entry.heading) { EmptyView() }
            RequestSubject(icon: .marketplace, text: entry.summary, on: model.host.displayName)
          }
        } else {
          RequestCard(
            request: .extensionChange(entry),
            answerer: answerer ?? RequestAnswerer(host: model.host, sessionId: model.id),
            computer: model.host.displayName, drafts: RequestDrafts(), connected: model.host.state.isConnected,
            open: {})
        }
      }
      .padding(12)
      .requestCard()
      .waitingCard(true)
    } else {
      let result = status
      AnsweredRequestLine(
        mark: result.0, answer: result.1, subject: entry.outcome?.message ?? entry.summary, device: entry.device?.name
      ) { EmptyView() }
    }
  }

  private var status: (AnsweredMark, String) {
    guard let outcome = entry.outcome else { return (.busy, String(localized: "Approved")) }
    switch outcome.kind {
    case .declined: return (.no, String(localized: "Declined"))
    case .expired: return (.quiet(.marketplace), String(localized: "Expired"))
    case .ended: return (.quiet(.marketplace), String(localized: "Withdrawn"))
    case .failed: return (.no, String(localized: "Failed"))
    case .done:
      if outcome.undone == true { return (.quiet(.marketplace), String(localized: "Undone")) }
      if outcome.stale == true { return (.quiet(.marketplace), String(localized: "Changed again")) }
      if outcome.needsSetup?.isEmpty == false { return (.ok, String(localized: "Needs setup")) }
      return (.ok, entry.action == .install ? String(localized: "Installed") : String(localized: "Applied"))
    }
  }
}

struct ExtensionPreview: View {
  let entry: ExtensionChangeEntry

  var body: some View {
    DockFacts {
      if let install = entry.install {
        ForEach(Array(rows(install).enumerated()), id: \.offset) { _, row in
          DockFact(label: Text(verbatim: row.0), width: 86) { Text(verbatim: row.1) }
        }
      } else {
        ForEach(Array(entry.items.enumerated()), id: \.offset) { _, item in
          DockFact(label: Text(verbatim: kind(item.kind))) { Text(verbatim: "\(item.title) · \(item.change)") }
        }
      }
    }
  }

  private func kind(_ kind: ExtensionChangeEntry.Kind) -> String {
    switch kind {
    case .plugin: String(localized: "Plugin")
    case .skill: String(localized: "Skill")
    case .theme: String(localized: "Theme")
    }
  }

  private func label(_ key: String) -> String {
    switch key {
    case "low": String(localized: "Low")
    case "caution": String(localized: "Caution")
    case "high": String(localized: "High")
    case "official": String(localized: "Official")
    case "verified": String(localized: "Verified")
    case "community": String(localized: "Community")
    case "private": String(localized: "Private")
    case "external": String(localized: "External")
    case "skills": String(localized: "Skills")
    case "servers": String(localized: "Servers")
    case "commands": String(localized: "Commands")
    case "roles": String(localized: "Roles")
    case "workflows": String(localized: "Workflows")
    case "themes": String(localized: "Themes")
    case "templates": String(localized: "Templates")
    default: key
    }
  }

  private func rows(_ install: ExtensionChangeEntry.Install) -> [(String, String)] {
    var facts = [
      (kind(install.kind), install.title),
      (String(localized: "Source"), "\(install.sourceLabel) · \(label(install.trust))"),
    ]
    if let version = install.version { facts.append((String(localized: "Version"), version)) }
    facts.append((String(localized: "Risk"), label(install.risk)))
    if install.kind == .theme {
      facts.append(
        (String(localized: "Activate"), install.activate == false ? String(localized: "Off") : String(localized: "On")))
    }
    if install.kind == .skill {
      let agents =
        switch install.agents ?? .all {
        case .all: String(localized: "All agents")
        case .some(let ids): ids.joined(separator: ", ")
        }
      facts.append((String(localized: "Agents"), agents))
      if let tools = install.allowedTools, !tools.isEmpty {
        facts.append((String(localized: "Allowed tools"), tools.joined(separator: ", ")))
      }
    }
    if let tier = install.runtimeTier {
      let runtime =
        switch tier {
        case 1: String(localized: "Content only")
        case 2: String(localized: "Sandboxed script")
        case 3: String(localized: "Native code")
        default: String(tier)
        }
      facts.append((String(localized: "Runtime"), runtime))
    }
    var includes = (install.counts ?? [:]).sorted { $0.key < $1.key }.map { "\(label($0.key)) × \($0.value)" }
    if install.hasScript == true { includes.append(String(localized: "Script")) }
    if install.hasHooks == true { includes.append(String(localized: "Hooks")) }
    if !includes.isEmpty { facts.append((String(localized: "Includes"), includes.joined(separator: ", "))) }
    for server in install.servers ?? [] {
      facts.append(("MCP · " + server.name, server.runs))
    }
    if let permissions = install.permissions, !permissions.isEmpty {
      let names = permissions.map { $0.risk == "normal" ? $0.permission : "\($0.permission) (\(label($0.risk)))" }
      facts.append((String(localized: "Permissions"), names.joined(separator: ", ")))
    }
    if install.runtimeTier == 3 || install.servers?.isEmpty == false {
      facts.append((String(localized: "Runtime"), String(localized: "Runs with your permissions")))
    }
    return facts
  }
}

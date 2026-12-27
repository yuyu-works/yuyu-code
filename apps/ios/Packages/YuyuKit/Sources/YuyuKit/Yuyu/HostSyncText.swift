import Foundation

// How the Cloud sync page says where sync stands on a computer, and what it calls the things a
// computer syncs. HarmonyOS says the same in YuyuCloudSyncText.ts.

/// Where cloud sync stands on a computer.
public enum HostSyncStanding: Hashable, Sendable {
  case synced, syncing, notSynced, waiting, off, noKey, failed, unknown
}

extension HostConfigSyncState {
  public var standing: HostSyncStanding {
    switch status {
    case "syncing": .syncing
    case "error": .failed
    case "account_confirm", "generation_mismatch": .waiting
    case "locked": keyInitialized ? .waiting : .noKey
    case "disabled": keyInitialized ? .off : .noKey
    case "pro_required": .notSynced
    case "idle": error != nil ? .failed : lastSyncAt != nil ? .synced : .notSynced
    default: .unknown
    }
  }

  /// What the computer waits for, in place of its internal words, or why sync failed there.
  public var detail: String? {
    switch status {
    case "account_confirm":
      ty("The content on this computer was synced with another account. Confirm on the computer whether to merge it.")
    case "generation_mismatch":
      ty("The synced content in the cloud was reset. Confirm on the computer to go on syncing.")
    case "locked" where keyInitialized:
      ty("The cloud content has a new recovery code. Enter it on the computer.")
    case "pro_required":
      ty("The current account plan does not include cloud sync.")
    // The computer still sends its last failure while it tries again and once sync is off.
    default: standing == .failed ? ty("see why on the Cloud sync page of the computer") : nil
    }
  }

  // MARK: What syncs

  /// The kinds of content a computer syncs, with the ones that are off by default at the end.
  public static let domainKeys = [
    "settings", "themes", "skills", "mcp", "workflows", "commands-roles", "plugins", "memory", "secrets",
    "hosts-network", "tasks-board", "client-prefs", "botPersonas", "routines", "sshBookmarks", "modelProviders",
  ]

  /// Whether a kind of content syncs, or nil when the computer did not say.
  public func isOn(_ domain: String) -> Bool? { coreDomains[domain] ?? optionalDomains[domain] }

  /// A kind this app does not know is "Other content". Its key would tell the user nothing.
  public static func domainName(_ key: String) -> String {
    switch key {
    case "settings": ty("Settings & preferences")
    case "themes": ty("Themes")
    case "skills": ty("Skills")
    case "mcp": ty("MCP servers")
    case "workflows": ty("Workflows")
    case "commands-roles": ty("Slash commands & roles")
    case "plugins": ty("Plugins")
    case "memory": ty("Memory (global, project & bot)")
    case "secrets": ty("Credentials vault (E2EE)")
    case "hosts-network": ty("Hosts & relay preferences")
    case "tasks-board": ty("Projects & scripts metadata")
    case "client-prefs": ty("Cross-platform UI preferences")
    case "botPersonas": ty("Bot personas")
    case "routines": ty("Routines templates")
    case "sshBookmarks": ty("SSH server bookmarks")
    case "modelProviders": ty("Model providers")
    case "optional": ty("Extra content")
    default: ty("Other content")
    }
  }

  // MARK: What did not sync

  /// What the computer could not sync. Once sync is off, its list says nothing about now.
  public var shownIssues: [HostSyncIssue] { enabled && keyInitialized ? issues : [] }

  /// "2 items did not sync", or nil while there are none.
  public var issuesTitle: String? {
    let count = shownIssues.count
    return count == 0 ? nil : HostMessage("sync.issues.title", ["count": .int(count)]).text
  }

  /// That the rest still syncs, while it does.
  public var issuesDetail: String? {
    standing == .synced || standing == .syncing ? HostMessage("sync.issues.body").text : nil
  }
}

/// Whether a computer sent an id because it knows no name: the item's, or for a key the provider's.
/// Workflows and plugins always have a name, which may be the same as their id.
private func isId(_ title: String, of itemId: String, in domain: String) -> Bool {
  if title == itemId { return domain != "workflows" && domain != "plugins" }
  return domain == "secrets" && itemId.hasSuffix(":\(title)")
}

private func syncName(_ name: String, fallback: String.LocalizationValue = "No name") -> String {
  name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? ty(fallback) : name
}

extension HostSyncOnlinePeer {
  public var shownName: String { syncName(name) }
}

extension HostSyncBackendOption {
  public var shownName: String { syncName(name) }
}

extension HostSyncPendingApproval {
  public var shownName: String { syncName(summary) }

  public var shownKind: String {
    switch kind {
    case "mcp_stdio": ty("MCP server")
    case "plugin_code": ty("Plugin")
    case "workflow": ty("Workflow")
    default: HostConfigSyncState.domainName(domain)
    }
  }
}

extension HostSyncConflict {
  public var shownName: String {
    let name = isId(title, of: itemId, in: domain) ? ty("No name") : syncName(title)
    return "\(HostConfigSyncState.domainName(domain)) · \(name)"
  }

  public var shownRemoteDevice: String { syncName(remoteDeviceName, fallback: "The other computer") }
}

extension HostSyncIssue {
  /// Only what kind of item it is where the computer knows no name, or means all of that kind.
  public var shownName: String {
    if domain == "settings", itemId.hasPrefix("conflict-notice-"), let notice = HostMessage("sync.noticeTitle").text {
      return notice
    }
    let kind = HostConfigSyncState.domainName(domain)
    return title.isEmpty || isId(title, of: itemId, in: domain) ? kind : "\(kind) · \(title)"
  }

  public var shownReason: String {
    // The limit an item passed depends on what it is, so the desktop has a text for each.
    let name =
      switch (reason, domain) {
      case ("read_failed", _) where itemId.isEmpty: "folder_failed"
      case ("too_large", "commands-roles"): "too_large_command"
      case ("too_large", "workflows"): "too_large_workflow"
      case ("too_large", "skills"): "too_large_skill"
      default: reason
      }
    return HostMessage("sync.issues.reasons.\(name)").text ?? ty("see why on the Cloud sync page of the computer")
  }
}

extension HostSyncKeyHandoffRequest {
  /// Whether this computer asked the other one for the key, which then confirms it.
  public var isOutgoing: Bool { direction == "outgoing" }

  /// "MacBook Air asks Mac Studio for the sync key", for a transfer that `computer` told of.
  public func request(on computer: String) -> String {
    let asker = isOutgoing ? computer : syncName(peerDeviceName, fallback: "The other computer")
    return ty("\(asker) asks \(isOutgoing ? shownPeer : computer) for the sync key")
  }

  /// The computer that holds the key must confirm the transfer.
  public func confirmation(on computer: String) -> String {
    ty("Check that \(isOutgoing ? shownPeer : computer) shows the same code, and confirm there.")
  }

  /// The other computer, inside a sentence. "the other computer" would get the symbol of the text above.
  public var shownPeer: String { syncName(peerDeviceName, fallback: "your other computer") }
}

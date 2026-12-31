/// A manual check supersedes the add-time probe, even if the add finishes refreshing later.
public struct SshServerProbes: Sendable {
  private var checks: [String: SshProbeResult] = [:]
  private var additions: [String: SshServerAddition.Connection] = [:]

  public init() {}

  public subscript(id: String) -> SshProbeResult? {
    get { checks[id] ?? additions[id]?.result }
    set {
      additions[id] = nil
      checks[id] = newValue
    }
  }

  public mutating func refresh(
    _ snapshot: SshVaultFullSnapshot, adding connection: SshServerAddition.Connection? = nil
  ) {
    if let connection, checks[connection.result.serverId] == nil {
      additions[connection.result.serverId] = connection
    }
    guard !additions.isEmpty else { return }
    var valid: [String: SshServerAddition.Connection] = [:]
    for row in snapshot.servers {
      if let added = additions[row.id], added.matches(row) { valid[row.id] = added }
    }
    additions = valid
  }
}

/// What to show in the server list, preferring checks made by this device.
public enum SshServerHealth: Equatable, Sendable {
  case unknown, ready(ms: Int?), gitOnly
  case newKey, changedKey, authFailed, failed(String?)

  public static func status(of server: SshVaultServer, probes: SshServerProbes) -> Self {
    if let probe = probes[server.id] {
      switch probe.status {
      case .verified: return .ready(ms: probe.latencyMs)
      case .gitOnly: return .gitOnly
      case .newFingerprint: return .newKey
      case .mismatch: return .changedKey
      case .authFailed: return .authFailed
      case .unreachable: return .failed(nil)
      case .error: return .failed(probe.error)
      }
    }
    guard let check = server.lastCheck else { return server.hostKey == nil ? .newKey : .unknown }
    switch check.status {
    case "ready": return .ready(ms: check.latencyMs.map { Int($0) })
    case "git_only": return .gitOnly
    case "new_host_key": return .newKey
    case "host_key_changed": return .changedKey
    case "signin_failed": return .authFailed
    default: return .failed(nil)
    }
  }

  public static func tally(_ servers: [SshVaultServer], probes: SshServerProbes) -> (ready: Int, waiting: Int) {
    var ready = 0
    var waiting = 0
    for server in servers {
      switch status(of: server, probes: probes) {
      case .ready: ready += 1
      case .newKey, .changedKey, .authFailed, .failed: waiting += 1
      case .gitOnly, .unknown: break
      }
    }
    return (ready, waiting)
  }
}

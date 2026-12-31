/// What to show in the server list, preferring checks made by this device.
public enum SshServerHealth: Equatable, Sendable {
  case unknown, ready(ms: Int?), gitOnly
  case newKey, changedKey, authFailed, failed(String?)

  public static func status(of server: SshVaultServer, probes: [String: SshProbeResult]) -> Self {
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

  public static func tally(_ servers: [SshVaultServer], probes: [String: SshProbeResult]) -> (ready: Int, waiting: Int) {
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

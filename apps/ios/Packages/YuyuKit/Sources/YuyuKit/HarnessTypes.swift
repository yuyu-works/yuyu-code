import Foundation

// What the host says of its harnesses and their agents for Settings › Harnesses and an agent's
// page (`src/shared/agent-host.ts`).

extension AgentStatus {
  /// What `agents.setApiKey` handed the harness, never the key itself.
  public struct ApiKey: Codable, Hashable, Sendable {
    public var set: Bool
    /// The harness takes a base URL and a model with the key, as Claude Code does.
    public var providers: Bool
  }

  /// The dots an added agent's mark can carry, in the order the desktop offers them.
  public static let colors = ["teal", "violet", "amber", "rose", "green", "slate"]
}

// MARK: Installing a harness

extension AgentStatus {
  /// How it is installed, as the desktop decides: the vendor's program the user installs, a
  /// package Kettu installs in the background, or requirements to set up first.
  public enum InstallKind: Sendable { case program, package, setup }

  /// What Install asks for: a way by its id, or none, which leaves it to the computer.
  public struct InstallRequest: Hashable, Sendable {
    public var method: String?
  }

  public var installKind: InstallKind? {
    let programMissing = state == "not-installed" && cli?.installed == nil
    if programMissing && !(installMethods ?? []).isEmpty { return .program }
    if let package, !package.installed, state == "available" {
      // The SDK installs itself on first use beside the user's CLI.
      return package.isSdk == true ? nil : .package
    }
    if ["not-installed", "node-missing", "node-outdated"].contains(state) { return .setup }
    return nil
  }

  /// The program is on the computer and cannot run, as after an install that broke; one that is too
  /// old is updated instead, and one of an uninstalled harness counts as not installed.
  public var isBroken: Bool {
    guard uninstalled != true, state == "not-installed", let problem = cli?.installed?.problem else { return false }
    return problem.kind != "too-old"
  }

  /// The way the computer would install it now: the first one whose tool it found.
  public var installMethod: InstallMethod? { installMethods?.first { $0.available } }

  /// A package install that failed leaves the agent `failed` with its package still missing.
  public var packageInstallFailed: Bool { task == nil && state == "failed" && package?.installed == false }

  /// What Install asks the computer for, by `method` or the first way it has; nil when there is
  /// nothing it could run.
  public func installRequest(_ method: String? = nil) -> InstallRequest? {
    // Another way than the one it was installed by, which the computer knows, would leave the
    // program that does not run in place.
    if cli?.canReinstall == true { return InstallRequest() }
    let method = method ?? installMethod?.id
    if installKind == .setup { return method.map { InstallRequest(method: $0) } }
    return installKind != nil || packageInstallFailed ? InstallRequest(method: method) : nil
  }
}

extension AgentProvider {
  /// A way the provider signs in: `key`, `oauth`, `command`, `external` or `env`.
  public struct Method: Codable, Hashable, Sendable {
    public var type: String
    public var label: String
  }

  /// A credential OpenCode keeps for the provider.
  public struct Account: Codable, Hashable, Sendable {
    /// Nil for one read from the environment, which can be neither picked nor removed.
    public var id: String?
    public var label: String
    /// `key`, `oauth`, `external` or `env`.
    public var method: String
    public var needsAuth: Bool
    /// The one the provider uses, when the host marks one.
    public var active: Bool?
  }

  /// The credential in use, when the host marks one.
  public var activeAccount: Account? { accounts?.first { $0.active == true } }

  /// It takes an API key, which can be added from a device.
  public var takesKey: Bool { methods?.contains { $0.type == "key" } == true }
}

/// Where the agents' environment came from: the login shell, read when and how long it took.
public struct EnvironmentInfo: Codable, Hashable, Sendable {
  /// `pending`, `login-shell`, `inherited` or `fallback`.
  public var source: String
  public var shell: String?
  /// In ms.
  public var resolvedAt: Double?
  public var durationMs: Double?
  /// Why it fell back, or a note such as Windows' restart hint.
  public var warning: String?
  public var nodeVersion: String?
}

/// What uninstalling a harness ran to remove the user's own program, and why that failed.
public struct HarnessUninstall: Codable, Hashable, Sendable {
  public var command: String?
  public var error: String?
}

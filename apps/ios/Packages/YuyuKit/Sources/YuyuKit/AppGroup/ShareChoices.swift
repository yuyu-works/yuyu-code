import Foundation

extension PendingShare {
  /// Older extensions saved the registration but not the login. Compare the paired computer's
  /// last snapshot before the share with its live list. A display name cannot identify a login.
  public func restoredProjectLogin(
    on hostId: String, owner: String?, previous: (savedAt: Date, agents: [AgentStatus])?, live: [AgentStatus]
  ) -> String? {
    guard action == .draft, agentAccountID == nil, belongs(to: owner),
      case .newSession(hostId, _, let agent?) = destination,
      let previous, previous.savedAt <= sharedAt
    else { return nil }
    let original = previous.agents.filter { $0.id == agent }
    let current = live.filter { $0.id == agent }
    guard original.count == 1, let before = original.first, before.registered == true,
      current.count == 1, let now = current.first, now.registered == true, now.eligibleForDefault,
      before.configDir == now.configDir, let login = before.account?.id, !login.isEmpty, now.account?.id == login
    else { return nil }
    return login
  }
}

/// Where the share extension can put what was shared: a recent session, or a new one in a host's
/// project, as the app last listed them.
public struct ShareChoices: Codable, Hashable, Sendable {
  public struct Host: Codable, Hashable, Sendable, Identifiable {
    public var info: HostInfo
    /// Active projects in pin and recency order.
    public var projects: [Project]
    /// The agents New session offers on it, in its order; absent in a file written before them.
    public var agents: [Agent]?
    /// The relay said the computer is not signed in when the app last heard from it, so the share
    /// does not offer it; absent in a file written before.
    public var offline: Bool?
    /// The agent last used in each project on this host, by project path; absent in a file written
    /// before it.
    public var projectAgents: [String: String]?

    public var id: String { info.id }

    public init(
      info: HostInfo, projects: [Project], agents: [Agent]? = nil, offline: Bool = false,
      projectAgents: [String: String]? = nil, noProject: NoProject? = nil
    ) {
      self.info = info
      self.projects = HomeProjectGrouping.newSessionProjects(
        projects.filter(\.isShareDestination), noProject: noProject)
      self.agents = agents
      self.offline = offline
      self.projectAgents = projectAgents
    }
  }

  public struct Agent: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var accountID: String?
    public var isDefault: Bool?

    public init(id: String, name: String) {
      self.id = id
      self.name = name
    }

    public static func defaultID(in agents: [Agent]?) -> String? {
      agents?.first { $0.isDefault == true }?.id
    }

    /// The agents of a host's list that New session offers.
    public static func offered(_ agents: [AgentStatus], defaultAgent: String? = nil) -> [Agent] {
      agents.menuAgents.map { status in
        var item = Agent(id: status.id, name: status.name)
        item.accountID = status.sessionLoginID
        item.isDefault = status.id == defaultAgent
        return item
      }
    }
  }

  public struct Session: Codable, Hashable, Sendable, Identifiable {
    public var hostId: String
    public var id: String
    public var agentId: String
    public var title: String?
    public var projectName: String
    /// A permission request waits for the user.
    public var waiting: Bool
    public var updatedAt: Double

    public init(hostId: String, summary: SessionSummary, projectName: String) {
      self.hostId = hostId
      id = summary.id
      agentId = summary.agentId
      title = summary.title
      self.projectName = projectName
      waiting = summary.attention == .permission || summary.permissionCount > 0
      updatedAt = summary.updatedAt
    }
  }

  /// A Bot destination offered in the iOS Share Extension.
  public struct Bot: Codable, Hashable, Sendable, Identifiable {
    public var hostId: String
    public var id: String
    public var name: String
    public var handle: String
    public var description: String
    public var avatar: BotAvatar
    public var isPersonal: Bool
    public var offline: Bool
    public var hostName: String

    /// The Bot's id on its host (alias for `id`).
    public var botId: String { id }

    /// The key its rendered face is kept under in `BotFaces`.
    public var faceKey: String { BotCard.key(hostId: hostId, botId: id) }

    /// Unique key across multiple paired hosts.
    public var selectionKey: String { "\(hostId):\(id)" }

    public init(
      hostId: String,
      id: String,
      name: String,
      handle: String = "",
      description: String = "",
      avatar: BotAvatar = .preset(preset: .fox, palette: .fox),
      isPersonal: Bool = false,
      offline: Bool = false,
      hostName: String = ""
    ) {
      self.hostId = hostId
      self.id = id
      self.name = name
      self.handle = handle
      self.description = description
      self.avatar = avatar
      self.isPersonal = isPersonal
      self.offline = offline
      self.hostName = hostName
    }

    public init(hostId: String, botId: String, name: String) {
      self.init(hostId: hostId, id: botId, name: name)
    }

    public init(hostId: String, hostName: String, bot: BotView, isPersonal: Bool, offline: Bool) {
      self.init(
        hostId: hostId,
        id: bot.id,
        name: bot.name,
        handle: bot.handle,
        description: bot.description,
        avatar: bot.avatar,
        isPersonal: isPersonal,
        offline: offline,
        hostName: hostName
      )
    }

    private enum CodingKeys: String, CodingKey {
      case hostId, id, botId, name, handle, description, avatar, isPersonal, offline, hostName
    }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      hostId = try c.decode(String.self, forKey: .hostId)
      if let rawId = try c.decodeIfPresent(String.self, forKey: .id) {
        id = rawId
      } else {
        id = try c.decode(String.self, forKey: .botId)
      }
      name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
      handle = try c.decodeIfPresent(String.self, forKey: .handle) ?? ""
      description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
      avatar = try c.decodeIfPresent(BotAvatar.self, forKey: .avatar) ?? .preset(preset: .fox, palette: .fox)
      isPersonal = try c.decodeIfPresent(Bool.self, forKey: .isPersonal) ?? false
      offline = try c.decodeIfPresent(Bool.self, forKey: .offline) ?? false
      hostName = try c.decodeIfPresent(String.self, forKey: .hostName) ?? ""
    }

    public func encode(to encoder: any Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(hostId, forKey: .hostId)
      try c.encode(id, forKey: .id)
      try c.encode(name, forKey: .name)
      try c.encode(handle, forKey: .handle)
      try c.encode(description, forKey: .description)
      try c.encode(avatar, forKey: .avatar)
      try c.encode(isPersonal, forKey: .isPersonal)
      try c.encode(offline, forKey: .offline)
      try c.encode(hostName, forKey: .hostName)
    }
  }

  public var hosts: [Host]
  /// The latest updated first, at most `recent` of them.
  public var sessions: [Session]
  /// Bots available as share targets (Personal Agent first, then latest used); nil when none or
  /// in files written by older app versions.
  public var bots: [Bot]?
  /// Signed-in account ID when these choices were written; nil when signed out or legacy.
  public var accountId: String?

  public static let recent = 10

  public init(hosts: [Host], sessions: [Session], bots: [Bot]? = nil, accountId: String? = nil) {
    self.hosts = hosts
    self.sessions = Array(sessions.sorted { $0.updatedAt > $1.updatedAt }.prefix(Self.recent))
    if let bots, !bots.isEmpty {
      self.bots = Self.sortBots(bots)
    } else {
      self.bots = nil
    }
    self.accountId = accountId
  }

  /// The choices on `hosts`, in their order, each given with its lists, or with nil while they are
  /// not read since launch, when it keeps what `previous` had for it; `offline` as the app last
  /// heard.
  public init(
    hosts: [(info: HostInfo, lists: (projects: [Project], sessions: [Session], agents: [Agent])?, offline: Bool)],
    previous: ShareChoices?,
    accountId: String? = nil
  ) {
    self.init(
      hosts: hosts.map {
        (info: $0.info, lists: $0.lists.map { ($0.projects, $0.sessions, $0.agents, nil) }, offline: $0.offline)
      },
      previous: previous,
      accountId: accountId
    )
  }

  public init(
    hosts: [(
      info: HostInfo,
      lists: (projects: [Project], sessions: [Session], agents: [Agent], projectAgents: [String: String])?,
      offline: Bool
    )],
    previous: ShareChoices?
  ) {
    self.init(
      hosts: hosts.map { host in
        (host.info, host.lists.map { ($0.projects, $0.sessions, $0.agents, nil, $0.projectAgents) }, host.offline)
      }, previous: previous, accountId: previous?.accountId)
  }

  /// Extended builder including per-host Personal Agent Bots. When `lists` is nil for a host (not
  /// yet loaded since launch), or when `lists.bots` is nil (cached offline host whose live feature
  /// flags have not been observed yet), any previously synced Bots for that host are retained with
  /// updated `offline` status. An explicit empty `lists.bots` (`[]`) clears Bots for a connected
  /// host that does not advertise `personal-agent-v1`.
  public init(
    hosts: [(
      info: HostInfo,
      lists: (projects: [Project], sessions: [Session], agents: [Agent], bots: [Bot]?)?,
      offline: Bool
    )],
    previous: ShareChoices?,
    accountId: String? = nil
  ) {
    self.init(
      hosts: hosts.map { host in
        (host.info, host.lists.map { ($0.projects, $0.sessions, $0.agents, $0.bots, [:]) }, host.offline)
      }, previous: previous, accountId: accountId)
  }

  public init(
    hosts: [(
      info: HostInfo,
      lists: (
        projects: [Project], sessions: [Session], agents: [Agent], bots: [Bot]?, projectAgents: [String: String]
      )?,
      offline: Bool
    )],
    previous: ShareChoices?, accountId: String?
  ) {
    self.init(
      hosts: hosts.map { host in
        (
          host.info,
          host.lists.map { ($0.projects, $0.sessions, $0.agents, $0.bots, $0.projectAgents, nil) },
          host.offline
        )
      }, previous: previous, accountId: accountId)
  }

  public init(
    hosts: [(
      info: HostInfo,
      lists: (
        projects: [Project], sessions: [Session], agents: [Agent], bots: [Bot]?,
        projectAgents: [String: String], noProject: NoProject?
      )?,
      offline: Bool
    )],
    previous: ShareChoices?, accountId: String?
  ) {
    let retainedPrevious = (previous?.accountId == accountId) ? previous : nil
    var listed: [Host] = []
    var sessions: [Session] = []
    var bots: [Bot] = []
    for (info, lists, offline) in hosts {
      if let lists {
        let keptPaths = Set(lists.projects.map(\.path))
        var projectAgents = (retainedPrevious?.host(info.id)?.projectAgents ?? [:]).filter { keptPaths.contains($0.key) }
        projectAgents.merge(lists.projectAgents) { _, latest in latest }
        listed.append(
          Host(
            info: info, projects: lists.projects, agents: lists.agents, offline: offline,
            projectAgents: projectAgents, noProject: lists.noProject))
        sessions += lists.sessions
        if let hostBots = lists.bots {
          bots += hostBots.map { bot in
            var copy = bot
            copy.offline = offline
            if copy.hostName.isEmpty { copy.hostName = info.name }
            return copy
          }
        } else {
          bots += (retainedPrevious?.bots ?? []).filter { $0.hostId == info.id }.map { bot in
            var copy = bot
            copy.offline = offline
            copy.hostName = info.name
            return copy
          }
        }
      } else {
        let kept = retainedPrevious?.host(info.id)
        var host = Host(
          info: info, projects: [], agents: kept?.agents, offline: offline, projectAgents: kept?.projectAgents)
        host.projects = kept?.projects ?? []
        listed.append(host)
        sessions += retainedPrevious?.sessions.filter { $0.hostId == info.id } ?? []
        bots += (retainedPrevious?.bots ?? []).filter { $0.hostId == info.id }.map { bot in
          var copy = bot
          copy.offline = offline
          copy.hostName = info.name
          return copy
        }
      }
    }
    self.init(hosts: listed, sessions: sessions, bots: bots.isEmpty ? nil : bots, accountId: accountId)
  }

  /// The agent of the latest updated user session in each project, keyed by project path.
  public static func projectAgents(from sessions: [SessionSummary]) -> [String: String] {
    var latest: [String: (agentId: String, updatedAt: Double, createdAt: Double, id: String)] = [:]
    for session in sessions
    where session.archivedAt == nil && session.parentId == nil && session.prepared == nil
      && session.origin == .user && !session.scratch && !session.projectPath.isEmpty
    {
      if let current = latest[session.projectPath] {
        let newer =
          session.updatedAt != current.updatedAt
          ? session.updatedAt > current.updatedAt
          : session.createdAt != current.createdAt
            ? session.createdAt > current.createdAt
            : session.id > current.id
        if !newer { continue }
      }
      latest[session.projectPath] = (session.agentId, session.updatedAt, session.createdAt, session.id)
    }
    return latest.mapValues(\.agentId)
  }

  /// The agent a shortcut starts in `projectPath` on `hostId`: the remembered agent for that
  /// path when it is still offered, else (only for files written before `projectAgents`) the
  /// matching recent session when still offered, else the host's first offered agent.
  public func agentId(hostId: String, projectPath: String, projectName: String) -> String? {
    guard let host = host(hostId) else { return nil }
    func usable(_ id: String) -> Bool {
      guard let offered = host.agents else { return true }
      return offered.contains { $0.id == id }
    }
    if let byPath = host.projectAgents {
      if let recorded = byPath[projectPath], usable(recorded) { return recorded }
      return host.agents?.first?.id
    }
    if let fromSession = sessions.first(where: { $0.hostId == hostId && $0.projectName == projectName })?.agentId,
      usable(fromSession)
    {
      return fromSession
    }
    return host.agents?.first?.id
  }

  public func host(_ id: String) -> Host? { hosts.first { $0.id == id } }

  /// Projects across all hosts with pinned projects first (keeping each host's pin order and
  /// `hosts` order across computers), followed by unpinned projects sorted by `lastOpenedAt` descending.
  public func orderedProjects() -> [(host: Host, project: Project)] {
    var pinned: [(host: Host, project: Project)] = []
    var unpinned: [(host: Host, project: Project)] = []
    for host in hosts {
      // Decoded snapshots from older writers bypass Host.init.
      for project in host.projects where project.isShareDestination {
        if project.pinnedAt != nil {
          pinned.append((host: host, project: project))
        } else {
          unpinned.append((host: host, project: project))
        }
      }
    }
    unpinned.sort { $0.project.lastOpenedAt > $1.project.lastOpenedAt }
    return pinned + unpinned
  }

  /// Bots ordered with the Personal Agent first, preserving relative order of the rest.
  public var orderedBots: [Bot] {
    Self.sortBots(bots ?? [])
  }

  /// True when at least one Bot destination is available.
  public var hasBots: Bool { !(bots?.isEmpty ?? true) }

  /// The hosts a share can go to, and the recent sessions on them. Bots stay available even when
  /// their host is offline so the share extension can hand off into the local pending queue.
  public var online: ShareChoices {
    let reachable = hosts.filter { $0.offline != true }
    let ids = Set(reachable.map(\.id))
    let hostOffline = Dictionary(uniqueKeysWithValues: hosts.map { ($0.id, $0.offline == true) })
    var choices = self
    choices.hosts = reachable
    choices.sessions = sessions.filter { ids.contains($0.hostId) }
    if let existingBots = bots {
      choices.bots = Self.sortBots(
        existingBots.map { bot in
          var updated = bot
          if let isOffline = hostOffline[bot.hostId] { updated.offline = isOffline }
          return updated
        })
    }
    return choices
  }

  /// The hosts left out because they are offline.
  public var offlineHosts: [Host] { hosts.filter { $0.offline == true } }

  private static func sortBots(_ bots: [Bot]) -> [Bot] {
    let personal = bots.filter(\.isPersonal)
    let others = bots.filter { !$0.isPersonal }
    return personal + others
  }
}

private extension Project {
  var isShareDestination: Bool { !missing && archivedAt == nil }
}

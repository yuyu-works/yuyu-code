import Foundation

/// Pre-decoded and pre-indexed cached lists for one host, computed off the main thread so
/// applying them on `@MainActor` skips disk I/O, JSON decoding, `HostCache` population, and
/// `HomeTreeBuilder.build` on the main thread.
public struct PreparedHostLists: Sendable {
  public let cached: CachedLists
  public let accountId: String?
  public let cache: HostCache
  public let treeNodes: [HomeTreeNode]
  public let treeIndex: HomeTreeIndex
  public let permissionCount: Int
  public let permissionCountByProject: [String?: Int]
  public let waitingBotMainSessions: [SessionSummary]
  public let orderedBots: [BotView]
  public let sortedBotRequests: [BotRequest]

  public init(
    cached: CachedLists,
    accountId: String?,
    cache: HostCache,
    treeNodes: [HomeTreeNode],
    treeIndex: HomeTreeIndex,
    permissionCount: Int,
    permissionCountByProject: [String?: Int],
    waitingBotMainSessions: [SessionSummary],
    orderedBots: [BotView],
    sortedBotRequests: [BotRequest]
  ) {
    self.cached = cached
    self.accountId = accountId
    self.cache = cache
    self.treeNodes = treeNodes
    self.treeIndex = treeIndex
    self.permissionCount = permissionCount
    self.permissionCountByProject = permissionCountByProject
    self.waitingBotMainSessions = waitingBotMainSessions
    self.orderedBots = orderedBots
    self.sortedBotRequests = sortedBotRequests
  }
}

/// Pure off-main cache hydration logic and stale-application guard for cold start.
public enum HostCacheHydration {
  /// Populates `HostCache`, builds the Home tree and index, counts visible permission requests,
  /// and sorts Bots and Bot requests in a single off-main pass.
  public static func prepare(_ cached: CachedLists, accountId: String?) -> PreparedHostLists {
    var hostCache = HostCache()
    hostCache.load(cached)
    let built = HomeTreeBuilder.build(
      summaries: hostCache.summaries,
      tasks: hostCache.tasks,
      projects: hostCache.projects
    )
    var permissionCount = 0
    var permissionByProject: [String?: Int] = [:]
    for summary in hostCache.summaries.values
    where summary.archivedAt == nil && summary.parentId == nil
      && (summary.origin == .user || summary.origin == .subagent) && summary.attention == .permission
    {
      permissionCount += 1
      let key: String? = summary.scratch ? nil : summary.projectPath
      permissionByProject[key, default: 0] += 1
    }
    let waitingBotMain = WaitingBotMainSessions.list(in: hostCache.summaries)
    let orderedBots = BotView.homeOrdered(Array(hostCache.bots.values))
    let sortedBotRequests = hostCache.botRequests.values.sorted { $0.updatedAt > $1.updatedAt }
    return PreparedHostLists(
      cached: cached,
      accountId: accountId,
      cache: hostCache,
      treeNodes: built.nodes,
      treeIndex: built.index,
      permissionCount: permissionCount,
      permissionCountByProject: permissionByProject,
      waitingBotMainSessions: waitingBotMain,
      orderedBots: orderedBots,
      sortedBotRequests: sortedBotRequests
    )
  }

  /// Returns whether a background cache hydration result is still valid to apply on `@MainActor`.
  /// Rejects hydration if the host is already reloading lists so late cache hydration never
  /// replaces `HostCache` and invalidates an in-flight `beginSessionsSync` token.
  public static func shouldApply(
    loadedAccountId: String?,
    currentAccountId: String?,
    hasLiveData: Bool,
    isReloadingLists: Bool,
    hostRemoved: Bool,
    belongsElsewhere: Bool
  ) -> Bool {
    guard !hostRemoved, !belongsElsewhere, !hasLiveData, !isReloadingLists else { return false }
    return loadedAccountId == currentAccountId
  }
}

import Testing
import YuyuKit

@Suite struct UsageBalanceAccountsTests {
  private typealias Source = UsageBalanceAccounts.Source

  private func source(
    _ host: String, _ amount: Double, at: Double = 1, name: String = "Demo", preset: String? = "demo",
    endpoint: String? = nil, suffix: String? = "1234", currency: String = "USD",
    error: String? = nil, online: Bool = true, agents: [String] = []
  ) -> Source {
    let provider = HostModelProvider(
      id: "provider-\(host)", name: name, kind: preset == nil ? .custom : .preset, presetId: preset,
      endpoints: ProviderEndpoints(chat: endpoint), key: ProviderKeySummary(set: true, last4: suffix),
      balanceSpec: ProviderBalanceSpec(reader: "auto"),
      balance: HostProviderBalance(total: amount, currency: currency, fetchedAt: at, error: error))
    return Source(hostId: host, provider: provider, online: online, agents: agents)
  }

  private func copy(
    _ host: String, _ amount: Double, scope: String?, at: Double = 1, name: String = "Demo",
    reader: String = "new-api", suffix: String = "1234", limit: Double? = nil
  ) -> Source {
    var provider = source(host, amount, at: at, name: name, suffix: suffix).provider
    provider.balanceSpec = ProviderBalanceSpec(reader: reader)
    provider.balance?.scope = scope
    provider.balance?.limit = limit
    return Source(hostId: host, provider: provider, online: true, agents: [])
  }

  @Test func newerLegacyCopyKeepsUncappedKeyScope() {
    let key = copy("new", 7, scope: "key")
    let wallet = source("wallet", 30, preset: "other")
    for reader in ["new-api", "auto"] {
      let old = copy("old", 8, scope: nil, at: 2, reader: reader)
      for sources in [[key, old, wallet], [old, key, wallet]] {
        let result = UsageBalanceAccounts(sources)
        #expect(result.cards.count == 2)
        #expect(result.cards.first?.reading.left == 8)
        #expect(result.cards.first?.source.provider.balance?.fetchedAt == 2)
        #expect(result.page.title.sums?.map(\.amount) == [30])
      }
    }
  }

  private func checkMatchingSuffix(keyName: String) {
    let wallet = copy("wallet", 30, scope: "account")
    let key = copy("key", 7, scope: "key", at: 2, name: keyName, limit: 20)
    let result = UsageBalanceAccounts([wallet, key])
    #expect(result.cards.count == 2)
    #expect(result.cards.compactMap(\.reading.amount) == [30])
    #expect(result.cards.compactMap(\.reading.left) == [7])
    #expect(result.page.title.sums?.map(\.amount) == [30])
    #expect(result.page.title.kind == "sum")
  }

  @Test func sameNameAndSuffixKeepWalletAndKey() {
    checkMatchingSuffix(keyName: "Demo")
  }

  @Test func differentNamesAndSameSuffixKeepWalletTotal() {
    checkMatchingSuffix(keyName: "Other")
  }

  @Test func keyOnlyCardsStayUnderQuotaWithOrWithoutLimit() {
    for limit: Double? in [nil, 20] {
      let key = copy("key", 7, scope: "key", limit: limit)
      let result = UsageBalanceAccounts([key])
      #expect(result.cards.count == 1 && result.cards.first?.reading.left == 7)
      #expect(UsagePageRules.second(plans: 0, providers: result.walletCount) == "quota")
    }
  }

  @Test func failedWalletKeepsLastReadingWithoutFallingBackToKey() {
    let wallet = copy("wallet", 30, scope: "account", at: 1200)
    let key = copy("key", 7, scope: "key", suffix: "5678", limit: 20)
    #expect(UsageBalanceAccounts([wallet, key]).page.title.sums?.map(\.amount) == [30])
    var provider = wallet.provider
    provider.balance = UsagePageRules.refreshedBalance(nil, previous: provider.balance)
    let stale = Source(hostId: wallet.hostId, provider: provider, online: true, agents: [])
    let result = UsageBalanceAccounts([stale, key])
    #expect(result.walletCount == 1 && result.cards.first?.scope == .account)
    #expect(result.cards.first?.reading.old == 30)
    #expect(result.cards.first?.reading.at == 1200)
    #expect(result.page.title.failed == 1)
    #expect(result.page.title.kind == "failed")
    #expect(result.page.title.sums?.isEmpty != false)
    #expect(UsagePageRules.second(plans: 0, providers: result.walletCount) == "balance")
  }

  @Test func legacyCopiesUseTheOnlyScopeOrFallBackToTheReader() {
    let wallet = copy("wallet", 30, scope: "account")
    let key = copy("key", 7, scope: "key")
    let gateway = copy("gateway", 8, scope: nil, at: 2, reader: "sub2api")
    let auto = copy("auto", 35, scope: nil, at: 3, reader: "auto", limit: 50)
    let inherited = UsageBalanceAccounts([gateway, wallet])
    #expect(inherited.cards.map(\.scope) == [.account])
    #expect(inherited.page.title.sums?.map(\.amount) == [8])
    for sources in [[wallet, key, gateway, auto], [auto, gateway]] {
      let result = UsageBalanceAccounts(sources)
      #expect(result.cards.map(\.scope) == [.account, .key])
      #expect(result.cards.compactMap(\.reading.left) == [8])
      #expect(result.page.title.sums?.map(\.amount) == [35])
    }
  }

  @Test func syncedCappedKeyWithAndWithoutScopeCountsOnce() {
    var legacy = source("old", 8).provider
    legacy.balance?.limit = 20
    var current = source("new", 7, at: 2).provider
    current.balance?.limit = 20
    current.balance?.scope = "key"
    var unread = source("waiting", 0).provider
    unread.balance = nil
    unread.currency = "USD"
    for providers in [[legacy, current], [legacy, current, unread]] {
      let result = UsageBalanceAccounts(
        providers.map {
          Source(hostId: $0.id, provider: $0, online: true, agents: [])
        })
      #expect(result.cards.count == 1)
      #expect(result.cards.first?.reading.left == 7)
      #expect(result.page.title.sums?.map(\.amount) == [7])
      #expect(result.accountCount == 1)
    }
  }

  @Test func separateWalletsNeverFallBackToKeyQuota() {
    var key = source("key", 8, preset: "other").provider
    key.balance?.scope = "key"
    key.balance?.limit = 20
    let quota = Source(hostId: "key", provider: key, online: true, agents: [])
    let mixed = [source("a", 30), source("b", 25, suffix: "5678"), quota]
    let result = UsageBalanceAccounts(mixed)
    #expect(result.cards.count == 3 && result.hasSeparateBalances)
    #expect(result.page.title.sums?.isEmpty != false)
    #expect(result.page.title.kind != "keys")
    #expect(result.accountCount == 0)
    #expect(UsageBalanceAccounts([quota]).page.title.sums?.map(\.amount) == [8])
    let independent = UsageBalanceAccounts(mixed + [source("c", 5, preset: "third")])
    #expect(independent.page.title.sums?.map(\.amount) == [5])
  }

  @Test func unknownWalletsWithDifferentKeysHaveNoCombinedTotal() {
    for amount in [30.0, 25.0] {
      let result = UsageBalanceAccounts([
        source("a", 30, preset: "deepseek", suffix: "1234", currency: "CNY"),
        source("b", amount, preset: "deepseek", suffix: "5678", currency: "CNY"),
      ])
      #expect(result.cards.count == 2)
      #expect(result.page.title.sums?.isEmpty != false)
      #expect(result.accountCount == 0)
    }
  }

  @Test func explicitWalletIDsUniteKeysAndKeepDistinctAccounts() {
    func wallet(_ id: String, _ host: String, _ amount: Double) -> Source {
      var provider = source(host, amount, at: amount, suffix: host).provider
      provider.balance?.accountId = id
      return Source(hostId: host, provider: provider, online: true, agents: [])
    }
    let result = UsageBalanceAccounts([wallet("x", "a", 2), wallet("x", "b", 3), wallet("y", "c", 3)])
    #expect(result.cards.count == 2)
    #expect(result.page.title.sums?.first?.amount == 6)
    #expect(!result.hasSeparateBalances)
  }

  @Test func syncedCopiesPreferNewestSuccessAndMergeAgents() throws {
    let result = UsageBalanceAccounts([
      source("a", 10, agents: ["codex", "claude-code"]),
      source("b", 20, at: 3, agents: ["claude-code", "gemini"]),
      source("c", 30, at: 4, error: "timeout", agents: ["codex"]),
    ])
    #expect(result.cards.count == 1)
    let card = try #require(result.cards.first)
    #expect(card.reading.amount == 20)
    #expect(card.source.hostId == "b")
    #expect(card.target.hostId == "b")
    #expect(card.agents == ["codex", "claude-code", "gemini"])
    #expect(!card.showHost)
    #expect(result.page.title.sums?.first?.amount == 20)
    #expect(result.accountCount == 1)
  }

  @Test func offlineReadingAndOnlineActionStaySeparate() throws {
    let fresh = source("a", 20, at: 5, online: false)
    let old = source("b", 10, at: 2)
    let card = try #require(UsageBalanceAccounts([old, fresh]).cards.first)
    #expect(card.reading.amount == 20)
    #expect(card.source.hostId == "a")
    #expect(card.target.hostId == "b")
    #expect(card.target.provider.id == "provider-b")
    let failed = UsageBalanceAccounts([
      source("a", 11, at: 6, error: "timeout", online: false),
      source("b", 7, at: 3, error: "timeout"),
    ])
    #expect(failed.cards.first?.reading.old == 11)
    #expect(failed.cards.first?.target.hostId == "b")
    #expect(failed.page.title.failed == 1)
  }

  @Test func aliasesKeepSeparateCardsAndOneTotal() {
    let result = UsageBalanceAccounts([
      source("a", 9, at: 2, name: "Home"), source("b", 11, at: 3, name: "Work"),
      source("c", 15, at: 4, name: "Work", error: "timeout"),
    ])
    #expect(result.cards.map(\.reading.amount) == [9, 11])
    #expect(result.page.order.cards.count == 2)
    #expect(result.page.title.sums?.first?.amount == 11)
    #expect(result.accountCount == 1)
    #expect(result.cards.allSatisfy { !$0.showHost })
  }

  @Test func matchingNamesNeedHostLabelsWhenAccountsDiffer() {
    let result = UsageBalanceAccounts([
      source("a", 1), source("b", 2, suffix: "abcd"), source("c", 3, preset: "another"),
      source("d", 4, currency: "CNY"), source("e", 5, suffix: nil), source("f", 6, suffix: ""),
      source("g", 7, suffix: "  "),
    ])
    #expect(result.cards.count == 7)
    #expect(result.cards.allSatisfy { $0.showHost })
    #expect(result.page.title.sums?.map(\.amount) == [4, 3])
    #expect(result.accountCount == 2)
  }

  @Test func copiedProviderIDsStayDistinctWithoutKeySuffixes() {
    let a = source("a", 8, suffix: "")
    let b = Source(hostId: "b", provider: a.provider, online: true, agents: [])
    let result = UsageBalanceAccounts([a, b])
    #expect(Set(result.page.order.cards).count == 2)
    #expect(result.page.title.sums == nil)
    #expect(result.cards.allSatisfy { $0.showHost })
  }

  @Test func aliasesOfCappedKeysShareOneLimitBalance() {
    let input = source("a", 5)
    var first = input.provider
    first.balance?.scope = "key"
    first.balance?.limit = 20
    var second = first
    second.name = "Work"
    second.balance?.fetchedAt = 9
    second.balance?.total = 3
    let result = UsageBalanceAccounts([
      Source(hostId: "a", provider: first, online: true, agents: ["codex"]),
      Source(hostId: "b", provider: second, online: true, agents: ["gemini"]),
    ])
    #expect(result.cards.map(\.agents) == [["codex"], ["gemini"]])
    #expect(result.page.title.kind == "keys")
    #expect(result.page.title.sums?.first?.amount == 3)
    #expect(result.accountCount == 1)
  }

  @Test func unreadCopiesDoNotReplaceAReadingOrDuplicateAttention() {
    let ready = source("a", 0, at: 7, online: false)
    var unread = ready.provider
    unread.balance = nil
    unread.currency = "USD"
    let result = UsageBalanceAccounts([
      Source(hostId: "b", provider: unread, online: false, agents: []), ready,
    ])
    #expect(result.cards.count == 1)
    #expect(result.cards.first?.target.hostId == "a")
    #expect(result.page.needs == 1)
    #expect(result.page.title.out == 1)
  }

  @Test func customEndpointsMatchOnlyByKnownHostname() {
    let result = UsageBalanceAccounts([
      source("a", 1, preset: nil, endpoint: "https://API.example.com/v1"),
      source("b", 2, at: 2, preset: nil, endpoint: "https://api.example.com:8443/chat"),
      source("c", 3, preset: nil, endpoint: "https://other.example.com/v1"),
      source("d", 4, preset: nil), source("e", 5, preset: nil),
      source("f", 6, preset: "api.example.com"),
    ])
    #expect(result.cards.count == 5)
    #expect(result.page.title.sums?.first?.amount == 11)
  }
}

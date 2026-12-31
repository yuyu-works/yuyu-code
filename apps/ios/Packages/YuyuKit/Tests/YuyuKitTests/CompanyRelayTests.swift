import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct CompanyRelayTests {
  private let relay = "https://relay.example.com:8443"
  private let company = ServerInstance(
    id: "company", instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab",
    origin: "https://company.example.com", mode: .selfHosted, name: "Company",
    egress: .internalOnly, recovery: .companyOptional, minimumClientVersion: "1.0.0",
    modules: ["account"], identityProviders: [], endpoints: InstanceEndpoints(account: "https://company.example.com"))

  @Test func distinguishesMissingEmptyAndListedOrigins() throws {
    let discovery = try #require(URL(string: "\(relay)/v1/hosts"))
    let join = try #require(URL(string: "wss://relay.example.com:8443/v1/join"))
    let lists: [[String]?] = [nil, [], [relay]]
    for origins in lists {
      var server = company
      server.policyFlags = InstancePolicyFlags(allowedRelayOrigins: origins)
      let policy = InstancePolicy.evaluate(instance: server, appVersion: "1.0.0")
      #expect(policy.allowedRelayOrigins == origins)
      for url in [discovery, join] {
        let decision = InstanceEgressGuard.evaluateAuxiliaryRequest(
          url: url, kind: .ownRelay, instance: server, policy: policy)
        #expect(decision.isAllowed == (origins == [relay]))
        let signedOut = InstanceEgressGuard.evaluateAuxiliaryRequest(
          url: url, kind: .ownRelay, instance: server, policy: policy, signedIn: false)
        #expect(signedOut.isAllowed == (origins == [relay]))
      }
    }
  }

  @Test func absentPolicyBlocksSavedRelayDiscoveryBeforeSignIn() async throws {
    let owner = AccountSetup().account().pairingAccount
    let missing = InstancePolicy.evaluate(instance: company, appVersion: "1.0.0")
    let check = InstanceEgressGuard.relayCheck(instance: company, policy: { missing }, account: { owner })
    let result = await Discovery.ownRelayHosts(
      link: OwnRelay.Link(url: relay, key: "krk_valid_access_key_1234"), paired: []
    ) { _, url, _ in
      try check(url)
      Issue.record("The saved relay should not receive a key without company approval")
      return (403, Data())
    }
    #expect(result == .companyBlocked)
    #expect(MultiOwnRelayHosts(perRelay: [relay: result]).summary == .companyBlocked)
  }

  @Test func personalComputersKeepTheirOwnRelay() throws {
    let server = ServerInstance.official()
    let policy = InstancePolicy.evaluate(instance: server, appVersion: "1.0.0")
    let decision = InstanceEgressGuard.evaluateAuxiliaryRequest(
      url: try #require(URL(string: relay)), kind: .ownRelay, instance: server, policy: policy)
    #expect(decision.isAllowed)
  }

  @Test func deviceManagementCanOnlyNarrowTheCompanyList() throws {
    let url = try #require(URL(string: relay))
    let managed = ManagedInstanceConfig(forcedPolicyFlags: InstancePolicyFlags(allowedRelayOrigins: [relay]))
    let policy = InstancePolicy.evaluate(instance: company, appVersion: "1.0.0", managed: managed)
    let signedIn = InstanceEgressGuard.evaluateAuxiliaryRequest(
      url: url, kind: .ownRelay, instance: company, policy: policy)
    #expect(!signedIn.isAllowed)
    let signedOut = InstanceEgressGuard.evaluateAuxiliaryRequest(
      url: url, kind: .ownRelay, instance: company, policy: policy, signedIn: false)
    #expect(!signedOut.isAllowed)

    var updated = company
    updated.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [relay, "https://other.example.com"])
    let latest = InstancePolicy.evaluate(instance: updated, appVersion: "1.0.0", managed: managed)
    #expect(latest.allowedRelayOrigins == [relay])
    let allowed = InstanceEgressGuard.evaluateAuxiliaryRequest(
      url: url, kind: .ownRelay, instance: company, policy: latest)
    #expect(allowed.isAllowed)
  }

  @Test(arguments: [false, true])
  func companySignInDuringSocketSetupPreventsJoiningTheRelay(_ dataLane: Bool) async throws {
    let relays = FakeRelays()
    relays.own(relay)
    let endpoint = RelayEndpoint(origin: relay, sendsToken: false)
    let owner = Mutex(AccountSetup().account().pairingAccount)
    let signedIn = await AccountSetup().signedIn().pairingAccount
    try #require(signedIn.id != nil)
    var listed = company
    listed.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [relay])
    let policy = Mutex(InstancePolicy.evaluate(instance: listed, appVersion: "1.0.0"))
    let missing = InstancePolicy.evaluate(instance: company, appVersion: "1.0.0")
    let check = InstanceEgressGuard.relayCheck(
      instance: company, policy: { policy.withLock { $0 } }, account: { owner.withLock { $0 } })
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, recheckOwnRelay: check,
      open: { url, pin in
        try check(url)
        let socket = try relays.open(url, pin)
        // The account changes after the dial passed its first check but before the socket is ready.
        policy.withLock { $0 = missing }
        owner.withLock { $0 = signedIn }
        return socket
      })
    let key = Data(repeating: 4, count: 32)
    let id = Relay.hostId(publicKey: key)
    if dataLane {
      let host = KnownHost(name: "Desk", publicKey: key, addresses: [], relay: HostRelay(id: id, urls: [relay]))
      let channel = RemoteChannel(
        host: host, client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { NoiseKeyPair() }, relay: access)
      await #expect(throws: HostRequestError.self) {
        _ = try await ClientDataLane.dial(via: channel, policy: .noOfficial, timeout: .seconds(2))
      }
      await channel.stop()
    } else {
      _ = try await access.dial(id: id, timeout: .seconds(2), stagger: .zero, plan: { ([endpoint], .auto) })
    }
    #expect(relays.sockets.count == 1)
    #expect(relays.sockets.first?.isClosed == true)
    #expect(relays.connects.isEmpty)
  }

  enum Change: CaseIterable, Sendable { case signIn, reconnect, policy }

  @Test(arguments: Change.allCases)
  func pairedComputerChecksCurrentCompanyList(_ change: Change) async throws {
    let host = TestHost()
    let device = NoiseKeyPair()
    await host.pair(device.publicKey)
    let route = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [relay])
    await host.useRelay(route)
    await host.advertise([])
    let known = KnownHost(name: "Studio", publicKey: host.key.publicKey, addresses: [], relay: route)
    let relays = FakeRelays()
    relays.own(relay)
    relays.online(route.id, host: host)

    var listed = company
    listed.policyFlags = InstancePolicyFlags(allowedRelayOrigins: [relay])
    let signedOut = AccountSetup().account().pairingAccount
    let signedIn = await AccountSetup().signedIn().pairingAccount
    try #require(signedIn.id != nil)
    let owner = Mutex(change == .signIn ? signedOut : signedIn)
    let account: @Sendable () -> String? = { owner.withLock { $0.id } }
    let current = Mutex(InstancePolicy.evaluate(instance: listed, appVersion: "1.0.0"))
    let check = InstanceEgressGuard.relayCheck(
      instance: company, policy: { current.withLock { $0 } }, account: { owner.withLock { $0 } })
    let access = RemoteChannel.RelayAccess(
      token: { _ in nil }, account: account, allowed: { false }, recheckOwnRelay: check,
      open: { url, pin in
        try check(url)
        return try relays.open(url, pin)
      })
    let channel = RemoteChannel(
      host: known, client: ClientInfo(version: "1.0.0", platform: "ios"), deviceKey: { device },
      relay: access, account: account, timing: fastTiming, connect: { _ in throw TransportError.closed })
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let opened = relays.opened.count
    #expect(opened > 0)

    // A previously paired computer keeps its address even after the policy stops listing it.
    owner.withLock { $0 = signedIn }
    current.withLock { $0 = InstancePolicy.evaluate(instance: company, appVersion: "1.0.0") }
    switch change {
    case .reconnect: await channel.reconnect()
    case .signIn, .policy: await channel.accountChanged()
    }
    try await recorder.until { $0.states.last == .unreachable || relays.opened.count > opened }
    #expect(relays.opened.count == opened)
    #expect(recorder.reaches.last == .missed(relay: .companyBlocked))
    current.withLock { $0 = InstancePolicy.evaluate(instance: listed, appVersion: "1.0.0") }
    owner.withLock { $0 = signedOut }
    await channel.accountChanged()
    try await recorder.until { $0.states.last == .connected }
    await channel.stop()
    #expect(relays.opened.count > opened)
  }
}

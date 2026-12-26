import Foundation
import Synchronization
import Testing

@testable import YuyuKit

final class MemorySecrets: SecretStore {
  let secrets = Mutex<[String: Data]>([:])
  let adds = Mutex(0)

  func read(account: String) throws -> Data? { secrets.withLock { $0[account] } }

  func add(_ secret: Data, account: String) throws -> Data {
    adds.withLock { $0 += 1 }
    return secrets.withLock { secrets in
      if let kept = secrets[account] { return kept }
      secrets[account] = secret
      return secret
    }
  }

  func write(_ secret: Data, account: String) throws { secrets.withLock { $0[account] = secret } }

  func delete(account: String) throws { secrets.withLock { $0[account] = nil } }
}

@Suite struct DeviceKeys {
  @Test func makesTheKeyOnFirstUseAndKeepsIt() throws {
    let secrets = MemorySecrets()
    let key = try DeviceKeyStore(store: secrets).key()
    #expect(secrets.adds.withLock { $0 } == 1)
    #expect(try DeviceKeyStore(store: secrets).key().publicKey == key.publicKey)
    #expect(secrets.adds.withLock { $0 } == 1)
  }

  @Test func givesEveryCallerTheSameKey() async throws {
    let store = DeviceKeyStore(store: MemorySecrets())
    let keys = try await withThrowingTaskGroup(of: Data.self) { group in
      for _ in 0..<8 { group.addTask { try store.key().publicKey } }
      return try await group.reduce(into: Set<Data>()) { $0.insert($1) }
    }
    #expect(keys.count == 1)
  }
}

@Suite struct KnownHosts {
  private func file() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "kettu-\(UUID())/known-hosts.json")
  }

  @Test func keepsHostsAcrossLaunchesByTheirKey() throws {
    let file = file()
    let store = KnownHostStore(file: file)
    #expect(store.hosts.isEmpty)
    let key = NoiseKeyPair().publicKey
    var host = KnownHost(name: "Studio", publicKey: key, addresses: [DirectAddress(host: "192.168.1.20", port: 47123)])
    try store.save(host)
    host.name = "Studio 2"
    try store.save(host)
    try store.save(KnownHost(name: "dev-box", publicKey: NoiseKeyPair().publicKey, addresses: []))
    let reopened = KnownHostStore(file: file)
    #expect(reopened.hosts.map(\.name) == ["Studio 2", "dev-box"])
    #expect(reopened.hosts.first == host)

    try reopened.remove(host.id)
    #expect(KnownHostStore(file: file).hosts.map(\.name) == ["dev-box"])
  }

  @Test func namesAHostAsTheHostsNameADevice() {
    // The same derivation as a device's id on the host: SHA-256's first 16 bytes, in hex.
    let host = KnownHost(name: "Studio", publicKey: Data(repeating: 1, count: 32), addresses: [])
    #expect(host.id == "72cd6e8422c407fb6d098690f1130b7d")
  }

  @Test func keepsAHostThatRemovedThisDeviceAsRemoved() throws {
    let file = file()
    let store = KnownHostStore(file: file)
    var host = KnownHost(name: "Studio", publicKey: NoiseKeyPair().publicKey, addresses: [])
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.wasRemoved == false)
    host.wasRemoved = true
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.wasRemoved == true)
  }

  @Test func readsAFileWrittenBeforeHostsWereKeptAsRemoved() throws {
    let file = file()
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    let key = Data(repeating: 1, count: 32).base64EncodedString()
    let json = #"{"version":1,"hosts":[{"name":"Studio","publicKey":"\#(key)","addresses":[],"platform":"darwin"}]}"#
    try Data(json.utf8).write(to: file)
    let hosts = KnownHostStore(file: file).hosts
    #expect(hosts.map(\.name) == ["Studio"])
    #expect(hosts.first?.platform == "darwin")
    #expect(hosts.first?.wasRemoved == false)
    #expect(KnownHostStore(file: file).readout == .opened(damaged: 0))
  }

  private let desk = KnownHost(name: "Desk", publicKey: Data(repeating: 1, count: 32), addresses: [])
  private let laptop = KnownHost(name: "Laptop", publicKey: Data(repeating: 2, count: 32), addresses: [])

  private var damaged: String {
    let key = laptop.publicKey.base64EncodedString()
    return #"{"name":"Laptop", "publicKey":"\#(key)","addresses":17,"extra":[1.20,"],\"{"]}"#
  }

  private func write(_ file: URL, entries: String) throws {
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(#"{"version":1,"hosts":[\#(entries)]}"#.utf8).write(to: file)
  }

  private var legacy: String {
    #"{"name":"Desk","publicKey":"\#(desk.publicKey.base64EncodedString())","addresses":[]}"#
  }

  @Test func reconnectRetainsUnknownFieldsAndClearsKnownValues() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    let extra = #""next:field":{"precise":1.2300,"labels":["x,y","a\"}"]}"#
    let record = String(legacy.dropLast()) + #","account":"old","deviceName":"before",\#(extra)}"#
    try write(file, entries: record)
    let store = KnownHostStore(file: file)
    let pairing = try #require(store.pairingID(for: desk.publicKey))
    var connected = desk
    connected.deviceName = "after"
    try store.update(connected, pairing: pairing)
    try store.update(connected, pairing: pairing)
    #expect(KnownHostStore(file: file).hosts == [connected])
    let result = try String(contentsOf: file, encoding: .utf8)
    #expect(result.components(separatedBy: extra).count == 2)
    #expect(!result.contains("before"))
  }

  @Test func activatesOnlyOneHostPerKeyAndKeepsBothRecords() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    let duplicate = legacy.replacingOccurrences(of: "Desk", with: "Other")
    try write(file, entries: "\(legacy),\(damaged),\(duplicate)")
    let store = KnownHostStore(file: file)
    #expect(store.hosts == [desk])
    #expect(store.notificationHosts == [desk])
    try store.discardDamaged(confirmed: store.recovery)
    #expect(try String(contentsOf: file, encoding: .utf8).contains(duplicate))
    #expect(KnownHostStore(file: file).hosts == [desk])
    try store.remove(desk.id)
    #expect(KnownHostStore(file: file).hosts.isEmpty)
  }

  @Test func recoveryConfirmsTheBytesShownEvenAfterAnotherRead() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    try write(file, entries: "\(legacy),null")
    let store = KnownHostStore(file: file)
    let remove = store.recovery
    try write(file, entries: "\(legacy),17")
    store.open()
    #expect(throws: KnownHostStore.RecoveryError.changed) { try store.discardDamaged(confirmed: remove) }
    #expect(try String(contentsOf: file, encoding: .utf8).contains(",17"))
    try Data("first".utf8).write(to: file)
    store.open()
    let clear = store.recovery
    try Data("second".utf8).write(to: file)
    store.open()
    #expect(throws: KnownHostStore.RecoveryError.changed) { try store.startOver(confirmed: clear) }
    #expect(try Data(contentsOf: file) == Data("second".utf8))
    try store.startOver(confirmed: store.recovery)
    #expect(store.readout == .opened(damaged: 0))
  }

  @Test func recognizesStorageExhaustion() {
    #expect(KnownHostStore.isOutOfSpace(CocoaError(.fileWriteOutOfSpace)))
    #expect(KnownHostStore.isOutOfSpace(POSIXError(.ENOSPC)))
    #expect(!KnownHostStore.isOutOfSpace(CocoaError(.fileReadNoPermission)))
  }

  @Test func preservesDamagedEntriesAcrossOtherEdits() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    try write(file, entries: "\(damaged),\(legacy),null")
    let store = KnownHostStore(file: file)
    #expect(store.hosts == [desk])
    #expect(store.readout == .opened(damaged: 2))
    var renamed = desk
    renamed.name = "Office"
    let pairing = try #require(store.pairingID(for: desk.publicKey))
    try store.update(renamed, pairing: pairing)
    #expect(KnownHostStore(file: file).hosts == [renamed])
    #expect(try String(contentsOf: file, encoding: .utf8).contains(damaged))
    let other = KnownHost(name: "Other", publicKey: NoiseKeyPair().publicKey, addresses: [])
    try store.save(other)
    try store.remove(desk.id)
    #expect(try String(contentsOf: file, encoding: .utf8).contains(damaged))
    #expect(KnownHostStore(file: file).hosts == [other])
    try store.discardDamaged(confirmed: store.recovery)
    #expect(store.readout == .opened(damaged: 0))
    #expect(KnownHostStore(file: file).hosts == [other])
    #expect(try !String(contentsOf: file, encoding: .utf8).contains(damaged))
  }

  @Test func pairingAgainReplacesOnlyTheMatchingEntry() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    try write(file, entries: "\(damaged),\(legacy),\(damaged),17")
    try KnownHostStore(file: file).save(laptop)
    #expect(KnownHostStore(file: file).hosts == [laptop, desk])
    let stored = try String(contentsOf: file, encoding: .utf8)
    #expect(!stored.contains("extra"))
    #expect(stored.contains(",17"))
    #expect(KnownHostStore(file: file).readout == .opened(damaged: 1))
  }

  @Test func copiesTruncatedFileOnceAndRefusesWrites() throws {
    let file = file()
    let folder = file.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: folder) }
    try write(file, entries: legacy)
    let broken = Data(#"{"version":1,"hosts":["#.utf8)
    try broken.write(to: file)
    let store = KnownHostStore(file: file)
    #expect(throws: (any Error).self) { try store.save(laptop) }
    #expect(throws: (any Error).self) { try store.remove(desk.id) }
    _ = KnownHostStore(file: file)
    #expect(try Data(contentsOf: file) == broken)
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).count == 2)
    let copy = folder.appending(path: "known-hosts.damaged-1.json")
    #expect(try Data(contentsOf: copy) == broken)
    #expect(throws: (any Error).self) { try store.discardDamaged(confirmed: store.recovery) }
    try store.startOver(confirmed: store.recovery)
    #expect(store.readout == .opened(damaged: 0))
    #expect(try Data(contentsOf: copy) == broken)
    try store.save(laptop)
    #expect(KnownHostStore(file: file).hosts == [laptop])
  }

  @Test func preservesOriginalWhenCopyCannotBeSaved() throws {
    let file = file()
    let folder = file.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(
      at: folder.appending(path: "known-hosts.damaged-1.json"),
      withIntermediateDirectories: true)
    let broken = Data("[]".utf8)
    try broken.write(to: file)
    let store = KnownHostStore(file: file)
    #expect(throws: (any Error).self) { try store.save(laptop) }
    #expect(store.readout == .damagedFile(copy: nil))
    #expect(throws: (any Error).self) { try store.startOver(confirmed: store.recovery) }
    #expect(try Data(contentsOf: file) == broken)
    try FileManager.default.removeItem(at: folder.appending(path: "known-hosts.damaged-1.json"))
    #expect(!store.open())
    try store.startOver(confirmed: store.recovery)
    #expect(store.readout == .opened(damaged: 0))
  }

  @Test func resetRechecksTheFileAndKeepsEarlierCopies() throws {
    let file = file()
    let folder = file.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: folder) }
    try write(file, entries: legacy)
    let original = Data("first".utf8)
    try original.write(to: file)
    let store = KnownHostStore(file: file)
    let replacement = Data("second".utf8)
    try replacement.write(to: file)
    #expect(throws: (any Error).self) { try store.startOver(confirmed: store.recovery) }
    #expect(try Data(contentsOf: folder.appending(path: "known-hosts.damaged-1.json")) == original)
    #expect(try Data(contentsOf: folder.appending(path: "known-hosts.damaged-2.json")) == replacement)
    try write(file, entries: legacy)
    try store.startOver(confirmed: store.recovery)
    #expect(store.hosts == [desk])
    #expect(KnownHostStore(file: file).hosts == [desk])
  }

  @Test func retriesTemporarilyUnreadableFileBeforeSaving() throws {
    let file = file()
    let folder = file.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: folder) }
    try write(file, entries: legacy)
    let manager = FileManager.default
    try manager.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
    let store = KnownHostStore(file: file)
    #expect(throws: (any Error).self) { try store.save(laptop) }
    #expect(store.readout == .unavailable)
    #expect(store.notificationHosts == nil)
    #expect(throws: (any Error).self) { try store.startOver(confirmed: store.recovery) }
    #expect(try manager.contentsOfDirectory(atPath: folder.path).count == 1)
    try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    try store.save(laptop)
    #expect(KnownHostStore(file: file).hosts == [desk, laptop])
  }

  @Test func unreadablePairingsStopBeforeAskingTheComputer() async throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    try write(file, entries: legacy)
    try Data("broken".utf8).write(to: file)
    let store = KnownHostStore(file: file)
    let device = PairingDevice(name: "Phone", model: "Phone")
    let client = ClientInfo(version: "1", platform: "ios")
    let asked = Mutex(false)
    let pairing = AccountPairing(
      host: AccountHost(relayId: "desk", publicKey: desk.publicKey, name: "Desk", platform: "darwin", relays: []),
      device: device, client: client, deviceKey: { NoiseKeyPair() }, store: store
    ) {
      asked.withLock { $0 = true }
      throw TransportError.closed
    }
    var last: AccountPairing.Step?
    for await step in pairing.steps() { last = step }
    #expect(last == .failed(.storage))
    #expect(!asked.withLock { $0 })
    let code = PairingCode(
      hostKey: desk.publicKey, secret: Data(repeating: 3, count: 32),
      addresses: [DirectAddress(host: "127.0.0.1", port: 1)])
    let channel = RemoteChannel(
      pairing: code, device: device, client: client, deviceKey: { NoiseKeyPair() }, store: store,
      connect: { _ in
        asked.withLock { $0 = true }
        throw TransportError.closed
      })
    await #expect(throws: PairingError.storage) { try await channel.pair() }
    #expect(!asked.withLock { $0 })
    await channel.stop()
  }

  @Test func channelUpdatesKeepAnotherStoresChangesAndCannotReviveRemovedPairings() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    try write(file, entries: "\(legacy),\(damaged)")
    let store = KnownHostStore(file: file)
    let pairing = try #require(store.pairingID(for: desk.publicKey))
    let other = KnownHostStore(file: file)
    try other.save(laptop)
    var renamed = desk
    renamed.name = "Office"
    try store.update(renamed, pairing: pairing)
    #expect(KnownHostStore(file: file).hosts == [renamed, laptop])
    try other.remove(desk.id)
    try store.update(desk, pairing: pairing)
    #expect(KnownHostStore(file: file).hosts == [laptop])
  }

  @Test func checksTheCurrentFileBeforeChangingIt() throws {
    let file = file()
    defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    try write(file, entries: legacy)
    let store = KnownHostStore(file: file)
    #expect(store.hosts == [desk])
    let broken = Data("broken".utf8)
    try broken.write(to: file)
    #expect(throws: (any Error).self) { try store.save(laptop) }
    #expect(try Data(contentsOf: file) == broken)
  }

  @Test func persistsRelayRoutePreferenceAndDefaultsLegacyEntriesToFollow() throws {
    let file = file()
    let store = KnownHostStore(file: file)
    var host = KnownHost(
      name: "Dual Host", publicKey: NoiseKeyPair().publicKey, addresses: [], relayRoutePreference: .own)
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.relayRoutePreference == .own)

    host.relayRoutePreference = .official
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.relayRoutePreference == .official)

    host.relayRoutePreference = .preferOfficial
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.relayRoutePreference == .preferOfficial)

    host.relayRoutePreference = .preferCommunity
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.relayRoutePreference == .preferCommunity)

    host.relayRoutePreference = .preferOwn(origin: "https://relay.example.com")
    try store.save(host)
    #expect(
      KnownHostStore(file: file).hosts.first?.relayRoutePreference == .preferOwn(origin: "https://relay.example.com"))

    host.relayRoutePreference = .auto
    try store.save(host)
    #expect(KnownHostStore(file: file).hosts.first?.relayRoutePreference == .auto)

    // Legacy file written before relayRoutePreference existed defaults to `.follow`.
    let legacyFile = self.file()
    try FileManager.default.createDirectory(
      at: legacyFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    let key = Data(repeating: 2, count: 32).base64EncodedString()
    let json = #"{"version":1,"hosts":[{"name":"Legacy","publicKey":"\#(key)","addresses":[]}]}"#
    try Data(json.utf8).write(to: legacyFile)
    #expect(KnownHostStore(file: legacyFile).hosts.first?.relayRoutePreference == .follow)
  }

  @Test func classifiesOfficialRelayUsageWithoutMisclassifyingDirectOrOwnOnlyHosts() {
    let main = "https://relay.kettu.sh"
    let id = Relay.hostId(publicKey: Data(repeating: 7, count: 32))
    let ownOnly = HostRelay(id: id, urls: ["https://own.example.com"])
    let v4OwnOnly = HostRelay(id: id, urls: [], own: OwnRelayEndpoint(url: "https://own.example.com"))
    let officialOnly = HostRelay(id: id, urls: [main])
    let dual = HostRelay(id: id, urls: [main], own: OwnRelayEndpoint(url: "https://own.example.com"))
    let directOnly: HostRelay? = nil

    #expect(directOnly?.usesOfficialRelay(main: main) ?? false == false)
    #expect(!ownOnly.usesOfficialRelay(main: main))
    #expect(!v4OwnOnly.usesOfficialRelay(main: main))
    #expect(officialOnly.usesOfficialRelay(main: main))
    #expect(dual.usesOfficialRelay(main: main))
  }
}

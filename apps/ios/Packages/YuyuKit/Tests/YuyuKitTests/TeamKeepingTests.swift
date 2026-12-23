import CryptoKit
import Foundation
import Security
import Testing

@testable import YuyuKit

struct TeamKeepingTests {
  private let box = SecretBox()
  private let folder = TestFolder()
  private var vault: TeamVault { TeamVault(store: box) }
  private var files: TeamFiles { TeamFiles(root: folder.url) }
  private let place = TeamPlace(server: "s1", account: TeamWorld.id(3), team: TeamWorld.id(2))
  private let other = TeamPlace(server: "s1", account: TeamWorld.id(3), team: TeamWorld.id(9))

  @Test func keysStayInThisPhonesKeychain() throws {
    let store = try #require(TeamVault().store as? KeychainStore)
    // Items of the service other parts of the app and its extensions share would be theirs to read as well.
    #expect(store.service == "\(YuyuBrand.bundleId).teams")
    #expect(store.accessGroup == nil && store.sharedAccessGroupSuffix == nil)
    let item = store.attributes(of: Data([1]), account: "a", group: nil)
    let access = item[kSecAttrAccessible] as? String
    #expect(access == kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    #expect(item[kSecAttrSynchronizable] as? Bool == false)
  }

  @Test func anAppInstalledAgainStartsWithoutTheOldKeys() throws {
    try vault.write(TeamSecret(Data([1])), as: .device, of: place)
    // The Keychain cannot be cleared just yet, so the next launch has to.
    box.trouble = errSecInteractionNotAllowed
    #expect(throws: KeychainError.self) { try files.beginInstall { try vault.forgetAll() } }
    box.trouble = nil
    #expect(box.items.count == 1)
    try files.beginInstall { try vault.forgetAll() }
    #expect(box.items.isEmpty)

    try vault.write(TeamSecret(Data([2])), as: .device, of: place)
    try files.beginInstall { try vault.forgetAll() }
    #expect(box.items.count == 1)
  }

  @Test func aDiskThatCannotBeReadIsNoFirstLaunch() throws {
    try vault.write(TeamSecret(Data([1])), as: .device, of: place)
    // A folder where the mark should be cannot be read as a file.
    try FileManager.default.createDirectory(
      at: folder.url.appending(path: "installed"), withIntermediateDirectories: true)
    #expect(throws: (any Error).self) { try files.beginInstall { try vault.forgetAll() } }
    #expect(box.items.count == 1)
  }

  @Test func aKeychainThatCannotBeReadIsNotEmpty() throws {
    let key = try vault.cacheKey(of: place)
    let before = box.items
    box.trouble = errSecInteractionNotAllowed
    #expect(throws: KeychainError.self) { try vault.cacheKey(of: place) }
    #expect(throws: KeychainError.self) { try vault.read(.device, of: place, as: TeamVault.Device.self) }
    box.trouble = nil
    #expect(box.items == before)
    #expect(try vault.cacheKey(of: place) == key)
  }

  @Test func whatIsSavedOpensOnlyWithItsKeyAndInItsPlace() throws {
    let key = try vault.cacheKey(of: place)
    try files.write(["结算服务"], as: "state", of: place, key: key)
    #expect(try files.read("state", of: place, key: key) == ["结算服务"])
    #expect(try files.read("record", of: place, key: key, as: [String].self) == nil)
    #expect(try vault.cacheKey(of: other) != key)
    #expect(throws: TeamFiles.Trouble.damaged) {
      try files.read("state", of: place, key: vault.cacheKey(of: other), as: [String].self)
    }

    let server = folder.url.appending(path: "s1")
    let saved = server.appending(path: place.name).appending(path: "state")
    try FileManager.default.copyItem(at: saved, to: server.appending(path: place.name).appending(path: "record"))
    #expect(throws: TeamFiles.Trouble.damaged) { try files.read("record", of: place, key: key, as: [String].self) }
    var bytes = try Data(contentsOf: saved)
    bytes[bytes.count - 1] ^= 1
    try bytes.write(to: saved)
    #expect(throws: TeamFiles.Trouble.damaged) { try files.read("state", of: place, key: key, as: [String].self) }
  }

  @Test func whatIsSavedTellsNobodyWhoseItIs() throws {
    try files.write(["结算服务"], as: "state", of: place, key: vault.cacheKey(of: place))
    try vault.write(TeamVault.Keys(team: [1: TeamSecret(Data([1]))]), as: .keys, of: place)
    let paths = try #require(FileManager.default.subpaths(atPath: folder.url.path))
    for name in paths + box.items.keys { #expect(!name.contains(place.account) && !name.contains(place.team)) }
    let file = folder.url.appending(path: "s1/\(place.name)/state")
    #expect(try Data(contentsOf: file).range(of: Data("结算服务".utf8)) == nil)
    #expect(try folder.url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
  }

  @Test func forgettingOneTeamLeavesTheOthers() throws {
    let far = TeamPlace(server: "s2", account: place.account, team: place.team)
    let someone = TeamPlace(server: "s1", account: TeamWorld.id(4), team: place.team)
    for place in [place, other, far, someone] {
      let key = try vault.cacheKey(of: place)
      try vault.write(TeamVault.Device(TeamSuite.generateDevice()), as: .device, of: place)
      try files.write([place.team], as: "state", of: place, key: key)
    }
    try vault.forget(place)
    try files.forget(place)
    #expect(try vault.read(.device, of: place, as: TeamVault.Device.self) == nil)
    #expect(try files.names(of: place).isEmpty)
    for place in [other, far, someone] {
      #expect(try vault.read(.device, of: place, as: TeamVault.Device.self) != nil)
      #expect(try files.read("state", of: place, key: vault.cacheKey(of: place)) == [place.team])
    }

    try vault.forget(server: "s1")
    try files.forget(server: "s1")
    #expect(try vault.read(.device, of: far, as: TeamVault.Device.self) != nil)
    #expect(box.items.keys.allSatisfy { $0.hasPrefix("s2.") })
    #expect(try files.names(of: other).isEmpty && files.names(of: far) == ["state"])
    // There is nothing left to forget, which is fine.
    try vault.forget(place)
    try files.forget(place)
  }
}

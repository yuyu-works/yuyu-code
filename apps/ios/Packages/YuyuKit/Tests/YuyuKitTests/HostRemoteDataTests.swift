import Testing

@testable import YuyuKit

struct HostRemoteDataTests {
  @Test func disabledForwarding() throws {
    let json: JSONValue = ["enabled": false, "activeTunnels": []]
    let status = try json.decode(as: UserForwardsStatus.self)
    #expect(!status.allowed)
  }

  @Test func activeForwarding() throws {
    let json: JSONValue = [
      "enabled": true,
      "activeTunnels": [
        [
          "id": "t1", "deviceId": "d", "deviceName": "Phone", "host": "::1", "port": 8080, "via": "direct",
          "openedAt": 123,
        ]
      ],
    ]
    let status = try json.decode(as: UserForwardsStatus.self)
    let tunnel = try #require(status.activeTunnels.first)
    #expect(tunnel.tunnelId == "t1")
    #expect(tunnel.targetHost == "::1")
    #expect(tunnel.targetPort == 8080)
    #expect(HostAdminEvent(json: ["type": "forwards.changed", "status": json]) == .forwardsChanged(status))
  }

  @Test func listeningPorts() throws {
    let json: JSONValue = [["host": "::1", "port": 8080]]
    let ports = try json.decode(as: [DiscoveredLoopbackPort].self)
    #expect(ports.first?.address == "::1")
  }

  @Test func customInbox() throws {
    let json: JSONValue = [
      "resolvedDir": "/custom", "defaultDir": "/inbox", "isCustomDir": true, "freeBytes": 5000000000,
      "requireConfirm": false, "minFreeBytes": 0, "activeTransfers": 0,
      "recent": [
        [
          "transferId": "x", "filename": "notes.txt", "savedPath": "/custom/notes.txt", "sizeBytes": 8,
          "deviceId": "d", "deviceName": "Phone", "receivedAt": 123, "sha256Verified": true,
        ]
      ],
    ]
    let status = try json.decode(as: HostInboxStatus.self)
    #expect(status.dir == "/custom")
    #expect(!status.isDefaultDir)
    #expect(status.availableBytes == 5000000000)
    let item = try #require(status.recent.first)
    #expect(item.fileName == "notes.txt")
    #expect(item.fromDeviceId == "d")
    #expect(item.fromDeviceName == "Phone")
    #expect(item.completedAt == 123)
    #expect(HostAdminEvent(json: ["type": "inbox.changed", "status": json]) == .inboxChanged(status))
  }

  @Test func defaultInboxWithoutSpaceReading() throws {
    let json: JSONValue = [
      "resolvedDir": "/inbox", "defaultDir": "/inbox", "isCustomDir": false, "freeBytes": nil,
      "requireConfirm": true, "minFreeBytes": 0, "activeTransfers": 0, "recent": [],
    ]
    let status = try json.decode(as: HostInboxStatus.self)
    #expect(status.isDefaultDir)
    #expect(status.availableBytes == nil)
  }
}

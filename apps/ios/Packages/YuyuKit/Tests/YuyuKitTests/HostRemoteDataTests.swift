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

  @Test func legacyForwardingStatusAndEventUseTheOriginalTunnelFields() throws {
    let json: JSONValue = [
      "allowed": true,
      "activeTunnels": [
        ["tunnelId": "t", "targetHost": "127.0.0.1", "targetPort": 5173, "bytesIn": 8, "bytesOut": 9]
      ],
    ]
    let status = try json.decode(as: UserForwardsStatus.self)
    #expect(status.enabled)
    let tunnel = try #require(status.activeTunnels.first)
    #expect(tunnel.id == "t" && tunnel.host == "127.0.0.1" && tunnel.port == 5173)
    #expect(tunnel.bytesIn == 8 && tunnel.bytesOut == 9)
    #expect(HostAdminEvent(json: ["type": "forwards.changed", "status": json]) == .forwardsChanged(status))
  }

  @Test func legacyInboxStatusAndEventKeepCustomDirectoryAndSender() throws {
    let json: JSONValue = [
      "dir": "/demo/in", "isDefaultDir": false, "availableBytes": 4096,
      "recent": [
        [
          "transferId": "r", "fileName": "a.txt", "fromDeviceId": "d", "fromDeviceName": "Pad",
          "completedAt": 77, "savedPath": "/demo/in/a.txt", "sizeBytes": 2,
        ]
      ],
    ]
    let status = try json.decode(as: HostInboxStatus.self)
    #expect(status.resolvedDir == "/demo/in" && status.isCustomDir && status.freeBytes == 4096)
    let item = try #require(status.recent.first)
    #expect(item.transferId == "r" && item.filename == "a.txt" && item.savedPath == "/demo/in/a.txt")
    #expect(item.deviceId == "d" && item.deviceName == "Pad" && item.receivedAt == 77)
    #expect(item.sizeBytes == 2)
    #expect(HostAdminEvent(json: ["type": "inbox.changed", "status": json]) == .inboxChanged(status))
  }

  @Test func listeningPorts() throws {
    let json: JSONValue = [["host": "::1", "port": 8080]]
    let ports = try json.decode(as: [DiscoveredLoopbackPort].self)
    #expect(ports.first?.address == "::1")
  }

  @Test func oldPortLabelsSurviveAlongsideModernProcessNames() throws {
    let json: JSONValue = [
      ["address": "127.0.0.1", "port": 8080, "label": "Preview"],
      ["host": "::1", "port": 9090, "process": "node", "label": "Server"],
    ]
    let ports = try json.decode(as: [DiscoveredLoopbackPort].self)
    #expect(ports.map(\.host) == ["127.0.0.1", "::1"])
    #expect(ports.map { $0.process ?? $0.label ?? "" } == ["Preview", "node"])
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

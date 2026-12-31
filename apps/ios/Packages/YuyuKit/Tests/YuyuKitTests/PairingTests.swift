import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// Pairing codes the hosts' own `encodePairing` wrote, and texts their `decodePairing` refuses, by
/// tools/channel-fixtures/generate.mjs.
struct PairingCodeFixtures: Decodable {
  struct Code: Decodable, CustomTestStringConvertible {
    var name: String
    var text: String
    var link: String
    var version: Int
    var hostKey: String
    var secret: String
    var addresses: [DirectAddress]
    var relay: HostRelay?

    var testDescription: String { name }
  }

  struct Refused: Decodable, CustomTestStringConvertible {
    var name: String
    var text: String

    var testDescription: String { name }
  }

  var source: String
  var codes: [Code]
  var refused: [Refused]

  static let file: PairingCodeFixtures? = try? JSONDecoder().decode(
    PairingCodeFixtures.self, from: resource("pairing-codes"))
}

@Suite struct PairingCodes {
  @Test func readsTheFixtures() throws {
    let file = try #require(PairingCodeFixtures.file)
    #expect(file.codes.count == 12)
    #expect(file.codes.contains { $0.relay?.pin != nil })
    #expect(file.codes.contains { $0.relay != nil })
    #expect(file.refused.count >= 28)
    #expect(file.source.hasPrefix("KettuAI/Kettu "))
  }

  @Test(arguments: PairingCodeFixtures.file?.codes ?? [])
  func readsWhatTheHostsWrite(fixture: PairingCodeFixtures.Code) throws {
    for text in [fixture.text, fixture.link, "  \(fixture.link)\n"] {
      let code = try #require(PairingCode(link: text))
      #expect(code.version == fixture.version)
      #expect(toHex(code.hostKey) == fixture.hostKey)
      #expect(toHex(code.secret) == fixture.secret)
      #expect(code.addresses == fixture.addresses)
      #expect(code.relay == fixture.relay)
      #expect(code.needsRelay == (fixture.addresses.isEmpty && fixture.relay != nil))
    }
    #expect(PairingCode(fragment: fixture.text) == PairingCode(link: fixture.link))
    #expect(fixture.addresses.count <= PairingCode.maxAddresses)
  }

  @Test(arguments: PairingCodeFixtures.file?.refused ?? [])
  func refusesWhatTheHostsRefuse(fixture: PairingCodeFixtures.Refused) {
    #expect(PairingCode(link: fixture.text) == nil)
  }

  @Test func unwrapsTerminalLineBreaksInPairingLinks() throws {
    let fixture = try #require(PairingCodeFixtures.file?.codes.first)
    let expected = try #require(PairingCode(link: fixture.link))
    let split = fixture.text.index(fixture.text.startIndex, offsetBy: 24)
    let partA = fixture.text[..<split]
    let partB = fixture.text[split...]

    let wrappedPage = PairingCode.page.replacingOccurrences(of: "/pair", with: "/\npair")
    #expect(PairingCode(link: "\(PairingCode.page)#\(partA)\n\(partB)") == expected)
    #expect(PairingCode(link: "\(PairingCode.page)#\(partA)\r\n  \(partB)\n") == expected)
    #expect(PairingCode(link: "\(wrappedPage)#\(partA)\n\(partB)") == expected)
    #expect(PairingCode(link: "\(partA)\r\n\(partB)") == expected)
    #expect(PairingCode(link: "\(PairingCode.page) extra#\(fixture.text)") == nil)
    #expect(PairingCode(fragment: "\(partA)\n\(partB)") == nil)
  }

  @Test func derivesLinkPairingVerificationCodeFromHostTestVectors() {
    #expect(PairingCode.verificationCodeContext == Data("kettu-link-pair-code/1".utf8))
    #expect(PairingCode.verificationCodeContext.count == 22)
    #expect(PairingCode.verificationCodeContext != Discovery.codeContext)

    let vectors: [(Data, String)] = [
      (Data(repeating: 0x01, count: 32), "275808"),
      (Data(0..<32), "573037"),
      (Data(repeating: 0x00, count: 32), "497576"),
      (Data(repeating: 0x04, count: 32), "098632"),
    ]
    for (hash, expected) in vectors {
      #expect(PairingCode.verificationCode(handshakeHash: hash) == expected)
    }
  }

  @Test func rejectsNon32ByteHandshakeHashesForVerificationCode() {
    for length in [0, 1, 16, 31, 33, 64] {
      #expect(PairingCode.verificationCode(handshakeHash: Data(repeating: 0x01, count: length)) == nil)
    }
  }

  @Test func encodesAndDecodesV4DualRelayPairingCodesByteForByte() throws {
    let hostKey = Data((0..<32).map { UInt8($0 + 1) })
    let secret = Data((0..<32).map { UInt8($0 + 40) })
    let relayIdBytes = Data((0..<16).map { UInt8($0 + 80) })
    let relayId = Relay.base32(relayIdBytes)
    let officialUrl = "https://relay.kettu.sh"
    let regionUrl = "https://hk.relay.kettu.sh"
    let ownUrl = "https://203.0.113.7:7443"
    let ownPinBytes = Data((0..<32).map { UInt8($0 + 120) })
    let ownPin = ownPinBytes.base64URL
    let lan = DirectAddress(host: "192.168.1.20", port: 47123)

    // Construct raw v4 wire bytes manually per specification to verify exact cross-platform layout.
    var raw = Data([4])
    raw.append(hostKey)
    raw.append(secret)
    raw.append(relayIdBytes)
    raw.append(2)  // urlCount = 2
    for url in [officialUrl, regionUrl] {
      let ascii = Data(url.utf8)
      raw.append(UInt8(ascii.count))
      raw.append(ascii)
    }
    let ownAscii = Data(ownUrl.utf8)
    raw.append(UInt8(ownAscii.count))
    raw.append(ownAscii)
    raw.append(1)  // hasOwnPin = 1
    raw.append(ownPinBytes)
    let lanAscii = Data(lan.host.utf8)
    raw.append(UInt8(lanAscii.count))
    raw.append(lanAscii)
    raw.append(UInt8((lan.port >> 8) & 0xff))
    raw.append(UInt8(lan.port & 0xff))

    let fragment = raw.base64URL
    let decoded = try #require(PairingCode(fragment: fragment))
    #expect(decoded.version == PairingCode.dualRelayVersion)
    #expect(decoded.hostKey == hostKey)
    #expect(decoded.secret == secret)
    #expect(decoded.addresses == [lan])
    #expect(
      decoded.relay
        == HostRelay(
          id: relayId,
          urls: [officialUrl, regionUrl],
          pin: nil,
          own: OwnRelayEndpoint(url: ownUrl, pin: ownPin)))
    #expect(decoded.encode() == fragment)
    #expect(PairingCode(link: try #require(decoded.link)) == decoded)

    // Dual-relay v4 without direct addresses still does not require a Kettu account because own relay is present.
    let relayOnlyDual = PairingCode(
      hostKey: hostKey,
      secret: secret,
      addresses: [],
      relay: HostRelay(id: relayId, urls: [officialUrl], own: OwnRelayEndpoint(url: ownUrl, pin: ownPin)))
    #expect(relayOnlyDual.version == PairingCode.dualRelayVersion)
    #expect(relayOnlyDual.needsRelay)
    #expect(!relayOnlyDual.needsAccount(main: officialUrl))
    let encodedDual = try #require(relayOnlyDual.encode())
    #expect(PairingCode(fragment: encodedDual) == relayOnlyDual)

    // V4 with urlCount = 0 and unpinned http loopback own relay (hasOwnPin = 0).
    let ownOnlyV4 = PairingCode(
      hostKey: hostKey,
      secret: secret,
      addresses: [],
      relay: HostRelay(id: relayId, urls: [], own: OwnRelayEndpoint(url: "http://127.0.0.1:7080", pin: nil)))
    #expect(ownOnlyV4.version == PairingCode.dualRelayVersion)
    #expect(ownOnlyV4.relay?.isOwn(main: officialUrl) == true)
    #expect(!ownOnlyV4.needsAccount(main: officialUrl))
    let encodedOwnOnly = try #require(ownOnlyV4.encode())
    let decodedOwnOnly = try #require(PairingCode(fragment: encodedOwnOnly))
    #expect(decodedOwnOnly == ownOnlyV4)
    #expect(decodedOwnOnly.relay?.urls == [])
    #expect(decodedOwnOnly.relay?.own == OwnRelayEndpoint(url: "http://127.0.0.1:7080", pin: nil))
  }

  @Test func refusesMalformedV4PairingCodes() {
    let hostKey = Data(repeating: 0x11, count: 32)
    let secret = Data(repeating: 0x22, count: 32)
    let relayIdBytes = Data(repeating: 0x33, count: 16)
    let pinBytes = Data(repeating: 0x44, count: 32)

    func makeV4(
      urls: [String] = ["https://relay.kettu.sh"],
      ownUrl: String? = "https://own.example.com",
      hasOwnPin: UInt8? = 0,
      pin: Data? = nil,
      trailing: Data = Data()
    ) -> String {
      var bytes = Data([4])
      bytes.append(hostKey)
      bytes.append(secret)
      bytes.append(relayIdBytes)
      bytes.append(UInt8(urls.count))
      for url in urls {
        let data = Data(url.utf8)
        bytes.append(UInt8(data.count))
        bytes.append(data)
      }
      if let ownUrl {
        let data = Data(ownUrl.utf8)
        bytes.append(UInt8(data.count))
        bytes.append(data)
      }
      if let hasOwnPin { bytes.append(hasOwnPin) }
      if let pin { bytes.append(pin) }
      bytes.append(trailing)
      return bytes.base64URL
    }

    // Missing ownUrl section.
    #expect(PairingCode(fragment: makeV4(ownUrl: nil, hasOwnPin: nil)) == nil)
    // Empty ownUrl (length 0).
    #expect(PairingCode(fragment: makeV4(ownUrl: "", hasOwnPin: 0)) == nil)
    // Non-origin ownUrl (contains path).
    #expect(PairingCode(fragment: makeV4(ownUrl: "https://own.example.com/v1", hasOwnPin: 0)) == nil)
    // Invalid hasOwnPin flag (neither 0 nor 1).
    #expect(PairingCode(fragment: makeV4(hasOwnPin: 2)) == nil)
    // Missing hasOwnPin byte.
    #expect(PairingCode(fragment: makeV4(hasOwnPin: nil)) == nil)
    // hasOwnPin = 1 on plain http ownUrl must be rejected.
    #expect(PairingCode(fragment: makeV4(ownUrl: "http://127.0.0.1:7080", hasOwnPin: 1, pin: pinBytes)) == nil)
    // hasOwnPin = 1 with truncated pin (31 bytes).
    #expect(PairingCode(fragment: makeV4(hasOwnPin: 1, pin: Data(repeating: 0x44, count: 31))) == nil)
    // Too many official URLs (5 > maxRelays).
    #expect(
      PairingCode(
        fragment: makeV4(
          urls: [
            "https://relay.kettu.sh", "https://a.relay.kettu.sh", "https://b.relay.kettu.sh",
            "https://c.relay.kettu.sh", "https://d.relay.kettu.sh",
          ])) == nil)
    // Version 6 is unsupported.
    var v6 = Data([6])
    v6.append(hostKey)
    v6.append(secret)
    #expect(PairingCode(fragment: v6.base64URL) == nil)
  }

  @Test func encodesAndDecodesV5MultiRelayPairingCodesByteForByte() throws {
    let hostKey = Data((0..<32).map { UInt8($0 + 1) })
    let secret = Data((0..<32).map { UInt8($0 + 40) })
    let relayIdBytes = Data((0..<16).map { UInt8($0 + 80) })
    let relayId = Relay.base32(relayIdBytes)
    let officialMain = "https://relay.kettu.sh"
    let officialHk = "https://hk.relay.kettu.sh"
    let own1 = "https://own1.example.com"
    let own2 = "https://203.0.113.7:7443"
    let own2PinBytes = Data((0..<32).map { UInt8($0 + 120) })
    let own2Pin = own2PinBytes.base64URL
    let lan = DirectAddress(host: "192.168.1.20", port: 47123)

    // Construct raw v5 wire bytes manually per spec to verify exact cross-platform layout:
    // [0x05][hostKey:32][secret:32][relayId:16][flags:1][officialCount:1][urls...][ownCount:1][owns...][orderCount:1][order...][addrs...]
    var raw = Data([5])
    raw.append(hostKey)
    raw.append(secret)
    raw.append(relayIdBytes)
    raw.append(0x01 | 0x02 | 0x04)  // priority + official + community
    raw.append(2)  // officialCount = 2
    for url in [officialMain, officialHk] {
      let ascii = Data(url.utf8)
      raw.append(UInt8(ascii.count))
      raw.append(ascii)
    }
    raw.append(2)  // ownCount = 2
    // own[0]: unpinned
    let own1Ascii = Data(own1.utf8)
    raw.append(UInt8(own1Ascii.count))
    raw.append(own1Ascii)
    raw.append(0)
    // own[1]: pinned
    let own2Ascii = Data(own2.utf8)
    raw.append(UInt8(own2Ascii.count))
    raw.append(own2Ascii)
    raw.append(1)
    raw.append(own2PinBytes)
    // order: own[1], official, own[0], community -> [0x11, 0x00, 0x10, 0x01]
    raw.append(4)
    raw.append(contentsOf: [0x11, 0x00, 0x10, 0x01])
    // direct address
    let lanAscii = Data(lan.host.utf8)
    raw.append(UInt8(lanAscii.count))
    raw.append(lanAscii)
    raw.append(UInt8((lan.port >> 8) & 0xff))
    raw.append(UInt8(lan.port & 0xff))

    let fragment = raw.base64URL
    let decoded = try #require(PairingCode(fragment: fragment))
    #expect(decoded.version == PairingCode.multiRelayVersion)
    #expect(decoded.hostKey == hostKey)
    #expect(decoded.secret == secret)
    #expect(decoded.addresses == [lan])
    let relay = try #require(decoded.relay)
    #expect(relay.id == relayId)
    #expect(relay.urls == [officialMain, officialHk])
    #expect(relay.groups == [.official, .community])
    #expect(
      relay.owns == [
        OwnRelayEndpoint(url: own1, pin: nil),
        OwnRelayEndpoint(url: own2, pin: own2Pin),
      ])
    #expect(relay.own == OwnRelayEndpoint(url: own1, pin: nil))
    #expect(
      relay.policy
        == RelayPolicy(
          mode: .priority,
          order: ["own:\(own2)", "official", "own:\(own1)", "community"]))
    #expect(decoded.encode() == fragment)
    #expect(PairingCode(link: try #require(decoded.link)) == decoded)

    // Auto mode with zero own relays and explicit community-only group (flags = 0x04).
    let communityAuto = PairingCode(
      hostKey: hostKey,
      secret: secret,
      addresses: [],
      relay: HostRelay(
        id: relayId,
        urls: [officialMain],
        groups: [.community],
        policy: RelayPolicy(mode: .auto, order: ["community"])))
    #expect(communityAuto.version == PairingCode.multiRelayVersion)
    #expect(communityAuto.needsAccount(main: officialMain))
    let autoFragment = try #require(communityAuto.encode())
    let decodedAuto = try #require(PairingCode(fragment: autoFragment))
    #expect(decodedAuto == communityAuto)
    #expect(decodedAuto.relay?.policy?.mode == .auto)
    #expect(decodedAuto.relay?.groups == [.community])
    #expect(decodedAuto.relay?.owns == nil)

    // Multiple own relays without cloud URLs does NOT need a Kettu account and clamps at 4 own relays.
    let fiveOwns = (1...5).map { OwnRelayEndpoint(url: "https://own\($0).example.com") }
    let ownOnlyMulti = PairingCode(
      hostKey: hostKey,
      secret: secret,
      addresses: [],
      relay: HostRelay(
        id: relayId,
        urls: [],
        owns: fiveOwns,
        groups: [],
        policy: RelayPolicy(mode: .priority, order: fiveOwns.map { "own:\($0.url)" })))
    #expect(ownOnlyMulti.version == PairingCode.multiRelayVersion)
    #expect(!ownOnlyMulti.needsAccount(main: officialMain))
    let ownOnlyFragment = try #require(ownOnlyMulti.encode())
    let decodedOwnOnly = try #require(PairingCode(fragment: ownOnlyFragment))
    #expect(decodedOwnOnly.relay?.owns?.count == 4)
    #expect(decodedOwnOnly.relay?.groups == [])
    #expect(decodedOwnOnly.relay?.policy?.order.count == 4)
  }

  @Test func refusesMalformedV5PairingCodes() {
    let hostKey = Data(repeating: 0x11, count: 32)
    let secret = Data(repeating: 0x22, count: 32)
    let relayIdBytes = Data(repeating: 0x33, count: 16)
    let pinBytes = Data(repeating: 0x44, count: 32)

    func makeV5(
      flags: UInt8 = 0x05,
      urls: [String] = ["https://relay.kettu.sh"],
      owns: [(url: String, hasPin: UInt8, pin: Data?)] = [("https://own.example.com", 0, nil)],
      order: [UInt8] = [0x10, 0x01],
      truncateOrderCount: Bool = false
    ) -> String {
      var bytes = Data([5])
      bytes.append(hostKey)
      bytes.append(secret)
      bytes.append(relayIdBytes)
      bytes.append(flags)
      bytes.append(UInt8(urls.count))
      for url in urls {
        let data = Data(url.utf8)
        bytes.append(UInt8(data.count))
        bytes.append(data)
      }
      bytes.append(UInt8(owns.count))
      for own in owns {
        let data = Data(own.url.utf8)
        bytes.append(UInt8(data.count))
        bytes.append(data)
        bytes.append(own.hasPin)
        if let pin = own.pin { bytes.append(pin) }
      }
      if !truncateOrderCount {
        bytes.append(UInt8(order.count))
        bytes.append(contentsOf: order)
      }
      return bytes.base64URL
    }

    // Unknown flag bits (0x08) must be rejected.
    #expect(PairingCode(fragment: makeV5(flags: 0x08)) == nil)
    #expect(PairingCode(fragment: makeV5(flags: 0xFF)) == nil)
    // Too many official URLs (> 4).
    #expect(
      PairingCode(
        fragment: makeV5(
          urls: (1...5).map { "https://r\($0).relay.kettu.sh" })) == nil)
    // Too many own relays (> 4).
    #expect(
      PairingCode(
        fragment: makeV5(
          owns: (1...5).map { ("https://own\($0).example.com", 0, nil) })) == nil)
    // Out-of-range own slot index (0x11 when only 1 own relay exists).
    #expect(PairingCode(fragment: makeV5(order: [0x11])) == nil)
    // Unknown order slot token (0x02, 0x0F).
    #expect(PairingCode(fragment: makeV5(order: [0x02])) == nil)
    #expect(PairingCode(fragment: makeV5(order: [0x0F])) == nil)
    // Duplicate order slot tokens.
    #expect(PairingCode(fragment: makeV5(order: [0x01, 0x01])) == nil)
    #expect(PairingCode(fragment: makeV5(order: [0x10, 0x10])) == nil)
    // Too many order slots (> 8).
    #expect(PairingCode(fragment: makeV5(order: [0, 1, 2, 3, 4, 5, 6, 7, 8])) == nil)
    // Missing orderCount byte.
    #expect(PairingCode(fragment: makeV5(truncateOrderCount: true)) == nil)
    // Pin on plain http own URL.
    #expect(PairingCode(fragment: makeV5(owns: [("http://127.0.0.1:7080", 1, pinBytes)])) == nil)
    // Invalid hasPin flag (2).
    #expect(PairingCode(fragment: makeV5(owns: [("https://own.example.com", 2, nil)])) == nil)
  }

  @Test func matchesDesktopCanonicalV4PairingCodeVectorsByteForByte() throws {
    let hostKey = Data(0x01...0x20)
    let secret = Data(0x80...0x9f)
    let relayId = "aaaaaaaaaaaaaaaaaaaaaaaaaa"
    let ownPin = "oKGio6SlpqeoqaqrrK2ur7CxsrO0tba3uLm6u7y9vr8"
    let lan = DirectAddress(host: "192.168.1.10", port: 43210)
    #expect(Relay.base32(Data(count: 16)) == relayId)
    #expect(Data(0xa0...0xbf).base64URL == ownPin)

    let vectors: [(name: String, fragment: String, expected: PairingCode)] = [
      (
        "v4_dual_unpinned",
        "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8ggIGCg4SFhoeIiYqLjI2Oj5CRkpOUlZaXmJmam5ydnp8AAAAAAAAAAAAAAAAAAAAAARZodHRwczovL3JlbGF5LmtldHR1LnNoGWh0dHBzOi8vcmVsYXkuZXhhbXBsZS5jb20ADDE5Mi4xNjguMS4xMKjK",
        PairingCode(
          hostKey: hostKey,
          secret: secret,
          addresses: [lan],
          relay: HostRelay(
            id: relayId,
            urls: ["https://relay.kettu.sh"],
            own: OwnRelayEndpoint(url: "https://relay.example.com", pin: nil)))
      ),
      (
        "v4_dual_pinned",
        "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8ggIGCg4SFhoeIiYqLjI2Oj5CRkpOUlZaXmJmam5ydnp8AAAAAAAAAAAAAAAAAAAAAAhZodHRwczovL3JlbGF5LmtldHR1LnNoG2h0dHBzOi8vaGstMS5yZWxheS5rZXR0dS5zaBhodHRwczovLzIwMy4wLjExMy43Ojc0NDMBoKGio6SlpqeoqaqrrK2ur7CxsrO0tba3uLm6u7y9vr8MMTkyLjE2OC4xLjEwqMo",
        PairingCode(
          hostKey: hostKey,
          secret: secret,
          addresses: [lan],
          relay: HostRelay(
            id: relayId,
            urls: ["https://relay.kettu.sh", "https://hk-1.relay.kettu.sh"],
            own: OwnRelayEndpoint(url: "https://203.0.113.7:7443", pin: ownPin)))
      ),
      (
        "v4_zero_official_unpinned",
        "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8ggIGCg4SFhoeIiYqLjI2Oj5CRkpOUlZaXmJmam5ydnp8AAAAAAAAAAAAAAAAAAAAAABlodHRwczovL3JlbGF5LmV4YW1wbGUuY29tAA",
        PairingCode(
          hostKey: hostKey,
          secret: secret,
          addresses: [],
          relay: HostRelay(
            id: relayId,
            urls: [],
            own: OwnRelayEndpoint(url: "https://relay.example.com", pin: nil)))
      ),
    ]

    for vector in vectors {
      let decoded = try #require(PairingCode(fragment: vector.fragment), "\(vector.name)")
      #expect(decoded.version == PairingCode.dualRelayVersion)
      #expect(decoded == vector.expected)
      #expect(decoded.encode() == vector.fragment)
      #expect(PairingCode(link: "\(PairingCode.page)#\(vector.fragment)") == vector.expected)
    }
  }
}

@Suite struct DeviceNames {
  @Test func cleansUpANameAsTheHostsDo() {
    #expect(normalizedDeviceName("  Pocket\n") == "Pocket")
    #expect(normalizedDeviceName("a\u{7}b\u{7f}c") == "abc")
    #expect(normalizedDeviceName("\u{feff}\u{3000}Amigo's iPhone\u{a0}") == "Amigo's iPhone")
    #expect(normalizedDeviceName(String(repeating: "x", count: 70)) == String(repeating: "x", count: 64))
    // Cut to 64 scalars, then trimmed again.
    #expect(normalizedDeviceName(String(repeating: "y", count: 63) + "  z") == String(repeating: "y", count: 63))
    #expect(normalizedDeviceName(String(repeating: "🦊", count: 65))?.unicodeScalars.count == 64)
    #expect(normalizedDeviceName(" \n\t ") == nil)
    #expect(normalizedDeviceName(String(repeating: "a", count: 1025)) == nil)
  }

  @Test func validatesAgentNamesAgainstHostLimit() {
    #expect(normalizedAgentName("  Claude 主号 \n") == "Claude 主号")
    #expect(normalizedAgentName("a\u{7}b\u{7f}c") == "abc")
    #expect(normalizedAgentName(" \n\t ") == nil)
    #expect(
      normalizedAgentName(String(repeating: "x", count: maxAgentName)) == String(repeating: "x", count: maxAgentName))
    #expect(normalizedAgentName(String(repeating: "x", count: maxAgentName + 1)) == nil)
    #expect(isAgentNameTooLong(String(repeating: "x", count: maxAgentName)) == false)
    #expect(isAgentNameTooLong(String(repeating: "x", count: maxAgentName + 1)) == true)
    #expect(normalizedAgentName(String(repeating: "🦊", count: maxAgentName))?.unicodeScalars.count == maxAgentName)
    #expect(isAgentNameTooLong(String(repeating: "🦊", count: maxAgentName + 1)) == true)
  }
}

@Suite struct PairingConnectionFixture {
  @Test func reproducesTheHandshakeAndTheHelloAsThePairingDevice() throws {
    let file = try #require(ChannelFixtures.file)
    let keys = file.connection
    let fixture = try #require(file.pairing)
    var initiator = try NoiseHandshake(
      pattern: .ikpsk1, role: .initiator(remoteStaticKey: fromHex(keys.hostPublic)),
      staticKey: try NoiseKeyPair(rawPrivateKey: fromHex(keys.deviceStatic)), psk: fromHex(fixture.secret),
      ephemeral: try NoiseKeyPair(rawPrivateKey: fromHex(keys.deviceEphemeral)))
    #expect(toHex(try initiator.writeMessage()) == fixture.messages[0])
    #expect(try initiator.readMessage(fromHex(fixture.messages[1])).isEmpty)
    #expect(toHex(try initiator.handshakeHash) == fixture.handshakeHash)

    let hello = helloMessage(
      ClientInfo(version: "0.1.0", platform: "ios"), pairing: PairingDevice(name: "iPhone", model: "iPhone"))
    #expect(hello == fixture.hello)
    var channel = NoiseChannel(ciphers: try initiator.split())
    #expect(try channel.seal(.json(hello)).map(toHex) == fixture.helloFrames)
    let welcome = try #require(try channel.open(fromHex(fixture.welcomeFrames[0])))
    #expect(welcome == .json(fixture.welcome))
    #expect(Welcome(json: fixture.welcome)?.deviceName == "iPhone")
  }
}

private let device = PairingDevice(name: "iPhone", model: "iPhone")

private struct PairingSetup {
  let host = TestHost()
  let deviceKey = NoiseKeyPair()
  let secret = Data((0..<32).map { UInt8($0) })
  let store = KnownHostStore(file: FileManager.default.temporaryDirectory.appending(path: "kettu-\(UUID()).json"))
  let loopback = DirectAddress(host: "127.0.0.1", port: 47123)

  func code(secret: Data? = nil, addresses: [DirectAddress]? = nil) -> PairingCode {
    PairingCode(hostKey: host.key.publicKey, secret: secret ?? self.secret, addresses: addresses ?? [loopback])
  }

  func channel(
    _ code: PairingCode? = nil, link: PairingStart? = nil, store: KnownHostStore? = nil,
    timing: RemoteChannel.Timing = fastTiming,
    connect: RemoteChannel.Connect? = nil
  ) -> RemoteChannel {
    let host = host
    let deviceKey = deviceKey
    return RemoteChannel(
      pairing: code ?? self.code(), device: device, client: ClientInfo(version: "1.2.3", platform: "ios"),
      deviceKey: { deviceKey }, store: store ?? self.store, link: link, timing: timing,
      connect: connect ?? { address in
        guard address.host == "127.0.0.1" else { throw TransportError.closed }
        return await host.connect()
      })
  }
}

private final class Flag: Sendable {
  private let value = Mutex(0)
  private let codes = Mutex<[String]>([])
  func raise(_ code: String = "") {
    value.withLock { $0 += 1 }
    if !code.isEmpty { codes.withLock { $0.append(code) } }
  }
  var count: Int { value.withLock { $0 } }
  var lastCode: String? { codes.withLock { $0.last } }
}

@Suite @MainActor struct ExternalPairings {
  private final class Lock {
    var state = AppLockState(isEnabled: true, locked: false)
  }

  private let lock: Lock
  private let links: PairingLinks
  private let setup = PairingSetup()

  init() {
    let lock = Lock()
    self.lock = lock
    links = PairingLinks(isLocked: { lock.state.locked })
  }

  private func welcome(secret: Data? = nil) async throws -> (PairingStart, RemoteChannel) {
    let code = setup.code(secret: secret)
    let request = try #require(links.open(URL(string: code.link!)!))
    let input = try #require(links.confirm(request))
    try #require(input == .code(code))
    await setup.host.open(code: code.secret)
    let channel = setup.channel(code, link: request)
    _ = try await channel.pair()
    return (request, channel)
  }

  @Test(arguments: ["restored", "accepted", "direct"])
  func forgottenComputerCannotBeWrittenByAnOldChannel(origin: String) async throws {
    let host = setup.host
    let store = setup.store
    let channel: RemoteChannel
    if origin == "direct" {
      await host.open(code: setup.secret)
      channel = setup.channel()
      _ = try await channel.pair()
    } else {
      let (start, paired) = try await welcome()
      let saved = try #require(try links.accept(paired, for: start))
      if origin == "restored" {
        await paired.stop()
        channel = RemoteChannel(
          host: saved, client: ClientInfo(version: "1", platform: "ios"),
          deviceKey: { [device = setup.deviceKey] in device }, store: store, timing: fastTiming,
          connect: { address in
            guard address.host == "127.0.0.1" else { throw TransportError.closed }
            return await host.connect()
          })
        _ = channel.messages()
        try await waitFor { await channel.latestAttachSnapshot != nil }
      } else {
        channel = paired
      }
    }
    let known = try #require(store.hosts.first)
    try store.remove(known.id)
    // Keep the transport alive, as it is while notification deregistration is outstanding.
    try await host.send(["type": "addresses", "addresses": [["host": "10.0.0.8", "port": 47123]]])
    try await host.renameHost(to: "Late update")
    try await waitFor { await channel.host.name == "Late update" }
    #expect(store.hosts.isEmpty)
    #expect(KnownHostStore(file: store.file).hosts.isEmpty)

    // A later pairing with the same public key must not revive the original writer.
    var replacement = known
    replacement.name = "Paired again"
    try store.save(replacement)
    try await host.renameHost(to: "Old channel")
    try await waitFor { await channel.host.name == "Old channel" }
    #expect(store.hosts == [replacement])
    #expect(KnownHostStore(file: store.file).hosts == [replacement])
    await channel.stop()
  }

  @Test func legacyRollbackCannotProveRemoval() async throws {
    await setup.host.offer(features: ["pairing-rollback-v1"])
    let (_, channel) = try await welcome()
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(await setup.host.requests.allSatisfy { $0["method"] != "pairing.rollback" })
  }

  @Test func cancellationAfterDeliveryReclaimsOnlyUnsentGrant() async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    await setup.host.offer(features: [accountAttachFeature], daemon: HandoffService.metadata)
    let (start, channel) = try await welcome()
    let snapshot = try #require(await channel.latestAttachSnapshot)
    let active = Mutex(true)
    cloud.state.withLock { state in
      state.hook = { phase in if phase == "deliver" { active.withLock { $0 = false } } }
    }
    await #expect(throws: CancellationError.self) {
      _ = try await channel.attachDaemonAccount(
        using: account, owner: account.pairingAccount, snapshot: snapshot, mode: .new,
        isAuthorized: { active.withLock { $0 } }, commit: { false })
    }
    try await waitFor { cloud.steps.contains("revokeUnused") }
    #expect(cloud.steps == ["prepare", "deliver", "revokeUnused"])
    #expect(await setup.host.requests.allSatisfy { $0["method"] != "account.attach" })
    links.cancel(start)
    await links.discard(channel)
  }

  @Test(arguments: ["cancel", "lock", "replace"], [false, true])
  func abandonOnlyFreshApproval(reason: String, trusted: Bool) async throws {
    if trusted { await setup.host.pair(setup.deviceKey.publicKey) }
    await setup.host.offer(features: ["pairing-rollback-v2"])
    let (request, channel) = try await welcome()
    let hello = try #require(await setup.host.hellos.first)
    guard case .array(let features) = hello["features"] else { Issue.record("Missing hello features"); return }
    #expect(features.contains("pairing-rollback-v2"))
    links.track(channel, for: request)
    switch reason {
    case "lock":
      _ = lock.state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 0)
      links.interrupt()
    case "replace":
      let next = setup.code(secret: Data(repeating: 67, count: 32))
      _ = links.open(URL(string: next.link!)!)
    default: links.cancel(request)
    }
    let host = setup.host
    try await waitFor { await host.requests.contains { $0["method"] == "pairing.rollback" } }
    await links.discard(channel)
    #expect(try links.accept(channel, for: request) == nil)
    #expect(setup.store.hosts.isEmpty)
    #expect(await setup.host.trustedDevices == (trusted ? 1 : 0))
    let requests = await setup.host.requests.filter { $0["type"] == "request" }
    #expect(requests.count == 1)
    #expect(requests.first?["method"] == "pairing.rollback")
    #expect(requests.first?["params"] == .object([:]))
    #expect(!links.needsDeviceReview)
  }

  @Test(arguments: ["new", "existing", "legacy", "unknown"])
  func rollsBackAnOfficialRelayPairingWhenTheAccountChangesBeforeWelcome(_ approval: String) async throws {
    let host = setup.host
    let relay = HostRelay(id: Relay.hostId(publicKey: host.key.publicKey), urls: [mainRelay])
    let code = PairingCode(hostKey: host.key.publicKey, secret: setup.secret, addresses: [], relay: relay)
    let request = links.review(.code(code))
    try #require(links.confirm(request) == .code(code))
    let relays = FakeRelays()
    relays.online(relay.id, host: host)
    let reply = Latch()
    relays.set(.held(reply), for: mainRelay)
    let account = Mutex<String?>("account-a")
    let channel = RemoteChannel(
      pairing: code, device: device, client: ClientInfo(version: "1", platform: "ios"),
      deviceKey: { [key = setup.deviceKey] in key }, store: setup.store, link: request,
      relay: .init(main: mainRelay, token: { _ in "token-a" }, open: relays.open),
      account: { account.withLock { $0 } }, timing: fastTiming, connect: { _ in throw TransportError.closed })
    links.track(channel, for: request)
    if approval == "existing" { await host.pair(setup.deviceKey.publicKey) }
    if approval != "legacy" { await host.offer(features: [pairingRollbackFeature]) }
    if approval == "unknown" { await host.failRollback(writeFailed: false) }
    await host.open(code: code.secret, answer: .wait)
    let pairing = Task { try await channel.pair() }
    try await waitFor { await host.isAsking }
    reply.shut()
    defer { reply.open() }
    try await host.confirm(true)
    try await waitFor { reply.held == 1 }
    #expect(await host.trustedDevices == 1)
    account.withLock { $0 = "account-b" }
    reply.open()

    await #expect(throws: PairingError.wrongAccount) { try await pairing.value }
    #expect(try links.accept(channel, for: request) == nil)
    await links.discard(channel)
    #expect(relays.opened.count == 1)
    let requests = await host.requests
    if approval == "legacy" {
      #expect(requests.isEmpty)
    } else {
      #expect(requests.count == 1)
      #expect(requests.first?["method"] == "pairing.rollback")
      #expect(requests.first?["params"] == .object([:]))
    }
    #expect(await host.trustedDevices == (approval == "new" ? 0 : 1))
    #expect(links.needsDeviceReview == (approval == "legacy" || approval == "unknown"))
    #expect(setup.store.hosts.isEmpty)
  }

  @Test func lateCleanupAfterNewApprovalCannotRemoveItsTrust() async throws {
    await setup.host.offer(features: ["pairing-rollback-v2"])
    let (_, stale) = try await welcome()
    let (new, current) = try await welcome(secret: Data(repeating: 83, count: 32))
    let saved = try #require(try links.accept(current, for: new))
    await links.discard(stale)
    await links.discard(current)
    #expect(await setup.host.trustedDevices == 1)
    #expect(await setup.host.requests.filter { $0["method"] == "pairing.rollback" }.count == 1)
    #expect(try await current.request("echo", "alive") == "alive")
    #expect(KnownHostStore(file: setup.store.file).hosts == [saved])
    #expect(!links.needsDeviceReview)
    await current.stop()
  }

  @Test(arguments: [false, true], ["prepare", "deliver"])
  func droppedPairingDuringRefreshCannotDelegate(stop: Bool, phase: String) async throws {
    let host = setup.host
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    await host.offer(features: [accountAttachFeature, "pairing-rollback-v2"], daemon: HandoffService.metadata)
    let (request, channel) = try await welcome()
    let snapshot = try #require(await channel.latestAttachSnapshot)
    let refreshed = Flag()
    cloud.state.withLock { state in
      state.failure = phase + "-retry"
      state.hook = { action in
        guard action == "refresh" else { return }
        if stop {
          await channel.stop()
        } else {
          await host.drop()
          for await event in channel.messages() {
            if case .state(.unreachable) = event { break }
          }
        }
        refreshed.raise()
      }
    }
    defer { cloud.state.withLock { $0.hook = nil } }
    await #expect(throws: CancellationError.self) {
      _ = try await channel.attachDaemonAccount(
        using: account, owner: account.pairingAccount, snapshot: snapshot, mode: .new,
        isAuthorized: { links.allows(.code(setup.code()), for: request) }, commit: { false })
    }
    #expect(refreshed.count == 1)
    if phase == "deliver" { try await waitFor { cloud.steps.last == "discard" } }
    #expect(cloud.steps == (phase == "prepare" ? ["prepare"] : ["prepare", "deliver", "discard"]))
    #expect(await channel.latestAttachSnapshot != nil)
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(setup.store.hosts.isEmpty)
  }

  private final class RequestStore: SecretStore {
    let memory = MemorySecrets()
    let writes = Mutex(0)

    func read(account: String) throws -> Data? { try memory.read(account: account) }
    func delete(account: String) throws { try memory.delete(account: account) }

    func add(_ secret: Data, account: String) throws -> Data {
      if account.hasPrefix("yuyu-daemon-retry-") { writes.withLock { $0 += 1 } }
      return try memory.add(secret, account: account)
    }

    func write(_ secret: Data, account: String) throws {
      if account.hasPrefix("yuyu-daemon-retry-") { writes.withLock { $0 += 1 } }
      try memory.write(secret, account: account)
    }
  }

  /// Exercise the same channel boundary used by HostModel with every other precondition satisfied.
  private func expectNoBackfill(
    _ channel: RemoteChannel, account: YuyuAccount, cloud: HandoffService, store: RequestStore
  ) async throws {
    let snapshot = try #require(await channel.latestAttachSnapshot)
    try #require(snapshot.account == nil && snapshot.features.contains(accountAttachFeature))
    try #require(snapshot.daemon?.clientInfo.verifiedHostId == KnownHost.deviceId(setup.host.key.publicKey))
    try #require(account.pairingAccount.isCurrent && account.pairingAccount.id == "account-a")
    try #require(store.writes.withLock { $0 } == 0)
    await #expect(throws: CancellationError.self) {
      _ = try await channel.attachDaemonAccount(
        using: account, owner: account.pairingAccount, snapshot: snapshot, mode: .existing,
        isAuthorized: { true }, commit: { true })
    }
    #expect(store.writes.withLock { $0 } == 0)
    #expect(cloud.steps.filter { $0 == "prepare" }.isEmpty)
    #expect(cloud.steps.filter { $0 == "deliver" }.isEmpty)
    #expect(await setup.host.requests.filter { $0["method"] == "account.attach" }.isEmpty)
    #expect(await channel.latestAttachSnapshot?.account == nil)
    #expect(setup.store.hosts.count == 1)
    #expect(setup.store.hosts.first?.account == nil)
    #expect(await setup.host.trustedDevices == 1)
  }

  @Test func reconnectAfterIndependentSignInAndRemovalCannotSignTheComputerBackIn() async throws {
    let cloud = HandoffService()
    let store = RequestStore()
    let account = cloud.account(store: store)
    try await cloud.signIn(account)
    let host = setup.host
    await host.offer(features: [accountAttachFeature], daemon: HandoffService.metadata)
    await host.signIn("account-a")
    let (request, channel) = try await welcome()
    let initial = try #require(await channel.latestAttachSnapshot)
    try #require(initial.account == "account-a")
    let saved = try #require(try links.accept(channel, for: request))
    try #require(saved.account == "account-a")
    // Account removal clears the computer login but preserves device trust.
    await host.signIn(nil)
    await host.drop()
    try await waitFor { await channel.latestAttachSnapshot?.welcomeId != initial.welcomeId }
    try await expectNoBackfill(channel, account: account, cloud: cloud, store: store)
    await channel.stop()
  }

  @Test func signingInOnThePhoneAfterOfflinePairingDoesNotSignInTheComputer() async throws {
    let cloud = HandoffService()
    let store = RequestStore()
    let account = cloud.account(store: store)
    await setup.host.offer(features: [accountAttachFeature], daemon: HandoffService.metadata)
    let (request, channel) = try await welcome()
    let saved = try #require(try links.accept(channel, for: request))
    try #require(saved.account == nil && account.pairingAccount.id == nil)
    try await cloud.signIn(account)
    try await expectNoBackfill(channel, account: account, cloud: cloud, store: store)
    await channel.stop()
  }

  @Test func explicitlyPairingAgainCanSignInAnExistingComputer() async throws {
    let cloud = HandoffService()
    let store = RequestStore()
    let account = cloud.account(store: store)
    let host = setup.host
    await host.offer(features: [accountAttachFeature], daemon: HandoffService.metadata)
    let (original, old) = try await welcome()
    let saved = try #require(try links.accept(old, for: original))
    try #require(saved.account == nil)
    await old.stop()
    try await cloud.signIn(account)
    let owner = account.pairingAccount
    let code = setup.code(secret: Data(repeating: 71, count: 32))
    let review = links.review(.code(code))
    let decision = try #require(links.confirm(review, owner: owner))
    await host.open(code: code.secret)
    let channel = setup.channel(code, link: decision.attempt)
    links.track(channel, for: review)
    _ = try await channel.pair()
    let snapshot = try #require(await channel.latestAttachSnapshot)
    let result = try await channel.attachDaemonAccount(
      using: account, owner: owner, snapshot: snapshot, mode: .existing,
      isAuthorized: { links.allows(.code(code), for: review) },
      commit: { try links.accept(channel, for: review) != nil })
    #expect(result.status == .attached)
    #expect(store.writes.withLock { $0 } == 1)
    #expect(cloud.steps == ["prepare", "deliver"])
    #expect(cloud.modes == ["existing"])
    #expect(await host.requests.filter { $0["method"] == "account.attach" }.count == 1)
    #expect(await channel.latestAttachSnapshot?.account == "account-a")
    #expect(setup.store.hosts.first?.account == "account-a")
    #expect(await host.trustedDevices == 1)
    await channel.stop()
  }

  @Test func identicalWelcomeOnNewConnectionCannotStartBackfill() async throws {
    let cloud = HandoffService()
    let store = RequestStore()
    let account = cloud.account(store: store)
    try await cloud.signIn(account)
    let host = setup.host
    await host.offer(features: [accountAttachFeature], daemon: HandoffService.metadata)
    await host.open(code: setup.secret)
    let channel = setup.channel()
    _ = try await channel.pair()
    let snapshot = try #require(await channel.latestAttachSnapshot)
    await host.drop()
    try await waitFor { await channel.latestAttachSnapshot?.welcomeId != snapshot.welcomeId }
    await #expect(throws: CancellationError.self) {
      _ = try await channel.attachDaemonAccount(
        using: account, owner: account.pairingAccount, snapshot: snapshot, mode: .existing,
        isAuthorized: { true }, commit: { true })
    }
    try await expectNoBackfill(channel, account: account, cloud: cloud, store: store)
    await channel.stop()
  }

  @Test func disconnectedBeforeRollbackNeedsReviewWithoutRemovingById() async throws {
    await setup.host.offer(features: ["pairing-rollback-v2"])
    let (request, channel) = try await welcome()
    await setup.host.drop()
    links.cancel(request)
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(await setup.host.trustedDevices == 1)
    #expect(await setup.host.requests.allSatisfy { $0["type"] != "request" })
  }

  @Test(arguments: [false, true])
  func uncertainRollbackNeedsReview(writeFailed: Bool) async throws {
    await setup.host.offer(features: ["pairing-rollback-v2"])
    await setup.host.failRollback(writeFailed: writeFailed)
    let (request, channel) = try await welcome()
    links.cancel(request)
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(await setup.host.trustedDevices == 1)
    #expect(await setup.host.requests.filter { $0["type"] == "request" }.count == 1)
  }

  @Test func manualHandoffCannotOverwriteOrDiscardAnotherAttempt() async throws {
    let first = links.review(.code(setup.code()))
    #expect(links.confirm(first) == .code(setup.code()))
    await setup.host.open(code: setup.secret)
    await setup.host.offer(features: ["pairing-rollback-v2"])
    let old = setup.channel(link: first)
    _ = try await old.pair()
    #expect(setup.store.hosts.isEmpty)
    let fresh = setup.code(secret: Data(repeating: 87, count: 32))
    await setup.host.open(code: fresh.secret)
    let next = links.review(.code(fresh))
    #expect(links.confirm(next) == .code(fresh))
    let current = setup.channel(fresh, link: next)
    _ = try await current.pair()
    #expect(try links.accept(old, for: next) == nil)
    let saved = try #require(try links.accept(current, for: next))
    await links.discard(old)
    #expect(try links.accept(old, for: first) == nil)
    #expect(KnownHostStore(file: setup.store.file).hosts == [saved])
    #expect(await setup.host.trustedDevices == 1)
    await current.stop()
  }

  @Test func lostRollbackReplyNeedsReviewWithoutRetryingById() async throws {
    await setup.host.offer(features: ["pairing-rollback-v2"])
    await setup.host.ignoreRollback()
    let (request, channel) = try await welcome()
    links.cancel(request)
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(await setup.host.trustedDevices == 1)
    #expect(await setup.host.requests.filter { $0["type"] == "request" }.count == 1)
  }

  @Test func legacyApprovalBeforeUnavailableNeedsReview() async throws {
    let request = try #require(links.open(URL(string: setup.code().link!)!))
    _ = try #require(links.confirm(request))
    await setup.host.open(code: setup.secret, answer: .approveThenClose(.unavailable))
    let channel = setup.channel(link: request)
    links.track(channel, for: request)
    await #expect(throws: PairingError.closing(.unavailable)) { try await channel.pair() }
    #expect(await channel.latestAttachSnapshot == nil)
    #expect(await setup.host.trustedDevices == 1)
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(setup.store.hosts.isEmpty)
    #expect(await setup.host.requests.isEmpty)
  }

  @Test(arguments: [false, true])
  func refusedOrUnsentApprovalNeedsNoReview(sent: Bool) async throws {
    let request = try #require(links.open(URL(string: setup.code().link!)!))
    _ = try #require(links.confirm(request))
    if sent { await setup.host.open(code: setup.secret, answer: .reject) }
    let channel = setup.channel(link: request)
    links.track(channel, for: request)
    let failure = sent ? PairingError.closing(.rejected) : .codeNotValid
    await #expect(throws: failure) { try await channel.pair() }
    #expect(await setup.host.hellos.count == (sent ? 1 : 0))
    await links.discard(channel)
    #expect(!links.needsDeviceReview)
    #expect(await setup.host.trustedDevices == 0)
  }

  @Test func legacyHostNeedsReviewWithoutBlindRemoval() async throws {
    let (request, channel) = try await welcome()
    links.cancel(request)
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(await setup.host.trustedDevices == 1)
    #expect(await setup.host.requests.allSatisfy { $0["type"] != "request" })
  }

  @Test(arguments: [false, true])
  func cancelAfterWelcomeLeavesNoChanges(existing: Bool) async throws {
    if existing {
      try setup.store.save(
        KnownHost(
          name: "Original", publicKey: setup.host.key.publicKey, addresses: [],
          relayRoutePreference: .preferOwn(origin: "https://relay.test")))
    }
    let original = setup.store.hosts
    let (request, channel) = try await welcome()
    #expect(setup.store.hosts == original)
    #expect(KnownHostStore(file: setup.store.file).hosts == original)
    links.cancel(request)
    await channel.markDaemonAccountAttached("late")
    #expect(try links.accept(channel, for: request) == nil)
    await channel.stop()
    #expect(KnownHostStore(file: setup.store.file).hosts == original)
  }

  @Test func successfulRepairKeepsLocalTrustAndOtherHosts() async throws {
    let other = KnownHost(name: "Other", publicKey: Data(repeating: 7, count: 32), addresses: [])
    var original = KnownHost(
      name: "Original", publicKey: setup.host.key.publicKey, addresses: [], relayRoutePreference: .preferCommunity)
    original.signingKey = Data(repeating: 8, count: 32)
    try setup.store.save(other)
    try setup.store.save(original)
    let (request, channel) = try await welcome()
    #expect(KnownHostStore(file: setup.store.file).hosts == [other, original])
    let saved = try #require(try links.accept(channel, for: request))
    #expect(saved.name == "Studio")
    #expect(saved.relayRoutePreference == original.relayRoutePreference)
    #expect(saved.signingKey == original.signingKey)
    await channel.markDaemonAccountAttached("current")
    let updated = await channel.host
    #expect(updated.signingKey == original.signingKey)
    #expect(updated.relayRoutePreference == original.relayRoutePreference)
    #expect(KnownHostStore(file: setup.store.file).hosts == [other, updated])
    await channel.stop()
  }

  @Test func replacingWithSameLinkProtectsNewerHostFromLateUpdates() async throws {
    let (old, stale) = try await welcome()
    let (new, channel) = try await welcome()
    #expect(try links.accept(stale, for: old) == nil)
    #expect(try links.accept(stale, for: new) == nil)
    await channel.markDaemonAccountAttached("current")
    #expect(KnownHostStore(file: setup.store.file).hosts.isEmpty)
    let saved = try #require(try links.accept(channel, for: new))
    #expect(saved.account == "current")
    #expect(try links.accept(channel, for: new) == nil)
    #expect(!links.hasTarget)
    await stale.markDaemonAccountAttached("late")
    await stale.stop()
    #expect(KnownHostStore(file: setup.store.file).hosts == [saved])
    await channel.markDaemonAccountAttached("updated")
    #expect(KnownHostStore(file: setup.store.file).hosts.first?.account == "updated")
    await channel.stop()
  }

  @Test(arguments: ["issued", "waiting", "receipt"], ["out", "switch", "return"])
  func pairingCannotOutliveItsSignIn(phase: String, change: String) async throws {
    let cloud = HandoffService()
    let account = cloud.account()
    @MainActor @Sendable func login(_ id: String) async throws { try await cloud.signIn(account, as: id) }
    try await login("account-a")
    let host = setup.host
    await host.offer(features: [accountAttachFeature, "pairing-rollback-v2"], daemon: HandoffService.metadata)
    await host.pair(setup.deviceKey.publicKey)
    let code = setup.code()
    let request = try #require(links.open(URL(string: code.link!)!))
    try #require(links.confirm(request) == .code(code))
    await host.open(code: code.secret)
    let channel = setup.channel(link: request.bound(to: account.pairingAccount))
    links.track(channel, for: request)
    _ = try await channel.pair()
    let owner = account.pairingAccount
    let snapshot = try #require(await channel.latestAttachSnapshot)
    var saved: KnownHost?
    @MainActor @Sendable func changeAccount() async throws {
      await account.signOut()
      if change != "out" { try await login("account-b") }
      if change == "return" {
        await account.signOut()
        try await login("account-a")
      }
    }
    if phase == "receipt" {
      // The response has updated the pending host, but the app hasn't accepted it yet.
      await channel.markDaemonAccountAttached("account-a")
      try await changeAccount()
      #expect(try links.accept(channel, for: request) == nil)
    } else {
      if phase == "issued" {
        cloud.state.withLock { state in
          state.hook = { action in if action == "deliver" { try await changeAccount() } }
        }
      } else {
        await host.holdAttach()
      }
      defer { cloud.state.withLock { $0.hook = nil } }
      let task = Task {
        try await channel.attachDaemonAccount(
          using: account, owner: owner, snapshot: snapshot, mode: .new,
          isAuthorized: { links.allows(.code(code), for: request) },
          commit: {
            saved = try links.accept(channel, for: request)
            return saved != nil
          })
      }
      if phase == "waiting" {
        try await waitFor { await host.requests.contains { $0["method"] == "account.attach" } }
        try await changeAccount()
        try await host.releaseAttach()
      }
      await #expect(throws: CancellationError.self) { _ = try await task.value }
      #expect(await host.requests.filter { $0["method"] == "account.attach" }.count == (phase == "issued" ? 0 : 1))
      #expect(cloud.steps.filter { $0 == "logout" }.count == (change == "return" ? 2 : 1))
      if phase == "issued" { try await waitFor { cloud.steps.contains("revokeUnused") } }
      let expected = phase == "issued" ? ["prepare", "deliver", "revokeUnused"] : ["prepare", "deliver"]
      #expect(cloud.steps.filter { $0 != "logout" } == expected)
      #expect(saved == nil)
    }
    await links.discard(channel)
    #expect(setup.store.hosts.isEmpty)
    #expect(KnownHostStore(file: setup.store.file).hosts.isEmpty)
    #expect(await host.trustedDevices == 1)
    await channel.stop()
  }

  @Test(arguments: ["drop", "timeout", "cancel", "malformed", "lock", "replace"])
  func lostAttachReplyDoesNotRevokeAnAcceptedCredential(failure: String) async throws {
    let host = setup.host
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    await host.offer(features: [accountAttachFeature, "pairing-rollback-v2"], daemon: HandoffService.metadata)
    await host.holdAttach()
    let code = setup.code()
    let request = try #require(links.open(URL(string: code.link!)!))
    try #require(links.confirm(request) == .code(code))
    await host.open(code: code.secret)
    var timing = fastTiming
    if failure == "timeout" { timing.attach = .milliseconds(150) }
    let channel = setup.channel(link: request.bound(to: account.pairingAccount), timing: timing)
    links.track(channel, for: request)
    _ = try await channel.pair()
    let snapshot = try #require(await channel.latestAttachSnapshot)
    var committed = false
    let attempt = Task {
      try await channel.attachDaemonAccount(
        using: account, owner: account.pairingAccount, snapshot: snapshot, mode: .new,
        isAuthorized: { links.isPending(channel) && links.allows(.code(code), for: request) },
        commit: {
          committed = true; return true
        })
    }
    try await waitFor { await host.requests.contains { $0["method"] == "account.attach" } }
    let sent = try #require(await host.requests.first { $0["method"] == "account.attach" })
    let valid = cloud.accepts(sent)
    #expect(valid)
    switch failure {
    case "drop": await host.drop()
    case "cancel": attempt.cancel()
    case "lock":
      _ = lock.state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 0)
      links.interrupt()
    case "replace": _ = links.open(URL(string: code.link!)!)
    case "malformed":
      try await host.send(["type": "response", "id": sent["id"] ?? .null, "result": [:]])
    default: break
    }
    await #expect(throws: (any Error).self) { _ = try await attempt.value }
    #expect(!committed)
    #expect(cloud.steps == ["prepare", "deliver"])
    await links.discard(channel)
    #expect(links.needsDeviceReview)
    #expect(await host.requests.allSatisfy { $0["method"] != "pairing.rollback" })
    #expect(setup.store.hosts.isEmpty)
  }

  @Test func relockDuringAccountAttachPreventsHandoff() async throws {
    let (request, channel) = try await welcome()
    _ = lock.state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 0)
    await channel.markDaemonAccountAttached("late")
    #expect(try links.accept(channel, for: request) == nil)
    links.interrupt()
    lock.state.didUnlock()
    #expect(!links.hasTarget)
    let fresh = links.review(.code(setup.code()))
    _ = links.confirm(fresh)
    #expect(try links.accept(channel, for: request) == nil)
    #expect(try links.accept(channel, for: fresh) == nil)
    await channel.stop()
    #expect(KnownHostStore(file: setup.store.file).hosts.isEmpty)
  }

  @Test(arguments: [false, true], [false, true])
  func failedWriteAfterAccountAttachCannotCommitOnRetry(existing: Bool, manual: Bool) async throws {
    let fm = FileManager.default
    let root = fm.temporaryDirectory.appending(path: UUID().uuidString)
    let folder = root.appending(path: "store")
    let backup = root.appending(path: "saved")
    let file = folder.appending(path: "hosts.json")
    let store = KnownHostStore(file: file)
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: root) }
    try store.save(KnownHost(name: "Other", publicKey: Data(repeating: 7, count: 32), addresses: []))
    if existing {
      try store.save(KnownHost(name: "Trusted", publicKey: setup.host.key.publicKey, addresses: []))
    }
    let original = store.hosts
    let bytes = try Data(contentsOf: file)
    func begin(_ code: PairingCode) throws -> PairingStart {
      let request = try manual ? links.review(.code(code)) : #require(links.open(URL(string: code.link!)!))
      _ = try #require(links.confirm(request))
      return request
    }
    let request = try begin(setup.code())
    await setup.host.open(code: setup.secret)
    if existing { await setup.host.pair(setup.deviceKey.publicKey) }
    await setup.host.offer(features: [accountAttachFeature, "pairing-rollback-v2"], daemon: HandoffService.metadata)
    let failed = setup.channel(link: request, store: store)
    _ = try await failed.pair()
    let cloud = HandoffService()
    let account = cloud.account()
    try await cloud.signIn(account)
    var saved: KnownHost?
    func attach(_ channel: RemoteChannel, _ code: PairingCode, _ request: PairingStart) async throws {
      let snapshot = try #require(await channel.latestAttachSnapshot)
      _ = try await channel.attachDaemonAccount(
        using: account, owner: account.pairingAccount, snapshot: snapshot, mode: existing ? .existing : .new,
        isAuthorized: { links.allows(.code(code), for: request) },
        commit: {
          saved = try links.accept(channel, for: request)
          return saved != nil
        })
    }

    // Block just the test store's parent. Restore it before trying the late callback.
    try fm.moveItem(at: folder, to: backup)
    try Data().write(to: folder)
    await #expect(throws: KnownHostStore.Unread.self) { try await attach(failed, setup.code(), request) }
    #expect(await failed.host.account == "account-a")
    #expect(!cloud.steps.contains("logout"))
    #expect(saved == nil)
    try fm.removeItem(at: folder)
    try fm.moveItem(at: backup, to: folder)
    #expect(try links.accept(failed, for: request) == nil)
    #expect(store.hosts == original)
    #expect(try Data(contentsOf: file) == bytes)
    await links.discard(failed)
    // Attaching succeeded before local persistence failed. Never tear down remote trust here.
    #expect(await setup.host.trustedDevices == 1)
    #expect(await setup.host.requests.allSatisfy { $0["method"] != "pairing.rollback" })
    #expect(links.needsDeviceReview)

    let fresh = setup.code(secret: Data(repeating: 89, count: 32))
    let next = try begin(fresh)
    await setup.host.open(code: fresh.secret)
    let retry = setup.channel(fresh, link: next, store: store)
    _ = try await retry.pair()
    try await attach(retry, fresh, next)
    #expect(await setup.host.trustedDevices == 1)
    let accepted = try #require(saved)
    #expect(accepted.account == "account-a")
    #expect(!cloud.steps.contains("logout"))
    #expect(KnownHostStore(file: file).hosts == [original[0], accepted])
    await retry.stop()
  }

  @Test func stoppedChannelCannotBeAcceptedOnRetry() async throws {
    let (request, channel) = try await welcome()
    await channel.stop()
    #expect(try links.accept(channel, for: request) == nil)
    #expect(setup.store.hosts.isEmpty)
    let (fresh, retry) = try await welcome(secret: Data(repeating: 101, count: 32))
    let saved = try #require(try links.accept(retry, for: fresh))
    #expect(KnownHostStore(file: setup.store.file).hosts == [saved])
    await retry.stop()
  }
}

@Suite struct Pairings {
  @Test func pairsThenGoesOnAsTheHostsChannel() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    // Pairing a host already known replaces it.
    try setup.store.save(
      KnownHost(name: "Old name", publicKey: setup.host.key.publicKey, addresses: [DirectAddress(host: "x", port: 1)]))
    let channel = setup.channel()
    let confirming = Flag()
    let host = try await channel.pair { code in confirming.raise(code) }
    #expect(confirming.count == 1)
    let hostHash = try #require(await setup.host.lastPairingHandshakeHash)
    let expectedCode = try #require(PairingCode.verificationCode(handshakeHash: hostHash))
    #expect(confirming.lastCode == expectedCode)
    #expect(expectedCode.count == 6 && expectedCode.allSatisfy(\.isNumber))
    #expect(host.name == "Studio")
    #expect(host.platform == "darwin")
    #expect(host.version == "0.2.0")
    #expect(host.deviceName == "iPhone")
    #expect(host.publicKey == setup.host.key.publicKey)
    #expect(host.addresses == [DirectAddress(host: "192.168.1.20", port: 47123), setup.loopback])
    #expect(setup.store.hosts == [host])
    #expect(
      await setup.host.hellos == [
        [
          "type": "hello", "protocol": ["min": 1, "max": 4],
          "client": ["kind": "ios", "version": "1.2.3", "platform": "ios"],
          "features": [
            "image-refs", "tool-digests", "tool-output-append", "response-stream", "data-lane", "computer-live-v1",
            "pairing-rollback-v2", "device-list-watch",
          ],
          "device": ["name": "iPhone", "model": "iPhone"],
        ]
      ])

    // The same connection serves the host protocol at once.
    let recorder = Recorder(channel.messages())
    #expect(try await channel.request("echo", "first") == "first")
    try await recorder.until { $0.states.last == .connected }
    #expect(recorder.states == [.connecting, .connected])
    #expect(recorder.deviceNames == ["iPhone"])
    #expect(await setup.host.connections == 1)
    #expect(try await channel.pair() == host)

    // Every later connection is IK, and its hello names no device.
    await setup.host.drop()
    try await recorder.until { $0.states.count == 4 }
    #expect(recorder.states == [.connecting, .connected, .reconnecting, .connected])
    let hellos = await setup.host.hellos
    #expect(hellos.count == 2)
    #expect(hellos[1]["device"] == nil)
    #expect(await setup.host.refusals == 0)
    await channel.stop()
  }

  @Test func pairingAgainWithAHostThatRemovedThisDeviceClearsThat() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    var removed = KnownHost(name: "Studio", publicKey: setup.host.key.publicKey, addresses: [setup.loopback])
    removed.wasRemoved = true
    try setup.store.save(removed)
    let channel = setup.channel()
    let host = try await channel.pair()
    #expect(!host.wasRemoved)
    #expect(KnownHostStore(file: setup.store.file).hosts.map(\.wasRemoved) == [false])
    await channel.stop()
  }

  @Test func renamesTheDeviceAndKeepsWhatTheHostSays() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    let channel = setup.channel()
    _ = try await channel.pair()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }

    try await channel.rename("  Pocket\n")
    try await recorder.until { $0.deviceNames.last == "Pocket" }
    #expect(await setup.host.deviceNames[setup.deviceKey.publicKey] == "Pocket")
    #expect(setup.store.hosts.first?.deviceName == "Pocket")

    // The owner renames it elsewhere.
    try await setup.host.rename(to: "Work phone")
    try await recorder.until { $0.deviceNames.last == "Work phone" }
    #expect(KnownHostStore(file: setup.store.file).hosts.first?.deviceName == "Work phone")
    #expect(await setup.host.requests.isEmpty)

    await #expect(throws: HostRequestError.self) { try await channel.rename(" \n ") }
    await channel.stop()
    await #expect(throws: HostRequestError(code: "offline", message: "The host is offline.", unsentLocally: true)) {
      try await channel.rename("Pocket")
    }
  }

  @Test func saysWhenTheOwnerDidNotAddTheDevice() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret, answer: .reject)
    let channel = setup.channel()
    let confirming = Flag()
    await #expect(throws: PairingError.closing(.rejected)) { try await channel.pair { code in confirming.raise(code) } }
    #expect(confirming.count == 1)
    #expect(confirming.lastCode?.count == 6)
    #expect(setup.store.hosts.isEmpty)
    try await Task.sleep(for: .milliseconds(100))
    #expect(await setup.host.connections == 1)
    await #expect(throws: HostRequestError.self) { try await channel.request("echo", .null) }
  }

  @Test func passesOnAnotherReasonTheHostClosed() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    await setup.host.greet(.closing(.updateClient))
    await #expect(throws: PairingError.closing(.updateClient)) { try await setup.channel().pair() }
  }

  @Test func saysTheCodeIsNotValidWhenTheHostDropsTheHandshake() async throws {
    let setup = PairingSetup()
    // No code open, as once it expired or was used.
    let started = ContinuousClock.now
    await #expect(throws: PairingError.codeNotValid) { try await setup.channel().pair() }
    // At once, not at the pairing deadline.
    #expect(ContinuousClock.now - started < fastTiming.pairing / 3)
    #expect(await setup.host.refusals == 1)

    // Another code's secret.
    await setup.host.open(code: setup.secret)
    let other = setup.code(secret: Data(repeating: 7, count: 32))
    await #expect(throws: PairingError.codeNotValid) { try await setup.channel(other).pair() }
    #expect(await setup.host.refusals == 2)
    #expect(await setup.host.connections == 2)
  }

  @Test func pairsAtAnotherAddressWhenOneDropsTheConnection() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    let host = setup.host
    let proxy = DirectAddress(host: "frp.example.com", port: 60021)
    let channel = setup.channel(setup.code(addresses: [proxy, setup.loopback])) { address in
      guard address == setup.loopback else {
        // As a proxy that takes every connection and drops those it cannot pass on.
        let (device, proxy) = MemoryTransport.pair()
        Task {
          _ = try? await proxy.receive()
          proxy.close()
        }
        return device
      }
      try await Task.sleep(for: .milliseconds(100))
      return await host.connect()
    }
    #expect(try await channel.pair().name == "Studio")
    await channel.stop()
  }

  @Test func saysTheHostIsUnreachableWhenNoHandshakeFinishesInTime() async throws {
    let setup = PairingSetup()
    var timing = fastTiming
    // Long enough for a retry under a busy test run, where a task can wait a second to run.
    timing.pairing = .seconds(3)
    let tries = Flag()
    let failing = setup.channel(timing: timing) { _ in
      tries.raise()
      throw TransportError.closed
    }
    var started = ContinuousClock.now
    await #expect(throws: PairingError.unreachable) { try await failing.pair() }
    #expect(ContinuousClock.now - started >= .seconds(3))
    #expect(tries.count > 1)

    timing.pairing = .seconds(1)
    let hanging = setup.channel(timing: timing) { _ in
      try await Task.sleep(for: .seconds(60))
      throw TransportError.closed
    }
    started = ContinuousClock.now
    await #expect(throws: PairingError.unreachable) { try await hanging.pair() }
    #expect(ContinuousClock.now - started < .seconds(10))

    await #expect(throws: PairingError.unreachable) { try await setup.channel(setup.code(addresses: [])).pair() }
  }

  @Test func triesTheCodeAgainUntilTheHostAnswers() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    let host = setup.host
    let tries = Flag()
    let channel = setup.channel { _ in
      tries.raise()
      // As while the user answers the local network prompt.
      guard tries.count > 2 else { throw TransportError.closed }
      return await host.connect()
    }
    #expect(try await channel.pair().name == "Studio")
    #expect(tries.count == 3)
    await channel.stop()
  }

  @Test func waitsForTheOwnerPastTheHandshakeDeadline() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret, answer: .wait)
    var timing = fastTiming
    timing.pairing = .seconds(1)
    timing.attempt = .seconds(1)
    let channel = setup.channel(timing: timing)
    let pairing = Task { try await channel.pair() }
    try await waitFor { await setup.host.isAsking }
    try await Task.sleep(for: .milliseconds(1200))
    try await setup.host.confirm(true)
    #expect(try await pairing.value.name == "Studio")
    await channel.stop()
  }

  @Test func cancellingClosesTheConnectionAndFreesTheCode() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret, answer: .wait)
    let channel = setup.channel()
    let confirming = Flag()
    let pairing = Task { try await channel.pair { code in confirming.raise(code) } }
    try await waitFor { await setup.host.isAsking }
    #expect(confirming.count == 1)
    #expect(confirming.lastCode?.count == 6)
    pairing.cancel()
    await #expect(throws: CancellationError.self) { try await pairing.value }
    try await waitFor { await !setup.host.isAsking }

    await setup.host.open(code: setup.secret)
    #expect(try await setup.channel().pair().name == "Studio")
  }

  @Test func saysTheConnectionDroppedWhileTheOwnerWasAsked() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret, answer: .wait)
    let channel = setup.channel()
    let pairing = Task { try await channel.pair() }
    try await waitFor { await setup.host.isAsking }
    await setup.host.drop()
    await #expect(throws: PairingError.dropped) { try await pairing.value }
    #expect(setup.store.hosts.isEmpty)
  }

  @Test func keepsTheCodesAddressesWhenTheWelcomeListsNone() async throws {
    let setup = PairingSetup()
    await setup.host.open(code: setup.secret)
    await setup.host.setAddresses([])
    let lan = DirectAddress(host: "10.0.0.5", port: 47123)
    let host = try await setup.channel(setup.code(addresses: [lan, setup.loopback])).pair()
    #expect(host.addresses == [lan, setup.loopback])
    #expect(setup.store.hosts.first?.addresses == [lan, setup.loopback])
  }
}

extension TestHost {
  func setAddresses(_ addresses: [DirectAddress]) { self.addresses = addresses }
}

@Suite struct ShortPairingCodes {
  @Test func normalizesValidShortCodesAndRejectsAmbiguousCharacters() {
    #expect(ShortPairingCode.normalize("K7M9-P4X2") == "K7M9-P4X2")
    #expect(ShortPairingCode.normalize("k7m9p4x2") == "K7M9-P4X2")
    #expect(ShortPairingCode.normalize("  k7m9  p4x2 ") == "K7M9-P4X2")
    #expect(ShortPairingCode.normalize("K7M9\u{2014}P4X2") == "K7M9-P4X2")

    #expect(ShortPairingCode.normalize("07M9-P4X2") == nil)
    #expect(ShortPairingCode.normalize("O7M9-P4X2") == nil)
    #expect(ShortPairingCode.normalize("17M9-P4X2") == nil)
    #expect(ShortPairingCode.normalize("I7M9-P4X2") == nil)
    #expect(ShortPairingCode.normalize("L7M9-P4X2") == nil)
    #expect(ShortPairingCode.normalize("K7M9-P4X") == nil)
    #expect(ShortPairingCode.normalize("https://kettu.sh/pair#abc") == nil)
  }

  @Test func acceptsFullWidthFormsFromInputMethods() {
    for raw in [
      "K7M9\u{FF0D}P4X2", "K7M9\u{2013}P4X2", "K7M9\u{30FC}P4X2",
      "\u{FF2B}\u{FF17}\u{FF2D}\u{FF19}\u{FF0D}\u{FF30}\u{FF14}\u{FF38}\u{FF12}",
    ] {
      #expect(ShortPairingCode.normalize(raw) == "K7M9-P4X2")
    }
  }

  @Test func redeemsShortCodeAndMapsStatusErrors() async throws {
    let expected = PairingCode(
      hostKey: Data(repeating: 0x11, count: 32),
      secret: Data(repeating: 0x22, count: 32),
      addresses: [DirectAddress(host: "192.168.1.9", port: 4567)]
    )
    let expectedLink = try #require(expected.link)
    let base = URL(string: "https://account.test")!

    let resolved = try await ShortPairingCode.redeem("k7m9 p4x2", base: base) { request in
      #expect(request.url?.absoluteString == "https://account.test/api/v1/pairing-codes/redeem")
      #expect(request.httpMethod == "POST")
      let body = try JSONDecoder().decode([String: String].self, from: try #require(request.httpBody))
      #expect(body["code"] == "K7M9-P4X2")
      let data = try JSONEncoder().encode(["link": expectedLink])
      let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      return (data, response)
    }
    #expect(resolved == expected)

    await #expect(throws: ShortPairingCode.RedeemError.invalid) {
      try await ShortPairingCode.redeem("BAD", base: base) { _ in
        Issue.record("Should not send HTTP request for syntactically invalid code")
        throw URLError(.cancelled)
      }
    }

    await #expect(throws: ShortPairingCode.RedeemError.notFound) {
      try await ShortPairingCode.redeem("K7M9-P4X2", base: base) { request in
        (Data(), HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!)
      }
    }

    await #expect(throws: ShortPairingCode.RedeemError.rateLimited) {
      try await ShortPairingCode.redeem("K7M9-P4X2", base: base) { request in
        (Data(), HTTPURLResponse(url: request.url!, statusCode: 429, httpVersion: nil, headerFields: nil)!)
      }
    }

    await #expect(throws: ShortPairingCode.RedeemError.unreachable) {
      try await ShortPairingCode.redeem("K7M9-P4X2", base: base) { _ in
        throw URLError(.notConnectedToInternet)
      }
    }
  }
}

import Darwin
import Foundation

/// A media peer never shares an ICE transport with the reliable desktop streams.
public protocol RDMediaSystem: Sendable {
  func stunServers() async -> [String]
  func createMediaPeer(
    iceServers: [String], ssrc: UInt32, emit: @escaping @Sendable (RDMediaEvent) -> Void
  ) throws -> any RDMediaPeer
}

public protocol RDMediaPeer: AnyObject, Sendable {
  var viaNode: Bool { get }
  func answer(_ sdp: String) throws
  func add(_ candidate: PeerIceCandidate) throws
  func send(_ packet: Data) -> Bool
  func close()
}

public enum RDMediaEvent: Sendable {
  case offer(String), candidate(PeerIceCandidate), open, packet(Data), closed
}

enum RDMediaBack: String, Sendable {
  case closed, failed, silent, stuck
}

extension Data {
  mutating func appendNetwork<T: FixedWidthInteger>(_ number: T) {
    var value = number.bigEndian
    Swift.withUnsafeBytes(of: &value) { append(contentsOf: $0) }
  }

  func network<T: FixedWidthInteger>(_ type: T.Type, _ offset: Int) -> T {
    withUnsafeBytes { T(bigEndian: $0.loadUnaligned(fromByteOffset: offset, as: T.self)) }
  }
}

/// Viewer half of rd-media/line.ts. All mutations belong to one ordered signaling stream.
struct RDMediaLine {
  enum Signal: Equatable {
    case answer(String), candidate(PeerIceCandidate), back(RDMediaBack)
  }
  static let mtu = 1100
  let ssrc: UInt32
  private var sequence: UInt16
  private var pending: [JSONValue] = []
  private var described = false
  private var localCount = 0
  private var remoteCount: Int?

  init(ssrc: UInt32 = .random(in: 1 ... .max), sequence: UInt16 = .random(in: 0..<0x8000)) {
    self.ssrc = ssrc
    self.sequence = sequence
  }

  mutating func local(_ event: RDMediaEvent) -> [JSONValue] {
    switch event {
    case .offer(let sdp) where !described:
      described = true
      defer { pending.removeAll() }
      return [["type": "media.offer", "sdp": .string(sdp)]] + pending
    case .candidate(let ice):
      guard ice.sdpMid == "v", localCount < P2PConstants.maxCandidates, Self.validCandidate(ice.candidate)
      else { return [] }
      localCount += 1
      let message: JSONValue = ["type": "media.candidate", "mid": "v", "candidate": .string(ice.candidate)]
      if described { return [message] }
      pending.append(message)
      return []
    default: return []
    }
  }

  mutating func remote(_ message: JSONValue) throws -> Signal {
    switch message["type"]?.stringValue {
    case "media.answer":
      guard remoteCount == nil, let sdp = message["sdp"]?.stringValue,
        let count = Self.inlineCandidates(sdp), count <= P2PConstants.maxCandidates
      else { throw TransportError.closed }
      remoteCount = count
      return .answer(sdp)
    case "media.candidate":
      guard let count = remoteCount, count < P2PConstants.maxCandidates,
        message["mid"]?.stringValue == "v", let candidate = message["candidate"]?.stringValue,
        Self.validCandidate(candidate)
      else { throw TransportError.closed }
      remoteCount = count + 1
      return .candidate(.init(candidate: candidate, sdpMid: "v"))
    case "media.back":
      guard let reason = RDMediaBack(rawValue: message["reason"]?.stringValue ?? "") else {
        throw TransportError.closed
      }
      return .back(reason)
    default: throw TransportError.closed
    }
  }

  static func validCandidate(_ candidate: String) -> Bool {
    guard candidate.utf8.count <= P2PConstants.maxCandidateBytes,
      candidate.utf8.allSatisfy({ (32...126).contains($0) }),
      !candidate.hasPrefix(" "), !candidate.hasSuffix(" ")
    else { return false }
    let f = candidate.split(separator: " ")
    guard f.count >= 8, f.count.isMultiple(of: 2),
      f[0].lowercased().wholeMatch(of: /(?:a=)?candidate:[a-z0-9+\/]+/) != nil, f[1] == "1",
      ["tcp", "udp"].contains(f[2].lowercased()), f[3].wholeMatch(of: /[0-9]+/) != nil, UInt32(f[3]) != nil,
      f[5].wholeMatch(of: /[0-9]+/) != nil, let port = UInt16(f[5]), port != 0,
      f[6] == "typ", ["host", "srflx", "prflx", "relay"].contains(f[7])
    else { return false }
    let host = String(f[4])
    var address = in6_addr()
    return host.lowercased().wholeMatch(of: /[a-z0-9-]+\.local/) != nil
      || inet_pton(AF_INET, host, &address) == 1 || inet_pton(AF_INET6, host, &address) == 1
  }

  static func inlineCandidates(_ sdp: String) -> Int? {
    guard sdp.utf8.count <= P2PConstants.maxSdpBytes, !sdp.utf8.contains(0) else { return nil }
    let lines = sdp.split(omittingEmptySubsequences: false) { $0 == "\r\n" || $0 == "\n" }
    guard lines.count >= 4, lines[0] == "v=0", lines[1].hasPrefix("o="), lines[2].hasPrefix("s="),
      lines.contains(where: { $0.wholeMatch(of: /t=[0-9]+ [0-9]+/) != nil })
    else { return nil }
    var media = false, mid = false, codec = false
    var count = 0
    for line in lines where !line.isEmpty {
      guard !line.utf8.contains(13), line.prefixMatch(of: /[a-z]=/) != nil else { return nil }
      if line.hasPrefix("m=") {
        guard !media, let section = line.wholeMatch(of: /m=video ([0-9]+) UDP\/TLS\/RTP\/SAVPF 96/),
          let port = UInt16(section.1), port > 0
        else { return nil }
        media = true
      } else if line.hasPrefix("a=mid:") {
        guard media, !mid, line == "a=mid:v" else { return nil }
        mid = true
      } else if line.hasPrefix("a=rtpmap:") {
        guard media, !codec, line.lowercased() == "a=rtpmap:96 h264/90000" else { return nil }
        codec = true
      } else if line.hasPrefix("a=candidate:") {
        guard validCandidate(String(line.dropFirst(2))) else { return nil }
        count += 1
      }
    }
    return media && mid && codec ? count : nil
  }

  mutating func wrap(_ bytes: Data, now: Double) -> Data? {
    guard (1...Self.mtu).contains(bytes.count) else { return nil }
    var packet = Data(capacity: 12 + bytes.count)
    packet.append(contentsOf: [0x80, 96])
    packet.appendNetwork(sequence)
    sequence &+= 1
    packet.appendNetwork(UInt32(truncatingIfNeeded: UInt64(now * 90)))
    packet.appendNetwork(ssrc)
    packet.append(bytes)
    return packet
  }

  static func unwrap(_ packet: Data) -> Data? {
    guard (13...(mtu + 12)).contains(packet.count), packet.starts(with: [0x80, 96]) else { return nil }
    return packet.dropFirst(12)
  }
}

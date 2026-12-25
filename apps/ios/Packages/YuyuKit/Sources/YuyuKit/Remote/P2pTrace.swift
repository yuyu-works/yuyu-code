import Foundation

/// What one punch found, for the log: how long each step took, how many addresses of which kind each
/// side had, and which side it ended on, as the desktop app tells it (`src/shared/remote/p2p-trace.ts`).
/// Times count from the start of the punch.
struct P2pTrace: Sendable {
  enum Side: Sendable { case here, there }

  /// Who ended it.
  enum End: Sendable {
    case here(P2pFailureReason)
    case there(P2pFailureReason)
    /// The desktop took another way, or nobody wants it any more.
    case canceled
  }

  private struct Found {
    var candidates: [PeerCandidate] = []
    var stunAfter: Duration?

    mutating func add(_ candidate: PeerCandidate, after time: Duration) {
      guard !candidates.contains(where: { $0.kind == candidate.kind && $0.endpoint == candidate.endpoint }) else {
        return
      }
      candidates.append(candidate)
      if candidate.kind == .stun { stunAfter = stunAfter ?? time }
    }
  }

  private var here = Found()
  private var there = Found()
  private var answeredAfter: Duration?

  /// `side` may be reached at what the candidate `line` names.
  mutating func found(_ line: String, on side: Side, after time: Duration) {
    guard let candidate = PeerCandidate(line) else { return }
    switch side {
    case .here: here.add(candidate, after: time)
    case .there: there.add(candidate, after: time)
    }
  }

  /// `side` described itself, and may have named some of its candidates with that.
  mutating func described(_ sdp: String, by side: Side, after time: Duration) {
    if side == .there { answeredAfter = answeredAfter ?? time }
    for line in sdp.split(whereSeparator: \.isNewline) { found(String(line), on: side, after: time) }
  }

  func opened(
    on pair: (local: String, remote: String)?, after time: Duration, in network: DeviceNetwork
  ) -> TraceLine {
    var over: TraceLine = ""
    if let pair, let local = PeerCandidate(pair.local), let remote = PeerCandidate(pair.remote) {
      over = " from \(local.kind) to \(remote.kind) over \(local.family)"
    }
    return "P2P connected in \(ms: time) ms\(over)\(answer); \(sides(in: network))"
  }

  func failed(_ end: End, after time: Duration, in network: DeviceNetwork) -> TraceLine {
    let why: TraceLine =
      switch end {
      case .here(let reason): "\(reason)"
      case .there(let reason): "\(reason) by the other side"
      case .canceled: "canceled"
      }
    return "P2P failed after \(ms: time) ms: \(why), \(cause)\(answer); \(sides(in: network))"
  }

  private var answer: TraceLine { answeredAfter.map { " (answer after \(ms: $0) ms)" } ?? "" }

  private var cause: TraceLine {
    guard answeredAfter != nil else { return "no answer from the other side" }
    return switch (here.stunAfter != nil, there.stunAfter != nil) {
    case (true, true): "both have STUN addresses but none got through"
    case (true, false): "no STUN address there"
    case (false, true): "no STUN address here"
    case (false, false): "no STUN address on either side"
    }
  }

  private func sides(in network: DeviceNetwork) -> TraceLine {
    "here: \(counts(here)), \(network.trace); there: \(counts(there))"
  }

  private func counts(_ found: Found) -> TraceLine {
    var parts: [TraceLine] = []
    for kind in PeerCandidate.Kind.allCases {
      for family in PeerCandidate.Family.allCases {
        let some = found.candidates.filter { $0.kind == kind && $0.family == family }
        guard !some.isEmpty else { continue }
        var part: TraceLine = "\(kind) \(family) \(some.count)"
        if kind == .stun, let time = found.stunAfter { part = "\(part) after \(ms: time) ms" }
        let publicOnes = kind == .local ? some.count(where: \.isPublic) : 0
        if publicOnes > 0 { part = "\(part) (public \(publicOnes))" }
        if kind == .stun, hasPortPerServer(some) { part = "\(part) (a port of its own for each server)" }
        parts.append(part)
      }
    }
    return parts.isEmpty ? "none" : TraceLine(parts)
  }

  /// Whether one endpoint of the side is seen from outside as several: such a router gives each peer
  /// a new port.
  private func hasPortPerServer(_ found: [PeerCandidate]) -> Bool {
    let bases = found.compactMap(\.base)
    return Set(bases).count < bases.count
  }
}

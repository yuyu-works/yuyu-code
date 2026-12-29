import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct StandbyTests {
  @Test func closingAnUnusedCandidateReleasesItsReadAhead() async throws {
    let (device, host) = MemoryTransport.pair()
    var candidate: HandoffTransport? = HandoffTransport(device)
    let released = { [weak candidate] in candidate == nil }
    try host.send(Data([1]))
    try host.send(Data([2]))
    #expect(try await candidate?.receive() == Data([1]))
    candidate?.close()
    candidate = nil
    for _ in 0..<100 where !released() {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(released())
  }

  /// The session takes the connection over while the standby is in the middle of a message, and the
  /// standby's reader looks for the next one only once the session waits for the host's answer.
  @Test(arguments: [true, false])
  func takesOverWhileItsReaderIsBusy(hostAnswers: Bool) async throws {
    let (device, host) = MemoryTransport.pair()
    let ciphers = try connectedCiphers()
    let transport = HandoffTransport(device)
    let (busy, reading) = AsyncStream<Void>.makeStream()
    let goOn = DispatchSemaphore(value: 0)
    let standby = AsideConnection(
      transport: transport, channel: NoiseChannel(ciphers: ciphers.device),
      reach: .relay(origin: "https://relay.example", region: nil), quiet: .seconds(60), answer: .seconds(60)
    ) { _, _ in
      reading.yield()
      goOn.wait()
    }
    var hostChannel = NoiseChannel(ciphers: ciphers.host)
    for frame in try hostChannel.seal(.json(["type": "standby"])) { try host.send(frame) }
    for await _ in busy { break }

    let answer = Mutex<NoiseChannel.Message?>(nil)
    let ended = Mutex(false)
    Task {
      if let (transport, handed) = await standby.promote(received: 3) {
        var channel = handed
        let message = try? channel.open(await transport.receive())
        answer.withLock { $0 = message }
      }
      ended.withLock { $0 = true }
    }
    #expect(try hostChannel.open(await host.receive()) == .json(["type": "standby.promote", "received": 3]))
    // Time for the session to wait for the answer, then for the standby's reader to be back.
    try await Task.sleep(for: .milliseconds(100))
    goOn.signal()
    try await Task.sleep(for: .milliseconds(100))
    if hostAnswers {
      for frame in try hostChannel.seal(.json(["type": "welcome"])) { try host.send(frame) }
    } else {
      // As the session does when no answer comes in time.
      transport.close()
    }
    try await waitFor { ended.withLock { $0 } }
    #expect(answer.withLock { $0 } == (hostAnswers ? .json(["type": "welcome"]) : nil))
  }
}

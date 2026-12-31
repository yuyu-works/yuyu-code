import Foundation
import Testing

@testable import YuyuKit

struct RDMediaDecodeQueueTests {
  private func packet(_ seq: UInt32, bytes: Int = 1) -> RemoteDesktopVideoPacket {
    RemoteDesktopVideoPacket(
      kind: .key, displayIndex: 0, cursorIncluded: false, hardwareEncoded: true,
      seq: seq, timestampUs: 1, width: 1280, height: 720, payload: Data(repeating: 1, count: bytes))
  }

  @Test func capsFramesThroughCompletionAndReleasesExactlyOnce() throws {
    let queue = RDMediaDecodeQueue()
    var jobs = try (0..<64).map { index in try #require(queue.append(packet(UInt32(index)))) }
    #expect(jobs.allSatisfy { $0.isCurrent && $0.packet != nil })
    #expect(queue.append(packet(64)) == nil)
    let first = jobs.removeFirst()
    first.finish()
    first.finish()
    #expect(!first.isCurrent && first.packet == nil)
    let next = try #require(queue.append(packet(64)))
    #expect(queue.append(packet(65)) == nil)
    jobs.removeAll()
    let replacement = try #require(queue.append(packet(65)))
    #expect(replacement.packet?.seq == 65)
    #expect(next.isCurrent)
  }

  @Test func countsWireBytesAndDeinitFreesSpace() throws {
    let queue = RDMediaDecodeQueue()
    let large = packet(1, bytes: 4 * 1024 * 1024 - RemoteDesktopBinaryConstants.videoHeaderBytes)
    let first = try #require(queue.append(large))
    var second = queue.append(large)
    #expect(queue.append(packet(3)) == nil)
    #expect(second?.packet == large)
    second = nil
    let third = try #require(queue.append(large))
    #expect(third.packet == large)
    #expect(first.isCurrent)
  }

  @Test func invalidatingDropsQueuedBytesAndLateCompletionCannotReleaseANewFrame() throws {
    let queue = RDMediaDecodeQueue()
    let stale = try #require(queue.append(packet(1)))
    queue.invalidate()
    #expect(stale.packet == nil)
    #expect(!stale.isCurrent)
    let jobs = try (0..<64).map { _ in try #require(queue.append(packet(1))) }
    stale.finish()
    #expect(queue.append(packet(1)) == nil)
    #expect(jobs.allSatisfy { $0.isCurrent && $0.packet?.seq == 1 })
    queue.invalidate()
    #expect(jobs.allSatisfy { !$0.isCurrent && $0.packet == nil })
  }

  @MainActor @Test func invalidatedJobCannotReachDeferredDecoderOrUnlockInput() async throws {
    let queue = RDMediaDecodeQueue()
    let decoder = MobileDeviceDecodeQueue()
    let stale = try #require(queue.append(packet(42)))
    let blocked = DispatchSemaphore(value: 0)
    decoder.async { _ = blocked.wait(timeout: .now() + 5) }
    let staleRead: Bool = await withCheckedContinuation { continuation in
      decoder.decode(dropStaleDisplay: false) { _ in
        stale.packet != nil
      } done: { decoded in
        defer { stale.finish() }
        continuation.resume(returning: decoded)
      }
      queue.invalidate()
      blocked.signal()
    }
    #expect(!staleRead)
    let inFlight = try #require(queue.append(packet(43)))
    let wouldUnlock: Bool = await withCheckedContinuation { continuation in
      decoder.decode(dropStaleDisplay: false) { _ in
        let decoded = inFlight.packet != nil
        queue.invalidate()
        return decoded
      } done: { decoded in
        defer { inFlight.finish() }
        #expect(decoded)
        continuation.resume(returning: decoded && inFlight.isCurrent)
      }
    }
    #expect(!wouldUnlock)
    #expect(decoder.pendingDecodeCount == 0)
  }
}

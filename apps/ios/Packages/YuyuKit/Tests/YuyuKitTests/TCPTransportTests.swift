import Foundation
import Network
import Testing
import os

@testable import YuyuKit

private actor StartGate {
  private var opened = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    if opened { return }
    await withCheckedContinuation { waiters.append($0) }
  }

  func open() {
    opened = true
    let pending = waiters
    waiters.removeAll()
    pending.forEach { $0.resume() }
  }
}

@Suite struct TCPTransportTests {
  private func makeConnection() -> NWConnection {
    // Unroutable RFC 5737 TEST-NET-1 address; tests below cancel before start(queue:).
    NWConnection(host: "192.0.2.1", port: 47123, using: .tcp)
  }

  private func runCancellingStart(
    cancelBeforeWait: Bool,
    cancelBeforeStart: Bool
  ) async throws -> Result<Void, any Error>? {
    let transport = TCPTransport(makeConnection())
    let gate = StartGate()
    let taskBox = OSAllocatedUnfairLock<Task<Void, any Error>?>(initialState: nil)
    let resultBox = OSAllocatedUnfairLock<Result<Void, any Error>?>(initialState: nil)

    let task = Task<Void, any Error> {
      await gate.wait()
      try await transport.start(
        beforeWait: {
          if cancelBeforeWait { taskBox.withLock { $0 }?.cancel() }
        },
        beforeStart: {
          if cancelBeforeStart { taskBox.withLock { $0 }?.cancel() }
        })
    }
    taskBox.withLock { $0 = task }
    let watcher = Task {
      let result = await task.result
      resultBox.withLock { $0 = result }
    }
    await gate.open()

    let deadline = ContinuousClock.now + .seconds(2)
    while resultBox.withLock({ $0 }) == nil && ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(10))
    }
    let outcome = resultBox.withLock { $0 }
    if outcome == nil {
      task.cancel()
      watcher.cancel()
    } else {
      await watcher.value
    }
    return outcome
  }

  @Test func startExitsPromptlyWhenCancelledBeforeEnteringWait() async throws {
    let outcome = try await runCancellingStart(cancelBeforeWait: true, cancelBeforeStart: false)
    let result = try #require(outcome, "TCPTransport.start hung when cancelled before entering continuation")
    switch result {
    case .success: Issue.record("Expected cancellation error")
    case .failure(let error): #expect(error is CancellationError)
    }
  }

  @Test func startExitsPromptlyWhenCancelledBeforeConnectionStarts() async throws {
    let outcome = try await runCancellingStart(cancelBeforeWait: false, cancelBeforeStart: true)
    let result = try #require(outcome, "TCPTransport.start hung when cancelled before NWConnection.start(queue:)")
    switch result {
    case .success: Issue.record("Expected cancellation error")
    case .failure(let error): #expect(error is CancellationError)
    }
  }

  @Test func receiveExitsPromptlyWithCancellationErrorOnLoopback() async throws {
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    let listener = try NWListener(using: params, on: .any)
    let queue = DispatchQueue(label: "test.tcp-transport-loopback")
    let accepted = OSAllocatedUnfairLock<[NWConnection]>(initialState: [])
    defer {
      listener.stateUpdateHandler = nil
      listener.newConnectionHandler = nil
      listener.cancel()
      for conn in accepted.withLock({ $0 }) { conn.cancel() }
    }

    let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
      let done = OSAllocatedUnfairLock(initialState: false)
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready:
          let ok = done.withLock { flag -> Bool in
            if flag { return false }
            flag = true
            return true
          }
          if ok, let rawPort = listener.port?.rawValue {
            continuation.resume(returning: rawPort)
          }
        case .failed(let error):
          let ok = done.withLock { flag -> Bool in
            if flag { return false }
            flag = true
            return true
          }
          if ok { continuation.resume(throwing: error) }
        default:
          break
        }
      }
      listener.newConnectionHandler = { conn in
        accepted.withLock { $0.append(conn) }
        conn.start(queue: queue)
      }
      listener.start(queue: queue)
    }

    let transport = try await TCPTransport.connect(to: DirectAddress(host: "127.0.0.1", port: Int(port)))
    defer { transport.close() }

    let resultBox = OSAllocatedUnfairLock<Result<Data, any Error>?>(initialState: nil)
    let task = Task<Data, any Error> {
      try await transport.receive()
    }
    let watcher = Task {
      let result = await task.result
      resultBox.withLock { $0 = result }
    }
    try await Task.sleep(for: .milliseconds(20))
    task.cancel()

    let deadline = ContinuousClock.now + .seconds(2)
    while resultBox.withLock({ $0 }) == nil && ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(10))
    }
    let outcome = resultBox.withLock { $0 }
    if outcome == nil { watcher.cancel() } else { await watcher.value }
    let result = try #require(outcome, "TCPTransport.receive hung after cancellation")
    switch result {
    case .success: Issue.record("Expected cancellation error")
    case .failure(let error): #expect(error is CancellationError)
    }
  }
}

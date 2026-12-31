import Foundation
import Synchronization

/// Incremental event delivered by `VolcengineAsrSession`.
public enum VolcengineAsrEvent: Equatable, Sendable {
  /// Partial or refined cumulative transcript text.
  case transcript(text: String, isFinal: Bool)
  /// Server acknowledged the connection.
  case connected(logId: String?)
  /// Terminal error classified into credentials, quota, network, invalidRequest, or server.
  case failed(VolcengineAsrError)
}

/// Outcome of the Settings "Test" button verifying Volcengine credentials with built-in audio.
public struct VolcengineTestResult: Equatable, Sendable {
  public var logId: String?
  public var sampleTranscript: String

  public init(logId: String? = nil, sampleTranscript: String = "") {
    self.logId = logId
    self.sampleTranscript = sampleTranscript
  }
}

/// Real-time streaming WebSocket client for Volcengine Doubao Speech BigModel Streaming ASR.
/// Connects directly from the device to Volcengine (or a local fake server in tests).
public actor VolcengineAsrClient {
  private let endpointURL: URL
  private let credentials: VolcengineCredentials
  private let polish: VolcenginePolishOptions
  private let chunkByteSize: Int
  private let connectTimeoutSeconds: TimeInterval
  private let finalResponseTimeoutSeconds: TimeInterval

  private let accountObserver = UUID()
  private var owner: PairingAccount?
  private var session: URLSession?
  private var webSocketTask: URLSessionWebSocketTask?
  private var delegate: HandshakeCaptureDelegate?
  private var receiveLoop: Task<Void, Never>?

  private var nextSeq: Int32 = 1
  private var pcmBuffer = Data()
  private var finishedSending = false
  private var closed = false
  private var latestText = ""
  private var receivedFinalPackage = false
  private var finalWaiters: [CheckedContinuation<String, Error>] = []
  private var terminalError: VolcengineAsrError?
  private var onEvent: (@Sendable (VolcengineAsrEvent) -> Void)?

  public init(credentials: VolcengineCredentials, polish: VolcenginePolishOptions = .default) {
    self.init(credentials: credentials, polish: polish, endpointURL: VolcengineAsrProtocol.defaultEndpointURL)
  }

  init(
    credentials: VolcengineCredentials,
    polish: VolcenginePolishOptions = .default,
    endpointURL: URL,
    chunkByteSize: Int = VolcengineAsrProtocol.chunkByteSize,
    connectTimeoutSeconds: TimeInterval = 12,
    finalResponseTimeoutSeconds: TimeInterval = 8
  ) {
    self.credentials = credentials
    self.polish = polish
    self.endpointURL = endpointURL
    self.chunkByteSize = max(320, chunkByteSize)
    self.connectTimeoutSeconds = connectTimeoutSeconds
    self.finalResponseTimeoutSeconds = finalResponseTimeoutSeconds
  }

  /// Opens the WebSocket, sends the initial Full Client Request (`seq = 1`), and starts reading server frames.
  public func start(
    account: PairingAccount? = nil, onEvent: @escaping @Sendable (VolcengineAsrEvent) -> Void
  ) async throws {
    guard !closed && session == nil else { throw CancellationError() }
    guard credentials.isConfigured else {
      throw VolcengineAsrError(kind: .credentials, message: "Volcengine credentials are incomplete")
    }
    if let account {
      guard
        account.observeEnd(
          accountObserver, cloudVoice: true,
          { [weak self] in
            Task { await self?.cancel() }
          })
      else { throw CancellationError() }
      owner = account
    }
    self.onEvent = onEvent

    let capture = HandshakeCaptureDelegate()
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = connectTimeoutSeconds
    config.timeoutIntervalForResource = 120
    let urlSession = URLSession(configuration: config, delegate: capture, delegateQueue: nil)

    var request = URLRequest(url: endpointURL)
    request.timeoutInterval = connectTimeoutSeconds
    for (header, value) in VolcengineAsrProtocol.authHeaders(credentials: credentials) {
      request.setValue(value, forHTTPHeaderField: header)
    }

    let ws = urlSession.webSocketTask(with: request)
    self.delegate = capture
    self.session = urlSession
    self.webSocketTask = ws
    // The user may have switched servers while the request was being prepared.
    guard owner?.allowsCloudVoice != false else {
      await teardown(error: nil)
      throw CancellationError()
    }
    ws.resume()

    do {
      try await capture.waitForOpen(timeoutSeconds: connectTimeoutSeconds)
    } catch {
      let mapped = mapTransportError(error, capture: capture)
      await teardown(error: mapped)
      throw mapped
    }

    guard !closed, owner?.allowsCloudVoice != false else { throw CancellationError() }
    onEvent(.connected(logId: capture.logId))

    do {
      let fullRequest = try VolcengineAsrProtocol.encodeFullClientRequest(
        seq: nextSeq,
        polish: polish,
        uid: "yuyu-ios",
        platform: "iOS",
        compression: .gzip
      )
      nextSeq += 1
      try await ws.send(.data(fullRequest))
    } catch {
      let mapped = mapTransportError(error, capture: capture)
      await teardown(error: mapped)
      throw mapped
    }

    receiveLoop = Task { [weak self] in
      await self?.runReceiveLoop(ws: ws, capture: capture)
    }
  }

  /// Appends raw 16 kHz mono 16-bit PCM audio and flushes complete 200 ms packets immediately.
  public func appendPcm(_ pcm: Data) async throws {
    guard !finishedSending, !closed, owner?.allowsCloudVoice != false, !pcm.isEmpty else { return }
    if let terminalError { throw terminalError }
    pcmBuffer.append(pcm)
    while pcmBuffer.count >= chunkByteSize {
      let chunk = Data(pcmBuffer.prefix(chunkByteSize))
      pcmBuffer = Data(pcmBuffer.dropFirst(chunkByteSize))
      try await sendAudioFrame(chunk, isLast: false)
    }
  }

  /// Flushes any buffered PCM as the final negative-sequence packet (`-seq`), waits for the server's
  /// final polished response (`isLastPackage == true`), and closes the connection.
  public func finish() async throws -> String {
    if let terminalError {
      await teardown(error: nil)
      throw terminalError
    }
    guard !closed, owner?.allowsCloudVoice != false else { throw CancellationError() }

    if !finishedSending {
      finishedSending = true
      let trailing = pcmBuffer
      pcmBuffer.removeAll(keepingCapacity: false)
      do {
        try await sendAudioFrame(trailing, isLast: true)
      } catch {
        let mapped = mapTransportError(error, capture: delegate)
        await teardown(error: mapped)
        throw mapped
      }
    }

    guard !closed, owner?.allowsCloudVoice != false else { throw CancellationError() }
    if receivedFinalPackage {
      let result = latestText
      await teardown(error: nil)
      return result
    }

    let finalText: String
    do {
      finalText = try await waitForFinalResponse()
    } catch {
      let mapped = (error as? VolcengineAsrError) ?? mapTransportError(error, capture: delegate)
      await teardown(error: nil)
      throw mapped
    }

    await teardown(error: nil)
    guard owner?.allowsCloudVoice != false else { throw CancellationError() }
    return finalText
  }

  /// Cancels the streaming session immediately without waiting for server finalization.
  public func cancel() async {
    await teardown(error: nil)
  }

  /// Verifies credentials and quota by streaming a short built-in synthetic PCM clip end-to-end.
  public static func testCredentials(
    _ credentials: VolcengineCredentials, polish: VolcenginePolishOptions = .default, account: PairingAccount? = nil
  ) async throws -> VolcengineTestResult {
    try await testCredentials(
      credentials, polish: polish, account: account, endpointURL: VolcengineAsrProtocol.defaultEndpointURL)
  }

  static func testCredentials(
    _ credentials: VolcengineCredentials,
    polish: VolcenginePolishOptions = .default,
    account: PairingAccount? = nil,
    endpointURL: URL,
    pcmAudio: Data = VolcengineTestAudio.generateSamplePcm()
  ) async throws -> VolcengineTestResult {
    let client = VolcengineAsrClient(
      credentials: credentials,
      polish: polish,
      endpointURL: endpointURL,
      connectTimeoutSeconds: 10,
      finalResponseTimeoutSeconds: 8
    )
    let logIdBox = Mutex<String?>(nil)
    try await client.start(account: account) { event in
      if case .connected(let id) = event {
        logIdBox.withLock { $0 = id }
      }
    }
    do {
      let chunks = VolcengineAsrProtocol.splitPcmIntoChunks(pcmAudio)
      for chunk in chunks {
        guard account?.allowsCloudVoice != false else { throw CancellationError() }
        try await client.appendPcm(chunk)
        try await Task.sleep(for: .milliseconds(VolcengineAsrProtocol.chunkDurationMs))
      }
      let transcript = try await client.finish()
      return VolcengineTestResult(logId: logIdBox.withLock { $0 }, sampleTranscript: transcript)
    } catch {
      await client.cancel()
      throw error
    }
  }

  // MARK: - Private helpers

  private func sendAudioFrame(_ chunk: Data, isLast: Bool) async throws {
    guard owner?.allowsCloudVoice != false else { throw CancellationError() }
    if let terminalError { throw terminalError }
    guard let ws = webSocketTask else {
      throw VolcengineAsrError(kind: .network, message: "WebSocket is not connected")
    }
    let seq = nextSeq
    if !isLast {
      nextSeq += 1
    }
    let frame = try VolcengineAsrProtocol.encodeAudioChunk(
      seq: seq,
      pcmData: chunk,
      isLast: isLast,
      compression: .gzip
    )
    do {
      try await ws.send(.data(frame))
    } catch {
      // Allow a rejection already in flight to reach the receive loop.
      if terminalError == nil && !closed { try? await Task.sleep(for: .milliseconds(150)) }
      if let terminalError {
        throw terminalError
      }
      let mapped = mapTransportError(error, capture: delegate)
      recordFailure(mapped)
      throw mapped
    }
  }

  private func runReceiveLoop(ws: URLSessionWebSocketTask, capture: HandshakeCaptureDelegate) async {
    while !Task.isCancelled && !closed {
      do {
        let message = try await ws.receive()
        let raw: Data
        switch message {
        case .data(let data):
          raw = data
        case .string(let text):
          raw = Data(text.utf8)
        @unknown default:
          continue
        }

        let decoded = try VolcengineAsrProtocol.decodeServerFrame(raw)
        switch decoded {
        case .fullResponse(let response):
          if let errMsg = response.errorMessage, !errMsg.isEmpty {
            let safe = VoiceSecretMask.redact(errMsg, credentials: credentials)
            let kind = VolcengineAsrProtocol.classifyError(message: safe)
            let err = VolcengineAsrError(kind: kind, message: safe, logId: capture.logId)
            recordFailure(err)
            return
          }
          guard owner?.allowsCloudVoice != false else { return }
          if !response.text.isEmpty || response.isLastPackage {
            // A final correction may remove all of the provisional words.
            latestText = response.text
            onEvent?(.transcript(text: latestText, isFinal: response.isLastPackage))
          }
          if response.isLastPackage {
            receivedFinalPackage = true
            resolveFinalWaiters(with: .success(latestText))
            return
          }

        case .error(let code, let message):
          let safe = VoiceSecretMask.redact(message, credentials: credentials)
          let kind = VolcengineAsrProtocol.classifyError(serverCode: code, message: safe)
          let err = VolcengineAsrError(
            kind: kind,
            serverCode: code,
            message: safe.isEmpty ? "Volcengine error \(code)" : safe,
            logId: capture.logId
          )
          recordFailure(err)
          return
        }
      } catch {
        if closed || Task.isCancelled { return }
        if receivedFinalPackage { return }
        let mapped = mapTransportError(error, capture: capture)
        recordFailure(mapped)
        return
      }
    }
  }

  private func waitForFinalResponse() async throws -> String {
    if let terminalError { throw terminalError }
    if receivedFinalPackage { return latestText }

    let timeoutNs = UInt64(max(1.0, finalResponseTimeoutSeconds) * 1_000_000_000)
    return try await withCheckedThrowingContinuation { continuation in
      finalWaiters.append(continuation)
      Task { [weak self] in
        try? await Task.sleep(nanoseconds: timeoutNs)
        await self?.timeoutFinalWaiters()
      }
    }
  }

  private func timeoutFinalWaiters() {
    guard !finalWaiters.isEmpty else { return }
    let err = VolcengineAsrError(
      kind: .network,
      message: "Timed out waiting for final response from Volcengine",
      logId: delegate?.logId
    )
    resolveFinalWaiters(with: .failure(err))
  }

  private func recordFailure(_ error: VolcengineAsrError) {
    guard terminalError == nil else { return }
    terminalError = error
    onEvent?(.failed(error))
    resolveFinalWaiters(with: .failure(error))
  }

  private func resolveFinalWaiters(with result: Result<String, Error>) {
    let waiters = finalWaiters
    finalWaiters.removeAll()
    for waiter in waiters {
      waiter.resume(with: result)
    }
  }

  private func teardown(error: VolcengineAsrError?) async {
    closed = true
    owner?.removeObserver(accountObserver)
    if let error, terminalError == nil {
      terminalError = error
      resolveFinalWaiters(with: .failure(error))
    } else if !finalWaiters.isEmpty {
      resolveFinalWaiters(with: .failure(CancellationError()))
    }
    receiveLoop?.cancel()
    receiveLoop = nil
    webSocketTask?.cancel(with: .normalClosure, reason: nil)
    webSocketTask = nil
    session?.invalidateAndCancel()
    session = nil
    delegate = nil
    onEvent = nil
  }

  private func mapTransportError(_ error: Error, capture: HandshakeCaptureDelegate?) -> VolcengineAsrError {
    if let asrError = error as? VolcengineAsrError { return asrError }
    let httpStatus = capture?.httpStatusCode
    let headerStatus = capture?.apiStatusCode
    let headerMessage = capture?.apiMessage
    let rawMsg =
      [headerMessage, error.localizedDescription]
      .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
      .first { !$0.isEmpty } ?? "Network error"
    let safeMsg = VoiceSecretMask.redact(rawMsg, credentials: credentials)
    let isNetwork = httpStatus == nil || httpStatus == 101
    let kind = VolcengineAsrProtocol.classifyError(
      httpStatus: httpStatus,
      serverCode: headerStatus,
      message: safeMsg,
      isNetworkFailure: isNetwork
    )
    return VolcengineAsrError(
      kind: kind,
      httpStatus: httpStatus,
      serverCode: headerStatus,
      message: safeMsg,
      logId: capture?.logId
    )
  }
}

/// Captures WebSocket handshake HTTP status codes and Volcengine diagnostic headers (`X-Tt-Logid`,
/// `X-Api-Status-Code`, `X-Api-Message`) so auth/quota upgrade rejections are classified accurately.
private final class HandshakeCaptureDelegate: NSObject, URLSessionWebSocketDelegate, URLSessionTaskDelegate, Sendable {
  private struct State {
    var opened = false
    var completed = false
    var httpStatusCode: Int?
    var logId: String?
    var apiStatusCode: Int?
    var apiMessage: String?
    var openContinuations: [CheckedContinuation<Void, Error>] = []
    var failureError: Error?
  }

  private let state = Mutex(State())

  var httpStatusCode: Int? { state.withLock { $0.httpStatusCode } }
  var logId: String? { state.withLock { $0.logId } }
  var apiStatusCode: Int? { state.withLock { $0.apiStatusCode } }
  var apiMessage: String? { state.withLock { $0.apiMessage } }

  func waitForOpen(timeoutSeconds: TimeInterval) async throws {
    let timeoutNs = UInt64(max(1.0, timeoutSeconds) * 1_000_000_000)
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      let immediate: Result<Void, Error>? = state.withLock { st in
        if st.opened { return .success(()) }
        if let err = st.failureError { return .failure(err) }
        st.openContinuations.append(continuation)
        return nil
      }
      if let immediate {
        continuation.resume(with: immediate)
        return
      }
      Task { [weak self] in
        try? await Task.sleep(nanoseconds: timeoutNs)
        self?.failOpenWithTimeout()
      }
    }
  }

  private func failOpenWithTimeout() {
    let waiters: [CheckedContinuation<Void, Error>] = state.withLock { st in
      guard !st.opened && !st.completed else { return [] }
      st.completed = true
      let err = VolcengineAsrError(kind: .network, message: "WebSocket connection timed out", logId: st.logId)
      st.failureError = err
      let list = st.openContinuations
      st.openContinuations.removeAll()
      return list
    }
    let err: any Error =
      state.withLock { $0.failureError }
      ?? VolcengineAsrError(kind: .network, message: "WebSocket connection timed out")
    for w in waiters {
      w.resume(throwing: err)
    }
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    extractHeaders(from: webSocketTask.response)
    let waiters: [CheckedContinuation<Void, Error>] = state.withLock { st in
      st.opened = true
      let list = st.openContinuations
      st.openContinuations.removeAll()
      return list
    }
    for w in waiters {
      w.resume(returning: ())
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    extractHeaders(from: task.response)
    let waiters: [CheckedContinuation<Void, Error>] = state.withLock { st in
      st.completed = true
      guard !st.opened else { return [] }
      let err: Error =
        error
        ?? VolcengineAsrError(
          kind: VolcengineAsrProtocol.classifyError(
            httpStatus: st.httpStatusCode,
            serverCode: st.apiStatusCode,
            message: st.apiMessage
          ),
          httpStatus: st.httpStatusCode,
          serverCode: st.apiStatusCode,
          message: st.apiMessage ?? "WebSocket handshake failed",
          logId: st.logId
        )
      st.failureError = err
      let list = st.openContinuations
      st.openContinuations.removeAll()
      return list
    }
    if !waiters.isEmpty, let err = state.withLock({ $0.failureError }) {
      for w in waiters {
        w.resume(throwing: err)
      }
    }
  }

  private func extractHeaders(from response: URLResponse?) {
    guard let http = response as? HTTPURLResponse else { return }
    let logId = http.value(forHTTPHeaderField: "X-Tt-Logid")
    let apiStatus = http.value(forHTTPHeaderField: "X-Api-Status-Code").flatMap(Int.init)
    let apiMsg = http.value(forHTTPHeaderField: "X-Api-Message")
    state.withLock { st in
      st.httpStatusCode = http.statusCode
      if let logId, !logId.isEmpty { st.logId = logId }
      if let apiStatus { st.apiStatusCode = apiStatus }
      if let apiMsg, !apiMsg.isEmpty { st.apiMessage = apiMsg }
    }
  }
}

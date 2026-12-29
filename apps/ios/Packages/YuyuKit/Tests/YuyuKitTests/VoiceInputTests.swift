import CryptoKit
import Foundation
import Network
import Synchronization
import Testing

@testable import YuyuKit

private final class InMemorySecretStore: SecretStore, Sendable {
  private let storage = Mutex<[String: Data]>([:])

  var count: Int { storage.withLock { $0.count } }
  let failNextDelete = Mutex(false)

  func read(account: String) throws -> Data? {
    storage.withLock { $0[account] }
  }

  func add(_ secret: Data, account: String) throws -> Data {
    storage.withLock { map in
      if let existing = map[account] { return existing }
      map[account] = secret
      return secret
    }
  }

  func write(_ secret: Data, account: String) throws {
    storage.withLock { $0[account] = secret }
  }

  func delete(account: String) throws {
    let shouldFail = failNextDelete.withLock { fail in
      defer { fail = false }
      return fail
    }
    if shouldFail { throw KeychainError(status: -1) }
    _ = storage.withLock { $0.removeValue(forKey: account) }
  }
}

/// Minimal loopback RFC 6455 WebSocket server for exercising `VolcengineAsrClient` end-to-end
/// without touching any real Volcengine endpoint or credentials.
private final class FakeVolcengineWebSocketServer: Sendable {
  enum Mode: Sendable {
    case streaming(partialText: String, finalText: String, logId: String)
    case rejectHandshake(status: Int, apiCode: Int?, message: String, logId: String)
    case serverErrorFrame(code: Int32, message: String, logId: String)
  }

  struct CapturedRequest: Sendable {
    var headers: [String: String] = [:]
    var frames: [Data] = []
  }

  private let listener: NWListener
  private let queue = DispatchQueue(label: "test.fake-volcengine-ws")
  private let mode: Mode
  private let state = Mutex(CapturedRequest())
  private let boundPortBox = Mutex<UInt16>(0)

  var port: UInt16 { boundPortBox.withLock { $0 } }

  var captured: CapturedRequest { state.withLock { $0 } }

  private init(mode: Mode, listener: NWListener) {
    self.mode = mode
    self.listener = listener
  }

  static func start(mode: Mode) async throws -> FakeVolcengineWebSocketServer {
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    let listener = try NWListener(using: params, on: .any)
    let server = FakeVolcengineWebSocketServer(mode: mode, listener: listener)

    let boundPort: UInt16 = try await withCheckedThrowingContinuation { continuation in
      let resumed = Mutex(false)
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready:
          let ok = resumed.withLock { done -> Bool in
            if done { return false }
            done = true
            return true
          }
          if ok, let port = listener.port?.rawValue {
            continuation.resume(returning: port)
          }
        case .failed(let error):
          let ok = resumed.withLock { done -> Bool in
            if done { return false }
            done = true
            return true
          }
          if ok { continuation.resume(throwing: error) }
        default:
          break
        }
      }
      listener.newConnectionHandler = { [weak server] connection in
        server?.handle(connection)
      }
      listener.start(queue: server.queue)
    }
    server.boundPortBox.withLock { $0 = boundPort }
    return server
  }

  var url: URL { URL(string: "ws://127.0.0.1:\(port)/api/v3/sauc/bigmodel_async")! }

  func stop() {
    listener.cancel()
  }

  private func handle(_ connection: NWConnection) {
    connection.start(queue: queue)
    readHTTPHeaders(connection: connection, buffer: Data())
  }

  private func readHTTPHeaders(connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, isComplete, error in
      guard let self else { return }
      if error != nil || (isComplete && (data == nil || data!.isEmpty)) {
        connection.cancel()
        return
      }
      var next = buffer
      if let data { next.append(data) }
      let delimiter = Data("\r\n\r\n".utf8)
      guard let range = next.range(of: delimiter) else {
        self.readHTTPHeaders(connection: connection, buffer: next)
        return
      }
      let headerData = next.subdata(in: 0..<range.lowerBound)
      let remainder = next.subdata(in: range.upperBound..<next.count)
      let headerText = String(data: headerData, encoding: .utf8) ?? ""
      var headers: [String: String] = [:]
      for line in headerText.split(separator: "\r\n").dropFirst() {
        if let colon = line.firstIndex(of: ":") {
          let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
          let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
          headers[key] = value
        }
      }
      self.state.withLock { $0.headers = headers }

      switch self.mode {
      case .rejectHandshake(let status, let apiCode, let message, let logId):
        var lines = [
          "HTTP/1.1 \(status) Error",
          "X-Tt-Logid: \(logId)",
          "X-Api-Message: \(message)",
          "Content-Length: 0",
          "Connection: close",
        ]
        if let apiCode {
          lines.insert("X-Api-Status-Code: \(apiCode)", at: 2)
        }
        let response = Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
        connection.send(
          content: response,
          completion: .contentProcessed { _ in
            connection.cancel()
          })

      case .streaming(_, _, let logId), .serverErrorFrame(_, _, let logId):
        let wsKey = headers["sec-websocket-key"] ?? ""
        let acceptSource = wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        let digest = Insecure.SHA1.hash(data: Data(acceptSource.utf8))
        let accept = Data(digest).base64EncodedString()
        let response = Data(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Accept: \(accept)",
            "X-Tt-Logid: \(logId)",
            "",
            "",
          ].joined(separator: "\r\n").utf8
        )
        connection.send(
          content: response,
          completion: .contentProcessed { [weak self] sendError in
            guard let self, sendError == nil else {
              connection.cancel()
              return
            }
            self.readWebSocketFrames(connection: connection, buffer: remainder, audioFramesSeen: 0)
          })
      }
    }
  }

  private func readWebSocketFrames(connection: NWConnection, buffer: Data, audioFramesSeen: Int) {
    var working = buffer
    var seen = audioFramesSeen

    while let (opcode, payload, consumed) = Self.popWebSocketFrame(from: working) {
      working = Data(working.dropFirst(consumed))
      if opcode == 0x8 {  // close
        connection.cancel()
        return
      }
      guard opcode == 0x2 else { continue }  // binary frame
      state.withLock { $0.frames.append(payload) }

      guard payload.count >= 4 else { continue }
      let msgType = payload[1] >> 4
      let flags = payload[1] & 0x0F

      switch mode {
      case .serverErrorFrame(let code, let message, _):
        if msgType == VolcengineAsrProtocol.MessageType.fullClientRequest.rawValue {
          if let errFrame = try? VolcengineAsrProtocol.encodeServerErrorForTesting(
            code: code,
            message: message,
            compression: .none
          ) {
            let wsFrame = Self.encodeServerWebSocketBinaryFrame(errFrame)
            connection.send(
              content: wsFrame,
              completion: .contentProcessed { _ in
                connection.cancel()
              })
            return
          }
        }

      case .streaming(let partialText, let finalText, _):
        if msgType == VolcengineAsrProtocol.MessageType.fullClientRequest.rawValue {
          let ackJSON = Data(#"{"result":{"text":""}}"#.utf8)
          if let frame = try? VolcengineAsrProtocol.encodeServerResponseForTesting(
            seq: 1, jsonPayload: ackJSON, isLast: false, compression: .gzip)
          {
            connection.send(
              content: Self.encodeServerWebSocketBinaryFrame(frame), completion: .contentProcessed { _ in })
          }
        } else if msgType == VolcengineAsrProtocol.MessageType.audioOnlyRequest.rawValue {
          seen += 1
          let isLast = (flags & 0x02) != 0
          let text = isLast ? finalText : partialText
          let escaped = text.replacingOccurrences(of: "\"", with: "\\\"")
          let json = Data(
            "{\"audio_info\":{\"duration\":600},\"result\":{\"text\":\"\(escaped)\",\"utterances\":[{\"text\":\"\(escaped)\",\"definite\":\(isLast ? "true" : "false"),\"start_time\":0,\"end_time\":600}]}}"
              .utf8)
          if let frame = try? VolcengineAsrProtocol.encodeServerResponseForTesting(
            seq: Int32(seen + 1), jsonPayload: json, isLast: isLast, compression: .gzip)
          {
            let wsFrame = Self.encodeServerWebSocketBinaryFrame(frame)
            connection.send(
              content: wsFrame,
              completion: .contentProcessed { _ in
                if isLast {
                  connection.send(
                    content: Data([0x88, 0x00]),
                    completion: .contentProcessed { _ in
                      connection.cancel()
                    })
                }
              })
            if isLast { return }
          }
        }

      case .rejectHandshake:
        return
      }
    }

    let snapshotBuffer = working
    let snapshotSeen = seen
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, isComplete, error in
      guard let self else { return }
      if error != nil || (isComplete && (data == nil || data!.isEmpty)) {
        connection.cancel()
        return
      }
      var next = snapshotBuffer
      if let data { next.append(data) }
      self.readWebSocketFrames(connection: connection, buffer: next, audioFramesSeen: snapshotSeen)
    }
  }

  private static func popWebSocketFrame(from rawData: Data) -> (opcode: UInt8, payload: Data, consumed: Int)? {
    let data = rawData.startIndex == 0 ? rawData : Data(rawData)
    guard data.count >= 2 else { return nil }
    let opcode = data[0] & 0x0F
    let masked = (data[1] & 0x80) != 0
    var length = Int(data[1] & 0x7F)
    var offset = 2

    if length == 126 {
      guard data.count >= offset + 2 else { return nil }
      length = (Int(data[offset]) << 8) | Int(data[offset + 1])
      offset += 2
    } else if length == 127 {
      guard data.count >= offset + 8 else { return nil }
      var wide: UInt64 = 0
      for i in 0..<8 {
        wide = (wide << 8) | UInt64(data[offset + i])
      }
      length = Int(wide)
      offset += 8
    }

    var maskKey: [UInt8] = []
    if masked {
      guard data.count >= offset + 4 else { return nil }
      maskKey = [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]]
      offset += 4
    }

    guard data.count >= offset + length else { return nil }
    var payload = Data(data.subdata(in: offset..<(offset + length)))
    if masked {
      for i in 0..<payload.count {
        payload[i] ^= maskKey[i % 4]
      }
    }
    return (opcode, payload, offset + length)
  }

  private static func encodeServerWebSocketBinaryFrame(_ payload: Data) -> Data {
    var out = Data()
    out.append(0x82)  // FIN + binary opcode
    if payload.count < 126 {
      out.append(UInt8(payload.count))
    } else if payload.count <= 65_535 {
      out.append(126)
      out.append(UInt8((payload.count >> 8) & 0xFF))
      out.append(UInt8(payload.count & 0xFF))
    } else {
      out.append(127)
      let len = UInt64(payload.count)
      for shift in stride(from: 56, through: 0, by: -8) {
        out.append(UInt8((len >> shift) & 0xFF))
      }
    }
    out.append(payload)
    return out
  }
}

@Suite struct VoiceInputTests {
  // MARK: - Transcript insertion into composer

  @Test func insertsTranscriptIntoEmptyAndExistingDraftsWithSmartSpacing() {
    let empty = VoiceTranscriptInsertion.insert("  Hello world  ", into: "")
    #expect(empty.text == "Hello world")
    #expect(empty.caretUTF16Offset == 11)

    let latinAppend = VoiceTranscriptInsertion.insert("the build", into: "Fix")
    #expect(latinAppend.text == "Fix the build")
    #expect(latinAppend.caretUTF16Offset == ("Fix the build" as NSString).length)

    let cjkAppend = VoiceTranscriptInsertion.insert("这个问题。", into: "帮我看看")
    #expect(cjkAppend.text == "帮我看看这个问题。")
    #expect(cjkAppend.caretUTF16Offset == ("帮我看看这个问题。" as NSString).length)

    let mixedMiddle = VoiceTranscriptInsertion.insert("async", into: "make call", caretUTF16Offset: 4)
    #expect(mixedMiddle.text == "make async call")
    #expect(mixedMiddle.caretUTF16Offset == 10)

    let preservesSpace = VoiceTranscriptInsertion.insert("world", into: "hello ")
    #expect(preservesSpace.text == "hello world")

    let emptyTranscript = VoiceTranscriptInsertion.insert("   \n ", into: "keep me", caretUTF16Offset: 4)
    #expect(emptyTranscript.text == "keep me")
    #expect(emptyTranscript.caretUTF16Offset == 4)
  }

  // MARK: - Credential storage & redaction

  @Test func savesLoadsClearsAndRedactsVolcengineCredentials() throws {
    let memory = InMemorySecretStore()
    let secretStore = VoiceInputSecretStore(store: memory)
    #expect(try secretStore.load() == nil)

    let creds = VolcengineCredentials(
      authMode: .apiKey,
      apiKey: "  fake-volc-key-9876  ",
      resourceId: "volc.seedasr.sauc.duration"
    )
    try secretStore.save(creds)
    let loaded = try #require(try secretStore.load())
    #expect(loaded.authMode == .apiKey)
    #expect(loaded.apiKey == "fake-volc-key-9876")
    #expect(loaded.isConfigured)
    #expect(!VolcengineCredentials(apiKey: "fake\r\nvalue").isConfigured)
    #expect(!VolcengineCredentials(apiKey: "fake", resourceId: "bad resource").isConfigured)
    #expect(!VolcengineCredentials(authMode: .appAndToken, appId: "demo", accessToken: "a\tb").isConfigured)
    #expect(!VolcengineCredentials(apiKey: "fake", resourceId: "private-id").description.contains("private-id"))

    // Descriptions and redaction must never leak raw secrets.
    #expect(!loaded.description.contains("fake-volc-key-9876"))
    #expect(!loaded.debugDescription.contains("fake-volc-key-9876"))
    #expect(VoiceSecretMask.mask("fake-volc-key-9876") == "••••••9876")
    #expect(VoiceSecretMask.mask("short") == "•••••")
    #expect(
      VoiceSecretMask.redact("auth failed for fake-volc-key-9876", credentials: loaded)
        == "auth failed for [redacted]"
    )

    try secretStore.clear()
    #expect(try secretStore.load() == nil)
    #expect(memory.count == 0)
  }

  @Test func preferencesDefaultToSystemAndAllPolishEnabled() {
    let suite = "test.voice.prefs.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }

    #expect(VoiceInputPreferences.engine(in: defaults) == .system)
    let polish = VoiceInputPreferences.polishOptions(in: defaults)
    #expect(polish.enablePunctuation)
    #expect(polish.enableItn)
    #expect(polish.enableDisfluencyCorrection)
    #expect(polish.enableTwoPass)

    #expect(!VoiceInputPreferences.hasAppleServerConsent(for: "zh-CN", in: defaults))
    VoiceInputPreferences.grantAppleServerConsent(for: "zh_CN", in: defaults)
    #expect(VoiceInputPreferences.hasAppleServerConsent(for: "zh-cn", in: defaults))
    VoiceInputPreferences.resetAppleServerConsent(in: defaults)
    #expect(!VoiceInputPreferences.hasAppleServerConsent(for: "zh-CN", in: defaults))
  }

  @Test func resolvesRecognitionLocaleFromAppLanguage() {
    #expect(VoiceLanguageResolver.recognitionLocale(appLanguage: .simplifiedChinese).identifier == "zh-CN")
    #expect(VoiceLanguageResolver.recognitionLocale(appLanguage: .english).identifier == "en-US")
    #expect(
      VoiceLanguageResolver.recognitionLocale(
        appLanguage: .system, shownLanguageCode: "zh-Hans", preferredLanguages: ["en-US"]
      ).identifier == "zh-CN"
    )
    #expect(
      VoiceLanguageResolver.recognitionLocale(
        appLanguage: .system, shownLanguageCode: nil, preferredLanguages: ["en-GB"]
      ).identifier == "en-US"
    )
  }

  // MARK: - Volcengine binary framing & error classification

  @Test func encodesFullClientRequestAndAudioChunksIncludingNegativeFinalPacket() throws {
    let apiKeyCreds = VolcengineCredentials(
      authMode: .apiKey,
      apiKey: "fake-api-key",
      resourceId: "volc.seedasr.sauc.duration"
    )
    let apiHeaders = VolcengineAsrProtocol.authHeaders(
      credentials: apiKeyCreds, requestId: "req-1", connectId: "conn-1")
    #expect(apiHeaders["X-Api-Key"] == "fake-api-key")
    #expect(apiHeaders["X-Api-Resource-Id"] == "volc.seedasr.sauc.duration")
    #expect(apiHeaders["X-Api-Sequence"] == "-1")
    #expect(apiHeaders["X-Api-Request-Id"] == "req-1")
    #expect(apiHeaders["X-Api-Connect-Id"] == "conn-1")
    #expect(apiHeaders["X-Api-App-Key"] == nil)

    let legacyCreds = VolcengineCredentials(
      authMode: .appAndToken,
      appId: "fake-app-id",
      accessToken: "fake-token",
      resourceId: "volc.bigasr.sauc.duration"
    )
    let legacyHeaders = VolcengineAsrProtocol.authHeaders(credentials: legacyCreds)
    #expect(legacyHeaders["X-Api-Sequence"] == "-1")
    #expect(legacyHeaders["X-Api-App-Key"] == "fake-app-id")
    #expect(legacyHeaders["X-Api-Access-Key"] == "fake-token")
    #expect(legacyHeaders["X-Api-Key"] == nil)

    let fullFrame = try VolcengineAsrProtocol.encodeFullClientRequest(seq: 1, polish: .default, compression: .gzip)
    #expect(fullFrame[0] == 0x11)  // version=1, header=1*4 bytes
    #expect(fullFrame[1] == 0x11)  // fullClientRequest=1, positiveSequence=1
    #expect(fullFrame[2] == 0x11)  // json=1, gzip=1
    #expect(fullFrame[3] == 0x00)
    #expect(fullFrame.readBigEndianInt32(at: 4) == 1)
    let payloadLen = Int(fullFrame.readBigEndianUInt32(at: 8))
    let jsonBytes = try VolcengineGzip.decompress(fullFrame.subdata(in: 12..<(12 + payloadLen)))
    let obj = try #require(try JSONSerialization.jsonObject(with: jsonBytes) as? [String: Any])
    let audio = try #require(obj["audio"] as? [String: Any])
    #expect(audio["format"] as? String == "pcm")
    #expect(audio["rate"] as? Int == 16_000)
    #expect(audio["bits"] as? Int == 16)
    #expect(audio["channel"] as? Int == 1)
    #expect(audio["language"] == nil)  // omitted on bigmodel_async for mixed CN/EN + two-pass
    let req = try #require(obj["request"] as? [String: Any])
    #expect(req["model_name"] as? String == "bigmodel")
    #expect(req["enable_punc"] as? Bool == true)
    #expect(req["enable_itn"] as? Bool == true)
    #expect(req["enable_ddc"] as? Bool == true)
    #expect(req["enable_nonstream"] as? Bool == true)

    let pcm = Data(repeating: 0x12, count: 6400)
    let midFrame = try VolcengineAsrProtocol.encodeAudioChunk(seq: 2, pcmData: pcm, isLast: false, compression: .gzip)
    #expect(midFrame[1] == 0x21)  // audioOnly=2, positiveSequence=1
    #expect(midFrame[2] == 0x01)  // raw=0, gzip=1
    #expect(midFrame.readBigEndianInt32(at: 4) == 2)

    let lastFrame = try VolcengineAsrProtocol.encodeAudioChunk(
      seq: 3, pcmData: Data(), isLast: true, compression: .gzip)
    #expect(lastFrame[1] == 0x23)  // audioOnly=2, negativeWithSequence=3
    #expect(lastFrame.readBigEndianInt32(at: 4) == -3)
  }

  @Test func decodesServerResponsesAndClassifiesErrors() throws {
    let payload = Data(
      #"{"audio_info":{"duration":1200},"result":{"text":"你好，2026年。","utterances":[{"text":"你好，2026年。","definite":true,"start_time":0,"end_time":1200}]}}"#
        .utf8)
    let wire = try VolcengineAsrProtocol.encodeServerResponseForTesting(
      seq: 4, jsonPayload: payload, isLast: true, compression: .gzip)
    let decoded = try VolcengineAsrProtocol.decodeServerFrame(wire)
    guard case .fullResponse(let response) = decoded else {
      Issue.record("Expected fullResponse")
      return
    }
    #expect(response.sequence == 4)
    #expect(response.isLastPackage)
    #expect(response.text == "你好，2026年。")
    #expect(response.audioDurationMs == 1200)
    #expect(response.utterances.count == 1)
    #expect(response.utterances[0].definite)

    let statusError = try VolcengineAsrProtocol.encodeServerResponseForTesting(
      seq: -5, jsonPayload: Data(#"{"status_code":45000081,"message":"timeout"}"#.utf8), isLast: true)
    #expect(try VolcengineAsrProtocol.decodeServerFrame(statusError) == .error(code: 45000081, message: "timeout"))
    let arrayResult = try VolcengineAsrProtocol.encodeServerResponseForTesting(
      seq: -5, jsonPayload: Data(#"{"code":20000000,"result":[{"text":"dictation"}]}"#.utf8), isLast: true)
    guard case .fullResponse(let arrayResponse) = try VolcengineAsrProtocol.decodeServerFrame(arrayResult) else {
      Issue.record("Expected a transcript")
      return
    }
    #expect(arrayResponse.text == "dictation")

    let errWire = try VolcengineAsrProtocol.encodeServerErrorForTesting(
      code: 55000031, message: #"{"error":"server busy concurrency limit"}"#, compression: .none)
    let errDecoded = try VolcengineAsrProtocol.decodeServerFrame(errWire)
    #expect(errDecoded == .error(code: 55000031, message: "server busy concurrency limit"))

    #expect(VolcengineAsrProtocol.classifyError(httpStatus: 401) == .credentials)
    #expect(VolcengineAsrProtocol.classifyError(httpStatus: 403) == .credentials)
    #expect(VolcengineAsrProtocol.classifyError(httpStatus: 429) == .quota)
    #expect(VolcengineAsrProtocol.classifyError(serverCode: 55000031) == .server)
    #expect(VolcengineAsrProtocol.classifyError(serverCode: 45000081) == .network)
    #expect(VolcengineAsrProtocol.classifyError(message: "账号余额不足", isNetworkFailure: false) == .quota)
    #expect(VolcengineAsrProtocol.classifyError(message: "invalid api key", isNetworkFailure: false) == .credentials)
    #expect(VolcengineAsrProtocol.classifyError(isNetworkFailure: true) == .network)
  }

  // MARK: - End-to-end streaming client against fake loopback WebSocket server

  @Test func companyVoiceAndCredentialCheckStayOffline() async throws {
    let instance = ServerInstance(
      id: "company", instanceId: "7f3a21c9-4e82-4b10-9c3d-0123456789ab",
      origin: "https://company.example.com", mode: .selfHosted, name: "Company",
      egress: .internalOnly, recovery: .companyOptional, minimumClientVersion: "1.0.0",
      modules: ["account"], identityProviders: [], endpoints: InstanceEndpoints(account: "https://company.example.com"),
      policyFlags: InstancePolicyFlags(allowPublicEgress: false))
    let store = AccountStore(store: MemorySecrets(), scope: instance.storageScope)
    try store.write(
      AccountStore.Stored(
        refreshToken: nil, accessToken: "fake-only", accessExpiresAt: Date.now.addingTimeInterval(600),
        instanceId: instance.instanceId, origin: instance.origin,
        account: SignedInAccount(
          profile: AccountProfile(id: "emp_42", email: "", name: "Lin Xiao", avatarURL: nil),
          subscription: "self-hosted", plan: nil, usage: nil)))
    let account = YuyuAccount(
      service: AccountService(instance: instance, fetch: SampleAccount.fetch), store: store,
      client: AccountClientInfo(name: "iPhone", os: "iOS", arch: "arm64", version: "1.0.0"), language: { "en" })
    let owner = account.pairingAccount
    try #require(owner.id != nil)
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "", finalText: "", logId: "test-company"))
    defer { server.stop() }
    let credentials = VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only")
    let client = VolcengineAsrClient(credentials: credentials, endpointURL: server.url)
    await #expect(throws: CancellationError.self) { try await client.start(account: owner) { _ in } }
    await client.cancel()
    await #expect(throws: CancellationError.self) {
      _ = try await VolcengineAsrClient.testCredentials(credentials, account: owner, endpointURL: server.url)
    }
    #expect(server.captured.headers.isEmpty)
    #expect(server.captured.frames.isEmpty)
    #expect(owner.isCurrent)
    await account.signOut()
    #expect(account.pairingAccount.allowsCloudVoice)
  }

  @Test func retriesVoiceDeletionOnSignOut() throws {
    let voice = InMemorySecretStore()
    let suite = UUID().uuidString
    defer { UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite) }
    let store = AccountStore(store: MemorySecrets(), voiceStore: voice, defaults: { UserDefaults(suiteName: suite)! })
    try voice.write(Data([1]), account: VoiceInputStorage.credentials)
    voice.failNextDelete.withLock { $0 = true }
    try store.remove()
    #expect(voice.count == 0)
  }

  @Test(arguments: [false, true])
  func signOutStopsVoiceStream(revoked: Bool) async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn(now: { .distantFuture })
    try #require(await account.status.account != nil)
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "partial", finalText: "unexpected draft", logId: "test-exit")
    )
    defer { server.stop() }
    let client = VolcengineAsrClient(
      credentials: VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only"), endpointURL: server.url)
    let final = Mutex<String?>(nil)
    try await client.start(account: account.pairingAccount) { event in
      if case .transcript(let text, true) = event { final.withLock { $0 = text } }
    }
    let pcm = VolcengineTestAudio.generateSamplePcm(durationMs: 240)
    try await client.appendPcm(pcm)
    for _ in 0..<200 where server.captured.frames.count < 2 {
      try await Task.sleep(for: .milliseconds(10))
    }
    try #require(server.captured.frames.count == 2)
    if revoked {
      setup.service.state.withLock { $0.revoked[1] = "signed_out_from_account_page" }
      _ = await account.check()
    } else {
      await account.signOut()
    }
    try #require(await account.status.account == nil)
    try await client.appendPcm(pcm)
    await #expect(throws: CancellationError.self) { try await client.finish() }
    let sequences = server.captured.frames.map { $0.readBigEndianInt32(at: 4) }
    #expect(sequences == [1, 2])
    #expect(final.withLock { $0 } == nil)
  }

  @Test func leavingServerStopsCloudVoiceWithoutEndingThePersonalSignIn() async throws {
    let account = await AccountSetup().signedIn()
    let owner = account.pairingAccount
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "partial", finalText: "unexpected draft", logId: "test-switch"))
    defer { server.stop() }
    let client = VolcengineAsrClient(
      credentials: VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only"), endpointURL: server.url)
    let pcm = VolcengineTestAudio.generateSamplePcm(durationMs: 240)
    try await client.start(account: owner) { _ in }
    try await client.appendPcm(pcm)
    try await waitFor { server.captured.frames.count == 2 }
    let ended = Mutex(false)
    let watch = UUID()
    let registered = owner.observeEnd(watch) { ended.withLock { $0 = true } }
    try #require(registered)
    defer { owner.removeObserver(watch) }
    owner.endCloudVoice()
    try await client.appendPcm(pcm)
    await #expect(throws: CancellationError.self) { try await client.finish() }
    #expect(server.captured.frames.count == 2)
    #expect(!owner.allowsCloudVoice)
    #expect(owner.isCurrent)
    #expect(ended.withLock { $0 } == false)
    #expect(await account.status.account != nil)
  }

  @Test(arguments: [false, true])
  func leavingAccountStopsCredentialTest(switchesServer: Bool) async throws {
    let account = await AccountSetup().signedIn()
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "partial", finalText: "unexpected draft", logId: "test-probe")
    )
    defer { server.stop() }
    let owner = account.pairingAccount
    let probe = Task {
      try await VolcengineAsrClient.testCredentials(
        VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only"),
        account: owner, endpointURL: server.url,
        pcmAudio: VolcengineTestAudio.generateSamplePcm(durationMs: 2400))
    }
    for _ in 0..<200 where server.captured.frames.count < 2 {
      try await Task.sleep(for: .milliseconds(10))
    }
    try #require(server.captured.frames.count >= 2)
    if switchesServer {
      owner.endCloudVoice()
    } else {
      await account.signOut()
    }
    await #expect(throws: CancellationError.self) { try await probe.value }
    #expect(!server.captured.frames.contains { $0.readBigEndianInt32(at: 4) < 0 })
  }

  @Test func personalRenewalKeepsRecordingAndTheCredentialEditorOwner() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let owner = account.pairingAccount
    let first = try #require(await account.accessToken())
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "partial", finalText: "continued", logId: "test-renewal"))
    defer { server.stop() }
    let client = VolcengineAsrClient(
      credentials: VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only"), endpointURL: server.url)
    let pcm = VolcengineTestAudio.generateSamplePcm(durationMs: 240)
    try await client.start(account: owner) { _ in }
    try await client.appendPcm(pcm)
    try await waitFor { server.captured.frames.count >= 2 }
    let fresh = try #require(await account.accessToken(refused: first))
    #expect(fresh != first)
    _ = await account.check()
    // The form and the microphone both use this exact identity for their lifetime.
    #expect(owner === account.pairingAccount)
    #expect(owner.isCurrent)
    #expect(owner.allowsCloudVoice)
    try await client.appendPcm(pcm)
    #expect(try await client.finish() == "continued")
  }

  @Test func aProfileChangeStopsBothVoiceStreamsEvenWhenTheOriginalIdReturns() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let owner = account.pairingAccount
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "partial", finalText: "unexpected", logId: "dictation"))
    defer { server.stop() }
    let test = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "", finalText: "unexpected", logId: "credential-test"))
    defer { test.stop() }
    let credentials = VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only")
    let client = VolcengineAsrClient(credentials: credentials, endpointURL: server.url)
    let heard = Mutex("")
    try await client.start(account: owner) { event in
      if case .transcript(let text, _) = event { heard.withLock { $0 = text } }
    }
    let pcm = VolcengineTestAudio.generateSamplePcm(durationMs: 240)
    try await client.appendPcm(pcm)
    let probe = Task {
      try await VolcengineAsrClient.testCredentials(
        credentials, account: owner, endpointURL: test.url,
        pcmAudio: VolcengineTestAudio.generateSamplePcm(durationMs: 2400))
    }
    try await waitFor { heard.withLock { $0 } == "partial" && test.captured.frames.count >= 2 }
    setup.service.state.withLock { $0.id = "account-b" }
    try #require(await account.check().account?.profile.id == "account-b")
    #expect(!owner.isCurrent)
    setup.service.state.withLock { $0.id = "account-a" }
    try #require(await account.check().account?.profile.id == "account-a")
    #expect(owner !== account.pairingAccount)
    #expect(!owner.allowsCloudVoice)
    try await client.appendPcm(pcm)
    await #expect(throws: CancellationError.self) { try await client.finish() }
    await #expect(throws: CancellationError.self) { try await probe.value }
    #expect(server.captured.frames.count == 2)
    #expect(!test.captured.frames.contains { $0.readBigEndianInt32(at: 4) < 0 })
  }

  @Test func coveringComposerCancelsVoiceStream() async throws {
    for cover in [
      VoiceInputCoverage(sessionInfo: true),
      VoiceInputCoverage(sideChat: true),
      VoiceInputCoverage(otherPresentation: true),
    ] {
      let server = try await FakeVolcengineWebSocketServer.start(
        mode: .streaming(partialText: "partial", finalText: "unexpected draft", logId: "test-cover")
      )
      defer { server.stop() }
      let client = VolcengineAsrClient(
        credentials: VolcengineCredentials(authMode: .apiKey, apiKey: "fake-only"), endpointURL: server.url)
      try await client.start { _ in }
      let pcm = VolcengineTestAudio.generateSamplePcm(durationMs: 240)
      try await client.appendPcm(pcm)

      var cancellation: Task<Void, Never>?
      let cancel = { cancellation = Task { await client.cancel() } }
      VoiceInputCoverage().cancelIfCovered(cancel)
      #expect(cancellation == nil)
      cover.cancelIfCovered(cancel)
      await cancellation?.value
      try await client.appendPcm(pcm)
      await #expect(throws: CancellationError.self) { try await client.finish() }
      // At most the initial request and one full pre-cancellation packet can reach the server.
      #expect(server.captured.frames.count <= 2)
    }
  }

  @Test func streamsChunksAndFinalNegativePacketAgainstFakeServer() async throws {
    let server = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(
        partialText: "帮我修复这个",
        finalText: "帮我修复这个 WebSocket bug。",
        logId: "20261220testlogid001"
      )
    )
    defer { server.stop() }

    let creds = VolcengineCredentials(
      authMode: .apiKey,
      apiKey: "fake-local-test-key",
      resourceId: "volc.seedasr.sauc.duration"
    )
    let client = VolcengineAsrClient(
      credentials: creds,
      polish: .default,
      endpointURL: server.url,
      chunkByteSize: 6400
    )

    let events = Mutex<[VolcengineAsrEvent]>([])
    try await client.start { event in
      events.withLock { $0.append(event) }
    }

    // Feed 15,000 bytes (~468 ms): 2 full 6400-byte packets + 2200-byte trailing final packet.
    let fakePcm = VolcengineTestAudio.generateSamplePcm(durationMs: 468)
    try await client.appendPcm(fakePcm)
    let finalText = try await client.finish()

    #expect(finalText == "帮我修复这个 WebSocket bug。")

    let captured = server.captured
    #expect(captured.headers["x-api-key"] == "fake-local-test-key")
    #expect(captured.headers["x-api-resource-id"] == "volc.seedasr.sauc.duration")
    // Frame 0: full client request (seq=1); Frame 1..2: positive audio chunks (seq=2,3); Frame 3: final negative audio (-4).
    #expect(captured.headers["x-api-sequence"] == "-1")
    #expect(captured.frames.count == 4)
    #expect(captured.frames[0][1] == 0x11)
    #expect(captured.frames[0].readBigEndianInt32(at: 4) == 1)
    #expect(captured.frames[1][1] == 0x21)
    #expect(captured.frames[1].readBigEndianInt32(at: 4) == 2)
    #expect(captured.frames[2][1] == 0x21)
    #expect(captured.frames[2].readBigEndianInt32(at: 4) == 3)
    #expect(captured.frames[3][1] == 0x23)
    #expect(captured.frames[3].readBigEndianInt32(at: 4) == -4)

    let receivedEvents = events.withLock { $0 }
    #expect(receivedEvents.contains(.connected(logId: "20261220testlogid001")))
    #expect(receivedEvents.contains(.transcript(text: "帮我修复这个 WebSocket bug。", isFinal: true)))
  }

  @Test func testCredentialsVerifiesWithBuiltInAudioAndClassifiesAuthAndQuotaFailures() async throws {
    let okServer = try await FakeVolcengineWebSocketServer.start(
      mode: .streaming(partialText: "", finalText: "", logId: "log-ok-123")
    )
    defer { okServer.stop() }
    let okCreds = VolcengineCredentials(authMode: .apiKey, apiKey: "fake-ok-key")
    let okResult = try await VolcengineAsrClient.testCredentials(okCreds, endpointURL: okServer.url)
    #expect(okResult.logId == "log-ok-123")
    let sent = okServer.captured.frames
    #expect(sent.count == 5)
    #expect(sent.last?[1] == 0x23)
    #expect(sent.last?.readBigEndianInt32(at: 4) == -5)
    let last = try #require(sent.last)
    #expect(try VolcengineGzip.decompress(Data(last.dropFirst(12))).isEmpty)

    let authServer = try await FakeVolcengineWebSocketServer.start(
      mode: .rejectHandshake(status: 401, apiCode: 45000010, message: "Invalid key fake-bad-key", logId: "log-auth-401")
    )
    defer { authServer.stop() }
    do {
      _ = try await VolcengineAsrClient.testCredentials(
        VolcengineCredentials(authMode: .apiKey, apiKey: "fake-bad-key"),
        endpointURL: authServer.url
      )
      Issue.record("Expected credentials error")
    } catch let err as VolcengineAsrError {
      #expect(err.kind == .credentials)
      #expect(!err.message.contains("fake-bad-key"))
    }

    let quotaServer = try await FakeVolcengineWebSocketServer.start(
      mode: .serverErrorFrame(
        code: 55000031, message: #"{"error":"concurrency quota exceeded"}"#, logId: "log-quota-429")
    )
    defer { quotaServer.stop() }
    do {
      _ = try await VolcengineAsrClient.testCredentials(
        VolcengineCredentials(authMode: .apiKey, apiKey: "fake-quota-key"),
        endpointURL: quotaServer.url
      )
      Issue.record("Expected quota error")
    } catch let err as VolcengineAsrError {
      #expect(err.kind == .quota)
      #expect(err.serverCode == 55000031)
    }
  }
}

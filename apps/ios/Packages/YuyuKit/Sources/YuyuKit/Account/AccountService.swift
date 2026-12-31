import Foundation
import Synchronization

/// The HTTP interface of the Kettu account service as the app speaks it: the OAuth 2.0 endpoints
/// of its public client `kettu-ios` (RFC 6749, 7009, 7636, 8252) and the account, as the hosts'
/// `account-api.ts` speaks them. The website and its API share one origin, `base`.
public struct AccountService: Sendable {
  /// The project's website and its API.
  public static let production = URL(string: YuyuBrand.site)!
  public static let clientId = YuyuBrand.accountClientId
  /// Where the website hands the sign-in back, which the system gives the app.
  public static let callbackScheme = YuyuBrand.bundleId
  public static let redirectURI = "\(YuyuBrand.bundleId):/signin/callback"

  /// How long a request may take.
  static let timeout: TimeInterval = 15
  /// An access token is treated as expired this long before the service says, for clock drift.
  static let expiryMargin: TimeInterval = 60
  /// Maximum lifetime for self-hosted OIDC access tokens (15 minutes, no refresh).
  static let selfHostedMaxLifetime: TimeInterval = 15 * 60

  public typealias Fetch = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

  public let base: URL
  public let instance: ServerInstance
  private let fetch: Fetch
  private let now: @Sendable () -> Date

  /// - Parameter fetch: sends a request; URLSession by default, refusing redirects.
  public init(
    base: URL = production,
    instance: ServerInstance? = nil,
    fetch: Fetch? = nil,
    now: @escaping @Sendable () -> Date = Date.init
  ) {
    let resolvedInstance = instance ?? ServerInstance.official(origin: base.absoluteString)
    self.instance = resolvedInstance
    self.base = instance?.originURL ?? base
    self.fetch = fetch ?? AccountService.urlSession
    self.now = now
  }

  /// An address given for a development run: an http or https URL without a query, as the hosts'
  /// `KETTU_ACCOUNT_URL` takes it; nil for anything else.
  public static func base(from text: String) -> URL? {
    guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespaces)),
      parts.scheme == "https" || parts.scheme == "http", parts.host?.isEmpty == false, parts.query == nil,
      parts.fragment == nil
    else { return nil }
    var trimmed = parts
    while trimmed.path.hasSuffix("/") { trimmed.path.removeLast() }
    return trimmed.url
  }

  /// A page of the website, in `language` (`en` or `zh-CN`).
  public func page(_ path: String, language: String) -> URL {
    // Yuyu Code's site has Chinese at the root and English under /en, the other way round from Kettu's.
    let prefix = language == "zh-CN" ? "" : "/en"
    return URL(string: base.absoluteString + prefix + path)!
  }

  /// Where the website deletes the account: the section of the profile page, not the account's
  /// overview. Signed out, the website asks for a sign-in first and comes back to it.
  public func deletionPage(language: String) -> URL { page("/account/profile/#delete", language: language) }

  /// The website's page that signs the app in: the authorization request with PKCE.
  public func signInURL(challenge: String, state: String, client: AccountClientInfo, language: String) -> URL {
    var parts = URLComponents(url: page("/signin/app/", language: language), resolvingAgainstBaseURL: false)!
    parts.queryItems = [
      URLQueryItem(name: "client_id", value: Self.clientId),
      URLQueryItem(name: "redirect_uri", value: Self.redirectURI),
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "state", value: state),
      URLQueryItem(name: "client_info", value: client.json),
    ]
    // URLComponents leaves `+` as it is, which a form reads as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    return parts.url!
  }

  /// Same-origin self-hosted OIDC start URL (`/api/auth/oidc/start`) per the native instance protocol.
  /// Returns nil when `startPath` is invalid or escapes the instance origin, or `clientVersion` is not valid `major.minor.patch`.
  /// - Parameter keyFingerprint: of the sign-in's own key, only for a server that renews sign-ins. Others refuse it.
  public func oidcSignInURL(
    startPath: String,
    challenge: String,
    state: String,
    clientVersion: String,
    keyFingerprint: String? = nil,
    allowLoopbackHTTP: Bool = false
  ) -> URL? {
    guard let version = SemanticVersion.fromBundleVersion(clientVersion),
      let startURL = CanonicalOrigin.url(
        origin: instance.origin, path: startPath, allowLoopbackHTTP: allowLoopbackHTTP),
      (16...64).contains(state.utf8.count),
      state.utf8.allSatisfy({
        (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
      }),
      var parts = URLComponents(url: startURL, resolvingAgainstBaseURL: false)
    else { return nil }
    parts.queryItems = [
      URLQueryItem(name: "client_id", value: Self.clientId),
      URLQueryItem(name: "client_version", value: version.description),
      URLQueryItem(name: "redirect_uri", value: Self.redirectURI),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "state", value: state),
    ]
    if let keyFingerprint { parts.queryItems?.append(URLQueryItem(name: "bind_pk_sha256", value: keyFingerprint)) }
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    guard let finalURL = parts.url,
      CanonicalOrigin.isSameOrigin(finalURL, as: instance.origin, allowLoopbackHTTP: allowLoopbackHTTP)
    else { return nil }
    return finalURL
  }

  /// Fetches and validates same-origin `GET /api/v1/instance` without credentials or redirects.
  public func discoverInstance(allowLoopbackHTTP: Bool = false) async throws -> InstanceDiscovery {
    var request = URLRequest(url: base.appending(path: "api/v1/instance"))
    request.httpMethod = "GET"
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.timeoutInterval = Self.timeout
    request.cachePolicy = .reloadIgnoringLocalCacheData
    let data: Data
    let response: HTTPURLResponse
    do {
      (data, response) = try await fetch(request)
    } catch is CancellationError {
      throw CancellationError()
    } catch let error as InstanceEgressBlockedError {
      throw error
    } catch let error as InstanceCertificateChangedError {
      throw error
    } catch let error as InstanceCertificateRejectedError {
      throw error
    } catch let error as InstanceCertificateNotInstalledError {
      throw error
    } catch {
      throw AccountNetworkError(
        message: "Could not reach \(base.absoluteString): \(error.localizedDescription)", cause: error)
    }
    if (300..<400).contains(response.statusCode) {
      throw AccountServiceError(
        code: "redirect_refused", message: "Discovery redirect refused", status: response.statusCode)
    }
    guard (200..<300).contains(response.statusCode) else {
      throw AccountServiceError(
        code: "discovery_failed",
        message: "/api/v1/instance answered \(response.statusCode)",
        status: response.statusCode)
    }
    return try InstanceDiscovery.parse(
      data: data, expectedOrigin: instance.origin, allowLoopbackHTTP: allowLoopbackHTTP)
  }

  public func exchangeCode(_ code: String, verifier: String) async throws -> TokenSet {
    try await token(
      [
        "grant_type": "authorization_code", "client_id": Self.clientId, "code": code,
        "redirect_uri": Self.redirectURI, "code_verifier": verifier,
      ],
      path: instance.endpoints.token,
      allowAccessOnly: !instance.isOfficial)
  }

  /// Exchanges the code of a sign-in that was started with `key`. The server may still give no refresh token, where
  /// the company's own sign-in service has no way to renew.
  func exchangeCode(_ code: String, verifier: String, key: SessionKey, clock: ServerClock) async throws
    -> SessionTokens
  {
    try await sessionTokens(
      [
        "grant_type": "authorization_code", "client_id": Self.clientId, "code": code,
        "redirect_uri": Self.redirectURI, "code_verifier": verifier, "bind_pk": key.boundKey,
      ], key: key, clock: clock)
  }

  /// Renews a sign-in to a company server. The refresh token works once: what comes back takes its place.
  func renew(_ refreshToken: String, clientVersion: String, key: SessionKey, clock: ServerClock) async throws
    -> SessionTokens
  {
    do {
      return try await sessionTokens(
        [
          "grant_type": "refresh_token", "client_id": Self.clientId, "refresh_token": refreshToken,
          "client_version": SemanticVersion.fromBundleVersion(clientVersion)?.description ?? clientVersion,
        ], key: key, clock: clock)
    } catch var error as AccountServiceError {
      error.isOfRenewal = true
      throw error
    }
  }

  /// Sends a token request with its proof. One the server refuses uses up neither a code nor a refresh token, so a
  /// proof refused for its time or as seen before is made again, once for each.
  private func sessionTokens(_ form: [String: String], key: SessionKey, clock: ServerClock) async throws
    -> SessionTokens
  {
    let path = instance.endpoints.token
    guard let instanceId = instance.instanceId.flatMap(UUID.init(uuidString:)) else { throw unexpected(path) }
    // The proof is for these very bytes, so the form is written out once.
    let body = Self.formBody(form)
    var refused: Set<String> = []
    while true {
      do {
        let proof = try key.proof(instanceId: instanceId, path: path, body: body, time: clock.seconds)
        let answer = try await post(path, body: body, proof: proof)
        let endsIn = answer?["session_expires_in"]?.numberValue
        // In its last second a sign-in is still renewed, but for no time at all.
        if let endsIn, endsIn <= 0 {
          throw AccountServiceError(
            code: "invalid_grant", message: "The sign-in ends now.", status: 200, reason: "expired")
        }
        guard let access = answer?["access_token"]?.stringValue, !access.isEmpty,
          let expiresIn = answer?["expires_in"]?.numberValue, expiresIn > 0
        else { throw unexpected(path) }
        return SessionTokens(
          accessToken: access,
          refreshToken: answer?["refresh_token"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 },
          lifetime: min(expiresIn, Self.selfHostedMaxLifetime), endsIn: endsIn)
      } catch let error as AccountServiceError where error.code == "invalid_session_proof" {
        guard let reason = error.reason, refused.insert(reason).inserted else { throw error }
        switch reason {
        case "clock_skew":
          guard let serverTime = error.serverTime else { throw error }
          clock.follow(serverTime)
        case "replayed": break
        default: throw error
        }
      }
    }
  }

  public func refresh(_ refreshToken: String) async throws -> TokenSet {
    guard instance.isOfficial else {
      throw AccountServiceError(
        code: "unsupported_grant_type",
        message: "Self-hosted instances do not support refresh tokens.",
        status: 400)
    }
    return try await token(
      ["grant_type": "refresh_token", "client_id": Self.clientId, "refresh_token": refreshToken],
      path: instance.endpoints.token,
      allowAccessOnly: false)
  }

  /// Signs the app out at the service, revoking the token's whole family (RFC 7009).
  public func revoke(_ refreshToken: String) async throws {
    try await revoke(refreshToken, clientId: Self.clientId, hint: "refresh_token")
  }

  /// Revokes a short-lived self-hosted OIDC access token at `endpoints.revoke`.
  public func revokeAccessToken(_ accessToken: String) async throws {
    try await revoke(accessToken, clientId: Self.clientId, hint: "access_token")
  }

  /// The issuer silently ignores a token presented with a different OAuth client ID.
  func revokeUnusedDaemon(_ refreshToken: String) async throws {
    try await revoke(refreshToken, clientId: YuyuBrand.daemonClientId, hint: "refresh_token")
  }

  private func revoke(_ token: String, clientId: String, hint: String) async throws {
    _ = try await request(
      instance.endpoints.revoke,
      form: ["token": token, "token_type_hint": hint, "client_id": clientId])
  }

  private static let preparePath = "/api/v1/me/clients/daemon/prepare"
  private static let handoffPath = "/api/v1/me/clients/daemon/handoff"

  func prepareDaemon(_ accessToken: String, clientInfo: DaemonClientInfo, mode: DaemonDelegationMode)
    async throws -> DaemonReservation
  {
    let path = Self.preparePath
    guard let host = clientInfo.verifiedHostId, !host.isEmpty,
      let pending = clientInfo.pendingDeviceId, pending.hasPrefix("d1_"),
      Self.isNonce(String(pending.dropFirst(3)))
    else { throw CancellationError() }
    let payload: JSONValue = ["client_info": clientInfo.jsonObject, "mode": .string(mode.rawValue)]
    guard let body = try await daemonPost(path, accessToken, payload),
      body["refresh_token"] == nil,
      let family = body["familyId"]?.stringValue, UUID(uuidString: family) != nil,
      let ticket = body["ticket"]?.stringValue, Self.isNonce(ticket),
      let profile = body["account"],
      let id = profile["id"]?.stringValue, !id.isEmpty,
      let email = profile["email"]?.stringValue, !email.isEmpty,
      let subscription = body["subscription"]?["status"]?.stringValue, !subscription.isEmpty
    else { throw unexpected(path) }
    let name = profile["name"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
    let avatar = profile["avatarUrl"]?.stringValue.flatMap {
      $0.isEmpty ? nil : URL(string: $0, relativeTo: base)?.absoluteURL
    }
    return DaemonReservation(
      familyId: family, ticket: ticket,
      account: AccountProfile(id: id, email: email, name: name, avatarURL: avatar), subscription: subscription)
  }

  func deliverDaemon(_ accessToken: String, reservation: DaemonReservation) async throws -> DaemonDelivery {
    let path = Self.handoffPath
    guard let body = try await daemonPost(path, accessToken, reservation.payload(action: "deliver")),
      body["ticket"] == nil, body["familyId"] == nil, body["account"] == nil,
      let refresh = body["refresh_token"]?.stringValue, !refresh.isEmpty, refresh != reservation.ticket,
      refresh.utf8.allSatisfy({ (33...126).contains($0) })
    else { throw unexpected(path) }
    return DaemonDelivery(refreshToken: refresh)
  }

  /// A 204 is deliberately identical for missing, delivered and discarded reservations.
  func discardDaemon(_ accessToken: String, reservation: DaemonReservation) async throws {
    _ = try await daemonPost(Self.handoffPath, accessToken, reservation.payload(action: "discard"), status: 204)
  }

  private static func isNonce(_ value: String) -> Bool {
    value.utf8.count == 43
      && value.utf8.allSatisfy {
        (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
      }
  }

  private func daemonPost(_ path: String, _ token: String, _ payload: JSONValue, status: Int = 200)
    async throws -> JSONValue?
  {
    var request = URLRequest(url: base.appending(path: String(path.dropFirst())))
    request.httpMethod = "POST"
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(payload)
    return try await send(request, path: path, expectedStatus: status)
  }

  /// The account the access token belongs to, its plan and what it uses, the plan's name in
  /// `language`. On self-hosted instances, verifies that the returned `instanceId` matches.
  public func me(_ accessToken: String, language: String) async throws -> AccountReading {
    let mePath = instance.endpoints.me
    let trimmedPath = mePath.hasPrefix("/") ? String(mePath.dropFirst()) : mePath
    var request = URLRequest(url: base.appending(path: trimmedPath))
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    request.setValue(language, forHTTPHeaderField: "Accept-Language")
    guard let body = try await send(request, path: mePath) else { throw unexpected(mePath) }
    let expectedId = instance.isOfficial ? nil : instance.instanceId
    guard let reading = AccountReading(json: body, base: base, expectedInstanceId: expectedId) else {
      throw unexpected(mePath)
    }
    return reading
  }

  /// The clients signed in to the account, the caller's own marked, most recently used first.
  public func clients(_ accessToken: String) async throws -> [AccountClient] {
    var request = URLRequest(url: base.appending(path: "api/v1/me/clients"))
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    guard case .array(let list)? = try await send(request, path: "/api/v1/me/clients")?["clients"] else {
      throw unexpected("/api/v1/me/clients")
    }
    return list.compactMap(AccountClient.init(json:))
  }

  /// Signs one of the account's clients out; its next refresh fails as signed out from the account
  /// page.
  public func signOutClient(_ id: String, accessToken: String) async throws {
    var request = URLRequest(url: base.appending(path: "api/v1/me/clients").appending(component: id))
    request.httpMethod = "DELETE"
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    _ = try await send(request, path: "/api/v1/me/clients")
  }

  /// Updates the current signed-in client's metadata (name, version, os, arch, deviceId) in place.
  public func updateCurrentClient(_ accessToken: String, client: AccountClientInfo) async throws {
    var request = URLRequest(url: base.appending(path: "api/v1/me/clients/current"))
    request.httpMethod = "PATCH"
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(client.patchObject)
    _ = try await send(request, path: "/api/v1/me/clients/current")
  }

  /// A relay token for the access token: only the relays take it, so
  /// the relays never hold anything that can act on the account.
  public func relayToken(_ accessToken: String, remoteDesktop: Bool = false) async throws -> RelayToken {
    let url = base.appending(path: "api/v1/relay/token")
    var request = URLRequest(
      url: remoteDesktop ? url.appending(queryItems: [URLQueryItem(name: "rd", value: "1")]) : url)
    request.httpMethod = "POST"
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    let (body, response) = try await sendResponse(request, path: "/api/v1/relay/token")
    guard let token = body?["token"]?.stringValue, (1...Relay.maxAccessToken).contains(token.utf8.count),
      remoteDesktop || !token.hasPrefix("kr2."),
      let expiresAt = body?["expiresAt"]?.intValue, expiresAt >= 0
    else { throw unexpected("/api/v1/relay/token") }
    let parsedGroups =
      Relay.parseRelayGroups(body?["relayGroups"])
      ?? Relay.parseRelayGroups(body?["relay_groups"])
      ?? Relay.relayTokenGroups(token)
    let groups = parsedGroups.flatMap { $0.isEmpty ? nil : $0 }
    let serverDate = remoteDesktop ? nil : Self.httpDate(response.value(forHTTPHeaderField: "Date"))
    let received = remoteDesktop ? nil : (serverDate ?? now())
    let expiry = Date(timeIntervalSince1970: Double(expiresAt) / 1000)
    var grant = RelayToken(
      token: token, expiresAt: expiry,
      validUntil: RelayToken.deadline(body?["validUntil"], expiry: expiry, received: received),
      relayGroups: groups,
      nodeTokens: RelayToken.nodeTokens(body?["nodeTokens"], received: received, remoteDesktop: remoteDesktop))
    if !remoteDesktop {
      grant.emptyNodeList = body?["nodeTokens"]?.objectValue?.isEmpty ?? (body?["nodeTokens"] == nil)
      if grant.validUntil != nil || grant.nodeTokens.values.contains(where: { $0.validUntil != nil }) {
        grant.serverDate = serverDate
      }
    }
    return grant
  }

  /// The active app language as an `Accept-Language` tag (`zh-CN` or `en`).
  public static var defaultLanguage: String {
    (ShownLanguage.code ?? Bundle.main.preferredLocalizations.first)?.hasPrefix("zh") == true ? "zh-CN" : "en"
  }

  var canAskReportAssistant: Bool { instance.isOfficial && base == Self.production }

  func supportsReportAssistant(_ accessToken: String) async -> Bool {
    guard canAskReportAssistant else { return false }
    let path = "/api/v1/reports/capabilities"
    var request = URLRequest(url: base.appending(path: "api/v1/reports/capabilities"))
    request.httpMethod = "GET"
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    let body = try? await send(request, path: path, expectedStatus: 200)
    return body?["assistantConsent"]?.stringValue == "v1"
  }

  /// Sends a problem report of this device: the zip it packed, what the user wrote and the app's
  /// version and platform. The report's id, as `KR-` and six characters.
  public func submitReport(
    _ accessToken: String, bundle: Data, description: String, version: String, platform: String,
    language: String? = nil, assistantConsent: Bool = false, submissionID: UUID? = nil
  ) async throws -> String {
    let boundary = "kettu-\(UUID().uuidString)"
    var request = URLRequest(url: base.appending(path: "api/v1/reports"))
    request.httpMethod = "POST"
    request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
    request.setValue(language ?? Self.defaultLanguage, forHTTPHeaderField: "Accept-Language")
    request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    var fields = [("description", description), ("version", version), ("platform", platform)]
    let optedIn = assistantConsent && canAskReportAssistant
    if canAskReportAssistant && (submissionID != nil || optedIn) {
      fields.append(("submissionId", (submissionID ?? UUID()).uuidString.lowercased()))
    }
    if optedIn { fields.append(("assistantConsent", "v1")) }
    request.httpBody = Self.multipart(
      boundary: boundary, fields: fields,
      file: (name: "bundle", filename: "report.zip", type: "application/zip", data: bundle))
    do {
      let body = try await send(request, path: "/api/v1/reports")
      guard let id = body?["id"]?.stringValue, id.wholeMatch(of: /KR-[0-9A-HJKMNP-TV-Z]{6}/) != nil else {
        throw unexpected("/api/v1/reports")
      }
      return id
    } catch is AccountNetworkError where optedIn {
      throw ReportUnconfirmed()
    } catch let error as AccountServiceError
      where optedIn && (!(400..<500).contains(error.status) || error.status == 408)
    {
      throw ReportUnconfirmed()
    }
  }

  /// `multipart/form-data` (RFC 7578) with text fields and one file.
  static func multipart(
    boundary: String, fields: [(String, String)], file: (name: String, filename: String, type: String, data: Data)
  ) -> Data {
    var body = Data()
    for (name, value) in fields {
      body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n".utf8))
      body.append(Data(value.utf8))
      body.append(Data("\r\n".utf8))
    }
    body.append(
      Data(
        "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(file.name)\"; filename=\"\(file.filename)\"\r\nContent-Type: \(file.type)\r\n\r\n"
          .utf8))
    body.append(file.data)
    body.append(Data("\r\n--\(boundary)--\r\n".utf8))
    return body
  }

  private func token(_ fields: [String: String], path: String = "/api/oauth/token", allowAccessOnly: Bool = false)
    async throws -> TokenSet
  {
    let body = try await request(path, form: fields)
    guard let access = body?["access_token"]?.stringValue, !access.isEmpty,
      let expiresIn = body?["expires_in"]?.numberValue, expiresIn > 0
    else { throw unexpected(path) }
    let refresh = body?["refresh_token"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
    if allowAccessOnly { return accessOnly(access, expiresIn: expiresIn) }
    guard let refresh else { throw unexpected(path) }
    return TokenSet(
      accessToken: access, refreshToken: refresh,
      accessExpiresAt: now().addingTimeInterval(max(0, expiresIn - Self.expiryMargin)))
  }

  /// A sign-in to a self-hosted instance that is not renewed: short-lived access (at most 15 minutes) and no refresh
  /// token.
  func accessOnly(_ access: String, expiresIn: TimeInterval) -> TokenSet {
    let clamped = min(expiresIn, Self.selfHostedMaxLifetime)
    let margin = min(Self.expiryMargin, max(5, clamped * 0.1))
    return TokenSet(
      accessToken: access, refreshToken: nil, accessExpiresAt: now().addingTimeInterval(max(0, clamped - margin)))
  }

  private func request(_ path: String, form: [String: String]) async throws -> JSONValue? {
    try await post(path, body: Self.formBody(form))
  }

  private func post(_ path: String, body: Data, proof: String? = nil) async throws -> JSONValue? {
    let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
    var request = URLRequest(url: base.appending(path: trimmed))
    request.httpMethod = "POST"
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    if let proof { request.setValue(proof, forHTTPHeaderField: SessionKey.header) }
    request.httpBody = body
    return try await send(request, path: path)
  }

  private static func httpDate(_ value: String?) -> Date? {
    guard let value else { return nil }
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = TimeZone(secondsFromGMT: 0)
    format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
    return format.date(from: value)
  }

  private func retryDelay(_ response: HTTPURLResponse, path: String) -> TimeInterval? {
    guard let value = response.value(forHTTPHeaderField: "Retry-After") else { return nil }
    if let seconds = TimeInterval(value) { return seconds.isFinite && seconds > 0 ? seconds : nil }
    guard path == "/api/v1/relay/token", response.statusCode == 429, let until = Self.httpDate(value) else {
      return nil
    }
    let delay = until.timeIntervalSince(Self.httpDate(response.value(forHTTPHeaderField: "Date")) ?? now())
    return delay > 0 ? delay : nil
  }

  /// The answer's JSON, nil for an empty one; any error the service gives as
  /// `AccountServiceError`, and no answer as `AccountNetworkError`.
  private func send(_ request: URLRequest, path: String, expectedStatus: Int? = nil) async throws -> JSONValue? {
    try await sendResponse(request, path: path, expectedStatus: expectedStatus).0
  }

  private func sendResponse(_ request: URLRequest, path: String, expectedStatus: Int? = nil) async throws
    -> (JSONValue?, HTTPURLResponse)
  {
    var request = request
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.timeoutInterval = Self.timeout
    request.cachePolicy = .reloadIgnoringLocalCacheData
    let data: Data
    let response: HTTPURLResponse
    do {
      (data, response) = try await fetch(request)
    } catch is CancellationError {
      throw CancellationError()
    } catch let error as InstanceEgressBlockedError {
      throw error
    } catch let error as InstanceCertificateChangedError {
      throw error
    } catch let error as InstanceCertificateRejectedError {
      throw error
    } catch let error as InstanceCertificateNotInstalledError {
      throw error
    } catch {
      throw AccountNetworkError(
        message: t("Could not reach \(base.absoluteString): \(error.localizedDescription)"), cause: error)
    }
    let body: JSONValue? = data.isEmpty ? nil : try? JSONDecoder().decode(JSONValue.self, from: data)
    if (200..<300).contains(response.statusCode) {
      if let expectedStatus, response.statusCode != expectedStatus { throw unexpected(path) }
      if !data.isEmpty && body?.objectValue == nil { throw unexpected(path) }
      return (body, response)
    }
    guard let code = body?["error"]?.stringValue, !code.isEmpty else {
      var error = AccountServiceError(
        unread: t("\(path) answered \(response.statusCode)"), status: response.statusCode)
      if path == "/api/v1/relay/token", response.statusCode == 429 {
        error.retryAfter = retryDelay(response, path: path)
      }
      throw error
    }
    // The report quota's error_description only spells out the code. Only message is localized.
    let description = code == "report_quota_exceeded" ? nil : body?["error_description"]?.stringValue
    let message = description ?? body?["message"]?.stringValue ?? code
    var error = AccountServiceError(
      code: code, message: message, status: response.statusCode,
      reason: body?["reason"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 },
      devices: body?["devices"]?.intValue,
      maxDevices: body?["maxDevices"]?.intValue)
    error.retryAfter = retryDelay(response, path: path)
    error.serverTime = body?["serverTime"]?.intValue.map(Int64.init)
      .flatMap { ServerClock.plausible.contains($0) ? $0 : nil }
    error.minimumClientVersion =
      body?["minimumClientVersion"]?.stringValue
      .flatMap(SemanticVersion.init(strict:))?.description
    error.requestId = response.value(forHTTPHeaderField: "X-Request-ID")
    throw error
  }

  private func unexpected(_ path: String) -> AccountServiceError {
    AccountServiceError(unread: t("\(path) gave an answer \(YuyuBrand.shownName) cannot read"), status: 200)
  }

  /// `application/x-www-form-urlencoded`, as URLSearchParams writes it.
  static func formBody(_ fields: [String: String]) -> Data {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "*-._")
    let encode = { (text: String) in
      (text.addingPercentEncoding(withAllowedCharacters: allowed) ?? "").replacingOccurrences(of: "%20", with: "+")
    }
    let pairs = fields.sorted { $0.key < $1.key }.map { "\(encode($0.key))=\(encode($0.value))" }
    return Data(pairs.joined(separator: "&").utf8)
  }

  /// URLSession's shared session, refusing redirects, which a sign-in's answers never take.
  private static let urlSession: Fetch = { request in
    let (data, response) = try await URLSession.shared.data(for: request, delegate: NoRedirects())
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (data, http)
  }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    nil
  }
}

/// Renew at the usual time even when a relay accepts its credential for longer.
public struct RelayToken: Hashable, Codable, Sendable, CustomStringConvertible {
  public var description: String { "RelayToken" }
  public var token: String
  public var expiresAt: Date
  public var validUntil: Date?
  /// The account service's clock for the ordinary grant, when returned with a validity deadline.
  var serverDate: Date?
  /// An empty list on the wire differs from a nonempty list with no usable entries.
  var emptyNodeList: Bool?
  var deadline: Date { validUntil ?? expiresAt }
  /// Cloud relay groups authorized for this token (from response `relayGroups` or `kr1.` `g` claim).
  public var relayGroups: [RelayGroup]?
  /// The tokens one listed node alone takes each, by region id; `token` never goes to a node.
  public var nodeTokens: [String: NodeToken]

  public struct NodeToken: Hashable, Codable, Sendable, CustomStringConvertible {
    public var description: String { "NodeToken" }
    public var token: String
    public var expiresAt: Date

    public var validUntil: Date?
    var deadline: Date { validUntil ?? expiresAt }

    public init(token: String, expiresAt: Date, validUntil: Date? = nil) {
      self.validUntil = validUntil
      self.token = token
      self.expiresAt = expiresAt
    }
  }

  static let maximumLife: TimeInterval = 24 * 60 * 60

  static func deadline(_ value: JSONValue?, expiry: Date, received: Date?) -> Date? {
    guard let received, let ms = value?.intValue else { return nil }
    let date = Date(timeIntervalSince1970: Double(ms) / 1000)
    return date >= expiry && date.timeIntervalSince(received) <= maximumLife ? date : nil
  }

  /// A desktop grant carries a generation that must never enter the ordinary credential store.
  static func ordinaryNode(_ token: String, id: String) -> Bool {
    guard token.hasPrefix("kr2.") else { return false }
    let parts = token.dropFirst(4).split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 2, !parts[1].isEmpty, let payload = Data(base64URL: String(parts[0])),
      let claims = try? JSONDecoder().decode(JSONValue.self, from: payload)
    else { return false }
    return claims["n"]?.stringValue == id && claims["rd"] == nil
  }

  /// The node tokens of an answer; one that is not its node's own is left out.
  static func nodeTokens(_ json: JSONValue?, received: Date? = nil, remoteDesktop: Bool = false) -> [String: NodeToken]
  {
    guard case .object(let entries)? = json else { return [:] }
    var kept: [String: NodeToken] = [:]
    for (id, entry) in entries where kept.count < RelayRegions.maxListed {
      guard RelayRegions.isRegionId(id), let token = entry["token"]?.stringValue,
        token.utf8.count <= Relay.maxAccessToken, let expiresAt = entry["expiresAt"]?.intValue,
        remoteDesktop ? Relay.nodeOfToken(token) == id : ordinaryNode(token, id: id)
      else { continue }
      let expiry = Date(timeIntervalSince1970: Double(expiresAt) / 1000)
      kept[id] = NodeToken(
        token: token, expiresAt: expiry,
        validUntil: deadline(entry["validUntil"], expiry: expiry, received: received))
    }
    return kept
  }

  public init(
    token: String, expiresAt: Date, validUntil: Date? = nil, relayGroups: [RelayGroup]? = nil,
    nodeTokens: [String: NodeToken] = [:]
  ) {
    self.validUntil = validUntil
    self.nodeTokens = nodeTokens
    self.token = token
    self.expiresAt = expiresAt
    self.relayGroups = relayGroups
  }

  /// Effective cloud relay groups authorized by this token (defaults to `[.community]` when omitted).
  public var effectiveRelayGroups: [RelayGroup] {
    if let relayGroups, !relayGroups.isEmpty { return relayGroups }
    return Relay.effectiveRelayTokenGroups(token)
  }
}

/// The tokens of a sign-in: the access token until `accessExpiresAt`, and the refresh token
/// (present on hosted sign-ins, nil on short-lived self-hosted OIDC sign-ins).
public struct TokenSet: Hashable, Sendable, CustomStringConvertible {
  public var accessToken: String
  public var refreshToken: String?
  public var accessExpiresAt: Date

  public init(accessToken: String, refreshToken: String?, accessExpiresAt: Date) {
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.accessExpiresAt = accessExpiresAt
  }

  /// Nothing of what is in it, should it ever be printed.
  public var description: String { "TokenSet" }
}

/// What a company server that renews sign-ins gives for a code or a refresh token.
struct SessionTokens: Hashable, Sendable, CustomStringConvertible {
  var accessToken: String
  /// Nil when the server does not renew this sign-in.
  var refreshToken: String?
  /// How long the access lasts, in seconds.
  var lifetime: TimeInterval
  /// How long until the user has to sign in in the browser again, whatever happens.
  var endsIn: TimeInterval?

  /// Nothing of what is in it, should it ever be printed.
  var description: String { "SessionTokens" }
}

/// The time at a server, as far as it said that this device's clock is off. Only signing goes by it.
final class ServerClock: Sendable {
  /// From late 2023 to 2100. Nothing is signed for a time that no server can mean.
  static let plausible: ClosedRange<Int64> = 1_700_000_000...4_102_444_800

  private let date: @Sendable () -> Date
  private let ahead = Mutex<TimeInterval>(0)

  init(date: @escaping @Sendable () -> Date) { self.date = date }

  /// Seconds since 1970.
  var seconds: Int64 { Int64((date().timeIntervalSince1970 + ahead.withLock { $0 }).rounded(.down)) }

  func follow(_ serverSeconds: Int64) {
    ahead.withLock { $0 = TimeInterval(serverSeconds) - date().timeIntervalSince1970 }
  }
}

/// An answer the service gave, by its stable code.
public struct AccountServiceError: Error, Hashable, Sendable, LocalizedError {
  public var code: String
  public var message: String
  public var status: Int
  /// Why `invalid_grant` signed the client out, when the service says.
  public var reason: String?
  /// 当返回 `device_limit` 时附带的当前已用设备数。
  public var devices: Int?
  /// 当返回 `device_limit` 时附带的套餐允许上限。
  public var maxDevices: Int?
  /// How many seconds to wait before another try, when the service says.
  var retryAfter: TimeInterval?
  /// The service's clock in seconds since 1970, with a proof it refused for its time.
  var serverTime: Int64?
  /// The oldest version of the app the server takes, with `client_upgrade_required`.
  var minimumClientVersion: String?
  /// How the server's own log calls the request.
  var requestId: String?
  /// Nothing in the answer was the service's own, as from a proxy on the way, so what became of the request is
  /// unknown.
  var isUnread = false
  /// It refused the renewal of a company sign-in. What that means for the sign-in, `CompanySession` alone says.
  var isOfRenewal = false

  init(unread message: String, status: Int) {
    self.init(code: "server_error", message: message, status: status)
    isUnread = true
  }

  public init(
    code: String, message: String, status: Int, reason: String? = nil, devices: Int? = nil, maxDevices: Int? = nil
  ) {
    self.code = code
    self.message = message
    self.status = status
    self.reason = reason
    self.devices = devices
    self.maxDevices = maxDevices
  }

  public var errorDescription: String? { message }
}

/// The opted-in upload may already have created a report and granted permission.
public struct ReportUnconfirmed: Error {}

/// The service could not be reached, or did not answer in time.
public struct AccountNetworkError: Error, Hashable, Sendable, LocalizedError {
  public var message: String
  /// What the system said went wrong, such as no network on this device, when it said so.
  public var code: URLError.Code?
  public var errorDescription: String? { message }

  init(message: String, cause: (any Error)? = nil) {
    self.message = message
    code = (cause as? URLError)?.code
  }
}

/// How the account page lists this app, cut to what the service takes.
public struct AccountClientInfo: Hashable, Sendable {
  public var name: String
  public var os: String
  public var arch: String
  public var version: String?
  /// Optional stable installation identifier used to deduplicate re-sign-ins from this device.
  public var deviceId: String?

  public init(name: String, os: String, arch: String, version: String?, deviceId: String? = nil) {
    let cut = { (text: String, max: Int) in
      let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(max))
      return trimmed.isEmpty ? "unknown" : trimmed
    }
    self.name = cut(name, 100)
    self.os = cut(os, 40)
    self.arch = cut(arch, 40)
    self.version = version.map { String($0.prefix(40)) }
    self.deviceId = Self.normalizedDeviceId(deviceId)
  }

  /// Validates the installation identifier format accepted by the account service.
  public static func normalizedDeviceId(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
      (16...64).contains(trimmed.utf8.count),
      trimmed.utf8.allSatisfy({
        $0 == 0x2d || $0 == 0x5f || (0x30...0x39).contains($0) || (0x41...0x5a).contains($0)
          || (0x61...0x7a).contains($0)
      })
    else { return nil }
    return trimmed
  }

  /// `client_info` as the website and the service read it, of the kind `ios`.
  var json: String {
    var object: JSONObject = [
      "kind": "ios", "name": .string(name), "os": .string(os), "arch": .string(arch),
      "version": version.map(JSONValue.string) ?? .null,
    ]
    if let deviceId { object["device_id"] = .string(deviceId) }
    return (try? String(decoding: JSONEncoder().encode(JSONValue.object(object)), as: UTF8.self)) ?? "{}"
  }

  /// JSON body for `PATCH /api/v1/me/clients/current`.
  var patchObject: JSONValue {
    var object: JSONObject = [
      "name": .string(String(name.prefix(64))),
      "os": .string(os),
      "arch": .string(arch),
    ]
    if let version, !version.isEmpty { object["version"] = .string(version) }
    if let deviceId { object["deviceId"] = .string(deviceId) }
    return .object(object)
  }
}

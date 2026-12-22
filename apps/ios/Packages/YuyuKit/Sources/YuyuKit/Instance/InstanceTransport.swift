import Foundation
import Security
import Synchronization

// MARK: - Transport Errors & Probe Results

/// Thrown at runtime when a previously pinned company server presents a different certificate.
public struct InstanceCertificateChangedError: Error, Equatable, Sendable, LocalizedError {
  public var previous: PinnedCertificate
  public var presented: X509CertificateInfo

  public init(previous: PinnedCertificate, presented: X509CertificateInfo) {
    self.previous = previous
    self.presented = presented
  }

  public var errorDescription: String? {
    "The server's TLS certificate changed since you last trusted it."
  }
}

/// Thrown when TLS handshake fails a hard certificate validation rule (expired, hostname mismatch, etc.).
public struct InstanceCertificateRejectedError: Error, Equatable, Sendable, LocalizedError {
  public var reason: CertificateRejectionReason
  public var certificate: X509CertificateInfo?

  public init(reason: CertificateRejectionReason, certificate: X509CertificateInfo?) {
    self.reason = reason
    self.certificate = certificate
  }

  public var errorDescription: String? {
    switch reason {
    case .expired: "The server certificate has expired."
    case .notYetValid: "The server certificate is not yet valid."
    case .unreadableValidity: "The server certificate validity dates could not be read."
    case .hostnameMismatch: "The server certificate does not match this address."
    case .unreadableCertificate: "The server certificate could not be read."
    case .originHostMismatch: "The server address does not match its certificate."
    case .managedCertificateMismatch: "The server certificate does not match your company's managed configuration."
    }
  }
}

/// Result of probing a company server origin before sending credentials.
public enum InstanceProbeResult: Equatable, Sendable {
  /// TLS verified (by system CA or matching prior pin) and `GET /api/v1/instance` validated cleanly.
  /// `systemTrusted` is what iOS says of the certificate by itself, also when a pin matched.
  case verified(certificate: X509CertificateInfo, discovery: InstanceDiscovery, systemTrusted: Bool)
  /// TLS handshake aborted before any HTTP request was sent; user must review and confirm certificate.
  case needsTrust(certificate: X509CertificateInfo, previousPin: PinnedCertificate?, isChanged: Bool)
  /// The certificate is sound but iOS does not trust it, and iOS refuses it whatever the app decides;
  /// it has to be installed on this device first. No HTTP request was sent.
  case needsSystemTrust(certificate: X509CertificateInfo)
  /// Hard TLS rejection (expired, not yet valid, hostname mismatch, unreadable); cannot proceed.
  case rejected(CertificateRejectionReason, X509CertificateInfo?)
}

/// Thrown when iOS does not trust a company server's certificate and refuses it whatever the app decides.
public struct InstanceCertificateNotInstalledError: Error, Equatable, Sendable, LocalizedError {
  public var certificate: X509CertificateInfo

  public init(certificate: X509CertificateInfo) {
    self.certificate = certificate
  }

  public var errorDescription: String? {
    "The server's certificate is not installed on this device."
  }
}

// MARK: - TLS Pinning & Discovery Transport

/// Performs certificate inspection, same-origin no-redirect instance discovery, and pinned HTTPS
/// requests for company servers without ever leaking credentials before trust is confirmed.
public enum InstanceTransport {
  static let timeout: TimeInterval = 15

  /// Connects to `origin` (`GET /api/v1/instance`, zero credentials, no redirects) and evaluates
  /// the server's leaf certificate first. If the certificate is untrusted or changed from
  /// `previousPin`, aborts the TLS handshake before transmitting any HTTP request bytes.
  public static func probe(
    origin rawOrigin: String,
    previousPin: PinnedCertificate? = nil,
    managedLockedSHA256: String? = nil,
    now: @escaping @Sendable () -> Date = Date.init
  ) async throws -> InstanceProbeResult {
    guard let origin = CanonicalOrigin.normalize(rawOrigin),
      let host = CanonicalOrigin.host(of: origin),
      let url = CanonicalOrigin.url(origin: origin, path: "/api/v1/instance")
    else {
      throw InstanceDiscoveryError.invalidOrigin
    }

    let delegate = ServerTrustDelegate(
      expectedHost: host,
      pinnedCertificate: previousPin,
      managedLockedSHA256: managedLockedSHA256,
      allowSystemTrustWhenUnpinned: managedLockedSHA256 == nil,
      now: now)
    let session = makeEphemeralSession(delegate: delegate)
    defer { session.invalidateAndCancel() }

    var request = URLRequest(url: url, timeoutInterval: timeout)
    request.httpMethod = "GET"
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.cachePolicy = .reloadIgnoringLocalCacheData

    do {
      let (data, response) = try await session.data(for: request)
      guard let http = response as? HTTPURLResponse else {
        throw AccountNetworkError(message: "Invalid response from \(origin).")
      }
      if (300..<400).contains(http.statusCode) {
        throw AccountServiceError(
          code: "redirect_refused",
          message: "Server redirected the instance discovery request.",
          status: http.statusCode)
      }
      guard (200..<300).contains(http.statusCode) else {
        throw AccountServiceError(
          code: "discovery_failed",
          message: "Server returned HTTP \(http.statusCode).",
          status: http.statusCode)
      }
      guard let decision = delegate.recordedDecision else {
        throw InstanceCertificateRejectedError(reason: .unreadableCertificate, certificate: nil)
      }
      let discovery = try InstanceDiscovery.parse(data: data, expectedOrigin: origin)
      switch decision {
      case .trustedBySystem(let cert), .trustedPinned(let cert):
        return .verified(certificate: cert, discovery: discovery, systemTrusted: delegate.systemTrusted)
      case .requiresUserConfirmation(let cert):
        return .needsTrust(certificate: cert, previousPin: nil, isChanged: false)
      case .requiresSystemTrust(let cert):
        return .needsSystemTrust(certificate: cert)
      case .changedPin(let prev, let cert):
        return .needsTrust(certificate: cert, previousPin: prev, isChanged: true)
      case .rejected(let reason, let cert):
        return .rejected(reason, cert)
      }
    } catch {
      if let decision = delegate.recordedDecision {
        switch decision {
        case .requiresUserConfirmation(let cert):
          return .needsTrust(certificate: cert, previousPin: nil, isChanged: false)
        case .requiresSystemTrust(let cert):
          return .needsSystemTrust(certificate: cert)
        case .changedPin(let prev, let cert):
          return .needsTrust(certificate: cert, previousPin: prev, isChanged: true)
        case .rejected(let reason, let cert):
          return .rejected(reason, cert)
        case .trustedBySystem, .trustedPinned:
          break
        }
      }
      if error is CancellationError { throw error }
      if error is InstanceDiscoveryError || error is AccountServiceError || error is InstanceCertificateRejectedError {
        throw error
      }
      throw AccountNetworkError(message: "Could not reach \(origin): \(error.localizedDescription)", cause: error)
    }
  }

  /// Fetches and validates `GET /api/v1/instance` using an explicitly confirmed `pinnedCertificate`
  /// (or system trust if `pinnedCertificate == nil`). Refuses redirects and sends no credentials.
  public static func fetchDiscovery(
    origin rawOrigin: String,
    pinnedCertificate: PinnedCertificate?,
    managedLockedSHA256: String? = nil,
    now: @escaping @Sendable () -> Date = Date.init
  ) async throws -> InstanceDiscovery {
    guard let origin = CanonicalOrigin.normalize(rawOrigin),
      let host = CanonicalOrigin.host(of: origin),
      let url = CanonicalOrigin.url(origin: origin, path: "/api/v1/instance")
    else {
      throw InstanceDiscoveryError.invalidOrigin
    }

    let delegate = ServerTrustDelegate(
      expectedHost: host,
      pinnedCertificate: pinnedCertificate,
      managedLockedSHA256: managedLockedSHA256,
      allowSystemTrustWhenUnpinned: pinnedCertificate == nil && managedLockedSHA256 == nil,
      now: now)
    let session = makeEphemeralSession(delegate: delegate)
    defer { session.invalidateAndCancel() }

    var request = URLRequest(url: url, timeoutInterval: timeout)
    request.httpMethod = "GET"
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.cachePolicy = .reloadIgnoringLocalCacheData

    do {
      let (data, response) = try await session.data(for: request)
      guard let http = response as? HTTPURLResponse else {
        throw AccountNetworkError(message: "Invalid response from \(origin).")
      }
      if (300..<400).contains(http.statusCode) {
        throw AccountServiceError(
          code: "redirect_refused",
          message: "Server redirected the instance discovery request.",
          status: http.statusCode)
      }
      guard (200..<300).contains(http.statusCode) else {
        throw AccountServiceError(
          code: "discovery_failed",
          message: "Server returned HTTP \(http.statusCode).",
          status: http.statusCode)
      }
      return try InstanceDiscovery.parse(data: data, expectedOrigin: origin)
    } catch {
      if let decision = delegate.recordedDecision {
        switch decision {
        case .changedPin(let previous, let presented):
          throw InstanceCertificateChangedError(previous: previous, presented: presented)
        case .rejected(let reason, let cert):
          throw InstanceCertificateRejectedError(reason: reason, certificate: cert)
        case .requiresUserConfirmation(let cert):
          throw InstanceCertificateRejectedError(reason: .unreadableCertificate, certificate: cert)
        case .requiresSystemTrust(let cert):
          throw InstanceCertificateNotInstalledError(certificate: cert)
        case .trustedBySystem, .trustedPinned:
          break
        }
      }
      if error is CancellationError || error is InstanceDiscoveryError || error is AccountServiceError {
        throw error
      }
      throw AccountNetworkError(message: "Could not reach \(origin): \(error.localizedDescription)", cause: error)
    }
  }

  /// Creates an `AccountService.Fetch` bound strictly to `instance`'s origin, policy, and optional
  /// pinned certificate. Uses a fresh ephemeral `URLSession` per request to prevent cross-instance
  /// cookies, cache leakage, redirects, or TLS session resumption across certificate changes.
  public static func makeFetch(
    for instance: ServerInstance,
    policy: @escaping @Sendable () -> InstancePolicy,
    managedLockedSHA256: String? = nil,
    allowLoopbackHTTP: Bool = false,
    now: @escaping @Sendable () -> Date = Date.init
  ) -> AccountService.Fetch {
    let enforcedManagedSHA256 = instance.isOfficial ? nil : managedLockedSHA256
    let rawFetch: AccountService.Fetch = { request in
      guard let url = request.url, let host = url.host?.lowercased() else {
        throw URLError(.badURL)
      }
      let delegate = ServerTrustDelegate(
        expectedHost: host,
        pinnedCertificate: instance.pinnedCertificate,
        managedLockedSHA256: enforcedManagedSHA256,
        allowSystemTrustWhenUnpinned: instance.pinnedCertificate == nil && enforcedManagedSHA256 == nil,
        now: now)
      let session = makeEphemeralSession(delegate: delegate)
      defer { session.invalidateAndCancel() }
      do {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
          throw URLError(.badServerResponse)
        }
        return (data, http)
      } catch {
        if let decision = delegate.recordedDecision {
          switch decision {
          case .changedPin(let previous, let presented):
            throw InstanceCertificateChangedError(previous: previous, presented: presented)
          case .rejected(let reason, let cert):
            throw InstanceCertificateRejectedError(reason: reason, certificate: cert)
          case .requiresSystemTrust(let cert):
            throw InstanceCertificateNotInstalledError(certificate: cert)
          case .requiresUserConfirmation, .trustedBySystem, .trustedPinned:
            break
          }
        }
        throw error
      }
    }
    return InstanceEgressGuard.guardedFetch(
      instance: instance,
      policy: policy,
      allowLoopbackHTTP: allowLoopbackHTTP,
      base: rawFetch)
  }

  private static func makeEphemeralSession(delegate: ServerTrustDelegate) -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.tlsMinimumSupportedProtocolVersion = .TLSv12
    config.timeoutIntervalForRequest = timeout
    config.timeoutIntervalForResource = timeout
    return URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
  }
}

// MARK: - Strict TLS & No-Redirect Delegate

private final class ServerTrustDelegate: NSObject, URLSessionTaskDelegate, Sendable {
  private let expectedHost: String
  private let pinnedCertificate: PinnedCertificate?
  private let managedLockedSHA256: String?
  private let allowSystemTrustWhenUnpinned: Bool
  private let now: @Sendable () -> Date
  private let decisionLock = Mutex<CertificateTrustDecision?>(nil)
  private let systemTrust = Mutex(false)

  init(
    expectedHost: String,
    pinnedCertificate: PinnedCertificate?,
    managedLockedSHA256: String?,
    allowSystemTrustWhenUnpinned: Bool,
    now: @escaping @Sendable () -> Date
  ) {
    self.expectedHost = expectedHost.lowercased()
    self.pinnedCertificate = pinnedCertificate
    self.managedLockedSHA256 = managedLockedSHA256
    self.allowSystemTrustWhenUnpinned = allowSystemTrustWhenUnpinned
    self.now = now
  }

  var recordedDecision: CertificateTrustDecision? {
    decisionLock.withLock { $0 }
  }

  /// Whether iOS trusts the certificate by itself.
  var systemTrusted: Bool { systemTrust.withLock { $0 } }

  // Always refuse HTTP redirects so credentials or discovery never cross origins.
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    nil
  }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let serverTrust = challenge.protectionSpace.serverTrust
    else {
      completionHandler(.performDefaultHandling, nil)
      return
    }

    let challengeHost = challenge.protectionSpace.host.lowercased()
    guard challengeHost == expectedHost else {
      decisionLock.withLock { $0 = .rejected(.originHostMismatch, nil) }
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }

    guard let chain = SecTrustCopyCertificateChain(serverTrust) as? [SecCertificate],
      let leaf = chain.first,
      let certInfo = X509CertificateInfo(der: SecCertificateCopyData(leaf) as Data)
    else {
      decisionLock.withLock { $0 = .rejected(.unreadableCertificate, nil) }
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }

    // Evaluate against the system/company CA store with standard SSL hostname policy.
    let policy = SecPolicyCreateSSL(true, expectedHost as CFString)
    SecTrustSetPolicies(serverTrust, policy)
    var evalError: CFError?
    let systemTrusted = SecTrustEvaluateWithError(serverTrust, &evalError)
    systemTrust.withLock { $0 = systemTrusted }

    let decision = CertificateVerifier.evaluate(
      presented: certInfo,
      forHost: expectedHost,
      systemTrusted: systemTrusted,
      previousPin: pinnedCertificate,
      managedLockedSHA256: managedLockedSHA256,
      at: now())
    decisionLock.withLock { $0 = decision }

    switch decision {
    case .trustedBySystem:
      if allowSystemTrustWhenUnpinned {
        completionHandler(.useCredential, URLCredential(trust: serverTrust))
      } else {
        completionHandler(.cancelAuthenticationChallenge, nil)
      }
    case .trustedPinned:
      completionHandler(.useCredential, URLCredential(trust: serverTrust))
    case .requiresUserConfirmation, .requiresSystemTrust, .changedPin, .rejected:
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }
}

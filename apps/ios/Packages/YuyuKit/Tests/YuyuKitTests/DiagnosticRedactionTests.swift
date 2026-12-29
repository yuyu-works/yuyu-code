import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import YuyuKit

@Suite("Diagnostic report redaction and image metadata")
struct DiagnosticRedactionTests {

  // MARK: - Log redaction

  @Test("Scrubs private, VPN/Tailscale, loopback, link-local, and port-qualified IPv4 addresses")
  func scrubsSensitiveIPv4Addresses() {
    let raw = """
      2026-12-29T05:09:17Z info remote: Tried 192.168.1.42, 10.24.0.8:51760, 172.16.5.9, 172.31.255.1
      2026-12-29T05:09:18Z debug remote: Tailscale 100.64.12.34 and 100.127.99.2, link-local 169.254.1.9, loopback 127.0.0.1:8080
      2026-12-29T05:09:19Z debug remote: VPN fake-IP 198.18.0.5 and external 203.0.113.7:51760
      2026-12-29T05:09:20Z notice remote: App 0.0.10 iOS 26.4.2 sessions.list failed at receive: timeout, after 5000 ms
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in [
      "192.168.1.42", "10.24.0.8", "172.16.5.9", "172.31.255.1",
      "100.64.12.34", "100.127.99.2", "169.254.1.9", "127.0.0.1",
      "198.18.0.5", "203.0.113.7",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked IPv4: \(leaked)")
    }
    // Preserve timestamps, versions, method names, and error codes.
    #expect(scrubbed.contains("2026-12-29T05:09:17Z"))
    #expect(scrubbed.contains("App 0.0.10 iOS 26.4.2"))
    #expect(scrubbed.contains("sessions.list failed at receive: timeout, after 5000 ms"))
  }

  @Test("Scrubs IPv6 ULA, Tailscale, link-local with zone, loopback, and IPv4-mapped without corrupting timestamps")
  func scrubsIPv6AddressesAndPreservesTimestamps() {
    let raw = """
      2026-12-29T05:09:17Z info remote: Direct [fd7a:115c:a1e0::1]:51760 and fe80::1a2b:3c4d:5e6f:7890%en0
      2026-12-29T05:09:18Z info remote: Mapped ::ffff:192.168.1.5 and loopback ::1 and ula fd00::42: ok
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in ["fd7a:115c:a1e0::1", "fe80::1a2b:3c4d:5e6f:7890", "%en0", "::ffff:192.168.1.5", "fd00::42"] {
      #expect(!scrubbed.contains(leaked), "Leaked IPv6: \(leaked)")
    }
    #expect(!scrubbed.contains("::1"))
    #expect(scrubbed.contains("2026-12-29T05:09:17Z"))
    #expect(scrubbed.contains("2026-12-29T05:09:18Z"))
    #expect(scrubbed.contains("info remote:"))
    #expect(scrubbed.contains(": ok"))
  }

  @Test("Scrubs .local mDNS, Tailscale .ts.net, and private LAN hostnames plus direct path keys")
  func scrubsLocalHostnamesAndDirectPathKeys() {
    let raw = """
      2026-12-29T05:09:17Z info remote: Moving the device session to direct Alice-MacBook-Pro.local 51760
      2026-12-29T05:09:18Z info remote: Keeping direct 192.168.1.42 51760 as the standby
      2026-12-29T05:09:19Z info remote: Resolving Bob-Studio.local:51760 and workstation.tail1a2b3.ts.net and router.lan
      2026-12-29T05:09:20Z info remote: Moving the device session to direct home.example-ddns.org 51760
      2026-12-29T05:09:21Z info remote: Direct attempt 2 succeeded
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in [
      "Alice-MacBook-Pro.local", "192.168.1.42", "Bob-Studio.local",
      "workstation.tail1a2b3.ts.net", "router.lan", "home.example-ddns.org",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked hostname: \(leaked)")
    }
    #expect(scrubbed.contains("direct <redacted-host>"))
    #expect(scrubbed.contains("Direct attempt 2 succeeded"))
  }

  @Test("Scrubs all relay URLs and their paths, queries and credentials")
  func scrubsRelayURLs() {
    let raw = """
      Relays: [https://relay.example, https://custom.example:8443, http://192.168.1.9:8080]
      Joined wss://relay.example/v1/hosts/sample/connect?token=example#frag
      Rejected https://user:sample@relay.example and https://[fd00::1]:51760/path-private
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    #expect(scrubbed.contains("<redacted-url>"))
    for detail in [
      "relay.example", "custom.example", "192.168.1.9", "sample", "token=", "#frag", "user:", "fd00", "path-private",
    ] {
      #expect(!scrubbed.contains(detail), "URL detail: \(detail)")
    }
  }

  @Test("Keeps company sign-in masking alongside network redaction")
  func masksCompanySignIn() {
    let scrubbed = DiagnosticRedaction.scrubLog("company: yca_sample-access ycr_sample-refresh at device.local")
    #expect(scrubbed == "company: yca_*** ycr_*** at <redacted-host>")
  }

  @Test("Scrubs tokens, home paths, and email addresses")
  func scrubsTokensHomePathsAndEmails() {
    let raw = """
      Authorization: Bearer supersecret_token_value_12345
      Relay token kr1.eyJob3N0IjoiYWJjIn0.signature123456
      JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890
      Path /Users/alice/Projects/secret and /home/bob/work and C:\\Users\\carol\\repo
      Contact alice@example.com
      """
    let scrubbed = DiagnosticRedaction.scrubLog(raw)

    for leaked in [
      "supersecret_token_value_12345",
      "kr1.eyJob3N0IjoiYWJjIn0.signature123456",
      "eyJhbGciOiJIUzI1NiJ9",
      "/Users/alice/",
      "/home/bob/",
      "C:\\Users\\carol\\",
      "alice@example.com",
    ] {
      #expect(!scrubbed.contains(leaked), "Leaked secret/PII: \(leaked)")
    }
    #expect(scrubbed.contains("Bearer <redacted-token>"))
    #expect(scrubbed.contains("/Users/<redacted>/Projects/secret"))
    #expect(scrubbed.contains("/home/<redacted>/work"))
    #expect(scrubbed.contains("C:\\Users\\<redacted>\\repo"))
    #expect(scrubbed.contains("<redacted-email>"))
  }

  @Test("errorSummary omits raw host/provider messages and Swift error associated values")
  func redactsErrorSummaries() {
    let hostError = HostRequestError(
      code: "provider_error",
      message: "OpenAI key sk-1234567890abcdef rejected for /Users/alice/secret-prompt"
    )
    let hostSummary = DiagnosticRedaction.errorSummary(hostError)
    #expect(hostSummary == "HostRequestError(provider_error)")
    #expect(!hostSummary.contains("sk-1234567890abcdef"))
    #expect(!hostSummary.contains("alice"))

    let verboseCodeError = HostRequestError(code: "raw prompt words with spaces", message: "secret")
    #expect(DiagnosticRedaction.errorSummary(verboseCodeError) == "HostRequestError(other)")

    struct PrivatePayloadError: Error {
      let secretPrompt: String
      let endpoint: String
    }
    let opaque = PrivatePayloadError(secretPrompt: "my private code", endpoint: "https://internal.corp")
    let opaqueSummary = DiagnosticRedaction.errorSummary(opaque)
    #expect(!opaqueSummary.contains("my private code"))
    #expect(!opaqueSummary.contains("internal.corp"))
    #expect(opaqueSummary.contains("PrivatePayloadError"))
  }

  @Test("Error codes and domains use the same redaction as log entries")
  func masksSensitiveErrorIdentifiers() {
    for identifier in ["yca_sample-access", "receiver.local", "192.168.1.9"] {
      let host = HostRequestError(code: identifier, message: "sample")
      #expect(DiagnosticRedaction.errorSummary(host) == "HostRequestError(other)")
      let error = NSError(domain: identifier, code: 42)
      #expect(DiagnosticRedaction.errorSummary(error).contains("domain=unknown, code=42"))
    }
    let systemError = NSError(domain: NSPOSIXErrorDomain, code: 2)
    #expect(DiagnosticRedaction.errorSummary(systemError).contains("domain=NSPOSIXErrorDomain, code=2"))
  }

  // MARK: - Photo EXIF/GPS metadata stripping

  @Test("stripImageMetadata removes EXIF, GPS, TIFF, IPTC metadata and bakes EXIF orientation into pixels")
  func stripsEXIFAndGPSMetadataFromJPEGAndPNG() throws {
    let jpegWithMetadata = try Self.makeImageWithEXIFAndGPS(
      type: .jpeg,
      width: 40,
      height: 20,
      orientation: 6  // 90 deg CW: display dimensions become 20 x 40
    )

    // Verify source genuinely contains GPS + EXIF + TIFF metadata before stripping.
    let beforeSource = try #require(CGImageSourceCreateWithData(jpegWithMetadata as CFData, nil))
    let beforeProps = try #require(CGImageSourceCopyPropertiesAtIndex(beforeSource, 0, nil) as? [CFString: Any])
    #expect(beforeProps[kCGImagePropertyGPSDictionary] != nil)
    #expect(beforeProps[kCGImagePropertyExifDictionary] != nil)

    let sanitized = try #require(PhotoLibraryAttachment.stripImageMetadata(from: jpegWithMetadata))
    #expect(sanitized.fileExtension == "jpg")

    let allowedExifKeys: Set<String> = [
      kCGImagePropertyExifColorSpace as String,
      kCGImagePropertyExifPixelXDimension as String,
      kCGImagePropertyExifPixelYDimension as String,
    ]

    let afterSource = try #require(CGImageSourceCreateWithData(sanitized.data as CFData, nil))
    let afterProps = try #require(CGImageSourceCopyPropertiesAtIndex(afterSource, 0, nil) as? [CFString: Any])
    #expect(afterProps[kCGImagePropertyGPSDictionary] == nil)
    #expect(afterProps[kCGImagePropertyIPTCDictionary] == nil)
    #expect(afterProps[kCGImagePropertyMakerAppleDictionary] == nil)
    if let exif = afterProps[kCGImagePropertyExifDictionary] as? [String: Any] {
      #expect(Set(exif.keys).isSubset(of: allowedExifKeys), "Unexpected EXIF keys retained: \(exif.keys)")
    }
    if let tiff = afterProps[kCGImagePropertyTIFFDictionary] as? [CFString: Any] {
      #expect(tiff[kCGImagePropertyTIFFMake] == nil)
      #expect(tiff[kCGImagePropertyTIFFModel] == nil)
      #expect(tiff[kCGImagePropertyTIFFSoftware] == nil)
    }
    let rawASCII = String(decoding: sanitized.data, as: UTF8.self)
    #expect(!rawASCII.contains("Sensitive EXIF comment"))
    #expect(!rawASCII.contains("iPhone 17 Pro"))
    #expect(!rawASCII.contains("2026:12:29"))
    // Orientation 6 was physically applied into the output pixel dimensions (40x20 -> 20x40).
    let afterImage = try #require(CGImageSourceCreateImageAtIndex(afterSource, 0, nil))
    #expect(afterImage.width == 20)
    #expect(afterImage.height == 40)

    // PNG with EXIF/GPS stays PNG and strips all metadata.
    let pngWithMetadata = try Self.makeImageWithEXIFAndGPS(type: .png, width: 16, height: 16, orientation: 1)
    let sanitizedPNG = try #require(PhotoLibraryAttachment.stripImageMetadata(from: pngWithMetadata))
    #expect(sanitizedPNG.fileExtension == "png")
    let afterPNGSource = try #require(CGImageSourceCreateWithData(sanitizedPNG.data as CFData, nil))
    let afterPNGProps = try #require(CGImageSourceCopyPropertiesAtIndex(afterPNGSource, 0, nil) as? [CFString: Any])
    #expect(afterPNGProps[kCGImagePropertyGPSDictionary] == nil)
    #expect(afterPNGProps[kCGImagePropertyIPTCDictionary] == nil)
    if let pngExif = afterPNGProps[kCGImagePropertyExifDictionary] as? [String: Any] {
      #expect(Set(pngExif.keys).isSubset(of: allowedExifKeys), "Unexpected PNG EXIF keys retained: \(pngExif.keys)")
    }
    let rawPNGASCII = String(decoding: sanitizedPNG.data, as: UTF8.self)
    #expect(!rawPNGASCII.contains("Sensitive EXIF comment"))
    #expect(!rawPNGASCII.contains("iPhone 17 Pro"))

    // Corrupted / non-image bytes fail closed (return nil rather than leaking raw bytes).
    #expect(PhotoLibraryAttachment.stripImageMetadata(from: Data("not an image".utf8)) == nil)
  }

  private static func makeImageWithEXIFAndGPS(
    type: UTType, width: Int, height: Int, orientation: Int
  ) throws -> Data {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let context = try #require(
      CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
      ))
    context.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1.0)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let cgImage = try #require(context.makeImage())

    let out = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil))
    let properties: [CFString: Any] = [
      kCGImagePropertyOrientation: orientation,
      kCGImagePropertyExifDictionary: [
        kCGImagePropertyExifUserComment: "Sensitive EXIF comment",
        kCGImagePropertyExifDateTimeOriginal: "2026:12:29 05:09:17",
      ],
      kCGImagePropertyGPSDictionary: [
        kCGImagePropertyGPSLatitude: 37.7749,
        kCGImagePropertyGPSLatitudeRef: "N",
        kCGImagePropertyGPSLongitude: 122.4194,
        kCGImagePropertyGPSLongitudeRef: "W",
      ],
      kCGImagePropertyTIFFDictionary: [
        kCGImagePropertyTIFFMake: "Apple",
        kCGImagePropertyTIFFModel: "iPhone 17 Pro",
        kCGImagePropertyTIFFSoftware: "iOS 26.4",
      ],
    ]
    CGImageDestinationAddImage(destination, cgImage, properties as CFDictionary)
    #expect(CGImageDestinationFinalize(destination))
    return out as Data
  }
}

import Foundation
import Testing

@testable import YuyuKit

@Suite struct KeyFingerprintTests {
  /// The desktop's and Android's tests check this key against this same text.
  @Test func aKeyReadsTheSameAsOnTheDesktopAndAndroid() {
    #expect(KeyFingerprint.of(Data(0..<32)) == "630d cd29 66c4 3366")
  }
}

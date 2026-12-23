import Foundation

/// What only this device and the company server may see of a sign-in there.
public enum SignInSecrets {
  /// `text` without them, for what leaves this device, as a problem report. Nothing is meant to write them there, so
  /// this is for the day something does.
  public static func masked(_ text: String) -> String {
    text
      // Access and refresh tokens, also escaped as in a form or an address.
      .replacing(/(yca|ycr)_[A-Za-z0-9_\-+\/=%.~\\]+/) { "\($0.output.1)_***" }
      // A proof, the same however it is named: the base64 of a CBOR map of six entries, a period and a signature.
      .replacing(/pgBQ[A-Za-z0-9+\/=%\\]+\.[A-Za-z0-9+\/=%\\]+/, with: "***")
      // The private key as the Keychain's record has it, also as text within JSON.
      .replacing(/(\bkey\\*"\s*:\s*\\*")[A-Za-z0-9+\/=\\]+/) { "\($0.output.1)***" }
  }
}

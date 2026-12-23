import CryptoKit
import Foundation
import Testing

@testable import YuyuKit

/// The vectors the company server and every client of it sign and check with.
private struct ProofVectors: Decodable {
  struct Vector: Decodable {
    var name: String
    var method: String
    var path: String
    var body: String
    var body_sha256: String
    var time: Int64
    var nonce: String
    var payload: String
    var signature: String
    var header: String
  }

  var domain: String
  var instance_id: UUID
  var seed: String
  var public_key: String
  var bind_pk: String
  var bind_pk_sha256: String
  var vectors: [Vector]
}

@Suite struct SessionKeys {
  private func vectors() throws -> ProofVectors {
    try JSONDecoder().decode(ProofVectors.self, from: resource("session-proof"))
  }

  @Test func matchesTheSharedVectors() throws {
    let file = try vectors()
    let key = try #require(SessionKey(seed: fromHex(file.seed)))
    #expect(toHex(key.publicKey) == file.public_key)
    #expect(key.boundKey == file.bind_pk)
    #expect(key.fingerprint == file.bind_pk_sha256)
    #expect(file.vectors.map(\.name) == ["exchange", "refresh"])
    for vector in file.vectors {
      let body = Data(vector.body.utf8)
      #expect(toHex(Data(SHA256.hash(data: body))) == vector.body_sha256)
      let proof = try key.proof(
        instanceId: file.instance_id, method: vector.method, path: vector.path, body: body, time: vector.time,
        nonce: fromHex(vector.nonce))
      let parts = proof.split(separator: ".").map { Data(base64Encoded: String($0)) }
      let expected = vector.header.split(separator: ".").map { Data(base64Encoded: String($0)) }
      #expect(parts.count == 2 && parts[0] == fromHex(vector.payload) && parts[0] == expected[0])
      // CryptoKit adds randomness to each signature, so ours never equals the vector's. Both have to hold for the
      // same key and message.
      let message = Data(file.domain.utf8) + fromHex(vector.payload)
      let publicKey = try Curve25519.Signing.PublicKey(rawRepresentation: fromHex(file.public_key))
      #expect(publicKey.isValidSignature(try #require(parts[1]), for: message))
      #expect(publicKey.isValidSignature(fromHex(vector.signature), for: message))
      #expect(expected[1] == fromHex(vector.signature))
    }
  }
}

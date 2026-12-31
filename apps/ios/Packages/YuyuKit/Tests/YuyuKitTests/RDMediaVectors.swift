import Foundation
import Testing

@testable import YuyuKit

func rdMediaVectors() throws -> JSONValue {
  var root = URL(fileURLWithPath: #filePath)
  for _ in 0..<7 { root.deleteLastPathComponent() }
  return try JSONValue(parsing: Data(contentsOf: root.appending(path: "src/shared/remote/rd-media-vectors.json")))
}

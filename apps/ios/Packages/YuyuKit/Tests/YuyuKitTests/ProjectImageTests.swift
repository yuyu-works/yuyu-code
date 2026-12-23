import Testing

@testable import YuyuKit

struct ProjectImageTests {
  @Test func keepsImageReferenceForProjectUpdates() throws {
    let reference: JSONValue = ["kind": "image", "value": "aaaaaaaaaaaaaaaa.png"]
    let cached: JSONValue = [
      "kind": "image", "value": "aaaaaaaaaaaaaaaa.png", "dataUrl": "data:image/png;base64,AA==",
    ]
    for icon in [reference, cached] {
      let json: JSONValue = [
        ["path": "/project", "name": "Project", "missing": false, "lastOpenedAt": 1, "icon": icon]
      ]
      let projects = try json.decode(as: [Project].self)
      #expect(projects.first?.icon?.strippingDataUrl.jsonValue == reference)
    }
  }

  @Test func dropsInvalidImageReferences() {
    #expect(ProjectIcon.parse(["kind": "image", "value": "../aaaaaaaaaaaaaaaa.png"]) == nil)
  }
}

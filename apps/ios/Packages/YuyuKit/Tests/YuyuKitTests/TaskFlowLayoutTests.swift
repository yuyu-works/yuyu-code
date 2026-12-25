import CoreGraphics
import Foundation
import Testing

@testable import YuyuKit

@Suite("TaskFlowLayout back-arrow label spacing")
struct TaskFlowLayoutTests {
  private static func frontendBackendWorkflow() throws -> Workflow {
    let json: JSONValue = [
      "format": 1,
      "name": "Frontend + Backend",
      "description": "Split frontend and backend work, then verify, review and ship.",
      "locales": [
        "zh-CN": [
          "name": "前端 + 后端",
          "steps": [
            "split": "拆分", "frontend": "前端", "backend": "后端",
            "integration": "集成测试", "code-review": "代码审查", "ship": "发布",
          ],
          "outcomes": [
            "integration": ["Done": "完成", "Frontend problem": "前端有问题", "Backend problem": "后端有问题"],
            "code-review": ["Done": "完成", "Changes needed": "需要修改"],
            "ship": ["Done": "完成", "Changes needed": "需要修改"],
          ],
        ]
      ],
      "sendBackLimit": 3,
      "steps": [
        [
          "id": "split", "name": "Split", "prompt": "Split work.", "by": "agent", "handIn": "document",
          "outcomes": [["name": "Done", "to": ["frontend", "backend"], "end": nil, "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "frontend", "name": "Frontend", "prompt": "Build UI.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": ["integration"], "end": nil, "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "backend", "name": "Backend", "prompt": "Build API.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": ["integration"], "end": nil, "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "integration", "name": "Integration test", "prompt": "Verify both.", "by": "agent",
          "handIn": "outcome",
          "outcomes": [
            ["name": "Done", "to": ["code-review"], "end": nil, "limit": nil],
            ["name": "Frontend problem", "to": ["frontend"], "end": nil, "limit": 2],
            ["name": "Backend problem", "to": ["backend"], "end": nil, "limit": 2],
          ],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "code-review", "name": "Code review", "prompt": "Review code.", "by": "agent", "handIn": "outcome",
          "outcomes": [
            ["name": "Done", "to": ["ship"], "end": nil, "limit": nil],
            ["name": "Changes needed", "to": ["split"], "end": nil, "limit": 3],
          ],
          "youReview": false, "hint": nil, "reviewOf": ["frontend", "backend"], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "ship", "name": "Ship", "prompt": "Ship it.", "by": "agent", "handIn": "outcome",
          "outcomes": [
            ["name": "Done", "to": [], "end": "done", "limit": nil],
            ["name": "Changes needed", "to": ["split"], "end": nil, "limit": 2],
          ],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
      ],
    ]
    return try json.decode()
  }

  @Test("Three right-side back-arrow labels never overlap each other or step boxes")
  func rightSideBackArrowLabelsDoNotOverlap() throws {
    let workflow = try Self.frontendBackendWorkflow()
    let layout = TaskFlowLayout.of(workflow) { _ in 64 }

    let rightBacks = layout.edges.filter { $0.back && $0.rightLane }
    #expect(rightBacks.count == 3)

    let rects = rightBacks.map(\.labelRect)
    for (index, edge) in rightBacks.enumerated() {
      let rect = rects[index]
      #expect(rect.width == TaskFlowLayout.backLabelWidth)
      // Stays flush beside its own lane.
      #expect(rect.minX == edge.label.x + TaskFlowLayout.backLabelGap)
      // Stays within the vertical span of its own line.
      let ys = edge.points.map(\.y)
      let minY = try #require(ys.min())
      let maxY = try #require(ys.max())
      #expect(rect.minY >= minY - 0.5)
      #expect(rect.maxY <= maxY + 0.5)
      // Never overlaps any step card.
      for node in layout.nodes {
        #expect(!rect.intersects(node.rect))
      }
      // Pairwise disjoint on the same side.
      for otherIndex in (index + 1)..<rightBacks.count {
        #expect(!rect.intersects(rects[otherIndex]))
      }
    }
  }

  @Test("Single left-side back-arrow label stays inside the canvas and clear of step boxes")
  func singleLeftSideBackArrowLabelStaysInsideCanvas() throws {
    let workflow = try Self.frontendBackendWorkflow()
    let layout = TaskFlowLayout.of(workflow) { _ in 64 }

    let leftBacks = layout.edges.filter { $0.back && !$0.rightLane }
    #expect(leftBacks.count == 1)

    for edge in leftBacks {
      let rect = edge.labelRect
      #expect(rect.minX >= 0)
      // MarketStepChart shifts the canvas left by 10pt; labels must still stay inside bounds.
      #expect(rect.minX >= 10)
      #expect(rect.maxX == edge.label.x - TaskFlowLayout.backLabelGap)
      for node in layout.nodes {
        #expect(!rect.intersects(node.rect))
      }
    }
  }

  @Test("Multiple left-side back-arrow labels also stay disjoint and clear of step boxes")
  func leftSideBackArrowLabelsDoNotOverlap() throws {
    let json: JSONValue = [
      "format": 1, "name": "Left loops", "description": "Two arrows back to left parallel step.",
      "locales": [:], "sendBackLimit": 3,
      "steps": [
        [
          "id": "split", "name": "Split", "prompt": "Split.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": ["frontend", "backend"], "end": nil, "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "frontend", "name": "Frontend", "prompt": "UI.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": ["verify"], "end": nil, "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "backend", "name": "Backend", "prompt": "API.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": ["verify"], "end": nil, "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "verify", "name": "Verify", "prompt": "Check.", "by": "agent", "handIn": "outcome",
          "outcomes": [
            ["name": "Done", "to": ["review"], "end": nil, "limit": nil],
            ["name": "UI issue", "to": ["frontend"], "end": nil, "limit": 2],
            ["name": "UI retry", "to": ["frontend"], "end": nil, "limit": 2],
          ],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
        [
          "id": "review", "name": "Review", "prompt": "Review.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ],
      ],
    ]
    let workflow: Workflow = try json.decode()
    let layout = TaskFlowLayout.of(workflow) { _ in 64 }
    let leftBacks = layout.edges.filter { $0.back && !$0.rightLane }
    #expect(leftBacks.count == 2)
    let rects = leftBacks.map(\.labelRect)
    #expect(!rects[0].intersects(rects[1]))
    for (index, edge) in leftBacks.enumerated() {
      #expect(rects[index].minX >= 0)
      // MarketStepChart shifts the canvas left by 10pt; labels must still stay inside bounds.
      #expect(rects[index].minX >= 10)
      #expect(rects[index].maxX == edge.label.x - TaskFlowLayout.backLabelGap)
      for node in layout.nodes {
        #expect(!rects[index].intersects(node.rect))
      }
    }
  }

  @Test("Cramped back-arrow labels shorten to one compact line when full two-line labels cannot fit")
  func crampedBackArrowLabelsUseCompactFallback() throws {
    let json: JSONValue = [
      "format": 1, "name": "Cramped", "description": "Three loops on the same short step.",
      "locales": [:], "sendBackLimit": 3,
      "steps": [
        [
          "id": "work", "name": "Work", "prompt": "Work.", "by": "agent", "handIn": "outcome",
          "outcomes": [
            ["name": "Retry A", "to": ["work"], "end": nil, "limit": 2],
            ["name": "Retry B", "to": ["work"], "end": nil, "limit": 2],
            ["name": "Retry C", "to": ["work"], "end": nil, "limit": 2],
            ["name": "Done", "to": [], "end": "done", "limit": nil],
          ],
          "youReview": false, "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    let workflow: Workflow = try json.decode()
    let layout = TaskFlowLayout.of(workflow) { _ in 64 }
    let backs = layout.edges.filter(\.back)
    #expect(backs.count == 3)
    #expect(backs.contains { $0.labelCompact && $0.labelLines == 1 })
  }
}

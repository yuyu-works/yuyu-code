import Testing

@testable import YuyuKit

struct QuestionDraftTests {
  private func question(multiSelect: Bool = false) -> PendingQuestion {
    PendingQuestion(
      header: "", question: "Shipping?", multiSelect: multiSelect,
      options: [.init(label: "Included"), .init(label: "Separate")], allowsText: true, secret: false)
  }

  @Test func choosingOtherDropsTheSingleChoiceBeforeTyping() {
    var draft = QuestionDraftState(questions: [question()])
    draft.toggle(0)
    #expect(draft.anyGiven)

    draft.chooseOther()
    #expect(!draft.anyGiven)
    #expect(draft.answers.isEmpty)
    draft.setText("  \n")
    #expect(draft.answers.isEmpty)

    draft.setText("  Ask first  ")
    draft.chooseOther()
    #expect(draft.answers == [QuestionAnswer(question: 0, choices: [], text: "Ask first")])
    draft.toggle(1)
    #expect(draft.answers == [QuestionAnswer(question: 0, choices: [1])])
  }

  @Test func choosingOtherPreservesMultipleChoicesAndOtherQuestions() {
    var draft = QuestionDraftState(questions: [question(), question(multiSelect: true)])
    draft.toggle(1)
    draft.go(to: 1)
    draft.toggle(0)
    draft.toggle(1)
    draft.chooseOther()
    #expect(draft.givenCount == 2)
    draft.setText("By region")

    draft.chooseOther(at: 0)
    #expect(draft.givenCount == 1)
    #expect(draft.answers == [QuestionAnswer(question: 1, choices: [0, 1], text: "By region")])
  }
}

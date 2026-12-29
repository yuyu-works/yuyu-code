// node --test tools/task-reply.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('task replies keep failed drafts and clear only the reply the host accepted', () => {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const submission = read('Packages/YuyuKit/Sources/YuyuKit/ArtifactComments.swift').match(
    /^public struct CommentSubmission:[\s\S]*?^}/m,
  )
  const reply = read('YuyuCode/Tasks/TaskDocumentScreen.swift').match(
    /^ {2}private func reply\(to thread: CommentThread\)[\s\S]*?^ {2}}/m,
  )
  assert.ok(submission && reply)

  // Keep the actual send handler and capture its task so assertions run after the reply settles.
  const input = `
import Foundation
${submission[0]}
struct CommentThread { let id: String }
struct SendOnce {
  static let shared = SendOnce()
  func noteCommentThreadChanged(artifactId: String, on: String, threadId: String) {}
  func replyComment(artifactId: String, on: String, threadId: String, send: () async throws -> Void) async throws {
    try await send()
  }
}
final class Host {
  let id = "host"
  var client: Host { self }
  var fail = false
  var sent: [String] = []
  func reply(_ id: String, threadId: String, body: String) async throws {
    sent.append(threadId + ":" + body)
    if fail { throw CancellationError() }
  }
  @discardableResult
  func comments(_ action: () async throws -> Void) async -> Bool {
    do { try await action(); return true } catch { return false }
  }
}
final class Sheet {
  let host = Host()
  var model: Host { host }
  var replyDraft = "  message  "
  var replyingTo: String? = "first"
  var replySending: CommentSubmission?
  var job: Task<Void, Never>?
${reply[0].replace('Task {', 'job = Task {')}
  func submit() { reply(to: CommentThread(id: "first")) }
  func report() async {
    await job?.value
    print(host.sent.joined(separator: ","), replyingTo ?? "-", "[" + replyDraft + "]")
  }
}
let failed = Sheet()
failed.host.fail = true
failed.submit()
await failed.report()
failed.host.fail = false
failed.submit()
await failed.report()
let edited = Sheet()
edited.submit()
edited.replyDraft = "more"
await edited.report()
let switched = Sheet()
switched.submit()
switched.replyingTo = "second"
await switched.report()
`
  const result = spawnSync(
    'swift',
    ['-swift-version', '6', '-default-isolation', 'MainActor', '-'],
    { input, encoding: 'utf8', timeout: 60_000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'first:message first [  message  ]',
    'first:message,first:message - []',
    'first:message first [more]',
    'first:message second [  message  ]',
  ])
})

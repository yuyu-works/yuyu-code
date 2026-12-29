// What a Bot's work may do without asking goes by the origins kept with it. Full access holds
// across the user's own turns, own-work reports, and verified continuations (`continued`);
// unattended, chat-channel, outside, and unknown origins still ask.

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import type { FromSession } from '@shared/thread'
import { TURN_ORIGINS, TURN_SOURCES } from '@shared/turn-origin'
import {
  bringsOutsideText,
  fullAccessHolds,
  isOwnOrigin,
  isTurnOrigin,
  isTurnSource,
  leastTrusted,
  mayReadOwnWork,
  originOfPrompt,
  outsideMark,
  promptHasBotFullAccess,
  queuedSource,
  receivedWithPrompt,
  sentWorkOrigin,
  workOriginOfPrompt,
  type TurnOrigin,
  type TurnPrompt,
  type TurnSource,
} from './turn-origin'

/** From the least trusted to the most; undefined is one that is not known. */
const ORIGINS = [
  'outside',
  undefined,
  'owner_channel',
  'unattended',
  'continued',
  'report',
  'routine',
  'owner',
] as const

describe('the origin of work that goes back to several turns', () => {
  it('is the least trusted of theirs, in any order', () => {
    expect(new Set(ORIGINS)).toEqual(new Set([undefined, ...TURN_ORIGINS]))
    for (const [index, lower] of ORIGINS.entries()) {
      for (const higher of ORIGINS.slice(index)) {
        expect(leastTrusted(lower, higher)).toBe(lower)
        expect(leastTrusted('owner', higher, lower)).toBe(lower)
      }
    }
    expect(leastTrusted()).toBeUndefined()
  })

  it("is the user's own only when it is known to be", () => {
    expect(ORIGINS.filter((origin) => isOwnOrigin(origin))).toEqual(['routine', 'owner'])
    // One that only a newer version knows, as in a file it wrote.
    const newer = 'someone' as TurnOrigin
    expect(['owner', newer, '', null, undefined].map(isTurnOrigin)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ])
    expect(leastTrusted('owner', newer)).toBeUndefined()
    expect(isOwnOrigin(newer)).toBe(false)
  })

  it('lets the turn of a report read what their own work left, and no other turn besides', () => {
    expect(ORIGINS.filter((origin) => mayReadOwnWork(origin))).toEqual([
      'report',
      'routine',
      'owner',
    ])
  })

  it('holds Full access for own, report, and continued origins, and asks for unattended, channel, outside, or unknown', () => {
    expect(ORIGINS.filter((origin) => fullAccessHolds(origin))).toEqual([
      'continued',
      'report',
      'routine',
      'owner',
    ])
    expect(fullAccessHolds('someone' as TurnOrigin)).toBe(false)
  })
})

it.each(['answer', 'own_task'] as const)(
  'continues only for %s made strictly within the current span',
  (source) => {
    const origin = (madeAt?: number, ownSince?: number, now = 15) =>
      workOriginOfPrompt({ source, own: false, madeAt }, 'owner', 'owner', ownSince, now)
    expect(origin(12, 11)).toBe('continued')
    expect(origin(12, 0)).toBe('continued')
    expect(origin(12, 12)).toBe('unattended')
    expect(origin(11, 12)).toBe('unattended')
    expect(origin(12)).toBe('unattended')
    expect(origin(undefined, 11)).toBe('unattended')
    expect(origin(12, 11, 10)).toBe('unattended')
    expect(origin(NaN, 11)).toBe('unattended')
    expect(origin(Infinity, 11)).toBe('unattended')
    expect(origin(12, -Infinity)).toBe('unattended')
    for (const lower of ['outside', 'owner_channel'] as const) {
      expect(workOriginOfPrompt({ source, own: false, madeAt: 2 }, lower, 'owner', 1, 3)).toBe(
        lower,
      )
    }
  },
)

it("sends out no more of the user's own work once anything else reached the session", () => {
  for (const workOrigin of ORIGINS) {
    expect(sentWorkOrigin({ workOrigin, ownSince: 0 })).toBe(workOrigin)
    const goesOn = workOrigin === 'report' || workOrigin === 'continued'
    expect(sentWorkOrigin({ workOrigin })).toBe(goesOn ? 'unattended' : workOrigin)
  }
})

it('passes on to the turn of a chat where the work it is told about came from', () => {
  const originFor = (marks: Partial<FromSession>) =>
    originOfPrompt(
      { origin: 'bot_main', parentId: null },
      { from: { sessionId: 'work', title: 'Work', ...marks }, kettu: true, own: false },
      (from) => from.outside === true,
    )
  expect([originFor({}), originFor({ outside: true })]).toEqual(['unattended', 'outside'])
})

describe('what a message says of the turn that sent it', () => {
  it('keeps the previous Bot level only for a trusted completion report', () => {
    const work = { origin: 'bot_work', parentId: null, botFullAccessTurn: true } as const
    const ended = { agent: 'Child', stopReason: 'end_turn' as const }
    const from = { sessionId: 'child', title: 'Part', ended }
    const report = { from, source: 'report' as const, own: false }
    expect(promptHasBotFullAccess(work, report)).toBe(true)
    expect(promptHasBotFullAccess({ ...work, botFullAccessTurn: undefined }, report)).toBe(false)
    expect(promptHasBotFullAccess(work, { ...report, source: 'session' })).toBe(false)
    for (const change of [
      { outside: true as const },
      { turnOrigin: 'outside' as const },
      { bot: { id: 'bot', name: 'Dev', level: 'commands' as const } },
    ]) {
      expect(promptHasBotFullAccess(work, { ...report, from: { ...from, ...change } })).toBe(false)
    }
    expect(
      promptHasBotFullAccess(work, { ...report, from: { sessionId: 'child', title: 'Part' } }),
    ).toBe(false)
  })

  it('names a ceiling only when someone else set that turn off', () => {
    for (const origin of ORIGINS) {
      expect(outsideMark(origin, 'write')).toEqual({ outside: true, ceiling: 'write' })
      // By its origin alone it may be the user's own, beside something from outside.
      expect(outsideMark(origin, undefined)).toEqual(origin ? { ceiling: null } : {})
    }
  })

  it.each([
    [{}, false],
    [{ outside: true }, true],
    [{ outside: true, ceiling: 'write' }, true],
    // Only a later turn of its sender is.
    [{ outside: true, ceiling: null }, false],
    [{ ceiling: null, turnOrigin: 'owner' }, false],
    [{ ceiling: null, turnOrigin: 'outside' }, true],
    [{ outside: true, ceiling: null, turnOrigin: 'outside' }, true],
  ] as [Partial<FromSession>, boolean][])("with %j brings someone else's text: %s", (marks, is) => {
    const bot = { id: 'bot-1', name: 'Dev', level: 'full' as const }
    const from: FromSession = { sessionId: 'sender', title: 'Sender', bot, ...marks }
    expect(bringsOutsideText(from)).toBe(is)
    // Only without any does work go on at the Full access of the Bot that sends it.
    const work = { origin: 'bot_work' as const, parentId: null }
    expect(promptHasBotFullAccess(work, { from, own: false })).toBe(!is)
  })
})

/**
 * Everything that starts a turn or joins one, with the code that says so. Whoever adds a source, or
 * code that names one, writes it down here, and with it whether what comes of it is the user's own.
 */
const NAMED_IN: Record<TurnSource, string[]> = {
  user: [
    'bots/manager.ts sendChat',
    'bots/manager.ts sendMainInternal',
    'host.ts sessions.create',
    'host/session-send-rpcs.ts runSessionPromptRpc',
    'host/session-send-rpcs.ts runSessionQueueRpc',
    'host/session-send-rpcs.ts runSessionSendRpc',
    'host/session-send-rpcs.ts runSessionSwitchAgentRpc',
    'sessions.ts openTurn',
    'sessions.ts queue',
  ],
  routine: ['sessions.ts createRun'],
  resume: [
    'bots/manager.ts resumeCutRequest',
    'bots/manager.ts resumeInterruptedWaiting',
    'bots/manager.ts resumeReleased',
    'sessions.ts CARRIED_ON',
    'sessions.ts continueSession',
    'sessions.ts launchOneUpdateAutoResume',
    'sessions.ts queue',
    'sessions.ts resumeInterrupted',
    // Kimi generates this continuation when the user resumes a goal.
    'sessions.ts resumePrompt',
    'sessions.ts retryInternal',
    'sessions.ts retryWithSwitchAgent',
  ],
  // Only the queue makes it, of a `resume` that waits.
  late_resume: [],
  agent: ['sessions/work-origins.ts BY_AGENT'],
  own_task: ['sessions/work-origins.ts agentPrompt'],
  elsewhere: ['sessions/work-origins.ts heardElsewhere'],
  answer: [
    'host/terminal-runs.ts command',
    'sessions.ts completeFileAccessFallback',
    'sessions.ts reconcileFileAccessReopenOnStartup',
    'sessions.ts sendForUser',
    'sessions.ts stopTask',
    'sessions/decision-cards.ts commitDecisionAnswer',
    'sessions/decision-cards.ts deliverInboxAnswer',
    'sessions/decision-cards.ts undoDecision',
    'sessions/genui-cards.ts submitGenUi',
  ],
  own_report: ['bots/work-origins.ts reportSource'],
  report: ['bots/work-origins.ts reportSource', 'sessions.ts deliverReport'],
  session: [
    'bots/manager.ts deliverToWorkSession',
    'bots/manager.ts openSiblingChat',
    'host.ts createLocalSession',
    'host.ts sessions.create',
    'sessions.ts createBotWorkSession',
    'sessions.ts delegate',
    'sessions.ts respondFromBot',
    'sessions.ts sendFromBot',
    'sessions.ts sendFromTool',
    'sessions.ts startFromTool',
    'sessions.ts switchAgentFromTool',
  ],
  // The second only writes down a call that waits.
  channel: ['bots/channel-inbound.ts toChat', 'bots/manager.ts recordPaused'],
  workflow: ['host.ts send', 'sessions.ts createStep'],
  auto_fix: ['sessions.ts runAutoFixTurn'],
  plugin: [
    'sessions.ts create',
    'sessions.ts resumeInterrupted',
    'sessions.ts sendFromTool',
    'sessions.ts startFromTool',
    'sessions/running-turns.ts requeuedSource',
  ],
  notice: [
    'bots/manager.ts handleWorkPermissionRequested',
    'bots/work-stall.ts deliverWorkStallNotice',
  ],
}

/** Where a message goes on to a session with the source it came with, or its method's own one. */
const PASSED_ON_IN = [
  'bots/manager.ts deliverToWorkSession',
  'host.ts send',
  'host.ts sendFromBot',
  'host.ts sendFromTool',
  'host.ts sendMessage',
  'host.ts sessions.botSend',
  'host.ts sessions.toolSend',
  'host/session-send-rpcs.ts runSessionQueueRpc',
  'host/session-send-rpcs.ts runSessionSendRpc',
  'sessions.ts adopt',
  'sessions.ts deliverCrossHostReport',
  'sessions.ts deliverReport',
  'sessions.ts deliverWorkflowReport',
  'sessions.ts drainInterSessionSync',
  'sessions.ts followAgentTurn',
  'sessions.ts queue',
  'sessions.ts sendPrompt',
  'sessions.ts startBotTurn',
  'sessions.ts startFirst',
  'sessions.ts startTurn',
  'sessions.ts switchAgentFromTool',
  'sessions/idle-reports.ts sendOne',
]

/** The files that hand sessions their messages, and the calls that do. */
const FILES = [
  'bots/channel-inbound.ts',
  'bots/manager.ts',
  'bots/work-origins.ts',
  'bots/work-stall.ts',
  'host.ts',
  'host/session-send-rpcs.ts',
  'host/terminal-runs.ts',
  'sessions.ts',
  'sessions/decision-cards.ts',
  'sessions/idle-reports.ts',
  'sessions/genui-cards.ts',
  'sessions/running-turns.ts',
  'sessions/work-origins.ts',
]
const FEEDS = [
  'create',
  'deliverBotReport',
  'deliverReport',
  'openTurn',
  'prompt',
  'queue',
  'sendFromBot',
  'sendFromKettu',
  'sendFromTool',
  'sendMessage',
  'sendPrompt',
  'startTurn',
  'switchAgent',
]

/** The method, function, request handler or constant that `node` is part of, after its file. */
function placeOf(node: ts.Node): string {
  const { fileName } = node.getSourceFile()
  for (let at = node; !ts.isSourceFile(at); at = at.parent) {
    if ((ts.isMethodDeclaration(at) || ts.isFunctionDeclaration(at)) && at.name) {
      return `${fileName} ${at.name.getText()}`
    }
    if (ts.isPropertyAssignment(at) && ts.isArrowFunction(at.initializer)) {
      return `${fileName} ${at.name.getText().replaceAll("'", '')}`
    }
    if (ts.isVariableDeclaration(at) && ts.isSourceFile(at.parent.parent.parent)) {
      return `${fileName} ${at.name.getText()}`
    }
  }
  return fileName
}

/** The sources that `node` spells out, whichever of them it comes to. */
function sourcesIn(node: ts.Expression): TurnSource[] {
  if (ts.isStringLiteral(node)) return isTurnSource(node.text) ? [node.text] : []
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(sourcesIn)
  if (ts.isBinaryExpression(node)) return [node.left, node.right].flatMap(sourcesIn)
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
    return sourcesIn(node.expression)
  }
  return []
}

/** The name of the method that `node` calls on the session manager, or on the bridge to it. */
function feedOf(node: ts.CallExpression): string | undefined {
  if (!ts.isPropertyAccessExpression(node.expression)) return undefined
  const { expression: on, name } = node.expression
  const manager = ts.isPropertyAccessExpression(on) ? on.name.text : on.getText()
  const { fileName } = node.getSourceFile()
  const own =
    (manager === 'this' && fileName === 'sessions.ts') ||
    (manager === 'host' &&
      (fileName === 'sessions/decision-cards.ts' ||
        fileName === 'sessions/genui-cards.ts' ||
        fileName === 'sessions/idle-reports.ts'))
  return (own || manager === 'sessions') && FEEDS.includes(name.text) ? name.text : undefined
}

/** Reads from the code where it names a source, and where it hands a message on without one. */
function readFeeds() {
  const named = new Map<TurnSource, Set<string>>(TURN_SOURCES.map((source) => [source, new Set()]))
  const passedOn = new Set<string>()
  const add = (node: ts.Node, sources: readonly TurnSource[]) => {
    for (const source of sources) named.get(source)!.add(placeOf(node))
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && feedOf(node)) {
      const spelled = node.arguments.flatMap(sourcesIn)
      add(node, spelled)
      const says = node.arguments.some((arg) =>
        /\bsource\b|\bCARRIED_ON\b|\bBY_AGENT\b/.test(arg.getText()),
      )
      if (spelled.length === 0 && !says) passedOn.add(placeOf(node))
    } else if (
      (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      node.name.getText() === 'source' &&
      node.initializer
    ) {
      add(node, sourcesIn(node.initializer))
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      /\bsource$/.test(node.left.getText())
    ) {
      add(node, sourcesIn(node.right))
    } else if (
      ts.isMethodDeclaration(node) &&
      node.type?.getText() === 'TurnSource' &&
      node.body !== undefined
    ) {
      const returns = (inner: ts.Node): void => {
        if (ts.isReturnStatement(inner) && inner.expression) {
          add(inner, sourcesIn(inner.expression))
        }
        ts.forEachChild(inner, returns)
      }
      returns(node.body)
    }
    ts.forEachChild(node, visit)
  }
  for (const file of FILES) {
    const text = readFileSync(path.join(import.meta.dirname, file), 'utf8')
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true))
  }
  return {
    named: Object.fromEntries([...named].map(([source, places]) => [source, [...places].sort()])),
    passedOn: [...passedOn].sort(),
  }
}

describe('what starts a turn or joins one', () => {
  const from: FromSession = { sessionId: 'sender', title: 'Sender' }
  /** A prompt of `source` with nothing else against it. */
  const prompt = (source: TurnSource | undefined, sender?: TurnOrigin): TurnPrompt => ({
    own: true,
    ...(source ? { source } : {}),
    ...(sender ? { from: { ...from, turnOrigin: sender } } : {}),
  })
  const ownAfter = (kept: TurnOrigin | undefined, sender?: TurnOrigin) => ({
    turn: TURN_SOURCES.filter((source) =>
      isOwnOrigin(workOriginOfPrompt(prompt(source, sender), 'owner', kept)),
    ),
    work: TURN_SOURCES.filter((source) =>
      isOwnOrigin(receivedWithPrompt(prompt(source, sender), 'owner', kept)),
    ),
  })

  it("is the user's own only as their message in the app or a Routine's start", () => {
    expect(ownAfter(undefined, 'owner')).toEqual({ turn: ['user', 'routine'], work: [] })
    expect(ownAfter('outside', 'owner')).toEqual({ turn: ['user', 'routine'], work: [] })
    // What Kettu goes on with after a turn of theirs is theirs too, and to work so is what its
    // agent goes on with, what the user answered it and what a turn of theirs told it.
    expect(ownAfter('owner')).toEqual({
      turn: ['user', 'routine', 'resume'],
      work: ['user', 'routine', 'resume', 'late_resume', 'agent', 'own_task', 'answer'],
    })
    for (const sender of TURN_ORIGINS) {
      expect(ownAfter('owner', sender).work.includes('session')).toBe(isOwnOrigin(sender))
    }
    // One that names no source is nobody's.
    expect(isOwnOrigin(workOriginOfPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)
    expect(isOwnOrigin(receivedWithPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)
  })

  it('declares Full access behavior for every turn source x origin as opening and joining prompt', () => {
    // Exhaustive table covering every TurnSource; adding a source without declaring its
    // expectations here must fail this test.
    // - `allow`: holds Full access regardless of prior/sender origin when opening a turn or work.
    // - `prior`: continues the previous turn/work origin (holds iff `fullAccessHolds(prior)`).
    // - `from`: continues `from.turnOrigin` (holds iff `fullAccessHolds(sender)`; unknown when omitted).
    // - `ask`: always unattended and asks.
    type Rule = 'allow' | 'prior' | 'from' | 'ask'
    const expected: Record<TurnSource, { turn: Rule; work: Rule }> = {
      user: { turn: 'allow', work: 'allow' },
      routine: { turn: 'allow', work: 'allow' },
      resume: { turn: 'prior', work: 'prior' },
      late_resume: { turn: 'ask', work: 'prior' },
      agent: { turn: 'ask', work: 'prior' },
      own_task: { turn: 'ask', work: 'prior' },
      elsewhere: { turn: 'ask', work: 'ask' },
      answer: { turn: 'ask', work: 'prior' },
      own_report: { turn: 'allow', work: 'allow' },
      report: { turn: 'from', work: 'from' },
      session: { turn: 'from', work: 'from' },
      channel: { turn: 'ask', work: 'ask' },
      workflow: { turn: 'ask', work: 'ask' },
      auto_fix: { turn: 'ask', work: 'ask' },
      plugin: { turn: 'ask', work: 'ask' },
      notice: { turn: 'from', work: 'from' },
    }
    expect(Object.keys(expected).sort()).toEqual([...TURN_SOURCES].sort())

    const evalRule = (rule: Rule, origin: TurnOrigin | undefined): boolean =>
      rule === 'allow' ? true : rule === 'ask' ? false : fullAccessHolds(origin)

    for (const source of TURN_SOURCES) {
      const row = expected[source]
      expect(row, source).toBeDefined()
      for (const origin of ORIGINS) {
        // Opening a turn: `origin` is the previous turn (`kept`) or sending turn (`from.turnOrigin`).
        const openingPrompt: TurnPrompt =
          row.turn === 'from'
            ? { own: false, source, from: { ...from, ...(origin ? { turnOrigin: origin } : {}) } }
            : prompt(source)
        const keptForOpen = row.turn === 'from' ? 'outside' : origin
        expect(
          fullAccessHolds(workOriginOfPrompt(openingPrompt, 'owner', keptForOpen)),
          `${source} startTurn (${String(origin)})`,
        ).toBe(evalRule(row.turn, origin))

        // Joining a running turn: `running` is `origin` (with a trusted sender when `from` applies).
        const joiningPrompt = row.turn === 'from' ? prompt(source, 'owner') : prompt(source)
        const joinedTurn = leastTrusted(origin, workOriginOfPrompt(joiningPrompt, 'owner', origin))
        const expectedJoinTurn =
          fullAccessHolds(origin) && (row.turn === 'from' ? true : evalRule(row.turn, origin))
        expect(fullAccessHolds(joinedTurn), `${source} joinTurn (${String(origin)})`).toBe(
          expectedJoinTurn,
        )

        // First prompt into Bot work (initial received is `owner`); `origin` is sender when `from`.
        const firstWorkPrompt: TurnPrompt =
          row.work === 'from'
            ? { own: false, source, from: { ...from, ...(origin ? { turnOrigin: origin } : {}) } }
            : prompt(source)
        const expectedStartWork =
          row.work === 'from' ? fullAccessHolds(origin) : evalRule(row.work, 'owner')
        expect(
          fullAccessHolds(receivedWithPrompt(firstWorkPrompt, 'owner', 'owner')),
          `${source} startWork (${String(origin)})`,
        ).toBe(expectedStartWork)

        // Follow-up prompt joining Bot work that already received `origin` (trusted sender if `from`).
        const followWorkPrompt = row.work === 'from' ? prompt(source, 'owner') : prompt(source)
        const expectedJoinWork =
          fullAccessHolds(origin) && (row.work === 'from' ? true : evalRule(row.work, origin))
        expect(
          fullAccessHolds(receivedWithPrompt(followWorkPrompt, 'owner', origin)),
          `${source} joinWork (${String(origin)})`,
        ).toBe(expectedJoinWork)
      }
    }

    // A card may be of any earlier turn, so an answer asks after each, also with a `from` of Kettu's.
    const fileAccessAnswer: TurnPrompt = {
      own: false,
      kettu: true,
      source: 'answer',
      from: {
        sessionId: '',
        title: 'notes.txt',
        report: false,
        event: { kind: 'file_access_allowed', label: 'notes.txt' },
      },
    }
    for (const kept of ORIGINS) {
      expect(workOriginOfPrompt(fileAccessAnswer, 'owner', kept), String(kept)).toBe('unattended')
    }

    // What goes on with a turn of the user's is no turn of theirs itself.
    for (const source of ['report', 'notice'] as const) {
      expect(workOriginOfPrompt(prompt(source, 'owner'), 'owner', 'owner')).toBe('continued')
      expect(receivedWithPrompt(prompt(source, 'owner'), 'owner', 'owner')).toBe('continued')
    }

    // Prompts without a source default to `unattended` and still ask.
    expect(workOriginOfPrompt(prompt(undefined), 'owner', 'owner')).toBe('unattended')
    expect(receivedWithPrompt(prompt(undefined), 'owner', 'owner')).toBe('unattended')
    expect(fullAccessHolds(workOriginOfPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)
    expect(fullAccessHolds(receivedWithPrompt(prompt(undefined), 'owner', 'owner'))).toBe(false)

    // `report`, `session`, and `notice` without `from` (or without `from.turnOrigin`) are unknown.
    for (const source of ['report', 'session', 'notice'] as const) {
      expect(
        workOriginOfPrompt(prompt(source), 'owner', 'owner'),
        `${source} no from turn`,
      ).toBeUndefined()
      expect(
        receivedWithPrompt(prompt(source), 'owner', 'owner'),
        `${source} no from work`,
      ).toBeUndefined()
    }
  })

  it('is never theirs once others or a chat channel had a part in it', () => {
    for (const source of TURN_SOURCES) {
      for (const origin of ['owner_channel', 'outside'] as const) {
        const got = prompt(source, 'owner')
        expect(isOwnOrigin(workOriginOfPrompt(got, origin, 'owner'))).toBe(false)
        expect(isOwnOrigin(receivedWithPrompt(got, origin, 'owner'))).toBe(false)
        expect(fullAccessHolds(workOriginOfPrompt(got, origin, 'owner'))).toBe(false)
        expect(fullAccessHolds(receivedWithPrompt(got, origin, 'owner'))).toBe(false)
      }
    }
  })

  it('goes on with the last turn only while it did not wait behind another', () => {
    expect(TURN_SOURCES.filter((source) => queuedSource(source) !== source)).toEqual(['resume'])
    expect(queuedSource('resume')).toBe('late_resume')
    expect(queuedSource(undefined)).toBeUndefined()
  })

  // Parsing the largest files of the host takes seconds on a busy computer.
  it('is written down here with the code that names it', { timeout: 60_000 }, () => {
    const { named, passedOn } = readFeeds()
    expect(named).toEqual(NAMED_IN)
    expect(passedOn).toEqual(PASSED_ON_IN)
  })

  it('reaches sessions from no other file', () => {
    const root = import.meta.dirname
    const feeds = new RegExp(`\\bsessions\\??\\.(?:${FEEDS.join('|')})(?:\\?\\.)?\\(`)
    const callsSession = (file: string): boolean => {
      const text = readFileSync(path.join(root, file), 'utf8')
      if (!feeds.test(text)) return false
      let found = false
      const walk = (node: ts.Node): void => {
        if (found) return
        if (ts.isCallExpression(node) && feedOf(node)) {
          found = true
          return
        }
        ts.forEachChild(node, walk)
      }
      walk(ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true))
      return found
    }
    const others = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => !/^(?:testing|integration)\//.test(file) && !FILES.includes(file))
    expect(others.length).toBeGreaterThan(0)
    expect(others.filter(callsSession)).toEqual([])
  })
})

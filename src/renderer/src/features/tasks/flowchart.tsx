import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type Viewport,
} from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import {
  Add01Icon,
  ArrowExpand01Icon,
  ComputerIcon,
  MinusSignIcon,
  SparklesIcon,
  Tick02Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSummary } from '@shared/agent-host'
import { WHOLE_MODEL_LINE, type ModelLine } from '@shared/model-line'
import {
  stepModeOf,
  stepPrefixOf,
  type RoundView,
  type StepMode,
  type StepPick,
  type TaskEnd,
  type TaskView,
  type WaitingView,
} from '@shared/workflow'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { useModelLine } from '@renderer/features/agents/model-line'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { Glyph } from '@renderer/features/shell/glyph'
import { hostNoticeRoom } from '@renderer/features/shell/host-notice'
import { runningFor } from '@renderer/lib/format'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useNow } from '@renderer/lib/use-now'
import { cn } from '@renderer/lib/utils'
import { useAgentOptionsStore } from '@renderer/stores/agent-options'
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
import { hostProviderStateOf, useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { hostOfSession, sessionTitle, useSessionsStore } from '@renderer/stores/sessions'
import { openSession } from '@renderer/stores/view'
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
import { useSessionsStore } from '@renderer/stores/sessions'
=======
import { useAgentProvidersStore } from '@renderer/stores/agent-providers'
import { useSessionsStore } from '@renderer/stores/sessions'
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
import { useChartMorph, type ChartRect } from './chart-morph'
import {
  flowLaneEdges,
  betweenSource,
  headOf,
  intoJoin,
  layoutFlow,
  pathOf,
  stopShort,
  type FlowEdge,
  type FlowEdgeRef,
  type FlowLayout,
  type FlowMetrics,
} from './flow-layout'
import { useEdgeLabelSizes } from './use-edge-label-sizes'
import {
  latestRound,
  modelTextOf,
  openStepSession,
  outcomeTitle,
  pickedByText,
  pickLine,
  pickReason,
  stepHostLabel,
  stepTitle,
  stepWord,
  useModelText,
  whoPicksText,
  type Word,
} from './model'
import { PinEditor } from './pin-editor'
import { stepLook, type StepLook } from './step-lines'
import type { SourceState } from './use-workflow-source'

/** Rounds that can still go on, so a step with one cannot be pinned. */
const LIVE = new Set(['queued', 'starting', 'working', 'picking', 'reviewing', 'person', 'stuck'])

/**
 * Top-down vertical swimlane flowchart metrics: each step is a generous card stacked downwards,
 * parallel steps sit side by side in the same row, and send-back arrows run on right-hand lanes.
 */
const METRICS: FlowMetrics = {
  nodeW: 250,
  nodeH: 92,
  endSize: 28,
  colGap: 20,
  rowGap: 32,
  laneStart: 31,
  laneGap: 22,
  labelRoom: 96,
  slot: 16,
  inset: 22,
  bend: 14,
  pad: 0,
}
/** The conversation it came from, over the first step and under the last. */
const PILL_H = 30
const PILL_GAP = 28
/** The chart is shown at 100% when it fits, and shrunk no further than this to fit. */
const MIN_FIT = 0.72
/** Room kept around the chart when it is placed. */
const MARGIN = 24
const MINUTE = 60_000
const EDGE_LABEL_CLASS =
  'max-w-60 truncate rounded-[5px] px-1.5 text-[calc(11px*var(--ui-scale))] leading-4 whitespace-nowrap'

interface StepFacts {
  id: string
  name: string
  prefix: string
  mode: StepMode
  by: 'agent' | 'you'
  reviews: string[]
  youReview: boolean
  round: RoundView | undefined
  waiting: WaitingView | undefined
  /** Who does it or will: the round's agent, a pick made ahead, or this task's pin. */
  pick: StepPick | null
  /** 若该步骤指向或运行于远端主机，显示目标主机名。 */
  remoteHost: string | null
  /** 该步骤实际归属的远端主机 ID（用于解析 Agent 名称与打开远端会话）。 */
  stepHostId: string | null
  word: Word | null
  state: TaskView['steps'][number]['state']
  look: StepLook
}

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
function factsOf(view: TaskView, stepId: string, away: boolean, locale?: string): StepFacts {
  const step = view.workflow.steps.find((s) => s.id === stepId)!
  const summary = view.steps.find((s) => s.id === stepId)!
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
function factsOf(view: TaskView, stepId: string, locale?: string): StepFacts {
  const step = view.workflow.steps.find((s) => s.id === stepId)!
  const summary = view.steps.find((s) => s.id === stepId)!
=======
function fallbackStepState(
  view: TaskView,
  round: RoundView | undefined,
  waiting: WaitingView | undefined,
): TaskView['steps'][number]['state'] {
  const breakerTripped = view.status === 'running' && view.circuitBreaker?.tripped != null
  if (waiting && (!round || !LIVE.has(round.state))) {
    if (breakerTripped) return 'needs_you'
    if (waiting.blocked && waiting.blocked.kind !== 'picking') return 'needs_you'
    return 'waiting'
  }
  if (!round) return 'not_reached'
  switch (round.state) {
    case 'queued':
      return breakerTripped ? 'needs_you' : 'waiting'
    case 'starting':
    case 'working':
    case 'picking':
      return round.pausedByCircuitBreaker ||
        round.asking ||
        round.awaitingUser ||
        round.question !== undefined
        ? 'needs_you'
        : 'running'
    case 'reviewing':
    case 'person':
      return 'needs_you'
    case 'stuck':
      return 'error'
    case 'done':
      return 'done'
    case 'stopped':
      return 'not_reached'
  }
}

function factsOf(view: TaskView, stepId: string, locale?: string): StepFacts | null {
  const step = view.workflow.steps.find((s) => s.id === stepId)
  if (!step) return null
  const summary = view.steps.find((s) => s.id === stepId)
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  const round = latestRound(view, stepId)
  const waiting = view.waiting.find((w) => w.stepId === stepId)
  const live = round && round.state !== 'stopped' ? round : undefined
  const state = summary?.state ?? fallbackStepState(view, round, waiting)
  return {
    id: stepId,
    name: stepTitle(view.workflow, stepId),
    prefix: stepPrefixOf(view.workflow, stepId, locale),
    mode: stepModeOf(step),
    by: step.by,
    reviews: step.reviewOf,
    youReview: step.youReview,
    round,
    waiting,
    pick: live?.by ?? waiting?.pick?.by ?? view.pins[stepId] ?? round?.by ?? null,
    remoteHost: stepHostLabel(view, stepId),
    stepHostId: round?.hostId ?? null,
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
    word: stepWord(summary, view),
    state: summary.state,
    look: stepLook(view, summary, away),
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
    word: stepWord(summary, view),
    state: summary.state,
=======
    word: stepWord(summary ?? { id: stepId, state }, view),
    state,
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
  }
}

/** Who does a step, under its name: you, its agent and model, or a pick to come; and a review. */
function whoLine(
  facts: StepFacts,
  hostId: string | null,
  models: { model: string | null; effort: string | null },
  line: ModelLine,
  t: TFunction<['tasks', 'session']>,
): string {
  const effectiveHostId = facts.stepHostId ?? hostId
  const who =
    facts.by === 'you'
      ? t('session:workflow.card.node.yours')
      : facts.pick
        ? pickLine(line, facts.pick, effectiveHostId, { model: models.model, effort: null })
        : t('flow.picksAtStart')
  const parts = [who]
  if (facts.remoteHost) parts.push(facts.remoteHost)
  if (facts.reviews.length > 0 && !facts.pick) parts.push(t('session:workflow.card.node.other'))
  return parts.join(t('separator'))
}

/** Beside a step's state: that you see it, and its round once it was sent back. */
function besideText(
  facts: StepFacts,
  index: number,
  t: TFunction<['tasks', 'session']>,
): [see: string | null, again: string | null] | null {
  const see = facts.youReview
    ? t(index === 0 ? 'session:workflow.card.node.firstSee' : 'session:workflow.card.node.see')
    : null
  const again = facts.round && facts.round.n > 1 ? t('round', { n: facts.round.n }) : null
  return see || again ? [see, again] : null
}

/** The arrows the task took that an edge stands for, by its outcomes. */
function arrowsOf(view: TaskView, edge: Pick<FlowEdgeRef, 'from' | 'outcomes'>) {
  return view.arrows.filter((a) => a.from === edge.from && edge.outcomes.includes(a.outcome))
}

function laneLabelText(
  view: TaskView,
  edge: Pick<FlowEdgeRef, 'from' | 'to' | 'outcomes' | 'back'>,
  t: TFunction<['tasks', 'session']>,
): string | null {
  if (!edge.back && edge.to !== 'end:dropped') return null
  const arrow = arrowsOf(view, edge)[0]
  const name = edge.outcomes.map((o) => outcomeTitle(view.workflow, edge.from, o)).join(t('or'))
  return edge.back
    ? `${name}${t('separator')}${
        arrow && arrow.taken > 0
          ? t('flow.taken', {
              taken: arrow.taken,
              limit: arrow.limit ?? view.workflow.sendBackLimit,
            })
          : t('flow.upTo', { limit: arrow?.limit ?? view.workflow.sendBackLimit })
      }`
    : name
}

const taken = (view: TaskView, edge: FlowEdge) =>
  arrowsOf(view, edge).some((arrow) => arrow.taken > 0)

/** The steps a waiting step still waits on: those leading to it that are not done. */
function waitsOn(view: TaskView, stepId: string): string[] {
  return view.workflow.steps
    .filter((s) => s.outcomes.some((o) => o.to.includes(stepId)) && s.id !== stepId)
    .filter((s) => {
      const state = view.steps.find((x) => x.id === s.id)?.state
      return state === 'running' || state === 'needs_you' || state === 'waiting'
    })
    .map((s) => stepTitle(view.workflow, s.id))
}

/**
 * Where the vertical chart sits in a pane of `size`: at 100% when it fits, else shrunk to fit down
 * to MIN_FIT; its steps centered, the lanes beside them where there is room, and where it is too
 * tall, vertically focused on `focusY` (the active step).
 */
function placement(
  layout: FlowLayout,
  size: { width: number; height: number },
  focusY: number,
): Viewport {
  const zoom = Math.max(
    MIN_FIT,
    Math.min(
      1,
      (size.width - MARGIN * 2) / layout.width,
      (size.height - MARGIN * 2) / layout.height,
    ),
  )
  const width = layout.width * zoom
  const height = layout.height * zoom
  const left = Math.min(...layout.nodes.map((n) => n.x))
  const right = Math.max(...layout.nodes.map((n) => n.x + METRICS.nodeW))
  const spare = size.width - MARGIN - width
  const x =
    spare < MARGIN
      ? (size.width - width) / 2
      : Math.max(MARGIN, Math.min(spare, size.width / 2 - ((left + right) / 2) * zoom))
  const y =
    height <= size.height - MARGIN * 2
      ? (size.height - height) / 2
      : Math.min(MARGIN, Math.max(size.height - MARGIN - height, size.height / 2 - focusY * zoom))
  return { x, y, zoom }
}

type StepNodeData = {
  view: TaskView
  away: boolean
  stepId: string
  index: number
  who: string
  selected: boolean
  onSelect?: (stepId: string) => void
}
type EndNodeData = { end: TaskEnd; reached: boolean }
type SourceNodeData = { source: SourceState; at: 'start' | 'end'; done: boolean }
type EdgeData = { view: TaskView; edge: FlowEdge }

/**
 * The task's workflow as a top-down vertical flowchart on a pan/zoom canvas: each step shows its
 * agent/model, cross-host badge and live state. Clicking selects the step for the right inspector
 * sheet; double-clicking an active/finished step opens its full session.
 */
export function Flowchart(props: ChartProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  )
}

interface ChartProps {
  view: TaskView
  /** The conversation the task came from, which the chart starts at and leads back to. */
  source: SourceState
  /** The step whose details are open; without one, the steps at work are marked. */
  selectedStepId: string | null
  onSelectStep?: (stepId: string) => void
}

function Canvas({ view, source, selectedStepId, onSelectStep }: ChartProps) {
  const { t } = useTranslation(['tasks', 'session'])
  const hostId = hostOfPath(view.projectPath)
  const away = source.kind === 'away'
  const fromSource = view.from !== null
  // A step the user sees says so on its node, so its send-back is not drawn as a loop.
  const drawn = useMemo(
    () => ({
      ...view.workflow,
      steps: view.workflow.steps.map((step) => ({ ...step, youReview: false })),
    }),
    [view.workflow],
  )
  const providersByHost = useAgentProvidersStore((s) => s.byHost)
  const line = useModelLine()
  const providersByHost = useAgentProvidersStore((s) => s.byHost)
  const who = useAgentOptionsStore(
    useShallow((s) =>
      view.workflow.steps.map((step) => {
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
        const facts = factsOf(view, step.id, away)
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
        const facts = factsOf(view, step.id)
=======
        const facts = factsOf(view, step.id)
        if (!facts) return ''
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
        const effectiveHost = facts.stepHostId ?? hostId
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
        const hostProviders = hostProviderStateOf(providersByHost, effectiveHost)?.providers ?? []
        return whoLine(
          facts,
          hostId,
          modelTextOf(s, effectiveHost, facts.pick, hostProviders),
          line,
          t,
        )
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
        return whoLine(facts, hostId, modelTextOf(s, effectiveHost, facts.pick), line, t)
=======
        const providers = providersByHost[effectiveHost ?? '__local__']?.providers
        return whoLine(facts, hostId, modelTextOf(s, effectiveHost, facts.pick, providers), line, t)
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
      }),
    ),
  )
  const laneEdges = useMemo(() => flowLaneEdges(drawn), [drawn])
  const labelEntries = useMemo(
    () =>
      laneEdges.flatMap((edge) => {
        const text = laneLabelText(view, edge, t)
        return text ? [{ id: edge.id, text }] : []
      }),
    [laneEdges, view, t],
  )
  const { labelSizeOf, probe: labelProbe } = useEdgeLabelSizes(labelEntries, EDGE_LABEL_CLASS, {
    fontSize: 11,
    padX: 12,
    height: 16,
    maxWidth: 240,
  })
  const layout = useMemo(() => {
    const steps = layoutFlow(drawn, METRICS, { labelSizeOf })
    return fromSource ? betweenSource(steps, METRICS, PILL_H, PILL_GAP) : steps
  }, [drawn, fromSource, labelSizeOf])
  const atWork = useMemo(
    () =>
      new Set(
        view.steps.flatMap((step) => {
          const look = stepLook(view, step, away)
          return look === 'done' || look === 'ahead' ? [] : [step.id]
        }),
      ),
    [view, away],
  )
  const nodes = useMemo<Node[]>(
    () => [
      ...(layout.source ?? []).map((pill) => ({
        id: `source:${pill.at}`,
        type: 'source',
        position: { x: pill.x - METRICS.nodeW / 2, y: pill.y },
        width: METRICS.nodeW,
        height: PILL_H,
        data: { source, at: pill.at, done: view.status === 'done' } satisfies SourceNodeData,
      })),
      ...layout.nodes.map((n) => ({
        id: n.id,
        type: 'step',
        position: { x: n.x, y: n.y },
        width: METRICS.nodeW,
        height: n.length,
        data: {
          view,
          away,
          stepId: n.id,
          index: view.workflow.steps.findIndex((s) => s.id === n.id),
          who: who[view.workflow.steps.findIndex((s) => s.id === n.id)] ?? '',
          selected: selectedStepId === n.id || (!selectedStepId && atWork.has(n.id)),
          onSelect: onSelectStep,
        } satisfies StepNodeData,
      })),
      ...layout.ends.map((e) => ({
        id: `end:${e.end}`,
        type: 'end',
        position: { x: e.x - METRICS.endSize / 2, y: e.y - METRICS.endSize / 2 },
        width: METRICS.endSize,
        height: METRICS.endSize,
        data: { end: e.end, reached: view.end === e.end } satisfies EndNodeData,
      })),
    ],
    [layout, view, source, away, who, atWork, selectedStepId, onSelectStep],
  )
  // Quiet arrows first, so the path taken is drawn over them.
  const edges = useMemo<Edge[]>(
    () =>
      [...layout.edges]
        .sort((a, b) => Number(taken(view, a)) - Number(taken(view, b)))
        .map((edge) => ({
          id: edge.id,
          source: edge.from,
          target: edge.to,
          type: 'flow',
          data: { view, edge } satisfies EdgeData,
        })),
    [layout, view],
  )
  // The step at work, which a tall chart centers vertically around.
  const focusY = useMemo(() => {
    const lit = view.steps.find(
      (s) => s.state === 'running' || s.state === 'needs_you' || s.state === 'error',
    )
    const node = layout.nodes.find((n) => n.id === (lit ?? view.steps[0])?.id)
    return node ? node.y + node.length / 2 : 0
  }, [view.steps, layout])

  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    let raf = 0
    const read = () => {
      const height = el.clientHeight + hostNoticeRoom()
      setSize((was) =>
        was?.width === el.clientWidth && was.height === height
          ? was
          : { width: el.clientWidth, height },
      )
    }
    read()
    // ResizeObserver 使用 rAF 合并防抖，避免窗口/检查器拖拽时触发高频全图重算。
    const observer = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(read)
    })
    observer.observe(el)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])
  const flow = useReactFlow()
  const focus = useRef(focusY)
  useEffect(() => {
    focus.current = focusY
  }, [focusY])
  const fit = useCallback(() => {
    if (size) void flow.setViewport(placement(layout, size, focus.current))
  }, [flow, layout, size])
  useEffect(fit, [fit])
  useChartMorph(view.id, box, size !== null, (): ChartRect | null => {
    const el = box.current
    if (!el || !size) return null
    const at = placement(layout, size, focusY)
    const rect = el.getBoundingClientRect()
    return {
      left: rect.left + at.x,
      top: rect.top + at.y,
      width: layout.width * at.zoom,
      height: layout.height * at.zoom,
    }
  })

  const handleNodeClick = useCallback(
    (_event: MouseEvent, node: Node) => {
      if (node.type === 'step') onSelectStep?.(node.id)
    },
    [onSelectStep],
  )

  return (
    <div
      ref={box}
      role="group"
      aria-label={view.title}
      className="relative isolate min-h-80 flex-1 origin-top-left overflow-hidden rounded-(--radius-card) bg-(--thread-card) shadow-[inset_0_0_0_var(--border-width)_var(--thread-line)]"
    >
      {labelProbe}
      {size && (
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          defaultViewport={placement(layout, size, focusY)}
          minZoom={0.3}
          maxZoom={1.5}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          panOnScroll
          onNodeClick={onSelectStep ? handleNodeClick : undefined}
          proOptions={{ hideAttribution: true }}
          className="[&_.react-flow__pane]:cursor-grab"
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={16}
            size={1.5}
            color="var(--thread-line-strong)"
          />
          <ZoomControls onFit={fit} />
        </ReactFlow>
      )}
    </div>
  )
}

function ZoomControls({ onFit }: { onFit: () => void }) {
  const { t } = useTranslation('tasks')
  const flow = useReactFlow()
  const button =
    'grid size-7 place-items-center rounded-md text-(--thread-muted) outline-none hover:bg-(--thread-chip) hover:text-(--thread-ink) focus-visible:ring-[1.5px] focus-visible:ring-(--focus)'
  const actions = [
    { label: t('flow.zoomOut'), icon: MinusSignIcon, run: () => void flow.zoomOut() },
    { label: t('flow.zoomIn'), icon: Add01Icon, run: () => void flow.zoomIn() },
    { label: t('flow.fit'), icon: ArrowExpand01Icon, run: onFit },
  ]
  return (
    <Panel
      position="bottom-left"
      className="flex items-center gap-0.5 rounded-lg bg-(--thread-card) p-0.5 shadow-(--thread-card-shadow)"
    >
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          aria-label={action.label}
          title={action.label}
          className={button}
          onClick={action.run}
        >
          <Glyph icon={action.icon} size={14} />
        </button>
      ))}
    </Panel>
  )
}

/** Mixed with the canvas instead of transparent, so an arrow's head and line do not add up. */
const LINE = 'stroke-[color-mix(in_srgb,var(--thread-ink)_24%,var(--thread-card))]!'

const FlowArrow = memo(function FlowArrow({ data }: EdgeProps) {
  const { view, edge } = data as EdgeData
  const { t } = useTranslation('tasks')
  const arrow = arrowsOf(view, edge)[0]
  const limit = arrow?.limit ?? view.workflow.sendBackLimit
  // An arrow to the early end runs above the steps like one back, so it is dashed as they are.
  const dashed = edge.back || edge.to === 'end:dropped'
  // Which way it went is told by the steps; a way back stands out once it is used up.
  const spent = edge.back && !!arrow && arrow.taken >= limit
  const tone = spent ? 'stroke-warning!' : LINE
  // Its head stays clear of the ring around a step that is picked.
  const { points, dot } = edge.join
    ? intoJoin(edge.points)
    : { points: stopShort(edge.points, 2), dot: null }
  // Only the lanes are named; a forward arrow's gap is too short for words.
  const lane = edge.back || (edge.to === 'end:dropped' && edge.points.length > 4)
  const text = lane ? laneLabelText(view, edge, t) : null
  const [x, y] = edge.label
  return (
    <>
      <BaseEdge
        path={pathOf(points, 8)}
        className={cn(
          tone,
          // React Flow's own stylesheet is unlayered and would win over plain utilities.
          '[stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.3]!',
          dashed && '[stroke-dasharray:4_4]',
        )}
      />
      {!edge.join && (
        <path
          d={headOf(points)}
          className={cn(
            tone,
            'fill-none [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.3]',
          )}
        />
      )}
      {dot && (
        <circle
          cx={dot[0]}
          cy={dot[1]}
          r={3.5}
          className="fill-[color-mix(in_srgb,var(--thread-ink)_24%,var(--thread-card))]"
        />
      )}
      {text && (
        <EdgeLabelRenderer>
          <span
            className={cn(
              'pointer-events-none absolute',
              EDGE_LABEL_CLASS,
              spent ? 'bg-warning-tint text-warning' : 'bg-(--thread-card) text-(--thread-muted)',
            )}
            style={{ transform: `translate(${x}px, ${y}px) translate(-50%, -50%)` }}
          >
            {text}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  )
})

const EndNode = memo(function EndNode({ data }: NodeProps) {
  const { end, reached } = data as EndNodeData
  const { t } = useTranslation('tasks')
  return (
    <div className="relative flex size-full flex-col items-center">
      <Handle type="target" position={Position.Top} isConnectable={false} className="invisible!" />
      <span
        className={cn(
          'grid size-full place-items-center rounded-full bg-(--thread-card) shadow-(--thread-card-shadow)',
          reached
            ? end === 'done'
              ? 'text-(--thread-done)'
              : 'text-(--shell-faint)'
            : 'text-(--thread-faint)',
        )}
      >
        {end === 'done' ? (
          <Glyph icon={Tick02Icon} size={13} />
        ) : (
          <span className="size-2 rounded-[2px] bg-current" />
        )}
      </span>
      <span className="absolute top-[calc(100%+5px)] text-[calc(11px*var(--ui-scale))] whitespace-nowrap text-(--thread-muted)">
        {t(`flow.end.${end}`)}
      </span>
    </div>
  )
})

/** The conversation the task came from, where its result goes back to. */
const SourceNode = memo(function SourceNode({ data }: NodeProps) {
  const { source, at, done } = data as SourceNodeData
  const { t } = useTranslation('tasks')
  const session = 'session' in source ? source.session : undefined
  const word =
    at === 'start'
      ? 'return.pill.starts'
      : done && source.kind === 'here'
        ? 'return.pill.got'
        : 'return.pill.takes'
  return (
    <div className="flex size-full justify-center">
      <Handle type="target" position={Position.Top} isConnectable={false} className="invisible!" />
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="invisible!"
      />
      <SourcePill session={session} dim={source.kind !== 'here'}>
        <span className="truncate font-medium">
          {session
            ? sessionTitle(session)
            : t(source.kind === 'missing' ? 'return.pill.none' : 'return.source')}
        </span>
        <span className="shrink-0 text-small text-(--thread-muted)">{t(word)}</span>
      </SourcePill>
    </div>
  )
})

function SourcePill({
  session,
  dim,
  children,
}: {
  session: SessionSummary | undefined
  dim: boolean
  children: ReactNode
}) {
  const className = cn(
    'flex h-full max-w-full items-center gap-1.75 rounded-full bg-surface pr-3.25 pl-2.75 text-control shadow-(--thread-card-shadow)',
    dim ? 'text-(--thread-muted)' : 'text-(--thread-ink)',
  )
  if (!session) return <span className={className}>{children}</span>
  return (
    <button
      type="button"
      title={sessionTitle(session)}
      className={cn(
        className,
        'pointer-events-auto cursor-pointer outline-none hover:shadow-(--shell-card-shadow-hover) focus-visible:ring-[1.5px] focus-visible:ring-(--focus)',
      )}
      onClick={() => openSession(session.id, session.projectPath)}
    >
      <AgentMark
        agent={session.agentId}
        size={14}
        hostId={hostOfSession(session)}
        className={cn('shrink-0', dim && 'opacity-50 grayscale')}
      />
      {children}
    </button>
  )
}

const StepNode = memo(function StepNode({ data }: NodeProps) {
  const { view, away, stepId, index, who, selected, onSelect } = data as StepNodeData
  const { i18n } = useTranslation('tasks')
  const facts = factsOf(view, stepId, i18n.language)
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} className="invisible!" />
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="invisible!"
      />
<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
      <StepCard
        view={view}
        facts={factsOf(view, stepId, away, i18n.language)}
        index={index}
        who={who}
        selected={selected}
        onSelect={onSelect}
      />
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
      <StepCard
        view={view}
        facts={factsOf(view, stepId, i18n.language)}
        index={index}
        who={who}
        selected={selected}
        onSelect={onSelect}
      />
=======
      {facts && (
        <StepCard
          view={view}
          facts={facts}
          index={index}
          who={who}
          selected={selected}
          onSelect={onSelect}
        />
      )}
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9
    </>
  )
})

/** Who does a step on its card: its agent's mark, Auto's spark or you. */
function WhoMark({ facts, hostId }: { facts: StepFacts; hostId: string | null }) {
  return (
    <span
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-[7px] bg-(--thread-chip)',
        facts.look === 'ahead' && 'text-(--thread-muted) *:opacity-45 *:grayscale',
      )}
    >
      {facts.by === 'you' ? (
        <Glyph icon={UserIcon} size={13} />
      ) : facts.pick ? (
        <AgentMark agent={facts.pick.agentId} size={13} hostId={hostId} />
      ) : (
        <Glyph icon={SparklesIcon} size={13} className="text-(--agent-violet)" />
      )}
    </span>
  )
}

function StepCard({
  view,
  facts,
  index,
  who,
  selected,
  onSelect,
}: {
  view: TaskView
  facts: StepFacts
  index: number
  who: string
  selected: boolean
  onSelect?: (stepId: string) => void
}) {
  const { t } = useTranslation(['tasks', 'session'])
  const [pinning, setPinning] = useState(false)
  const hostId = facts.stepHostId ?? hostOfPath(view.projectPath)
  const models = useModelText(hostId, facts.pick)
  const sessionId = facts.round?.sessionId
  const session = useSessionsStore((s) => (sessionId ? s.byId[sessionId] : undefined))
  const canOpenSession = Boolean(session || (sessionId && facts.round?.hostId))
  const live = view.rounds.some((r) => r.stepId === facts.id && LIVE.has(r.state))
  const canPin =
    !onSelect && !canOpenSession && view.status === 'running' && facts.by === 'agent' && !live
  const round = facts.round
  const picked =
    facts.by === 'you'
      ? t('flow.yourCall')
      : round
        ? pickedByText(round.pickedBy, view)
        : facts.waiting?.pick
          ? pickedByText(facts.waiting.pick.pickedBy, view)
          : whoPicksText(view, facts.id)
  const on = facts.state === 'waiting' ? waitsOn(view, facts.id) : []
  const now =
    facts.state === 'waiting'
      ? on.length > 0
        ? t('flow.waitingOn', { steps: on.join(t('and')) })
        : null
      : round?.outcome
        ? t('flow.reported', { outcome: outcomeTitle(view.workflow, facts.id, round.outcome) })
        : facts.reviews.length > 0
          ? t('flow.reviews', {
              steps: facts.reviews.map((id) => stepTitle(view.workflow, id)).join(t('and')),
            })
          : null
  const [see, again] = besideText(facts, index, t) ?? [null, null]
  const reason = pickReason(round) ?? pickReason(facts.waiting?.pick)
  const action = canOpenSession
    ? t('asking.open')
    : canPin
      ? view.pins[facts.id]
        ? t('pin.change')
        : t('pin.open')
      : null
  const title = [
    facts.name,
    facts.pick ? pickLine(WHOLE_MODEL_LINE, facts.pick, hostId, models) : who,
    facts.remoteHost ? t('flow.onHost', { host: facts.remoteHost }) : null,
    picked,
    now,
    reason ? t('timeline.why', { reason }) : null,
    action,
  ]
    .filter(Boolean)
    .join('\n')
  const className = cn(
    // 显式开启 pointer-events-auto，避免 @xyflow/react 在不可拖拽/不可框选时于外层 NodeWrapper 注入 pointer-events: none 阻断点击与悬停（#4224）。
    'pointer-events-auto relative flex size-full gap-2.25 rounded-(--radius-card) bg-surface p-3 text-left text-control shadow-(--thread-card-shadow) outline-none transition-shadow',
    (onSelect || action) &&
      'cursor-pointer hover:shadow-(--shell-card-shadow-hover) focus-visible:ring-[1.5px] focus-visible:ring-(--focus)',
    facts.state === 'waiting' &&
      'bg-transparent shadow-none outline-1 -outline-offset-1 outline-(--thread-line-strong) outline-dashed',
    (selected || pinning) &&
      'shadow-[0_0_0_2px_var(--control-on)] hover:shadow-[0_0_0_2px_var(--control-on)]',
  )
  const body = (
    <>
      <WhoMark facts={facts} hostId={hostId} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex h-5.5 min-w-0 items-center gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 truncate font-medium',
              facts.look === 'ahead' ? 'text-(--thread-muted)' : 'text-(--thread-ink)',
            )}
          >
            {facts.prefix || facts.name}
          </span>
          {facts.mode !== 'auto' && (
            <span className="shrink-0 rounded-full bg-(--thread-chip) px-1.5 py-0.5 text-[calc(10px*var(--ui-scale))] font-medium text-(--thread-muted)">
              {t(
                facts.mode === 'input'
                  ? 'editor.modeInput'
                  : facts.mode === 'collab'
                    ? 'editor.modeCollab'
                    : 'editor.modeReview',
              )}
            </span>
          )}
          {facts.remoteHost && (
            <span className="inline-flex max-w-24 shrink-0 items-center gap-1 rounded-md bg-(--thread-chip) px-1.5 py-0.5 text-[calc(10px*var(--ui-scale))] font-medium text-(--thread-text)">
              <Glyph icon={ComputerIcon} size={10} className="shrink-0" />
              <span className="truncate">{facts.remoteHost}</span>
            </span>
          )}
        </span>
        <span className="truncate text-small leading-[calc(18px*var(--ui-scale))] text-(--thread-muted)">
          {who}
        </span>
        <span className="mt-1 flex h-5 min-w-0 items-center gap-1.5">
          <StateChip facts={facts} />
          {(see || again) && (
            <span className="min-w-0 truncate text-caption text-(--thread-muted)">
              {see}
              {see && again && t('separator')}
              {again}
            </span>
          )}
        </span>
      </span>
    </>
  )
  if (onSelect) {
    return (
      <button
        type="button"
        title={title}
        onClick={(event) => {
          event.stopPropagation()
          onSelect(facts.id)
        }}
        onDoubleClick={(event) => {
          event.stopPropagation()
          if (canOpenSession && sessionId) {
            openStepSession(sessionId, view.projectPath, round?.hostId, round?.projectPath)
          }
        }}
        className={className}
      >
        {body}
      </button>
    )
  }
  if (canOpenSession && sessionId) {
    return (
      <button
        type="button"
        title={title}
        onClick={() =>
          openStepSession(sessionId, view.projectPath, round?.hostId, round?.projectPath)
        }
        className={className}
      >
        {body}
      </button>
    )
  }
  if (canPin) {
    return (
      <Popover open={pinning} onOpenChange={setPinning}>
        <PopoverTrigger render={<button type="button" title={title} className={className} />}>
          {body}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto max-w-[min(32rem*var(--ui-scale),90vw)]">
          <span className="px-0.5 text-small font-medium text-(--thread-ink)">{facts.name}</span>
          <PinEditor view={view} stepId={facts.id} onDone={() => setPinning(false)} />
        </PopoverContent>
      </Popover>
    )
  }
  return (
    <div title={title} className={className}>
      {body}
    </div>
  )
}

/** A step's state in a small chip: done and running with their time, the rest in a word. */
function StateChip({ facts }: { facts: StepFacts }) {
  const { t } = useTranslation('tasks')
  const now = useNow()
  const { look, round } = facts
  const took = round?.startedAt != null ? (round.endedAt ?? now) - round.startedAt : null
  const words = (): string => {
    switch (look) {
      case 'done':
        return took === null ? t('state.done') : runningFor(took)
      case 'now':
        return took === null || took < MINUTE ? t('return.step.fresh') : runningFor(took)
      case 'unseen':
        return t('return.step.unseen')
      case 'cut':
        return t('return.step.here')
      case 'ahead':
        return t(facts.state === 'waiting' ? 'state.waiting' : 'flow.notStarted')
      default:
        return facts.word ? t(`state.${facts.word}`) : t('flow.notStarted')
    }
  }
  return (
    <span
      className={cn(
        'inline-flex h-5 min-w-0 items-center gap-1.25 rounded-[5px] px-1.75 text-[calc(11px*var(--ui-scale))] tabular-nums',
        look === 'ahead' ? 'font-normal' : 'font-semibold',
        look === 'done'
          ? 'bg-success-tint text-success'
          : look === 'wait'
            ? 'bg-[color-mix(in_srgb,var(--attention-dot)_12%,transparent)] text-attention'
            : look === 'stuck'
              ? 'bg-danger-tint text-danger'
              : 'bg-(--bg-subtle) text-(--thread-quiet)',
      )}
    >
      {look === 'now' && <TurnDots phase="working" className="size-2.75" />}
      {look === 'done' && <Glyph icon={Tick02Icon} size={12} />}
      <span className="truncate">{words()}</span>
    </span>
  )
}

const NODE_TYPES = { step: StepNode, end: EndNode, source: SourceNode }
const EDGE_TYPES = { flow: FlowArrow }

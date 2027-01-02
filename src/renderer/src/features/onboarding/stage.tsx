// The sea fills the stage. Only the foreground artwork scales with the 720 x 776 board.

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AppleIcon,
  ArrowUp02Icon,
  BrowserIcon,
  Folder01Icon,
  GithubIcon,
  GoogleIcon,
  LaptopIcon,
  Link01Icon,
  SecurityCheckIcon,
  SmartPhone01Icon,
  SquareLock02Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { AgentStatus } from '@shared/agent-host'
import type { AgentId } from '@shared/thread'
import { ACCOUNT_URL, WEB_APP_URL } from '@shared/yuyu/brand'
import { canShare, HOSTED_WEB_APP } from '@shared/yuyu/features'
import arriveDay from '@renderer/assets/onboarding/arrive-day.webp'
import arriveNight from '@renderer/assets/onboarding/arrive-night.webp'
import calmDay from '@renderer/assets/onboarding/calm-day.webp'
import calmNight from '@renderer/assets/onboarding/calm-night.webp'
import fleetDay from '@renderer/assets/onboarding/fleet-day.webp'
import fleetNight from '@renderer/assets/onboarding/fleet-night.webp'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentTile } from '@renderer/components/agents/agent-mark'
import { BrandFox as BrandMark } from '@renderer/components/brand'
import { useThisComputerName } from '@renderer/features/account/use-account'
import { useSharingStore } from '@renderer/stores/sharing'

const BOARD = { width: 720, height: 776 }
const scenes = {
  arrive: [arriveDay, arriveNight],
  fleet: [fleetDay, fleetNight],
  calm: [calmDay, calmNight],
}

function Board({
  scene = 'calm',
  greeting,
  children,
}: {
  scene?: keyof typeof scenes
  greeting?: string
  children: ReactNode
}) {
  const [day, night] = scenes[scene]
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const board = ref.current
    const stage = board?.parentElement
    if (!board || !stage) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      board.style.setProperty(
        '--board-scale',
        String(Math.min(width / BOARD.width, height / BOARD.height)),
      )
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])
  return (
    <>
      <div className="kob-sea" data-scene={scene}>
        <img className="dark:hidden" src={day} alt="" draggable={false} />
        <img className="hidden dark:block" src={night} alt="" draggable={false} />
        {greeting && <span className="kob-bubble">{greeting}</span>}
      </div>
      <div ref={ref} className="kob-board">
        {children}
      </div>
    </>
  )
}

const at = (left: number, top: number, extra?: CSSProperties): CSSProperties => ({
  left,
  top,
  ...extra,
})

function Chip({
  agent,
  left,
  top,
  turn,
}: {
  agent: AgentId
  left: number
  top: number
  turn: number
}) {
  return (
    <span className="kob-chip" style={at(left, top, { rotate: `${turn}deg` })}>
      <AgentTile agent={agent} size={30} />
    </span>
  )
}

export function WelcomeStage() {
  const { t } = useTranslation('onboarding')
  return (
    <Board scene="arrive" greeting={t('welcome.hello')}>
      <Chip agent="claude-code" left={92} top={128} turn={-8} />
      <Chip agent="gemini" left={226} top={58} turn={6} />
      <Chip agent="copilot" left={620} top={86} turn={-5} />
      <Chip agent="codex" left={536} top={170} turn={6} />
      <Chip agent="opencode" left={46} top={296} turn={5} />
    </Board>
  )
}

export function NoAgentsStage() {
  const { t } = useTranslation('onboarding')
  return (
    <Board scene="fleet">
      <div className="kob-stage-cap" style={at(0, 66)}>
        <b>{t('stage.noModels')}</b>
        <span>{t('stage.noModelsHint')}</span>
      </div>
      <Chip agent="claude-code" left={166} top={226} turn={-6} />
      <Chip agent="codex" left={294} top={186} turn={6} />
      <Chip agent="opencode" left={422} top={214} turn={-4} />
      <Chip agent="gemini" left={542} top={176} turn={8} />
    </Board>
  )
}

/** A line of words drawn as a bar: the pictures show a page's shape, never words to click. */
function Line({ width, strong }: { width: number; strong?: boolean }) {
  return <span className="kob-line" data-strong={strong ? '' : undefined} style={{ width }} />
}

const MENU_LINES = [96, 74, 86, 64]

/** New session with its agent menu open on the agents found, drawn as a picture. */
export function AgentsStage({ agents }: { agents: AgentStatus[] }) {
  const shown = agents.slice(0, MENU_LINES.length)
  return (
    <Board>
      <div
        className="kob-pic kob-pic--session"
        style={at(120, 262, { width: 480, rotate: '-2deg' })}
      >
        <div className="kob-pic__greet">
          <BrandMark className="size-7" />
          <Line width={180} strong />
        </div>
        <div className="kob-pic__box">
          <Line width={230} />
          <div className="kob-pic__tray">
            <span className="kob-pic__chip">
              <Icon icon={Folder01Icon} size={13} />
              <Line width={40} />
            </span>
            {shown[0] && (
              <span className="kob-pic__chip" data-on="">
                <AgentTile agent={shown[0].id} size={15} />
                <Line width={52} />
              </span>
            )}
            <span className="grow" />
            <span className="kob-pic__send">
              <Icon icon={ArrowUp02Icon} size={13} />
            </span>
          </div>
        </div>
      </div>
      {shown.length > 0 && (
        <div className="kob-pic kob-pic--menu" style={at(244, 440, { width: 250, rotate: '3deg' })}>
          {shown.map((agent, i) => (
            <div key={agent.id} className="kob-pic__row" data-on={i === 0 ? '' : undefined}>
              <AgentTile agent={agent.id} size={18} />
              <Line width={MENU_LINES[i]} strong={i === 0} />
              {i === 0 && (
                <span className="kob-pic__tick">
                  <Icon icon={Tick02Icon} size={14} />
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </Board>
  )
}

const WAYS = [GithubIcon, GoogleIcon, AppleIcon]
const DEVICES = [
  [LaptopIcon, 116],
  [SmartPhone01Icon, 92],
  [BrowserIcon, 104],
] as const

/** The website's page the browser shows while signing in, drawn as a picture. */
export function BrowserStage({ page }: { page: 'sign-in' | 'confirm' | 'devices' }) {
  return (
    <Board>
      <div
        className="kob-pic kob-pic--browser"
        style={{ left: 160, bottom: 118, width: 400, rotate: '-3deg' }}
      >
        <div className="kob-pic__bar">
          <i />
          <i />
          <i />
          <span className="kob-pic__url">
            <Icon icon={SquareLock02Icon} size={11} />
            {new URL(ACCOUNT_URL).host}
          </span>
        </div>
        <div className="kob-pic__page">
          <BrandMark className="kob-pic__logo" />
          <Line width={164} strong />
          <Line width={214} />
          {page === 'sign-in' && (
            <>
              <span className="kob-pic__field">
                <Line width={110} />
              </span>
              <span className="kob-pic__primary" />
              <span className="kob-pic__ways">
                {WAYS.map((icon, i) => (
                  <span key={i} className="kob-pic__way">
                    <Icon icon={icon} size={16} />
                  </span>
                ))}
              </span>
            </>
          )}
          {page === 'confirm' && (
            <>
              <span className="kob-pic__device" data-alone="">
                <span className="kob-pic__tile">
                  <Icon icon={LaptopIcon} size={16} />
                </span>
                <Line width={120} strong />
              </span>
              <span className="kob-pic__primary">
                <Icon icon={Tick02Icon} size={16} />
              </span>
            </>
          )}
          {page === 'devices' && (
            <>
              <span className="kob-pic__list">
                {DEVICES.map(([icon, width], i) => (
                  <span key={i} className="kob-pic__device">
                    <span className="kob-pic__tile">
                      <Icon icon={icon} size={15} />
                    </span>
                    <Line width={width} />
                    <span className="kob-pic__pill" />
                  </span>
                ))}
              </span>
              <span className="kob-pic__primary" />
            </>
          )}
        </div>
      </div>
    </Board>
  )
}

function Node({
  left,
  top,
  width,
  icon,
  name,
  hint,
  big,
  trail,
}: {
  left: number
  top: number
  width: number
  icon: Parameters<typeof Icon>[0]['icon']
  name: string
  hint: string
  big?: boolean
  trail?: ReactNode
}) {
  return (
    <div className="kob-node" data-big={big ? '' : undefined} style={at(left, top, { width })}>
      <span className="kob-gt" data-tint="ink" data-size="lg">
        <Icon icon={icon} size={big ? 20 : 18} />
      </span>
      <span className="grow">
        <b>{name}</b>
        <small>{hint}</small>
      </span>
      {trail}
    </div>
  )
}

/** Signed in: the phone, the web app and shared pages reach this computer through Kettu cloud. */
export function CloudDiagram({ signedIn }: { signedIn: string }) {
  const { t } = useTranslation('onboarding')
  const computer = useThisComputerName()
  const shares = useSharingStore((s) => canShare(s.status?.kettu))
  const phoneX = HOSTED_WEB_APP ? 128 : shares ? 222 : BOARD.width / 2
  const pageX = BOARD.width - phoneX
  const width = HOSTED_WEB_APP ? 196 : 236
  return (
    <Board>
      <svg className="kob-wires" viewBox={`0 0 ${BOARD.width} ${BOARD.height}`} aria-hidden>
        {!shares && !HOSTED_WEB_APP ? (
          <path d="M360 222 L360 340" />
        ) : (
          <path d={`M${phoneX} 222 C${phoneX} 290 330 282 330 340`} />
        )}
        {HOSTED_WEB_APP && <path d="M360 222 L360 340" />}
        {shares && <path d={`M${pageX} 222 C${pageX} 290 390 282 390 340`} />}
        <path d="M360 392 L360 502" />
      </svg>
      <Node
        left={phoneX - width / 2}
        top={162}
        width={width}
        icon={SmartPhone01Icon}
        name={t('stage.phone')}
        hint={t('stage.phoneHint')}
      />
      {HOSTED_WEB_APP && (
        <Node
          left={262}
          top={162}
          width={196}
          icon={BrowserIcon}
          name={t('stage.browser')}
          hint={new URL(WEB_APP_URL).host}
        />
      )}
      {shares && (
        <Node
          left={pageX - width / 2}
          top={162}
          width={width}
          icon={Link01Icon}
          name={t('stage.page')}
          hint={t('stage.pageHint')}
        />
      )}
      <div className="kob-relay" style={at(242, 340, { width: 236 })}>
        <BrandMark className="size-[30px]" />
        <span>
          <b>{t('stage.cloud')}</b>
          <small>{t('stage.connected')}</small>
        </span>
      </div>
      <span className="kob-tag" style={at(374, 434)}>
        <Icon icon={SquareLock02Icon} size={12} />
        {t('stage.encrypted')}
      </span>
      <Node
        left={200}
        top={502}
        width={320}
        big
        icon={LaptopIcon}
        name={computer}
        hint={t('stage.thisComputerHint')}
        trail={<span className="kob-who">{signedIn.slice(0, 1).toUpperCase()}</span>}
      />
      <div className="kob-cap" style={at(BOARD.width / 2, 688)}>
        <Icon icon={SecurityCheckIcon} size={13} />
        {t('stage.caption')}
      </div>
    </Board>
  )
}

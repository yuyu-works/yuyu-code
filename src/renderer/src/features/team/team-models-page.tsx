import { useEffect, useRef, useState } from 'react'
import { setBeatInterval, clearBeat } from '@renderer/lib/beat'
import { parseBypassSubnet } from '@shared/proxy-bypass'
import { CpuIcon } from '@hugeicons/core-free-icons'
import type {
  ModelAddress,
  ModelMember,
  ModelPolicy,
  OriginCheck,
  TeamSummary,
  TeamTaskFailure,
} from '@shared/teams'
import { useTeamDetail, useTeamsStore } from '@renderer/stores/teams'
import { hostAt } from '@renderer/lib/host'
import { ask } from './tasks/client'
import { useConfirmDialog } from './confirm-dialog'
import { TeamUpdateNotice } from './team-connection'
import { useTeamWorkspaceText } from './team-i18n'
import { Button, TeamCard, TeamLine, TeamPageLayout, TeamQuiet, SetInput, Head } from './team-parts'

function address(value: string) {
  if (!URL.canParse(value)) return ''
  const url = new URL(value)
  return url.protocol === 'https:' ? url.origin : ''
}
// Model networks have no port, brackets or host bits. Compare parsed addresses so
// different spellings of the same IPv6 network count as a duplicate.
function invalidNetworks(cidrs: string[]) {
  if (cidrs.length > 32) return true
  const seen = new Set<string>()
  for (const cidr of cidrs) {
    const network = parseBypassSubnet(cidr)
    if (!network || network.port || cidr.startsWith('[')) return true
    const { groups, bits } = network
    if (
      groups.some((group, i) => {
        const prefix = Math.min(16, Math.max(0, bits - i * 16))
        return (group & (0xffff >>> prefix)) !== 0
      })
    )
      return true
    const key = groups.join(':') + '/' + bits
    if (seen.has(key)) return true
    seen.add(key)
  }
  return false
}

function same(left?: ModelAddress, right?: ModelAddress) {
  return (
    left?.origin === right?.origin &&
    [...(left?.cidrs ?? [])].sort().join() === [...(right?.cidrs ?? [])].sort().join()
  )
}
function differences(a: ModelAddress[], b: ModelAddress[]) {
  return [...new Set([...a, ...b].map((row) => row.origin))].filter(
    (origin) =>
      !same(
        a.find((row) => row.origin === origin),
        b.find((row) => row.origin === origin),
      ),
  )
}

export default function TeamModelsPage({ teamId }: { teamId: string }) {
  const { t } = useTeamWorkspaceText()
  const loaded = useTeamsStore((s) => s.loaded)
  const team = useTeamDetail(teamId)?.summary
  if (!team || team.myDeviceStatus === 'removed' || team.connection === 'signed-out')
    return (
      <TeamPageLayout glyph={CpuIcon} title={t('teamWorkspace.models.title')}>
        <TeamCard>
          <TeamQuiet
            text={t(
              !loaded
                ? 'teamWorkspace.models.loading'
                : team?.connection === 'signed-out'
                  ? 'teamWorkspace.models.expired'
                  : 'teamWorkspace.models.denied',
            )}
          />
        </TeamCard>
      </TeamPageLayout>
    )
  return (
    <List
      key={JSON.stringify([teamId, team.instanceId, team.myAccountId, team.myRole])}
      team={team}
    />
  )
}

function List({ team }: { team: TeamSummary }) {
  const { t } = useTeamWorkspaceText(!team.company)
  const { teamId, myAccountId } = team
  const { dialog, confirm } = useConfirmDialog()
  const manage = team.myRole === 'owner' || team.myRole === 'admin'
  const offline = team.connection === 'offline'
  const [policy, setPolicy] = useState<ModelPolicy>()
  const [edit, setEdit] = useState<ModelAddress>()
  // Keep the version the member actually edited, even if reconnecting refreshes the visible list.
  const [base, setBase] = useState<ModelPolicy>()
  const [draft, setDraft] = useState<ModelAddress[]>()
  const [failure, setFailure] = useState<TeamTaskFailure>()
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const pending = useRef(false)
  const awaiting = useRef(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const uncertain = useRef<ModelAddress[] | undefined>(undefined)
  const [reload, setReload] = useState(0)
  const rows = policy?.modelOrigins ?? []
  const diff = draft ? differences(rows, draft) : []
  const locked = offline || busy || seconds > 0
  const denied = [
    'not_allowed',
    'device_not_allowed',
    'not_found',
    'no_access',
    'account_changed',
  ].includes(failure?.code ?? '')
  const expired = failure?.code === 'signed_out' || failure?.code === 'reauth_required'
  const reread = () => setReload((n) => n + 1)
  useEffect(() => {
    if (offline) return
    if (pending.current) {
      awaiting.current = true
      return
    }
    let live = true
    setBusy(true)
    void ask((client) => client.modelPolicy({ teamId, myAccountId })).then((result) => {
      if (!live) return
      setBusy(false)
      if (!result.ok) {
        setFailure(result)
        return
      }
      setFailure(undefined)
      setPolicy(result.data)
      if (uncertain.current) {
        if (!differences(uncertain.current, result.data.modelOrigins).length) {
          setDraft(undefined)
          setEdit(undefined)
          setSaved(true)
        }
        uncertain.current = undefined
        setUnconfirmed(false)
      }
    })
    return () => {
      live = false
      setBusy(false)
    }
  }, [teamId, myAccountId, offline, reload])
  useEffect(() => {
    if (!failure?.retryAfterMs) return
    const until = Date.now() + failure.retryAfterMs
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
      setSeconds(left)
      if (!left) clearBeat(timer)
    }
    const timer = setBeatInterval(tick, 1000)
    tick()
    return () => {
      clearBeat(timer)
      setSeconds(0)
    }
  }, [failure])
  async function save(modelOrigins: ModelAddress[], version = policy?.policyVersion) {
    if (!policy || version === undefined || pending.current || locked || !manage) return
    pending.current = true
    setBusy(true)
    setSaved(false)
    const result = await ask((client) =>
      client.modelPolicy({
        teamId,
        myAccountId,
        replace: { modelOrigins, policyVersion: version },
      }),
    )
    pending.current = false
    if (awaiting.current) {
      awaiting.current = false
      reread()
    }
    setBusy(false)
    if (!result.ok) {
      setFailure(result)
      if (['offline', 'service'].includes(result.code)) {
        uncertain.current = modelOrigins
        setUnconfirmed(true)
        setDraft(modelOrigins)
      }

      return
    }
    setPolicy(result.data)
    setFailure(undefined)
    setDraft(result.data.conflict ? modelOrigins : undefined)
    setEdit(undefined)
    setSaved(!result.data.conflict)
  }
  const error = expired
    ? 'expired'
    : denied
      ? 'denied'
      : offline
        ? 'offline'
        : failure?.code === 'too_many_requests'
          ? seconds
            ? 'limited'
            : 'wait'
          : failure?.code === 'invalid_input'
            ? 'invalid'
            : failure?.code === 'unsupported'
              ? 'unsupported'
              : failure && draft
                ? 'unsure'
                : failure?.code === 'offline'
                  ? 'offline'
                  : failure
                    ? 'failed'
                    : null
  const open = (item: ModelAddress) => {
    setBase(policy)
    setEdit(item)
    setSaved(false)
    setFailure(undefined)
  }
  const cancel = () => {
    uncertain.current = undefined
    setDraft(undefined)
    setEdit(undefined)
    setFailure(undefined)
  }
  const networks = (row?: ModelAddress) =>
    row
      ? row.cidrs?.join(', ') || t('teamWorkspace.models.public')
      : t('teamWorkspace.models.absent')
  return (
    <TeamPageLayout
      glyph={CpuIcon}
      title={team.name + ' · ' + t('teamWorkspace.models.title')}
      state={saved ? t('teamWorkspace.models.saved') : undefined}
    >
      {dialog}
      {team.updateRequired && <TeamUpdateNotice />}
      {!team.updateRequired && error && (
        <TeamCard>
          <TeamQuiet
            text={<span role="alert">{t(`teamWorkspace.models.${error}`, { seconds })}</span>}
          >
            {!offline && error !== 'invalid' && (
              <Button size="sm" variant="secondary" disabled={locked} onClick={reread}>
                {t('teamWorkspace.models.retry')}
              </Button>
            )}
          </TeamQuiet>
        </TeamCard>
      )}
      {!policy && !error && (
        <TeamCard>
          <TeamQuiet text={<span role="status">{t('teamWorkspace.models.loading')}</span>} />
        </TeamCard>
      )}
      {policy && !denied && !expired && (
        <>
          <Head title={t('teamWorkspace.models.title')} />
          <TeamCard>
            <TeamQuiet text={t('teamWorkspace.models.intro')} />
            {!manage && <TeamQuiet text={t('teamWorkspace.models.readOnly')} />}
            {rows.map((row) => (
              <TeamLine
                key={row.origin}
                title={<span className="yy-team-mono">{row.origin}</span>}
                note={networks(row)}
              >
                {manage && !edit && !draft && (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={locked}
                      onClick={() => open(row)}
                    >
                      {t('teamWorkspace.models.edit')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={locked}
                      onClick={() =>
                        confirm({
                          title: t('teamWorkspace.models.removeTitle', { origin: row.origin }),
                          body: t('teamWorkspace.models.removeBody'),
                          action: t('teamWorkspace.models.remove'),
                          destructive: true,
                          run: () => void save(rows.filter((item) => item !== row)),
                        })
                      }
                    >
                      {t('teamWorkspace.models.remove')}
                    </Button>
                  </>
                )}
              </TeamLine>
            ))}
            {(!rows.length || (manage && !edit && !draft)) && (
              <TeamQuiet
                text={
                  !rows.length
                    ? t('teamWorkspace.models.none')
                    : rows.length >= 32
                      ? t('teamWorkspace.models.full')
                      : ''
                }
              >
                {manage && !edit && !draft && (
                  <Button
                    size="sm"
                    disabled={locked || rows.length >= 32}
                    onClick={() => open({ origin: '' })}
                  >
                    {t(rows.length ? 'teamWorkspace.models.add' : 'teamWorkspace.models.first')}
                  </Button>
                )}
              </TeamQuiet>
            )}
          </TeamCard>
          {draft ? (
            <TeamCard>
              {!unconfirmed && (
                <TeamLine
                  title={t(
                    diff.length ? 'teamWorkspace.models.conflict' : 'teamWorkspace.models.saved',
                  )}
                />
              )}
              {diff.map((origin) => (
                <TeamLine
                  key={origin}
                  title={<span className="yy-team-mono">{origin}</span>}
                  note={
                    <>
                      {t('teamWorkspace.models.server')} ·{' '}
                      {networks(rows.find((r) => r.origin === origin))}
                      <br />
                      {t('teamWorkspace.models.draft')} ·{' '}
                      {networks(draft.find((r) => r.origin === origin))}
                    </>
                  }
                />
              ))}
              <TeamQuiet text="">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || unconfirmed}
                  onClick={cancel}
                >
                  {t('teamWorkspace.models.keep')}
                </Button>
                {!!diff.length && (
                  <Button
                    size="sm"
                    disabled={
                      locked || unconfirmed || (!!failure && failure.code !== 'too_many_requests')
                    }
                    onClick={() => void save(draft)}
                  >
                    {t('teamWorkspace.models.overwrite')}
                  </Button>
                )}
              </TeamQuiet>
            </TeamCard>
          ) : (
            edit && (
              <Editor
                hosted={!team.company}
                member={{ teamId, myAccountId }}
                rows={base?.modelOrigins ?? rows}
                item={edit}
                locked={locked}
                busy={busy}
                cancel={cancel}
                save={(row) => {
                  const original = base ?? policy
                  void save(
                    edit.origin
                      ? original.modelOrigins.map((old) => (old.origin === edit.origin ? row : old))
                      : [...original.modelOrigins, row],
                    original.policyVersion,
                  )
                }}
              />
            )
          )}
        </>
      )}
    </TeamPageLayout>
  )
}

function Editor({
  hosted,
  member,
  rows,
  item,
  locked,
  busy,
  cancel,
  save,
}: {
  hosted: boolean
  member: ModelMember
  rows: ModelAddress[]
  item: ModelAddress
  locked: boolean
  busy: boolean
  cancel: () => void
  save: (row: ModelAddress) => void
}) {
  const { t } = useTeamWorkspaceText(hosted)
  const [url, setUrl] = useState(item.origin)
  const [ranges, setRanges] = useState(item.cidrs?.join(', ') ?? '')
  const [here, setHere] = useState<string[]>([])
  const [checked, setChecked] = useState<OriginCheck & { origin: string }>()
  const origin = address(url.trim())
  const { teamId, myAccountId } = member
  const state = checked?.origin === origin ? checked.state : undefined
  const cidrs = ranges.split(/[,，\s]+/).filter(Boolean)
  useEffect(() => {
    let live = true
    void hostAt(null, 'providers.list', undefined)
      .then((providers) => {
        if (live)
          setHere([
            ...new Set(
              providers
                .flatMap((p) => Object.values(p.endpoints).map((value) => address(value ?? '')))
                .filter(Boolean),
            ),
          ])
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!origin) return
    let live = true
    const timer = window.setTimeout(() => {
      void ask((client) => client.inspectOrigin({ teamId, myAccountId, origin })).then((result) => {
        if (!live) return
        const check = result.ok ? result.data : { state: 'unknown' as const, suggested: [] }
        setChecked({ ...check, origin })
        if (check.state === 'private')
          setRanges((previous) => previous || check.suggested.join(', '))
      })
    }, 400)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [origin, teamId, myAccountId])
  const fill = (value: string) => {
    if (address(value) !== origin) {
      setRanges('')
      setChecked(undefined)
    }
    setUrl(value)
  }
  const duplicate = rows.some((row) => row.origin === origin && row.origin !== item.origin)
  const invalidUrl = (!!url && !origin) || duplicate || state === 'local'
  const invalidRanges = invalidNetworks(cidrs) || (state === 'private' && !cidrs.length)
  const problem = !url
    ? null
    : !origin
      ? 'https'
      : duplicate
        ? 'duplicate'
        : !state
          ? 'checking'
          : state === 'public'
            ? null
            : state
  return (
    <TeamCard>
      <TeamLine title={t('teamWorkspace.models.address')} />
      <div className="yy-team-fields">
        <SetInput
          className="w-full"
          autoComplete="off"
          autoFocus
          aria-label={t('teamWorkspace.models.address')}
          aria-invalid={invalidUrl || undefined}
          value={url}
          disabled={busy}
          onChange={(e) => fill(e.target.value)}
          placeholder="https://models.example.com/v1"
        />
      </div>
      {origin && (
        <div className="yy-team-inline-hint">{t('teamWorkspace.models.actual', { origin })}</div>
      )}
      <div aria-live="polite">
        {problem && (
          <div className={invalidUrl ? 'yy-team-inline-error' : 'yy-team-inline-hint'}>
            {t(`teamWorkspace.models.${problem}`)}
          </div>
        )}
      </div>
      {!!here.length && (
        <>
          <TeamQuiet text={t('teamWorkspace.models.here')} />
          <div className="yy-team-fields">
            {here.map((value) => (
              <Button
                key={value}
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => fill(value)}
              >
                {value}
              </Button>
            ))}
          </div>
        </>
      )}
      <TeamLine title={t('teamWorkspace.models.network')} note={t('teamWorkspace.models.ranges')} />
      <div className="yy-team-fields">
        <SetInput
          className="w-full"
          aria-label={t('teamWorkspace.models.network')}
          aria-invalid={invalidRanges || undefined}
          value={ranges}
          disabled={busy}
          placeholder="10.0.8.0/24"
          onChange={(e) => setRanges(e.target.value)}
        />
      </div>
      <TeamQuiet text="">
        <Button variant="secondary" size="sm" disabled={busy} onClick={cancel}>
          {t('teamWorkspace.models.cancel')}
        </Button>
        <Button
          size="sm"
          disabled={locked || !origin || !state || invalidUrl || invalidRanges}
          onClick={() => save({ origin, ...(cidrs.length ? { cidrs } : {}) })}
        >
          {t(busy ? 'teamWorkspace.models.saving' : 'teamWorkspace.models.save')}
        </Button>
      </TeamQuiet>
    </TeamCard>
  )
}

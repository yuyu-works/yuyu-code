// A computer that cannot be reached: nothing runs again by itself. A lead who starts over with
// somebody first reads what may happen twice.

import { useState } from 'react'
import { Folder01Icon, LaptopIcon } from '@hugeicons/core-free-icons'
import type { TeamTaskAttempt, TeamTaskDetail, TeamTaskPerson } from '@shared/teams'
import { Checkbox } from '@renderer/components/ui/checkbox'
import {
  Button,
  Head,
  Pill,
  SettingSelect,
  TeamCard,
  TeamFace,
  TeamLine,
  TeamMarks,
  TeamSideCard,
} from '../team-parts'
import { peopleOf, shortSha } from './model'
import type { TaskScope } from './parts'
import { presenceWord } from './say'
import { command, usePresence, useSending } from './store'
import { failureText, useTaskText } from './text'

const NOBODY = ''
/** No option's value, so the select shows its placeholder. */
const UNPICKED = 'unpicked'

export function StartOver({
  scope: { team, project, names },
  detail,
  attempt,
  who,
}: {
  scope: TaskScope
  detail: TeamTaskDetail
  attempt: TeamTaskAttempt | null
  /** Whose computer went away. */
  who: TeamTaskPerson
}) {
  const t = useTaskText()
  const { task, content, allowed } = detail
  const presence = usePresence(project.teamId, project.projectId)
  const { sending, failure, send } = useSending()
  const [to, setTo] = useState(UNPICKED)
  const [knows, setKnows] = useState(false)
  const n = attempt?.attemptNo ?? 1
  const from = content?.repositories[0]
  const people = peopleOf(team, project)
  const chosen = people.find((person) => person.accountId === to)

  return (
    <>
      <Head
        title={t('change.lostHead')}
        note={t('change.lostHeadNote', { name: names.name(who) })}
      />
      <TeamCard>
        <TeamLine
          title={t('change.codeTitle')}
          note={
            from
              ? t('change.codeBody', { branch: from.branch, sha: shortSha(from.baseCommit) })
              : t('change.codeBodyPlain')
          }
        />
        <TeamLine title={t('change.commandsTitle')} note={t('change.commandsBody', { n })}>
          <Pill tone="warning">{t('change.commandsPill')}</Pill>
        </TeamLine>
        <TeamLine title={t('change.to')} note={t('change.assignBody')}>
          <SettingSelect
            label={t('change.to')}
            placeholder={t('change.pick')}
            value={to}
            options={[
              ...people.map((person) => ({
                value: person.accountId,
                label: names.startName(person),
                icon: <TeamFace name={names.startName(person)} size={16} />,
                hint: presenceWord(t, presence, person.accountId).text,
              })),
              { value: NOBODY, label: t('change.putBack'), divider: true },
            ]}
            onChange={setTo}
          />
        </TeamLine>
        <div className="k-row">
          <div className="ui-sg-row">
            <label className="yy-task-ack">
              <Checkbox checked={knows} onCheckedChange={(next) => setKnows(next === true)} />
              {t('change.ack', { n })}
            </label>
            <span className="ui-sg-control">
              <Button
                size="md"
                disabled={!knows || to === UNPICKED || !allowed.includes('assign')}
                loading={sending !== null}
                onClick={() =>
                  void send('assign', () =>
                    command(task, 'assign', {
                      assigneeId: to || null,
                      confirmDuplicateRisk: true,
                    }),
                  )
                }
              >
                {chosen
                  ? t('change.giveTo', { name: names.name(chosen) })
                  : t(to === NOBODY ? 'change.putBackGo' : 'change.reassignGo')}
              </Button>
            </span>
          </div>
          {failure && (
            <p role="alert" className="yy-team-inline-error px-4 pb-3">
              {failureText(t, failure)}
            </p>
          )}
        </div>
      </TeamCard>
    </>
  )
}

/** What happens on the computer that went away, once it is back. */
export function TheirSide({ name, n }: { name: string; n: number }) {
  const t = useTaskText()
  return (
    <TeamSideCard title={t('change.theirSide', { name })}>
      <TeamMarks
        items={[
          {
            kind: 'info',
            glyph: LaptopIcon,
            text: t('change.theirSide1', { n }),
            note: t('change.theirSide1Note'),
          },
          { kind: 'info', glyph: Folder01Icon, text: t('change.theirSide2') },
        ]}
      />
    </TeamSideCard>
  )
}

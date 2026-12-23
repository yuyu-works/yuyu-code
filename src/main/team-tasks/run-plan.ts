// What a run of a task on this computer comes to: the repository it starts from, the shared texts
// and the model it gets, what it may do, and everything that keeps it from starting. It is worked
// out for the member to look at, and once more when they start it, and has to be the same then.

import { createHash } from 'node:crypto'
import { randomBytes } from '@noble/hashes/utils.js'
import { resolveProviderRoute } from '@shared/agent-providers'
import type { ModelProvider } from '@shared/providers'
import {
  normalizeTeamApiEndpoint,
  teamPermissionRank,
  validateTeamModelDestination,
  type TeamExecutionManifest,
  type TeamModelDestinationInput,
  type TeamPolicyLimits,
  type TeamStartRunParams,
} from '@shared/team-isolation'
import { repoBaselineDigest, signExecAuth } from '@shared/team-crypto/attempts'
import { lead } from '@shared/team-crypto/chain'
import type { Signed } from '@shared/team-crypto/suite'
import {
  fromBase64,
  TEAM_TASK_RUN_PROBLEMS,
  uuidToBytes,
  type LocalRepoBindingRecord,
  type PreviewTeamTaskRunInput,
  type TeamProjectSummary,
  type TeamTaskContent,
  type TeamTaskModelChoice,
  type TeamTaskResult,
  type TeamTaskRunPreview,
  type TeamTaskRunProblem,
} from '@shared/teams'
import type { TeamAccount, TeamManager, TeamRunContent, TeamRunResource } from '../teams/manager'
import { hasSubmodules, inspectLocalFolderForRepo } from '../teams/repo-binding'
import { fail } from './failures'
import { allowedModelOrigins, type ModelOrigin } from './model-origins'
import type { RunHost } from './run'
import type { FreshTask, TeamTasks } from './service'
import { allowedCommands, hexId, sourcesStand } from './view'

/** How long the server has to take the member's consent. It allows two minutes at most. */
export const CONSENT_SECONDS = 60
/** The only agent that is known to run in isolation. */
const HARNESS = 'pi'

export interface PlanSources {
  tasks: Pick<TeamTasks, 'fresh'>
  teams: Pick<TeamManager, 'runContent' | 'snapshot'>
  host: RunHost
  /** Whether a run of this account goes on already. */
  isBusy(account: TeamAccount): boolean
  /** The model used last, for when the member has not chosen one. */
  lastModel: TeamTaskRunPreview['model']
}

export interface RunPlan {
  task: FreshTask
  content: TeamTaskContent
  shown: Omit<TeamTaskRunPreview, 'previewId' | 'expiresAt'>
  /** Null while there are problems. */
  ready: { params: TeamStartRunParams; loads: TeamRunContent; manifest: Uint8Array } | null
  /** Names all that was shown, to tell whether it still is the same. */
  digest: string
}

export async function planRun(
  input: PreviewTeamTaskRunInput,
  { tasks, teams, host, isBusy, lastModel }: PlanSources,
): Promise<TeamTaskResult<RunPlan>> {
  const { teamId, projectId, taskId } = input
  const fresh = await tasks.fresh({ teamId, projectId, taskId })
  if (!fresh.ok) return fresh
  const task = fresh.data
  const { scope, server, history, content } = task
  if (!content) return fail('waiting_key')
  const chosen = input.permission ?? content.permission
  if (teamPermissionRank(chosen) > teamPermissionRank(content.permission)) {
    return fail('invalid_input', 'More than the task allows')
  }
  const [platform, providers, loads] = await Promise.all([
    host.request('teamIsolation.checkSupport', { harnessId: HARNESS }),
    host.request('providers.list', undefined),
    teams.runContent(teamId, projectId),
  ])
  const problems = new Set<TeamTaskRunProblem>()
  const me = hexId(scope.account.accountId)
  if (!allowedCommands(task).includes('run')) {
    const mine = server.status === 'assigned' && history.assignee === me
    problems.add(mine && !sourcesStand(task) ? 'needs_reconfirm' : 'not_startable')
  }
  if (!platform.supported) problems.add('manual_only')
  if (isBusy(scope.account)) problems.add('computer_busy')

  const detail = teams.snapshot().byTeamId[teamId]
  const project = detail?.projects.find((p) => p.projectId === projectId)
  const { binding, problem } = await boundFolder(content, project, scope.ctx!.allowedGitHosts)
  if (problem) problems.add(problem)

  const resources = loads?.resources ?? []
  if (!loads?.modelOrigins || resources.some(({ resource }) => !resource)) {
    problems.add('resources_unverified')
  }
  if (resources.some(({ withdrawn }) => withdrawn)) problems.add('resource_withdrawn')

  const origins = allowedModelOrigins(
    loads?.modelOrigins ?? [],
    scope.ctx!.allowedModelEndpoints ?? [],
  )
  const policy = policyOf(loads?.policyVersion ?? 0, origins)
  const { models, model, destination, ...choice } = chooseModel(
    providers,
    policy,
    input.model ?? null,
    lastModel,
  )
  // While the list is unread, nobody can say that a model is not allowed.
  const unlisted = choice.problem === 'model_not_allowed' && !loads?.modelOrigins
  if (choice.problem && !unlisted) problems.add(choice.problem)
  const used = destination && normalizeTeamApiEndpoint(destination.baseUrl)?.origin
  // The host holds every request to these, so they are those of the one service that is used.
  const allowedApiCidrs = origins.find(({ origin }) => origin === used)?.cidrs ?? []

  const { newestTeam, newestProject } = scope.chains!
  const texts = (kind: 'skill' | 'prompt') =>
    resources.flatMap(({ resource }) => (resource?.kind === kind ? [textOf(resource)] : []))
  const loaded: Omit<TeamStartRunParams, 'sourceRepoPath'> = {
    scope: {
      ...{ instanceId: scope.account.instanceId, instanceName: scope.account.name },
      ...{ teamId, teamName: detail?.summary.name ?? teamId },
      ...{ projectId, projectName: project?.name ?? project?.code ?? projectId },
      ...{ taskId, attempt: server.attempts.length + 1 },
    },
    harnessId: HARNESS,
    boundRepoId: binding?.repoId ?? '',
    expectedRemoteUrl: project?.repo?.canonicalUrl,
    remoteName: binding?.remoteName,
    baseCommit: content.repositories[0]?.baseCommit ?? '',
    teamPolicy: { ...policy, ...(allowedApiCidrs.length ? { allowedApiCidrs } : {}) },
    projectRole: lead(newestProject, newestTeam, me) ? 'lead' : 'member',
    userChoice: chosen,
    skills: texts('skill').map((skill) => ({ ...skill, filename: 'SKILL.md' })),
    prompts: texts('prompt'),
    modelDestination: destination,
    initialPrompt: promptOf(content, server.shortNo, resources),
    endWhenDone: true,
  }
  const params: TeamStartRunParams = { ...loaded, sourceRepoPath: binding?.localPath ?? '' }
  let manifest: TeamExecutionManifest | null = null
  if (binding && !problem && !problems.has('resources_unverified')) {
    manifest = await host.request('teamIsolation.previewManifest', params)
    const { compatibility, permissions } = manifest
    if (permissions.effectiveLevel === 'none') problems.add('permission_denied')
    if (!compatibility.supported && !problems.size) {
      problems.add(
        compatibility.reasonCode === 'policy_denied'
          ? 'permission_denied'
          : compatibility.reasonCode === 'model_destination_not_allowed'
            ? 'model_not_allowed'
            : 'manual_only',
      )
    }
  }

  const { revision } = server
  // Everything but where the repository is, which nobody else is told.
  const signed = createHash('sha256').update(stable({ loaded, manifest })).digest()
  const [repository] = content.repositories
  const shown: RunPlan['shown'] = {
    ...{ teamId, projectId, taskId, revision },
    problems: TEAM_TASK_RUN_PROBLEMS.filter((p) => problems.has(p)),
    support: platform.supported ? (manifest?.compatibility ?? platform) : platform,
    manifest,
    repository: content.repositories.length === 1 && repository ? { ...repository, binding } : null,
    resources: resources.flatMap(({ resource, newerVersion }) => {
      if (!resource) return []
      const { resourceId, scope: from, kind, name, version } = resource
      return [{ resourceId, scope: from, kind, name, version, newerVersion }]
    }),
    ...{ models, model },
    permission: {
      requested: content.permission,
      chosen,
      effective: manifest?.permissions.effectiveLevel ?? 'none',
    },
  }
  const { attempts, assignmentGen } = server
  const standing = [revision, assignmentGen, attempts.length, history.steps.at(-1)!.head]
  return {
    ok: true,
    data: {
      ...{ task, content, shown },
      ready: manifest && loads && !problems.size ? { params, loads, manifest: signed } : null,
      digest: createHash('sha256')
        .update(stable([standing, signed.toString('hex'), model, shown.problems]))
        .digest('hex'),
    },
  }
}

/** The member's signed word that this computer runs what they saw, for one attempt and soon. */
export function signConsent(
  { task, content, shown, ready }: RunPlan,
  attempt: string,
  now: number,
) {
  const { scope, server, history, ref } = task
  const { newestProject: project } = scope.chains!
  const { loads, manifest } = ready!
  const seed = fromBase64(scope.device!.seedB64)
  try {
    const signed: Signed = signExecAuth(
      {
        ...{ instance: project.instance, team: project.team, project: project.project! },
        ...{ task: uuidToBytes(ref.taskId), attempt: uuidToBytes(attempt) },
        account: uuidToBytes(scope.account.accountId),
        device: uuidToBytes(scope.device!.deviceId),
        eventHead: history.steps.at(-1)!.head,
        contentVersion: history.content.version,
        contentDigest: history.content.digest,
        ...{ assignmentGen: server.assignmentGen, revision: server.revision },
        baseline: repoBaselineDigest(
          content.repositories.map(({ repoId, branch, baseCommit }) => ({
            ...{ repo: uuidToBytes(repoId), branch, commit: baseCommit },
          })),
        ),
        confirmedResources: loads.table,
        latestResources: loads.latest.activations,
        policyVersion: loads.policyVersion,
        permission: teamPermissionRank(shown.permission.effective),
        manifest,
        nonce: randomBytes(16),
        expiresAt: Math.floor(now / 1000) + CONSENT_SECONDS,
      },
      seed,
    )
    return signed
  } finally {
    seed.fill(0)
  }
}

/** The folder that holds the task's repository, looked at just now. */
async function boundFolder(
  { repositories }: TeamTaskContent,
  project: TeamProjectSummary | undefined,
  allowedGitHosts: string[] | undefined,
): Promise<{ binding: LocalRepoBindingRecord | null; problem: TeamTaskRunProblem | null }> {
  const [asked] = repositories
  if (!asked || repositories.length > 1) return { binding: null, problem: 'repository_count' }
  const { repo, localBinding, projectId } = project ?? {}
  if (!repo || !localBinding || !projectId) return { binding: null, problem: 'repository_unbound' }
  const found = await inspectLocalFolderForRepo(localBinding.localPath, repo, {
    ...{ allowedGitHosts, baselineCommit: asked.baseCommit },
  })
  const { status, detectedRemoteUrl } = found
  const problem =
    repo.repoId !== asked.repoId
      ? 'repository_mismatch'
      : status === 'bound'
        ? null
        : status === 'needs-sync'
          ? 'base_commit_missing'
          : status === 'needs-rebind' && !detectedRemoteUrl
            ? 'repository_unbound'
            : 'repository_mismatch'
  const nested = !problem && (await hasSubmodules(found.localPath, asked.baseCommit))
  return {
    binding: { projectId, ...found },
    problem: nested ? 'repository_submodules' : problem,
  }
}

function policyOf(version: number, origins: readonly ModelOrigin[]): TeamPolicyLimits {
  const allowedApiOrigins = origins.map(({ origin }) => origin)
  return {
    policyVersion: String(version),
    expiresAt: null,
    maxLevel: 'commands',
    allowedHarnesses: [HARNESS],
    allowedApiOrigins,
    allowNetworkEgress: allowedApiOrigins.length > 0,
    allowWorktreeWrite: true,
    allowShellCommands: true,
  }
}

type Model = NonNullable<TeamTaskRunPreview['model']>

/** The member's own providers, and the one to use: asked for, used last, or the first that works. */
function chooseModel(
  providers: readonly ModelProvider[],
  policy: TeamPolicyLimits,
  asked: Model | null,
  last: Model | null,
): {
  models: TeamTaskModelChoice[]
  model: Model | null
  destination: TeamModelDestinationInput | null
  problem: TeamTaskRunProblem | null
} {
  const all = providers.map((provider) => destinationsOf(provider, policy))
  const models = all.map(({ choice }) => choice)
  const has = (model: Model | null) => (choice: TeamTaskModelChoice) =>
    choice.providerId === model?.providerId && choice.modelIds.includes(model.modelId)
  const works = models.filter((choice) => !choice.unavailable)
  const first = works[0] && { providerId: works[0].providerId, modelId: works[0].modelIds[0]! }
  const model = asked ?? (works.some(has(last)) ? last : null) ?? first ?? null
  const chosen = models.findIndex(has(model))
  const unavailable = models[chosen]?.unavailable ?? null
  if (chosen >= 0 && !unavailable) {
    const destination = all[chosen]!.destinations.get(model!.modelId)!
    return { models, model, destination, problem: null }
  }
  const forbidden =
    unavailable === 'not_allowed' ||
    (!asked && models.some((choice) => choice.unavailable === 'not_allowed'))
  const problem = forbidden ? 'model_not_allowed' : 'model_missing'
  return { models, model, destination: null, problem }
}

function destinationsOf(provider: ModelProvider, policy: TeamPolicyLimits) {
  const { id, name, authKind, key } = provider
  // Not Gemini's, which Pi would speak as another protocol inside the sandbox.
  const { anthropic, responses, chat } = provider.endpoints
  const endpoints: ModelProvider['endpoints'] = { anthropic, responses, chat }
  const destinations = new Map<string, TeamModelDestinationInput>()
  let origin = ''
  for (const model of provider.models) {
    const route = resolveProviderRoute(HARNESS, { ...provider, endpoints }, null, model)
    if (!model.enabled || route.kind !== 'direct') continue
    const baseUrl = endpoints[route.protocol]!
    const there = normalizeTeamApiEndpoint(baseUrl)?.origin
    origin ||= there ?? ''
    if (!there || there !== origin) continue
    destinations.set(model.id, {
      ...{ providerName: name, protocol: route.protocol, baseUrl, modelId: model.id, authKind },
      credentialSource: authKind === 'none' ? 'none' : 'member_local_intranet_api',
      localProviderId: id,
    })
  }
  const [any] = destinations.values()
  const choice: TeamTaskModelChoice = {
    ...{ providerId: id, name, origin, modelIds: [...destinations.keys()] },
    unavailable: !any
      ? 'unsupported'
      : !validateTeamModelDestination(any, policy).ok
        ? 'not_allowed'
        : authKind !== 'none' && (!key.set || key.held)
          ? 'no_key'
          : null,
  }
  return { choice, destinations }
}

function textOf({ resourceId, name, version, body }: NonNullable<TeamRunResource['resource']>) {
  const sha256 = createHash('sha256').update(body).digest('hex')
  return { id: resourceId, name, version: String(version), content: body, sha256 }
}

function promptOf(
  { title, description, acceptance }: TeamTaskContent,
  shortNo: number,
  resources: readonly TeamRunResource[],
): string {
  return [
    ...resources.flatMap(({ resource }) => (resource?.kind === 'prompt' ? [resource.body] : [])),
    `Task #${shortNo}: ${title}`,
    description,
    acceptance && `It is done when:\n${acceptance}`,
    'Work in the current folder and leave your changes there. They cannot be committed or pushed.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The same text for the same value, in whatever order its keys were set. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  )
}

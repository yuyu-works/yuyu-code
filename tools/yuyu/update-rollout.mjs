// @ts-check
// Writes the list the desktop app reads before each update check, D/sources.json. The list can name
// the version to offer, to everyone or to some, and can stop one. Without one of these rollouts in
// it, or without a list, the app takes the latest release.
//
//   node tools/yuyu/update-rollout.mjs show
//   node tools/yuyu/update-rollout.mjs <change> [--key <sources-current.pem>] > sources.json
//
// The changes:
//
//   stable <version> [--percent <0-100>]   offer it, to everyone when no percentage is given
//   percent <0-100>                        offer it to more or fewer people
//   beta <version>                         offer it on the beta channel
//   pause [stable|beta], resume [stable|beta]
//   block <version>, unblock <version>
//   off [version]                          end the rollout: the app takes the latest release again,
//                                          named where not everyone was offered it yet
//
// It starts from the list that is live, or from a file named with --from. `--from none` starts one
// where none is live, or where the app would refuse the one that is.
//
// What will change goes to stderr. Without the key, in --key or as a PEM in SOURCES_KEY, that is
// all. With it the signed list goes to stdout, after the app's own code has taken it. It uses
// nothing but Node.js, so no package runs where the key is.

import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { appCode } from './app-code.mjs'

const FEEDS = ['latest-mac.yml', 'latest.yml', 'latest-linux.yml', 'latest-linux-arm64.yml']
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const MAX_BLOCKED = 32

/** Extra mirrors placed after the built-in download service and before GitHub. */
export const EXTRA_SOURCES = [{ id: 'cn-mirror', url: 'https://yuyu-code-download.anzhiyu.site' }]

/**
 * @typedef {{ version: string | null, fallbackVersion: string | null, rolloutPercent: number,
 *   paused: boolean }} Stable
 * @typedef {{ stable: Stable, beta: { version: string | null, paused: boolean },
 *   blockedVersions: string[] }} Rollout
 * @typedef {{ serial: number, after?: number, sources: { id: string, url: string }[],
 *   connectTimeoutSeconds: number, stallSeconds: number, channels?: Rollout }} List
 * @typedef {{ ok: true, list: List } | { ok: false, reason: string }} Parsed
 * @typedef {{
 *   SOURCES_URL: string,
 *   BUILT_IN_SOURCES: List,
 *   parseSourceList: (body: string, minSerial: number) => Parsed,
 *   resolveChannelTarget: (rollout: Rollout,
 *     options: { channel: 'stable' | 'beta', seed: string, manual: boolean }) => string | null,
 *   verifyUpdateFile: (name: string, file: Uint8Array, signature: Uint8Array) => boolean,
 * }} Client The app's own src/main/update-sources.ts
 * @typedef {{ client: Client, fetch: typeof fetch, now: () => number, key: string | undefined,
 *   say: (text: string) => void, write: (text: string) => void }} World
 */

// ---- The rollout ----

const compare = (/** @type {string} */ a, /** @type {string} */ b) =>
  a.localeCompare(b, 'en', { numeric: true })

/** @param {string | undefined} text */
function readVersion(text) {
  if (!text || !VERSION.test(text)) throw new Error(`${text ?? 'nothing'} is not a version X.Y.Z`)
  return text
}

/** @param {string | undefined} text */
function readPercent(text) {
  if (!text || !/^\d{1,3}$/.test(text) || Number(text) > 100) {
    throw new Error(`${text ?? 'nothing'} is not a whole percentage from 0 to 100`)
  }
  return Number(text)
}

/** The versions a rollout offers anybody. @param {Rollout | null} rollout */
const offered = (rollout) =>
  [rollout?.stable.version, rollout?.stable.fallbackVersion, rollout?.beta.version].filter(
    (version) => typeof version === 'string',
  )

/** The version a rollout offers everyone, null for none. @param {Rollout} rollout */
function forEveryone({ stable, blockedVersions }) {
  const full = !stable.paused && stable.rolloutPercent === 100
  const good = [full ? stable.version : null, stable.fallbackVersion]
  return good.find((version) => version && !blockedVersions.includes(version)) ?? null
}

/**
 * The version everyone is offered once a rollout ends. Fails when that one was stopped, and when
 * not everyone was offered it yet, unless it is named.
 * @param {Rollout | null} rollout
 * @param {string[]} latest The latest release of each source
 * @param {string} [named]
 */
export function endRollout(rollout, latest, named) {
  const newest = latest.toSorted(compare).at(-1) ?? ''
  if (named !== undefined && named !== newest) {
    throw new Error(`the latest release is ${newest}, not ${named}`)
  }
  if (!rollout) return newest
  const { stable, beta, blockedVersions } = rollout
  const paused = [stable, beta].filter((channel) => channel.paused).map(({ version }) => version)
  for (const version of latest) {
    if (blockedVersions.includes(version) || paused.includes(version)) {
      throw new Error(
        `${version} is stopped, and off would offer it to everyone, as it is the latest release: offer a newer one first`,
      )
    }
  }
  const all = forEveryone(rollout)
  if (named === undefined && (!all || compare(newest, all) > 0)) {
    throw new Error(
      `off would offer ${newest} to everyone, and not everyone was offered it yet: say off ${newest} if that is meant`,
    )
  }
  return newest
}

/**
 * The rollout after one change, null for none.
 * @param {Rollout | null} rollout
 * @param {string} action
 * @param {string} [value]
 * @param {string} [percent]
 * @returns {Rollout | null}
 */
export function change(rollout, action, value, percent) {
  if (percent !== undefined && action !== 'stable') throw new Error('only stable takes --percent')
  if (action === 'off') {
    if (value !== undefined) readVersion(value)
    return null
  }
  if (action === 'stable') {
    const version = readVersion(value)
    const share = percent === undefined ? 100 : readPercent(percent)
    const {
      stable: old,
      beta,
      blockedVersions,
    } = rollout ?? {
      stable: { version: null, fallbackVersion: null, rolloutPercent: 100, paused: false },
      beta: { version: null, paused: false },
      blockedVersions: [],
    }
    if (blockedVersions.includes(version))
      throw new Error(`${version} is blocked: unblock it first`)
    if (old.version && compare(version, old.version) <= 0) {
      throw new Error(
        `stable is ${old.version} already, and no app goes back: change its percentage, pause it or block it`,
      )
    }
    return {
      stable: {
        version,
        // Whoever is not offered this version gets the last one that everyone was.
        fallbackVersion: rollout && forEveryone(rollout),
        rolloutPercent: share,
        paused: false,
      },
      // A beta that stable has caught up with would still go out while stable is paused.
      beta:
        beta.version && compare(beta.version, version) > 0
          ? beta
          : { version: null, paused: false },
      blockedVersions,
    }
  }
  if (!rollout) {
    throw new Error(
      'there is no rollout, so the app takes the latest release: start one with stable <version>',
    )
  }
  const next = structuredClone(rollout)
  switch (action) {
    case 'percent':
      next.stable.rolloutPercent = readPercent(value)
      break
    case 'beta': {
      const version = readVersion(value)
      if (next.blockedVersions.includes(version)) {
        throw new Error(`${version} is blocked: unblock it first`)
      }
      for (const old of [next.stable.version, next.beta.version]) {
        if (old && compare(version, old) <= 0) {
          throw new Error(`a beta has to be newer than ${old}, which is offered already`)
        }
      }
      next.beta = { version, paused: false }
      break
    }
    case 'pause':
    case 'resume': {
      const channel = value ?? 'stable'
      if (channel !== 'stable' && channel !== 'beta') {
        throw new Error(`${channel} is not a channel: name stable or beta`)
      }
      if (!next[channel].version) throw new Error(`the ${channel} channel offers nothing`)
      next[channel].paused = action === 'pause'
      break
    }
    case 'block': {
      const version = readVersion(value)
      if (next.blockedVersions.includes(version)) break
      if (!offered(next).includes(version)) {
        throw new Error(`${version} is not offered, so there is nothing to block`)
      }
      if (next.blockedVersions.length >= MAX_BLOCKED) {
        throw new Error(`${MAX_BLOCKED} versions are blocked, the most there can be: unblock one`)
      }
      next.blockedVersions.push(version)
      break
    }
    case 'unblock': {
      const version = readVersion(value)
      next.blockedVersions = next.blockedVersions.filter((blocked) => blocked !== version)
      break
    }
    default:
      throw new Error(`${action} is not a change this makes`)
  }
  return next
}

// ---- The list ----

/**
 * Sources written into signed lists: the built-in download service, extra mirrors, and GitHub last.
 * Kept in this tool rather than BUILT_IN_SOURCES so mirrors can be added or removed by re-signing.
 * @param {Client} client
 */
export function listSources(client) {
  const builtIn = client.BUILT_IN_SOURCES.sources
  return [...builtIn.slice(0, -1), ...EXTRA_SOURCES, ...builtIn.slice(-1)]
}

/**
 * A serial above the last one, and above those of lists that were lost, as it is also the time. The
 * app refuses a lower serial than it has seen but takes the same, so there is a way on from the
 * highest one too.
 * @param {number} last
 * @param {number} now In milliseconds
 */
export const nextSerial = (last, now) =>
  Math.min(Math.max(last + 1, Math.floor(now / 1000)), Number.MAX_SAFE_INTEGER)

/**
 * The list as the service serves it, once the app's own code has taken it.
 * @param {Client} client
 * @param {List} list
 * @param {string} pem
 * @param {number} last The serial of the list before
 */
export function signList(client, list, pem, last) {
  let key
  try {
    key = createPrivateKey(pem)
  } catch {
    throw new Error('the sources key is not a PEM private key')
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the sources key is not an Ed25519 key')
  const bytes = Buffer.from(JSON.stringify(list))
  const signature = sign(null, bytes, key).toString('base64url')
  const body = `${JSON.stringify({ payload: bytes.toString('base64url'), signature })}\n`
  const taken = client.parseSourceList(body, last)
  if (!taken.ok) throw new Error(`the app would refuse this list: ${taken.reason}`)
  // The app passes over after, which is for the service.
  if (!isDeepStrictEqual({ ...taken.list, after: list.after }, list)) {
    throw new Error('the app would read another list')
  }
  return body
}

/**
 * @param {World} world
 * @param {string} url
 * @returns {Promise<Buffer | null>} null when it is not there
 */
async function download({ fetch }, url) {
  const response = await fetch(url, {
    headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/**
 * Fails unless every source has this version's update files, signed as the app wants them. A list
 * that names a version nobody can read ends every check with an error.
 * @param {World} world
 * @param {string} version
 */
async function checkPublished(world, version) {
  const files = world.client.BUILT_IN_SOURCES.sources.flatMap(({ url }) =>
    FEEDS.map((name) => ({ name, url: `${url}/download/v${version}/${name}` })),
  )
  await Promise.all(
    files.map(async ({ name, url }) => {
      const [file, signature] = await Promise.all([
        download(world, url),
        download(world, `${url}.sig`),
      ])
      if (!file || !signature) throw new Error(`${version} is not published: ${url} is missing`)
      if (!world.client.verifyUpdateFile(name, file, signature)) {
        throw new Error(`the app would refuse ${url}: its signature does not hold`)
      }
      const named = /^version: "?([^"\s]+)"?$/m.exec(file.toString('utf8'))?.[1]
      if (named !== version) throw new Error(`${url} is for ${named}, not ${version}`)
    }),
  )
}

/** The latest release of each source, which the app takes without a rollout. @param {World} world */
async function readLatest(world) {
  return Promise.all(
    world.client.BUILT_IN_SOURCES.sources.map(async ({ url }) => {
      const response = await world.fetch(`${url}/latest`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      })
      const version = /\/tag\/v([^/]+)$/.exec(response.headers.get('location') ?? '')?.[1]
      if (!version) throw new Error(`${url}/latest does not lead to a version`)
      return readVersion(version)
    }),
  )
}

// ---- What it says ----

/**
 * @param {{ id: string, url: string }[]} sources
 * @param {boolean} [builtIn]
 */
function describeSources(sources, builtIn = false) {
  const count = builtIn ? `${sources.length} (built-in)` : `${sources.length}`
  return `sources  ${count}: ${sources.map(({ id, url }) => `${id} (${url})`).join(', ')}`
}

/** @param {Rollout | null} rollout @param {string} [latest] */
function describe(rollout, latest) {
  if (!rollout)
    return [`no rollout: everyone is offered the latest release${latest ? `, ${latest}` : ''}`]
  const { stable, beta, blockedVersions } = rollout
  return [
    `stable   ${stable.version}, ${stable.rolloutPercent}%${stable.paused ? ', PAUSED' : ''}; otherwise ${stable.fallbackVersion ?? 'nothing'}`,
    `beta     ${beta.version ?? 'nothing of its own'}${beta.paused ? ', PAUSED' : ''}`,
    `blocked  ${blockedVersions.join(', ') || 'none'}`,
  ]
}

/**
 * What the app's own code offers under a rollout, for a thousand made-up installs.
 * @param {Client} client
 * @param {Rollout} rollout
 */
export function offers(client, rollout) {
  const ask = (/** @type {'stable' | 'beta'} */ channel, manual = false, seed = '') =>
    client.resolveChannelTarget(rollout, { channel, manual, seed }) ?? 'nothing'
  /** @type {Map<string, number>} */
  const counts = new Map()
  for (let seed = 0; seed < 1000; seed++) {
    const version = ask('stable', false, `${seed}`)
    counts.set(version, (counts.get(version) ?? 0) + 1)
  }
  return {
    automatic: [...counts]
      .sort((a, b) => b[1] - a[1])
      .map(([version, count]) => `${version} to ${Math.round(count / 10)}%`)
      .join(', '),
    asked: ask('stable', true),
    beta: ask('beta'),
  }
}

/** @param {World} world @param {List | null} before */
async function show(world, before) {
  const { client, say } = world
  const rollout = before?.channels ?? null
  say(before ? `List ${before.serial} is live.` : 'No list is live.')
  say(`  ${describeSources(before ? before.sources : client.BUILT_IN_SOURCES.sources, !before)}`)
  for (const line of describe(rollout)) say(`  ${line}`)
  if (!rollout) return
  const { stable, beta } = rollout
  if (stable.paused) say(`Stable is paused: nobody is offered ${stable.version}.`)
  else if (stable.rolloutPercent < 100) {
    say(`Not everyone is offered ${stable.version} yet: ${stable.rolloutPercent}% are.`)
  }
  if (beta.paused) say(`Beta is paused: nobody is offered ${beta.version}.`)
  const latest = (await readLatest(world)).toSorted(compare).at(-1)
  if (latest && stable.version && compare(stable.version, latest) < 0) {
    throw new Error(
      `the latest release is ${latest}, but the list offers ${stable.version}: people stay there until it says stable ${latest}, or off ${latest}`,
    )
  }
}

// ---- The command ----

/**
 * The list to start from, null for none.
 * @param {World} world
 * @param {string | undefined} from
 */
async function readBefore(world, from) {
  const { client } = world
  const file =
    from && from !== 'none' ? readFileSync(from) : await download(world, client.SOURCES_URL)
  const parsed = file && client.parseSourceList(file.toString('utf8'), 1)
  if (from === 'none') {
    if (parsed?.ok) throw new Error(`list ${parsed.list.serial} is live: leave out --from none`)
    return null
  }
  if (parsed && !parsed.ok) {
    throw new Error(`the app refuses the list it would start from: ${parsed.reason}`)
  }
  return parsed ? parsed.list : null
}

/**
 * @param {string[]} args
 * @param {World} world
 */
export async function main(args, world) {
  const { client, say } = world
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { from: { type: 'string' }, key: { type: 'string' }, percent: { type: 'string' } },
  })
  const [action, value] = positionals
  if (!action || positionals.length > 2) throw new Error('name one change, or show')
  const before = await readBefore(world, values.from)
  if (action === 'show') return show(world, before)
  if (!before && values.from !== 'none') {
    throw new Error('no list is live: start the first one with --from none')
  }

  const last = before?.serial ?? 0
  const old = before?.channels ?? null
  const rollout = change(old, action, value, values.percent)
  const sources = listSources(client)
  const rolloutChanged = !isDeepStrictEqual(rollout, old)
  const sourcesChanged = Boolean(before && !isDeepStrictEqual(sources, before.sources))
  if (before && !rolloutChanged && !sourcesChanged) throw new Error('that changes nothing')
  const latest = rollout ? undefined : endRollout(old, await readLatest(world), value)
  for (const version of new Set(offered(rollout))) {
    if (!offered(old).includes(version)) await checkPublished(world, version)
  }
  const { connectTimeoutSeconds, stallSeconds } = client.BUILT_IN_SOURCES
  /** @type {List} */
  const list = {
    serial: nextSerial(last, world.now()),
    // So that the service refuses a list made from one that has been replaced since.
    after: last,
    sources,
    connectTimeoutSeconds,
    stallSeconds,
    ...(rollout ? { channels: rollout } : {}),
  }

  say(before ? `Now, list ${last}:` : 'Now: no list')
  if (before) {
    say(`  ${describeSources(before.sources)}`)
    for (const line of describe(old)) say(`  ${line}`)
  }
  say(`Then, list ${list.serial}:`)
  say(`  ${describeSources(list.sources)}`)
  for (const line of describe(rollout, latest)) say(`  ${line}`)
  if (sourcesChanged && before) {
    const count =
      before.sources.length === sources.length
        ? `Sources changed (still ${sources.length})`
        : `Sources changed from ${before.sources.length} to ${sources.length}`
    say(`${count}${rolloutChanged ? '.' : '; rollout unchanged.'}`)
  }
  if (rollout) {
    const { automatic, asked, beta } = offers(client, rollout)
    say('What the app will offer:')
    say(`  by itself             ${automatic}`)
    say(`  when asked to check   ${asked}`)
    say(`  on the beta channel   ${beta}`)
    say('Nobody goes back to an older version, and what is downloaded already is still installed.')
  }

  const pem = values.key ? readFileSync(values.key, 'utf8') : world.key
  if (!pem?.trim()) return say('This is a preview: nothing is signed without the sources key.')
  world.write(signList(client, list, pem, last))
  say("Signed, and the app's own code takes it.")
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const say = (/** @type {string} */ text) => process.stderr.write(`${text}\n`)
  try {
    await main(process.argv.slice(2), {
      client: await appCode('src/main/update-sources.ts'),
      fetch,
      now: Date.now,
      key: process.env.SOURCES_KEY,
      say,
      write: (text) => process.stdout.write(text),
    })
  } catch (error) {
    say(`update-rollout: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}

import { createHash } from 'node:crypto'
import { isFolderProgram } from '@shared/plugin-native'
import { HostError, notFound } from '../errors'
import { t } from '../i18n'
import {
  archiveTooLarge,
  downloadTarball,
  folderFiles,
  githubSource,
  readTarball,
  tarballUrl,
  type TarLimits,
} from '../marketplace/tarball'
import { refusal, type PluginAppVersion } from './manifest'
import {
  MANIFEST_FILE,
  PACKAGE_LIMITS,
  readPackage,
  type PackageFile,
  type PluginPackage,
} from './package'

const TAR_LIMITS: TarLimits = {
  downloadBytes: 64 * 1024 * 1024,
  unpackedBytes: 256 * 1024 * 1024,
  timeoutMs: 120_000,
}

/** A package from anywhere but a folder, whose programs are files of a release. */
export function readPublishedPackage(
  files: readonly PackageFile[],
  appVersion: PluginAppVersion,
  preview = false,
): PluginPackage {
  const pkg = readPackage(files, appVersion, preview)
  if (pkg.contents.programs?.programs.some(isFolderProgram)) {
    throw refusal(t('plugins.nativePathPublished'))
  }
  return pkg
}

/** Only a failed transfer can benefit from retrying the same archive. */
export class GithubDownloadError extends HostError {}

export async function fetchGithubPackage(
  url: string,
  appVersion: PluginAppVersion,
  preview: boolean,
  fetcher?: typeof fetch,
  revision?: string | null,
): Promise<{ pkg: PluginPackage; revision: string | null; origin: null }> {
  const github = githubSource(url)
  if (!github) throw new HostError('invalid_params', t('marketSkills.needsGithub'))
  try {
    if (revision && /^[0-9a-f]{40}$/.test(revision)) github.ref = revision
    const gz = await downloadTarball(tarballUrl(github), TAR_LIMITS, fetcher).catch((error) => {
      if (archiveTooLarge(error)) throw error
      throw new GithubDownloadError('unavailable', (error as Error).message)
    })
    const tarball = await readTarball(gz, TAR_LIMITS)
    const prefix = github.path === '' ? '' : `${github.path}/`
    if (!tarball.files.some((file) => file.path === `${prefix}${MANIFEST_FILE}`)) {
      throw notFound(t('plugins.noPlugin', { url }))
    }
    // A link in the package's folder refuses it, so nothing is followed out of it.
    const files = folderFiles(tarball, github.path, PACKAGE_LIMITS)
    return {
      pkg: readPublishedPackage(files, appVersion, preview),
      revision:
        tarball.commit ??
        (revision ? null : createHash('sha256').update(gz).digest('hex').slice(0, 40)),
      origin: null,
    }
  } catch (error) {
    if (error instanceof HostError) throw error
    throw new HostError('unavailable', (error as Error).message)
  }
}

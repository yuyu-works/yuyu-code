// Structured error messages (code + params) for Tier 3 native plugins, translated via main i18n.

import { t, tEnglish } from '../i18n'

export type NativePluginCrashDetail =
  | { kind: 'signal'; signal: string }
  | { kind: 'exitCode'; code: string }
  | { kind: 'raw'; message: string }

export type NativePluginReason =
  { kind: 'message'; message: NativePluginMessage } | { kind: 'raw'; text: string }

export type NativePluginMessage =
  | { key: 'invalidIdArg' }
  | { key: 'invalidEnabledArg' }
  | { key: 'invalidPublicKey' }
  | { key: 'invalidId'; id: string }
  | { key: 'invalidVersion'; version: string }
  | { key: 'invalidBinaryName'; binaryName: string }
  | { key: 'invalidEntryIdOrVersion' }
  | { key: 'invalidEntryBinaryName' }
  | { key: 'notFound'; id: string }
  | { key: 'desktopOnly'; id: string }
  | { key: 'unsupportedPlatform'; id: string; platform: string }
  | { key: 'notInstalledEnable'; id: string }
  | { key: 'notInstalledRestart'; id: string }
  | { key: 'noRollbackVersion'; id: string }
  | { key: 'noSignedDownload'; id: string }
  | { key: 'crashedAutoDisabled'; maxCrashes: number; detail: NativePluginCrashDetail }
  | { key: 'manifestInvalidRoot' }
  | { key: 'manifestMissingAppVersion' }
  | { key: 'manifestMissingReleasedAt' }
  | { key: 'manifestMissingSignature' }
  | { key: 'manifestInvalidSignatureFormat' }
  | { key: 'manifestInvalidPlugins' }
  | { key: 'manifestSignatureFailed' }
  | { key: 'manifestInvalidEntry' }
  | { key: 'manifestDuplicateId'; id: string }
  | { key: 'manifestVersionMismatch'; manifestVersion: string; currentVersion: string }
  | { key: 'manifestTooLarge' }
  | { key: 'manifestInvalidJson' }
  | { key: 'manifestFetchFailed'; reason: NativePluginReason }
  | { key: 'channelInvalidRoot' }
  | { key: 'channelInvalidSchemaVersion' }
  | { key: 'channelMissingPluginId' }
  | { key: 'channelPluginIdMismatch'; actual: string; expected: string }
  | { key: 'channelMissingReleasedAt' }
  | { key: 'channelMissingSignature' }
  | { key: 'channelInvalidSignatureFormat' }
  | { key: 'channelInvalidReleases' }
  | { key: 'channelSignatureFailed' }
  | { key: 'channelInvalidReleaseEntry' }
  | { key: 'channelTooLarge' }
  | { key: 'channelInvalidJson' }
  | { key: 'channelFetchFailed'; id: string; reason: NativePluginReason }
  | { key: 'binaryNotRegularFile' }
  | { key: 'binarySizeMismatch'; actual: number; expected: number }
  | { key: 'binarySha256Mismatch' }
  | { key: 'downloadStreamClosed' }
  | { key: 'downloadStreamClosedBeforeDrain' }
  | { key: 'downloadStreamClosedBeforeFinish' }
  | { key: 'downloadSizeExceeded'; received: number; expected: number }
  | { key: 'bundledFileInvalidSize'; path: string }
  | { key: 'installSizeMismatch'; actual: number; expected: number }
  | { key: 'installSha256Failed' }
  | { key: 'installSignatureFailed' }
  | { key: 'downloadFailed'; id: string; reason: NativePluginReason }
  | { key: 'rollbackFailed'; version: string; reason: NativePluginReason }
  | { key: 'protocolBridgeUnsupported' }
  | { key: 'protocolBridgeMissingBinary' }

function formatCrashDetail(detail: NativePluginCrashDetail, tr: typeof t): string {
  switch (detail.kind) {
    case 'signal':
      return tr('nativePlugins.crashSignal', { signal: detail.signal })
    case 'exitCode':
      return tr('nativePlugins.crashExitCode', { code: detail.code })
    case 'raw':
      return detail.message
  }
}

export function formatNativePluginReason(reason: NativePluginReason, tr: typeof t = t): string {
  return reason.kind === 'message' ? formatNativePluginMessage(reason.message, tr) : reason.text
}

export function formatNativePluginMessage(msg: NativePluginMessage, tr: typeof t = t): string {
  switch (msg.key) {
    case 'invalidIdArg':
      return tr('nativePlugins.invalidIdArg')
    case 'invalidEnabledArg':
      return tr('nativePlugins.invalidEnabledArg')
    case 'invalidPublicKey':
      return tr('nativePlugins.invalidPublicKey')
    case 'invalidId':
      return tr('nativePlugins.invalidId', { id: msg.id })
    case 'invalidVersion':
      return tr('nativePlugins.invalidVersion', { version: msg.version })
    case 'invalidBinaryName':
      return tr('nativePlugins.invalidBinaryName', { binaryName: msg.binaryName })
    case 'invalidEntryIdOrVersion':
      return tr('nativePlugins.invalidEntryIdOrVersion')
    case 'invalidEntryBinaryName':
      return tr('nativePlugins.invalidEntryBinaryName')
    case 'notFound':
      return tr('nativePlugins.notFound', { id: msg.id })
    case 'desktopOnly':
      return tr('nativePlugins.desktopOnly', { id: msg.id })
    case 'unsupportedPlatform':
      return tr('nativePlugins.unsupportedPlatform', { id: msg.id, platform: msg.platform })
    case 'notInstalledEnable':
      return tr('nativePlugins.notInstalledEnable', { id: msg.id })
    case 'notInstalledRestart':
      return tr('nativePlugins.notInstalledRestart', { id: msg.id })
    case 'noRollbackVersion':
      return tr('nativePlugins.noRollbackVersion', { id: msg.id })
    case 'noSignedDownload':
      return tr('nativePlugins.noSignedDownload', { id: msg.id })
    case 'crashedAutoDisabled':
      return tr('nativePlugins.crashedAutoDisabled', {
        maxCrashes: msg.maxCrashes,
        detail: formatCrashDetail(msg.detail, tr),
      })
    case 'manifestInvalidRoot':
      return tr('nativePlugins.manifestInvalidRoot')
    case 'manifestMissingAppVersion':
      return tr('nativePlugins.manifestMissingAppVersion')
    case 'manifestMissingReleasedAt':
      return tr('nativePlugins.manifestMissingReleasedAt')
    case 'manifestMissingSignature':
      return tr('nativePlugins.manifestMissingSignature')
    case 'manifestInvalidSignatureFormat':
      return tr('nativePlugins.manifestInvalidSignatureFormat')
    case 'manifestInvalidPlugins':
      return tr('nativePlugins.manifestInvalidPlugins')
    case 'manifestSignatureFailed':
      return tr('nativePlugins.manifestSignatureFailed')
    case 'manifestInvalidEntry':
      return tr('nativePlugins.manifestInvalidEntry')
    case 'manifestDuplicateId':
      return tr('nativePlugins.manifestDuplicateId', { id: msg.id })
    case 'manifestVersionMismatch':
      return tr('nativePlugins.manifestVersionMismatch', {
        manifestVersion: msg.manifestVersion,
        currentVersion: msg.currentVersion,
      })
    case 'manifestTooLarge':
      return tr('nativePlugins.manifestTooLarge')
    case 'manifestInvalidJson':
      return tr('nativePlugins.manifestInvalidJson')
    case 'manifestFetchFailed':
      return tr('nativePlugins.manifestFetchFailed', {
        reason: formatNativePluginReason(msg.reason, tr),
      })
    case 'channelInvalidRoot':
      return tr('nativePlugins.channelInvalidRoot')
    case 'channelInvalidSchemaVersion':
      return tr('nativePlugins.channelInvalidSchemaVersion')
    case 'channelMissingPluginId':
      return tr('nativePlugins.channelMissingPluginId')
    case 'channelPluginIdMismatch':
      return tr('nativePlugins.channelPluginIdMismatch', {
        actual: msg.actual,
        expected: msg.expected,
      })
    case 'channelMissingReleasedAt':
      return tr('nativePlugins.channelMissingReleasedAt')
    case 'channelMissingSignature':
      return tr('nativePlugins.channelMissingSignature')
    case 'channelInvalidSignatureFormat':
      return tr('nativePlugins.channelInvalidSignatureFormat')
    case 'channelInvalidReleases':
      return tr('nativePlugins.channelInvalidReleases')
    case 'channelSignatureFailed':
      return tr('nativePlugins.channelSignatureFailed')
    case 'channelInvalidReleaseEntry':
      return tr('nativePlugins.channelInvalidReleaseEntry')
    case 'channelTooLarge':
      return tr('nativePlugins.channelTooLarge')
    case 'channelInvalidJson':
      return tr('nativePlugins.channelInvalidJson')
    case 'channelFetchFailed':
      return tr('nativePlugins.channelFetchFailed', {
        id: msg.id,
        reason: formatNativePluginReason(msg.reason, tr),
      })
    case 'binaryNotRegularFile':
      return tr('nativePlugins.binaryNotRegularFile')
    case 'binarySizeMismatch':
      return tr('nativePlugins.binarySizeMismatch', {
        actual: msg.actual,
        expected: msg.expected,
      })
    case 'binarySha256Mismatch':
      return tr('nativePlugins.binarySha256Mismatch')
    case 'downloadStreamClosed':
      return tr('nativePlugins.downloadStreamClosed')
    case 'downloadStreamClosedBeforeDrain':
      return tr('nativePlugins.downloadStreamClosedBeforeDrain')
    case 'downloadStreamClosedBeforeFinish':
      return tr('nativePlugins.downloadStreamClosedBeforeFinish')
    case 'downloadSizeExceeded':
      return tr('nativePlugins.downloadSizeExceeded', {
        received: msg.received,
        expected: msg.expected,
      })
    case 'bundledFileInvalidSize':
      return tr('nativePlugins.bundledFileInvalidSize', { path: msg.path })
    case 'installSizeMismatch':
      return tr('nativePlugins.installSizeMismatch', {
        actual: msg.actual,
        expected: msg.expected,
      })
    case 'installSha256Failed':
      return tr('nativePlugins.installSha256Failed')
    case 'installSignatureFailed':
      return tr('nativePlugins.installSignatureFailed')
    case 'downloadFailed':
      return tr('nativePlugins.downloadFailed', {
        id: msg.id,
        reason: formatNativePluginReason(msg.reason, tr),
      })
    case 'rollbackFailed':
      return tr('nativePlugins.rollbackFailed', {
        version: msg.version,
        reason: formatNativePluginReason(msg.reason, tr),
      })
    case 'protocolBridgeUnsupported':
      return tr('nativePlugins.protocolBridgeUnsupported')
    case 'protocolBridgeMissingBinary':
      return tr('nativePlugins.protocolBridgeMissingBinary')
  }
}

export function formatNativePluginMessageEnglish(msg: NativePluginMessage): string {
  return formatNativePluginMessage(msg, tEnglish)
}

export function nativePluginReasonFromError(error: unknown): NativePluginReason {
  if (
    typeof error === 'object' &&
    error !== null &&
    'detail' in error &&
    typeof (error as { detail?: unknown }).detail === 'object' &&
    (error as { detail?: { key?: unknown } }).detail !== null &&
    typeof (error as { detail: { key?: unknown } }).detail.key === 'string'
  ) {
    return { kind: 'message', message: (error as { detail: NativePluginMessage }).detail }
  }
  return {
    kind: 'raw',
    text: error instanceof Error ? error.message : String(error),
  }
}

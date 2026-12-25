import { app, BrowserWindow, dialog, MessageChannelMain, shell, utilityProcess } from 'electron'
import { siteUrl } from '@shared/yuyu/brand'
import { compileCacheDir } from './compile-cache'
import { locale, t } from './i18n'
import { hostInspectEnv, hostInspector } from './debug-mode'
import hostBootPath from './host-boot?modulePath'
import {
  queryUtilityHostBusy,
  UtilityHostCore,
  type BusyQueryResult,
  type UtilityHostConfig,
  type UtilityHostEvent,
  type UtilityHostExitReason,
  type UtilityHostRuntime,
  type UtilityHostState,
} from './utility-host-core'

export { queryUtilityHostBusy }
export type {
  BusyQueryResult,
  UtilityHostConfig,
  UtilityHostEvent,
  UtilityHostExitReason,
  UtilityHostRuntime,
  UtilityHostState,
}

let translatedHintShown = false

/** Says once that the Intel build runs translated, and offers the Apple silicon build. */
function showTranslatedHint(): void {
  if (translatedHintShown) return
  translatedHintShown = true
  void dialog
    .showMessageBox({
      type: 'info',
      message: t('utilityHost.translatedMessage'),
      buttons: [t('utilityHost.translatedDownload'), t('utilityHost.translatedLater')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    .then(({ response }) =>
      response === 0 ? shell.openExternal(siteUrl('/download/', locale())) : undefined,
    )
    .catch(() => undefined)
}

const ELECTRON_RUNTIME: UtilityHostRuntime = {
  fork: (modulePath, args, options) => {
    const cache = compileCacheDir()
    return cache
      ? utilityProcess.fork(hostBootPath, [...args, modulePath, cache], options)
      : utilityProcess.fork(modulePath, args, options)
  },
  windowIdOf: (webContents) => BrowserWindow.fromWebContents(webContents)?.id ?? -1,
  createMessageChannel: () => new MessageChannelMain(),
  inspectEnv: () => hostInspectEnv(),
  onInspector: (label, url) => hostInspector(label, url),
  translated: () => app.runningUnderARM64Translation === true,
  onTranslated: showTranslatedHint,
}

export class UtilityHost<ToChild, FromChild extends { type: string }> extends UtilityHostCore<
  ToChild,
  FromChild
> {
  constructor(config: UtilityHostConfig<ToChild, FromChild>) {
    super(config, ELECTRON_RUNTIME)
  }
}

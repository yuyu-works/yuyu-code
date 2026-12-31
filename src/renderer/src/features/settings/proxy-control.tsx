// The network proxy's fields.

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Trans } from '@renderer/components/trans'
import {
  appliesCustomProxyToBrowser,
  canTestProxyUrl,
  checkCustomProxyUrl,
  DEFAULT_BROWSER_PROXY,
  normalizeCustomProxyUrl,
  type CustomProxyUrlIssue,
} from '@shared/settings'
import type { ProxyTestResult } from '@shared/ipc'
import { wrongBypassRanges } from '@shared/proxy-bypass'
import { BypassNote } from './bypass-note'
import { ProxyTestRow } from './proxy-test-row'
import { isWeb } from '@renderer/lib/platform'
import { useHostScope } from '@renderer/stores/host-scope'
import { openSettingsRow } from '@renderer/stores/view'
import { advancedProxyBrowserLinkage } from '@renderer/stores/browser-proxy-state'
import { ControlError, Segmented, SetButton, SetInput, SettingSwitch } from './controls'
import { BlockLine } from './rows'
import { useApply } from './use-apply'
import { useSettings } from './use-settings'

const isComposing = (event: KeyboardEvent<HTMLInputElement>): boolean =>
  event.nativeEvent.isComposing || event.keyCode === 229

export function Proxy({ label }: { label: ReactNode }) {
  const { t } = useTranslation('settings')
  const { hostId } = useHostScope()
  const localDesktop = !isWeb && hostId === null
  const settings = useSettings()
  const proxy = settings.proxy
  const browserProxy = settings.browser?.proxy ?? DEFAULT_BROWSER_PROXY
  const browserLinkage = advancedProxyBrowserLinkage(browserProxy)
  const openBrowserProxy = () => openSettingsRow('advanced', null, 'browser-proxy')
  const [apply, error] = useApply()
  const [prevProxy, setPrevProxy] = useState(proxy)
  const [url, setUrl] = useState(proxy.mode === 'custom' ? proxy.url : '')
  const [noProxy, setNoProxy] = useState(proxy.mode === 'custom' ? proxy.noProxy : '')
  const [applyToBrowser, setApplyToBrowser] = useState(appliesCustomProxyToBrowser(proxy))
  const [urlIssue, setUrlIssue] = useState<CustomProxyUrlIssue | null>(() =>
    proxy.mode === 'custom' ? checkCustomProxyUrl(proxy.url) : null,
  )
  // Custom shows its fields before any URL is saved; the setting changes once a valid URL is in.
  const [choosing, setChoosing] = useState(false)
  const [test, setTest] = useState<Exclude<ProxyTestResult, 'cancelled'> | 'testing' | null>(null)
  if (proxy !== prevProxy) {
    setPrevProxy(proxy)
    if (proxy.mode !== 'custom' || proxy.url !== url) setTest(null)
    if (proxy.mode === 'custom') {
      setUrl(proxy.url)
      setNoProxy(proxy.noProxy)
      setApplyToBrowser(appliesCustomProxyToBrowser(proxy))
      setUrlIssue(checkCustomProxyUrl(proxy.url))
    } else {
      setChoosing(false)
      setApplyToBrowser(false)
      setUrlIssue(null)
    }
  }
  const custom = proxy.mode === 'custom' || choosing
  const inUse = proxy.mode === 'custom'
  const urlInput = useRef<HTMLInputElement>(null)
  const urlId = useId()
  const request = useRef({ id: 0, pending: false })
  useLayoutEffect(() => {
    const current = request.current
    return () => {
      current.id++
      current.pending = false
    }
  }, [url, custom, localDesktop])
  const runTest = async () => {
    if (request.current.pending || !canTestProxyUrl(url)) return
    const id = ++request.current.id
    request.current.pending = true
    urlInput.current?.focus()
    setTest('testing')
    let result: ProxyTestResult
    try {
      result = await window.kettu.settings.testProxy(url.trim())
    } catch {
      result = 'unreachable'
    }
    if (request.current.id !== id) return
    request.current.pending = false
    setTest(result === 'cancelled' ? null : result)
  }
  const urlErrorId = useId()
  const noteId = useId()
  const bypassNoteId = useId()

  const save = (nextApplyToBrowser = applyToBrowser): boolean => {
    const trimmed = url.trim()
    const issue = checkCustomProxyUrl(trimmed)
    if (issue) {
      setUrlIssue(issue)
      return false
    }
    const normalized = normalizeCustomProxyUrl(trimmed)
    if (normalized !== url) setUrl(normalized)
    setUrlIssue(null)
    const trimmedNoProxy = noProxy.trim()
    const currentBrowser = appliesCustomProxyToBrowser(proxy)
    if (
      proxy.mode === 'custom' &&
      proxy.url === normalized &&
      proxy.noProxy === trimmedNoProxy &&
      currentBrowser === nextApplyToBrowser
    ) {
      return true
    }
    apply({
      proxy: {
        mode: 'custom',
        url: normalized,
        noProxy: trimmedNoProxy,
        ...(nextApplyToBrowser ? { applyToBrowser: true } : {}),
      },
    })
    return true
  }

  const toggleBrowser = (checked: boolean) => {
    setApplyToBrowser(checked)
    if (url.trim() || proxy.mode === 'custom') {
      save(checked)
    }
  }

  const choose = (mode: 'environment' | 'off' | 'custom') => {
    if (mode === 'environment' || mode === 'off') {
      setTest(null)
      setChoosing(false)
      setUrlIssue(null)
      setApplyToBrowser(false)
      if (proxy.mode !== mode) apply({ proxy: { mode } })
    } else if (url.trim()) {
      if (!save()) setChoosing(true)
    } else {
      setChoosing(true)
      requestAnimationFrame(() => urlInput.current?.focus())
    }
  }
  const liveCheck = custom ? checkCustomProxyUrl(url) : null
  const liveIssue =
    urlIssue ??
    (liveCheck === 'socks-credentials' || liveCheck === 'path-query-fragment' ? liveCheck : null)
  const invalid = liveIssue !== null
  const urlError =
    liveIssue === 'socks-credentials'
      ? 'agents.proxy.socksCredentials'
      : liveIssue === 'path-query-fragment'
        ? 'advanced.proxy.pathQueryFragment'
        : liveIssue === 'invalid'
          ? 'advanced.proxy.invalid'
          : null
  const note = inUse
    ? null
    : proxy.mode === 'off'
      ? 'advanced.proxy.offNote'
      : 'advanced.proxy.environmentNote'
  return (
    <>
      <BlockLine text={label}>
        <ControlError error={error} />
        <Segmented
          label={t('advanced.proxy.name')}
          value={custom ? 'custom' : proxy.mode}
          options={[
            { value: 'environment', label: t('advanced.proxy.useEnvironment') },
            { value: 'off', label: t('advanced.proxy.off') },
            { value: 'custom', label: t('advanced.proxy.custom') },
          ]}
          onChange={choose}
        />
      </BlockLine>
      {custom && (
        <div className="k-subrows ui-ss-rise">
          <div className="k-subrow">
            <label className="ui-sg-label shrink-0" htmlFor={urlId}>
              <b>{t('advanced.proxy.url')}</b>
            </label>
            <div
              className="flex min-w-0 items-center gap-2"
              onBlur={(e) => {
                if (e.currentTarget.contains(e.relatedTarget)) return
                if (url.trim() || proxy.mode === 'custom') save()
              }}
            >
              <SetInput
                id={urlId}
                ref={urlInput}
                value={url}
                placeholder="http://proxy.example.com:8080"
                spellCheck={false}
                aria-invalid={invalid || undefined}
                aria-describedby={urlError ? urlErrorId : note ? noteId : undefined}
                onChange={(e) => {
                  const next = e.target.value
                  setTest(null)
                  setUrl(next)
                  const nextIssue = checkCustomProxyUrl(next)
                  if (nextIssue === 'socks-credentials' || nextIssue === 'path-query-fragment') {
                    setUrlIssue(nextIssue)
                  } else if (urlIssue) {
                    setUrlIssue(null)
                  }
                }}
                onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && save()}
                className="k-input--wide min-w-0"
              />
              {localDesktop && (
                <SetButton
                  className="shrink-0"
                  loading={test === 'testing'}
                  disabled={!canTestProxyUrl(url)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void runTest()}
                >
                  {t('advanced.proxy.test.button')}
                </SetButton>
              )}
            </div>
          </div>
          {/* Mounted while the fields show, so a screen reader hears each change of its text. */}
          <p
            id={urlErrorId}
            role="status"
            className="k-subnote"
            data-invalid={invalid || undefined}
          >
            {urlError && t(urlError)}
          </p>
          {localDesktop && (
            <p
              role="status"
              className="k-subnote"
              data-invalid={(test && test !== 'testing' && test !== 'reachable') || undefined}
            >
              {test && t(`advanced.proxy.test.${test}`)}
            </p>
          )}
          <label className="k-subrow">
            <span className="ui-sg-label">
              <b>{t('advanced.proxy.noProxyFor')}</b>
            </span>
            <SetInput
              value={noProxy}
              aria-invalid={wrongBypassRanges(noProxy).length > 0 || undefined}
              aria-describedby={bypassNoteId}
              placeholder="localhost, 127.0.0.1, .internal"
              spellCheck={false}
              onChange={(e) => setNoProxy(e.target.value)}
              onBlur={() => url.trim() && save()}
              onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && save()}
              className="k-input--wide"
            />
          </label>
          <BypassNote id={bypassNoteId} list={noProxy} />
          {localDesktop && (
            <div className="k-subrow">
              <span className="ui-sg-label">
                <b>{t('advanced.proxy.applyToBrowser.name')}</b>
                <small>
                  {browserLinkage.kind === 'overridden-direct' ? (
                    <Trans
                      ns="settings"
                      i18nKey="advanced.proxy.applyToBrowser.overriddenDirect"
                      components={{
                        a: <button type="button" onClick={openBrowserProxy} className="k-link" />,
                      }}
                    />
                  ) : browserLinkage.kind === 'overridden-custom' ? (
                    <Trans
                      ns="settings"
                      i18nKey="advanced.proxy.applyToBrowser.overriddenCustom"
                      values={{ url: browserLinkage.redactedUrl }}
                      components={{
                        a: <button type="button" onClick={openBrowserProxy} className="k-link" />,
                      }}
                    />
                  ) : (
                    <Trans
                      ns="settings"
                      i18nKey="advanced.proxy.applyToBrowser.description"
                      components={{
                        a: <button type="button" onClick={openBrowserProxy} className="k-link" />,
                      }}
                    />
                  )}
                </small>
              </span>
              <SettingSwitch
                label={t('advanced.proxy.applyToBrowser.name')}
                checked={applyToBrowser}
                onChange={toggleBrowser}
              />
            </div>
          )}
          {!localDesktop && (
            <ProxyTestRow
              url={url}
              disabled={!url.trim() || invalid}
              resetKey={`custom:${url.trim()}`}
            />
          )}
          <p id={noteId} role="status" className="k-subnote">
            {note && t(note)}
          </p>
        </div>
      )}
      {!custom && proxy.mode === 'off' && (
        <p className="k-block-note">{t('advanced.proxy.offNote')}</p>
      )}
      {!custom && localDesktop && (
        <p className="k-block-note">
          {browserLinkage.kind === 'overridden-direct' ? (
            <Trans
              ns="settings"
              i18nKey="advanced.proxy.browserOverriddenDirectNote"
              components={{
                a: <button type="button" onClick={openBrowserProxy} className="k-link" />,
              }}
            />
          ) : browserLinkage.kind === 'overridden-custom' ? (
            <Trans
              ns="settings"
              i18nKey="advanced.proxy.browserOverriddenCustomNote"
              values={{ url: browserLinkage.redactedUrl }}
              components={{
                a: <button type="button" onClick={openBrowserProxy} className="k-link" />,
              }}
            />
          ) : (
            <Trans
              ns="settings"
              i18nKey={
                proxy.mode === 'off'
                  ? 'advanced.proxy.offBrowserNote'
                  : 'advanced.proxy.browserFollowNote'
              }
              components={{
                a: <button type="button" onClick={openBrowserProxy} className="k-link" />,
              }}
            />
          )}
        </p>
      )}
      {!custom && proxy.mode !== 'off' && (
        <div className="k-subrows">
          <ProxyTestRow resetKey="environment" />
        </div>
      )}
    </>
  )
}

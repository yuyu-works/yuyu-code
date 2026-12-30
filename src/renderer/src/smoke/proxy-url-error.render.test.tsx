import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { applyLanguage } from '@renderer/lib/i18n'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings, openSettingsItem } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

afterEach(() => cleanup())

function must<T>(value: T | null | undefined, label: string): T {
  expect(value, label).not.toBeNull()
  if (value == null) throw new Error(`Expected ${label}`)
  return value
}

function resetProxySettings(): void {
  useSettingsStore.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      proxy: { mode: 'environment' },
      browser: { ...DEFAULT_SETTINGS.browser, proxy: { mode: 'follow' } },
      agentProxies: {},
    },
    loaded: true,
  })
}

async function mountSettings(locale: 'en' | 'zh-CN', open: () => void) {
  applyLanguage(locale)
  seedStores()
  resetProxySettings()
  open()
  const view = render(
    <div className="ui-as kettu-settings">
      <SettingsContent />
    </div>,
  )
  await settle()
  return view
}

describe.each([
  {
    locale: 'en' as const,
    customLabel: 'Custom',
    advancedInvalid: 'Enter a URL such as http://proxy.example.com:8080',
    advancedSocks: /SOCKS proxies with a username or password/i,
    advancedEnvNote: /Uses environment proxy variables first/i,
    browserInvalid: 'Enter a URL such as http://127.0.0.1:8899',
    browserDraftNote: /Takes effect as soon as you enter a valid proxy URL/i,
    agentInvalid: 'Enter a URL such as http://proxy.example.com:8080',
    agentDraftNote: /Enter a valid proxy URL to save/i,
  },
  {
    locale: 'zh-CN' as const,
    customLabel: '自定义',
    advancedInvalid: '请输入 URL，例如 http://proxy.example.com:8080',
    advancedSocks: /不支持带用户名密码的 SOCKS 代理/,
    advancedEnvNote: /填入 URL 前，将优先使用环境变量代理/,
    browserInvalid: '请输入 URL，例如 http://127.0.0.1:8899',
    browserDraftNote: /填入有效代理 URL 后立即生效/,
    agentInvalid: '请输入 URL，例如 http://proxy.example.com:8080',
    agentDraftNote: /填入有效代理 URL 后保存/,
  },
])('Proxy URL validation error placement ($locale)', (copy) => {
  it('places the Advanced > Network proxy URL error right after the URL row while keeping other notes at the end', async () => {
    const { container } = await mountSettings(copy.locale, () => openSettings('advanced'))
    const proxyBlock = must(
      container.querySelector<HTMLElement>('[data-setting-row="proxy"]'),
      'proxy row',
    )

    await act(async () => {
      fireEvent.click(within(proxyBlock).getByRole('radio', { name: copy.customLabel }))
    })
    await settle()

    const urlInput = within(proxyBlock).getByPlaceholderText('http://proxy.example.com:8080')
    await act(async () => {
      fireEvent.change(urlInput, { target: { value: 'not a url' } })
      fireEvent.blur(urlInput)
    })
    await settle()

    expect(urlInput.getAttribute('aria-invalid')).toBe('true')
    const urlRow = must(urlInput.closest('.k-subrow'), 'URL subrow')

    const errorEl = must(urlRow.nextElementSibling, 'URL error note')
    expect(errorEl.getAttribute('role')).toBe('status')
    expect(errorEl.hasAttribute('data-invalid')).toBe(true)
    expect(errorEl.textContent).toBe(copy.advancedInvalid)
    expect(errorEl.id).toBeTruthy()
    expect(urlInput.getAttribute('aria-describedby')).toBe(errorEl.id)

    const subrows = must(urlRow.parentElement, 'subrows container')
    expect(subrows.lastElementChild).not.toBe(errorEl)
    expect(subrows.lastElementChild?.textContent).toMatch(copy.advancedEnvNote)

    await act(async () => {
      fireEvent.change(urlInput, { target: { value: 'socks5://user:pass@127.0.0.1:1080' } })
    })
    await settle()

    expect(errorEl.textContent).toMatch(copy.advancedSocks)
    expect(urlInput.getAttribute('aria-describedby')).toBe(errorEl.id)
  })

  it('places the Browser proxy URL error right after the URL row while keeping the status note at the end', async () => {
    const { container } = await mountSettings(copy.locale, () => openSettings('advanced'))
    const proxyBlock = must(
      container.querySelector<HTMLElement>('[data-setting-row="browser-proxy"]'),
      'browser proxy row',
    )

    await act(async () => {
      fireEvent.click(within(proxyBlock).getByRole('radio', { name: copy.customLabel }))
    })
    await settle()

    const urlInput = within(proxyBlock).getByPlaceholderText('http://127.0.0.1:8899')
    await act(async () => {
      fireEvent.change(urlInput, { target: { value: 'not a url' } })
      fireEvent.blur(urlInput)
    })
    await settle()

    expect(urlInput.getAttribute('aria-invalid')).toBe('true')
    const urlRow = must(urlInput.closest('.k-subrow'), 'URL subrow')

    const errorEl = must(urlRow.nextElementSibling, 'URL error note')
    expect(errorEl.getAttribute('role')).toBe('status')
    expect(errorEl.hasAttribute('data-invalid')).toBe(true)
    expect(errorEl.textContent).toBe(copy.browserInvalid)
    expect(errorEl.id).toBeTruthy()
    expect(urlInput.getAttribute('aria-describedby')).toBe(errorEl.id)

    const subrows = must(urlRow.parentElement, 'subrows container')
    expect(subrows.lastElementChild).not.toBe(errorEl)
    expect(subrows.lastElementChild?.textContent).toMatch(copy.browserDraftNote)
  })

  it('places the per-agent proxy URL error right after the URL row while keeping the status note at the end', async () => {
    const { container } = await mountSettings(copy.locale, () =>
      openSettingsItem('agents', 'claude-code'),
    )
    const proxyBlock = must(
      container.querySelector<HTMLElement>('[data-setting-row="proxy"]'),
      'agent proxy row',
    )

    await act(async () => {
      fireEvent.click(within(proxyBlock).getByRole('radio', { name: copy.customLabel }))
    })
    await settle()

    const urlInput = within(proxyBlock).getByPlaceholderText('http://proxy.example.com:8080')
    await act(async () => {
      fireEvent.change(urlInput, { target: { value: 'not a url' } })
      fireEvent.blur(urlInput)
    })
    await settle()

    expect(urlInput.getAttribute('aria-invalid')).toBe('true')
    const urlRow = must(urlInput.closest('.k-subrow'), 'URL subrow')

    const errorEl = must(urlRow.nextElementSibling, 'URL error note')
    expect(errorEl.getAttribute('role')).toBe('status')
    expect(errorEl.hasAttribute('data-invalid')).toBe(true)
    expect(errorEl.textContent).toBe(copy.agentInvalid)
    expect(errorEl.id).toBeTruthy()
    expect(urlInput.getAttribute('aria-describedby')).toBe(errorEl.id)

    const subrows = must(urlRow.parentElement, 'subrows container')
    expect(subrows.lastElementChild).not.toBe(errorEl)
    expect(subrows.lastElementChild?.textContent).toMatch(copy.agentDraftNote)
  })
})

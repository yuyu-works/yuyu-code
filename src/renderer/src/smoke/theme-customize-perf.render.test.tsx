// Regression tests for #12897:
// - Pure tweak edits (colors, options) update active token CSS without bumping `revision` or
//   reloading unchanged package CSS / components.
// - Tweak asset or CSS additions/edits still trigger revision / CSS resync properly.
// - Continuous color picker and range slider drags on ThemeHome coalesce into one debounced
//   `setTweak` IPC call instead of flooding IPC on every input tick.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { ThemeTweakSaveInput, ThemeTweakSaveResult } from '@shared/theme-tweaks'
import { BUILTIN_THEME_ID, type InstalledTheme, type ThemesState } from '@shared/themes'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ThemeHome } from '@renderer/features/marketplace/theme-home'
import { useThemeComponentsStore } from '@renderer/features/theme-components/active'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'
import { receiveThemes, useThemesStore } from '@renderer/stores/themes'
import { seedStores, settle } from './fixtures'

const readCss = vi.fn<(id: string) => Promise<string>>()
const readComponents = vi.fn<() => Promise<Array<{ id: string; html: string; css: string }>>>()
const setTweakMock =
  vi.fn<(id: string, input: ThemeTweakSaveInput) => Promise<ThemeTweakSaveResult>>()

const PACK_THEME: InstalledTheme = {
  id: 'perf-pack',
  theme: {
    format: 2,
    name: 'Perf Pack',
    light: { colors: { 'bg-app': '#ffffff', 'text-primary': '#111111' } },
    dark: { colors: { 'bg-app': '#111111', 'text-primary': '#eeeeee' } },
    options: [
      {
        id: 'blur-amount',
        type: 'range',
        label: 'Surface blur',
        min: 0,
        max: 32,
        step: 1,
        default: 8,
        unit: 'px',
        target: 'tokens.blur-surface',
      },
    ],
  },
  ignored: [],
  hasCss: true,
  components: ['composer.foot'],
  assets: ['assets/bg.png'],
}

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
  readCss.mockReset().mockResolvedValue('.surface { opacity: 0.9; }')
  readComponents
    .mockReset()
    .mockResolvedValue([{ id: 'composer.foot', html: '<b>ok</b>', css: '' }])
  setTweakMock.mockReset().mockImplementation(async (id, input) => {
    const prev = useThemesStore.getState().state
    const nextState: ThemesState = {
      ...prev,
      tweaks: {
        ...prev.tweaks,
        [id]: {
          tweak: input.tweak,
          ...(input.cssText ? { hasCss: true } : {}),
        },
      },
    }
    return { ok: true, state: nextState }
  })
  Object.defineProperty(window.kettu, 'themes', {
    value: {
      ...window.kettu.themes,
      get: vi.fn(async () => useThemesStore.getState().state),
      readCss,
      readComponents,
      readTweakCss: vi.fn(async () => ''),
      setTweak: setTweakMock,
    },
    configurable: true,
  })
})

afterEach(async () => {
  vi.useRealTimers()
  cleanup()
  await act(async () => receiveThemes({ installed: [], chosen: BUILTIN_THEME_ID, failed: null }))
  vi.restoreAllMocks()
})

describe('Themes customize performance (#12897)', () => {
  it('reloads synced custom CSS only when its content changes, without invalidating media', async () => {
    const state = (cssHash: string, color: string): ThemesState => ({
      installed: [],
      chosen: BUILTIN_THEME_ID,
      failed: null,
      tweaks: {
        [BUILTIN_THEME_ID]: {
          tweak: { version: 1, light: { colors: { 'code-inline': color } } },
          hasCss: true,
          cssHash,
        },
      },
    })
    await act(async () => receiveThemes(state('first', '#123456')))
    const revision = useThemesStore.getState().revision
    const reads = readCss.mock.calls.length
    await act(async () => receiveThemes(state('first', '#654321')))
    expect(readCss).toHaveBeenCalledTimes(reads)

    readCss.mockResolvedValue('.synced { opacity: 0.6; }')
    const next = state('second', '#123456')
    await act(async () => receiveThemes(next))
    expect(readCss).toHaveBeenCalledTimes(reads + 1)
    await waitFor(() => {
      const custom = document.head.querySelector('style[data-kettu-theme-style="custom"]')
      expect(custom?.textContent).toContain('.synced')
    })
    await act(async () => receiveThemes(next, { forceCssResync: true }))
    expect(readCss).toHaveBeenCalledTimes(reads + 1)
    await act(async () => receiveThemes(state('third', '#123456')))
    expect(readCss).toHaveBeenCalledTimes(reads + 2)
    expect(useThemesStore.getState().revision).toBe(revision)
  })

  it('keeps the explicit CSS refresh for hosts that report only its presence', async () => {
    const legacy: ThemesState = {
      installed: [],
      chosen: BUILTIN_THEME_ID,
      failed: null,
      tweaks: { [BUILTIN_THEME_ID]: { tweak: { version: 1 }, hasCss: true } },
    }
    await act(async () => receiveThemes(legacy))
    const reads = readCss.mock.calls.length
    await act(async () => receiveThemes(legacy, { forceCssResync: true }))
    expect(readCss).toHaveBeenCalledTimes(reads + 1)
  })

  it('refreshes an open CSS editor on sync without replacing a newer draft', async () => {
    const push = async (cssHash: string) =>
      act(async () =>
        receiveThemes({
          installed: [PACK_THEME],
          chosen: PACK_THEME.id,
          failed: null,
          tweaks: { [PACK_THEME.id]: { tweak: { version: 1 }, hasCss: true, cssHash } },
        }),
      )
    const read = vi.mocked(window.kettu.themes.readTweakCss)
    read.mockResolvedValue('.first { opacity: 0.5; }')
    await push('first')
    const view = render(
      <TooltipProvider>
        <ThemeHome id={PACK_THEME.id} tab="installed" back={() => {}} />
      </TooltipProvider>,
    )
    await settle()
    const editor = view.container.querySelector<HTMLTextAreaElement>('.mx-tweak-css-editor')
    if (editor === null) throw new Error('Missing CSS editor')
    expect(editor.value).toContain('.first')
    read.mockResolvedValue('.second { opacity: 0.6; }')
    await push('second')
    expect(editor.value).toContain('.second')
    fireEvent.change(editor, { target: { value: '.draft { opacity: 0.7; }' } })
    read.mockResolvedValue('.third { opacity: 0.8; }')
    await push('third')
    expect(editor.value).toContain('.draft')
  })

  it('applies pure tweak edits without bumping asset revision or reloading unchanged CSS/components', async () => {
    const baseState: ThemesState = {
      installed: [PACK_THEME],
      chosen: PACK_THEME.id,
      failed: null,
    }
    await act(async () => receiveThemes(baseState))
    await waitFor(() =>
      expect(useThemeComponentsStore.getState().active['composer.foot']).toBeDefined(),
    )

    const initialRevision = useThemesStore.getState().revision
    const initialCssReads = readCss.mock.calls.length
    const initialComponentReads = readComponents.mock.calls.length

    // Pure color/option tweak: must update token CSS without bumping revision or re-reading CSS/components.
    await act(async () =>
      receiveThemes({
        ...baseState,
        tweaks: {
          [PACK_THEME.id]: {
            tweak: {
              version: 1,
              options: { 'blur-amount': 20 },
              light: { colors: { 'code-inline': '#0055aa', 'bg-code-inline': '#eef5ff' } },
            },
          },
        },
      }),
    )

    expect(useThemesStore.getState().revision).toBe(initialRevision)
    expect(readCss).toHaveBeenCalledTimes(initialCssReads)
    expect(readComponents).toHaveBeenCalledTimes(initialComponentReads)
    const tokenStyle = document.head.querySelector('style[data-kettu-theme-style="tokens"]')
    expect(tokenStyle?.textContent).toContain('#0055aa')

    // Adding a tweak asset bumps revision as expected so the new asset URL resolves cleanly.
    await act(async () =>
      receiveThemes({
        ...baseState,
        tweaks: {
          [PACK_THEME.id]: {
            tweak: { version: 1, options: { 'blur-amount': 20 } },
            assets: ['assets/tweaks/custom.png'],
          },
        },
      }),
    )
    expect(useThemesStore.getState().revision).toBe(initialRevision + 1)
  })

  it('keeps the first package CSS when code colors change before it arrives', async () => {
    const css = Promise.withResolvers<string>()
    readCss.mockReturnValueOnce(css.promise)
    const state: ThemesState = { installed: [PACK_THEME], chosen: PACK_THEME.id, failed: null }
    await act(async () => receiveThemes(state))
    await act(async () =>
      receiveThemes({
        ...state,
        tweaks: {
          [PACK_THEME.id]: {
            tweak: { version: 1, light: { colors: { 'bg-code-block': '#abcdef' } } },
          },
        },
      }),
    )
    expect(readCss).toHaveBeenCalledTimes(1)
    css.resolve('.late-package { opacity: 0.8; }')
    await waitFor(() => {
      const custom = document.head.querySelector('style[data-kettu-theme-style="custom"]')
      expect(custom?.textContent).toContain('.late-package')
    })
    const tokens = document.head.querySelector('style[data-kettu-theme-style="tokens"]')
    expect(tokens?.textContent).toContain('#abcdef')
  })

  it('keeps incomplete typed colors and flushes the last valid edits on leaving', async () => {
    await act(async () =>
      receiveThemes({ installed: [PACK_THEME], chosen: PACK_THEME.id, failed: null }),
    )
    const view = render(
      <TooltipProvider>
        <ThemeHome id={PACK_THEME.id} tab="installed" back={() => {}} />
      </TooltipProvider>,
    )
    await settle()
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    const fields = view.container.querySelectorAll<HTMLInputElement>('.mx-theme-ic-input')
    expect(fields).toHaveLength(2)
    for (const field of fields) {
      fireEvent.change(field, { target: { value: '#12' } })
      expect(field.value).toBe('#12')
      expect(field.getAttribute('aria-invalid')).toBe('true')
    }
    expect(setTweakMock).not.toHaveBeenCalled()
    fireEvent.change(fields[0]!, { target: { value: '#112233' } })
    fireEvent.change(fields[1]!, { target: { value: '#fedcba' } })
    view.unmount()
    await settle()
    expect(setTweakMock).toHaveBeenCalledTimes(1)
    const saved = setTweakMock.mock.calls[0]?.[1].tweak
    expect(saved?.light?.colors ?? saved?.dark?.colors).toMatchObject({
      'code-inline': '#112233',
      'bg-code-inline': '#fedcba',
    })
  })

  it('debounces rapid range slider and color picker drags into a single setTweak IPC call', async () => {
    await act(async () =>
      receiveThemes({
        installed: [PACK_THEME],
        chosen: PACK_THEME.id,
        failed: null,
      }),
    )

    render(
      <TooltipProvider>
        <ThemeHome id={PACK_THEME.id} tab="installed" back={() => {}} />
      </TooltipProvider>,
    )
    await settle()

    vi.useFakeTimers()

    // 1. Rapid range slider drag ticks must coalesce into 1 debounced setTweak call.
    const slider = screen.getByRole('slider', { name: 'Surface blur' })
    for (const val of ['10', '14', '18', '22', '26']) {
      fireEvent.change(slider, { target: { value: val } })
      vi.advanceTimersByTime(30)
    }
    expect(setTweakMock).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(200)
      await Promise.resolve()
    })
    expect(setTweakMock).toHaveBeenCalledTimes(1)
    expect(setTweakMock.mock.calls[0]?.[1].tweak.options).toEqual({ 'blur-amount': 26 })

    // 2. Open Custom inline code colors and drag the native <input type="color"> rapidly.
    setTweakMock.mockClear()
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    const fgPicker = document.querySelector<HTMLInputElement>(
      'input[type="color"].mx-theme-ic-picker',
    )
    expect(fgPicker).toBeTruthy()
    for (const hex of ['#112233', '#223344', '#334455', '#445566']) {
      fireEvent.change(fgPicker!, { target: { value: hex } })
      vi.advanceTimersByTime(30)
    }
    // Must NOT flush synchronously on every color picker drag event.
    expect(setTweakMock).not.toHaveBeenCalled()

    // Blurring flushes the final color cleanly.
    await act(async () => {
      fireEvent.blur(fgPicker!)
      await Promise.resolve()
    })
    expect(setTweakMock).toHaveBeenCalledTimes(1)
    const savedTweak = setTweakMock.mock.calls[0]?.[1].tweak
    expect(
      savedTweak?.light?.colors?.['code-inline'] ?? savedTweak?.dark?.colors?.['code-inline'],
    ).toBe('#445566')
  })
})

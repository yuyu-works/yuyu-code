import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { hostVersionOf, prepareWorkflowForHostSave } from './workflow-host-save'

const state = vi.hoisted(() => ({
  web: false,
  primary: null as string | null,
  paired: undefined as string | undefined,
}))
vi.mock('@renderer/lib/platform', () => ({
  get isWeb() {
    return state.web
  },
}))
vi.mock('@renderer/stores/hosts', () => ({
  useHostsStore: {
    getState: () => ({
      status: { hosts: [{ id: 'paired', version: state.paired }] },
      kept: [{ id: 'paired', version: '9.9.9' }],
    }),
  },
}))
vi.mock('@renderer/stores/web-host', () => ({
  useWebHostStore: { getState: () => ({ host: { version: state.primary } }) },
}))
vi.mock('@renderer/components/ui/toast', () => ({ toast: vi.fn() }))
vi.mock('@renderer/lib/i18n', () => ({ i18n: { t: (key: string) => key } }))

const yaml = 'format: 2\nlimits:\n  parallel: 4\n'

describe('workflow save target', () => {
  beforeEach(() => {
    state.web = false
    state.primary = null
    state.paired = undefined
  })

  it('keeps parallel on the local desktop only when neither remote reports a version', () => {
    expect(hostVersionOf(null)).toBeNull()
    expect(prepareWorkflowForHostSave(yaml, null).text).toBe(yaml)
    expect(hostVersionOf('paired')).toBeUndefined()
    expect(prepareWorkflowForHostSave(yaml, 'paired').strippedParallel).toBe(true)
    state.web = true
    expect(hostVersionOf(null)).toBeUndefined()
    const web = prepareWorkflowForHostSave(yaml, null)
    expect(web.text).not.toContain('parallel')
    expect(web.notice).not.toBeNull()
  })

  it('uses the target’s reported version against the Yuyu release mapping', () => {
    state.web = true
    state.primary = '0.1.109'
    state.paired = SINCE_KETTU_0_1_109 ?? '9.9.9'
    expect(hostVersionOf(null)).toBe(state.primary)
    expect(prepareWorkflowForHostSave(yaml, null).strippedParallel).toBe(true)
    expect(hostVersionOf('paired')).toBe(state.paired)
    expect(prepareWorkflowForHostSave(yaml, 'paired').strippedParallel).toBe(
      SINCE_KETTU_0_1_109 === null,
    )
  })

  it('preserves invalid input so that validation still rejects it', () => {
    const invalid = yaml.replace('parallel: 4', 'parallel: -1')
    const result = prepareWorkflowForHostSave(invalid, 'paired')
    expect(result.invalidParallel).toBe(true)
    expect(result.text).toBe(invalid)
  })
})

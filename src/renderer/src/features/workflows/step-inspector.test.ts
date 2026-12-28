import { describe, expect, it } from 'vitest'
import { sessionKey } from '@shared/session-keys'
import { resolveStepSession } from '@renderer/features/tasks/step-session'
import { onHost } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { defaultOutcomeName } from './outcome-name'

describe('workflow editor localization helpers', () => {
  it('formats default branch names in en and zh-CN', () => {
    expect(defaultOutcomeName(1, i18n.getFixedT('en', 'tasks'))).toBe('Branch 2')
    expect(defaultOutcomeName(1, i18n.getFixedT('zh-CN', 'tasks'))).toBe('分支 2')
  })

  it('resolves common:actions.back in both languages without falling back to English', () => {
    expect(i18n.t('common:actions.back', { lng: 'en' })).toBe('Back')
    expect(i18n.t('common:actions.back', { lng: 'zh-CN' })).toBe('返回')
  })
})

describe('workflow step session routing', () => {
  const host = 'a'.repeat(32)
  const remoteId = sessionKey(host, 's')
  const local = { id: 's', projectPath: '/local' }
  const remote = { id: remoteId, projectPath: onHost(host, '/loaded') }

  it('ignores a local session with the same bare ID as a remote step', () => {
    expect(resolveStepSession({ s: local }, 's', '/task', host, '/step')).toEqual({
      id: remoteId,
      projectPath: onHost(host, '/step'),
      learnHostId: host,
    })
  })

  it('keeps an unloaded remote step on its host even without a project path', () => {
    expect(resolveStepSession({}, 's', '/task', host)).toEqual({
      id: remoteId,
      projectPath: onHost(host, ''),
      learnHostId: host,
    })
  })

  it('uses the loaded target for both bare and already scoped IDs', () => {
    const sessions = { s: local, [remoteId]: remote }
    expect(resolveStepSession(sessions, 's', '/task', host)).toEqual(remote)
    expect(resolveStepSession(sessions, remoteId, '/task', host)).toEqual(remote)
  })

  it('keeps the scoped ID and path when only the session key identifies the host', () => {
    expect(resolveStepSession({ s: local }, remoteId, '/task')).toEqual({
      id: remoteId,
      projectPath: onHost(host, ''),
      learnHostId: host,
    })
    expect(resolveStepSession({}, remoteId, onHost(host, '/task'))).toEqual({
      id: remoteId,
      projectPath: onHost(host, '/task'),
      learnHostId: host,
    })
  })

  it('rejects a cached row whose ID does not match the target key', () => {
    expect(resolveStepSession({ [remoteId]: local }, 's', '/task', host, '/step')).toEqual({
      id: remoteId,
      projectPath: onHost(host, '/step'),
      learnHostId: host,
    })
  })

  it('does not fall back to a different host embedded in the input ID', () => {
    const other = 'b'.repeat(32)
    const id = sessionKey(other, 's')
    const sessions = { [id]: { id, projectPath: onHost(other, '/other') } }
    expect(resolveStepSession(sessions, id, '/task', host, onHost(host, '/step'))).toEqual({
      id: remoteId,
      projectPath: onHost(host, '/step'),
      learnHostId: host,
    })
  })

  it('preserves local and scoped lookups when no step host is specified', () => {
    const sessions = { s: local, [remoteId]: remote }
    expect(resolveStepSession(sessions, 's', '/task')).toEqual(local)
    expect(resolveStepSession(sessions, remoteId, '/task')).toEqual(remote)
    expect(resolveStepSession({}, 's', '/task')).toEqual({ id: 's', projectPath: '/task' })
  })
})

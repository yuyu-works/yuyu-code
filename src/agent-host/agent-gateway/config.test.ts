import { describe, expect, it } from 'vitest'
import {
  catalogModels,
  claudeGoesTo,
  configuredClaudeGateway,
  configuredCodexGateway,
} from './config'

const FILE = '/home/me/.claude/settings.json'
const claude = (settings: Record<string, unknown>, env: Record<string, string> = {}) =>
  configuredClaudeGateway(env, settings, 'linux', FILE)

describe('configuredClaudeGateway', () => {
  it('sends the token to the address beside it, with the headers of the settings', () => {
    expect(
      claude({
        env: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080/',
          ANTHROPIC_AUTH_TOKEN: 'secret',
          ANTHROPIC_CUSTOM_HEADERS: 'X-Team: a',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.2',
        },
        model: 'opus',
      }),
    ).toEqual({
      baseUrl: 'http://127.0.0.1:8080',
      protocol: 'anthropic',
      authKind: 'bearer',
      key: 'secret',
      headers: { 'X-Team': 'a' },
      file: FILE,
      named: new Set(['glm-5.2', 'opus']),
      menu: [],
    })
  })

  it('takes the models of the menu the settings spell out, in their order', () => {
    const options = [{ model: 'auto/kimi-k3[1m]', label: 'Kimi K3' }, { model: 'glm-5.2' }, {}]
    const gateway = claude({
      env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080', ANTHROPIC_AUTH_TOKEN: 'secret' },
      modelPicker: { options },
    })
    expect(gateway?.menu).toEqual(['auto/kimi-k3[1m]', 'glm-5.2'])
    expect([...gateway!.named]).toEqual(['auto/kimi-k3[1m]', 'glm-5.2'])
  })

  it('takes an API key, and names no file for an address of the environment', () => {
    const env = { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_API_KEY: 'k' }
    expect(claude({}, env)).toMatchObject({ authKind: 'x-api-key', key: 'k', file: null })
  })

  it('is none for Anthropic, a cloud provider, a relayed subscription or another scheme', () => {
    const of = (env: Record<string, string>) => claude({ env })
    const url = 'https://gateway.example'
    const token = { ANTHROPIC_AUTH_TOKEN: 't' }
    expect(of(token)).toBeNull()
    expect(of({ ...token, ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).toBeNull()
    expect(of({ ...token, ANTHROPIC_BASE_URL: url, CLAUDE_CODE_USE_BEDROCK: '1' })).toBeNull()
    expect(of({ ANTHROPIC_BASE_URL: url })).toBeNull()
    expect(of({ ...token, ANTHROPIC_BASE_URL: 'file:///etc' })).toBeNull()
  })

  it('rejects mixed credentials, subscription tokens and unsafe gateway addresses', () => {
    const key = { ANTHROPIC_API_KEY: 'secret' }
    const env = { ANTHROPIC_BASE_URL: 'https://new.example' }
    expect(claude({ env }, key)).toBeNull()
    expect(claude({ env: key }, env)).toBeNull()
    expect(claude({ env: { ...key, ...env } }, { CLAUDE_CODE_OAUTH_TOKEN: 't' })).toBeNull()
    expect(configuredClaudeGateway({}, { env: key }, 'linux', FILE, { env })).toBeNull()
    for (const url of ['http://remote.example', 'https://u:p@host', 'https://host/?token=k']) {
      expect(claude({ env: { ...key, ANTHROPIC_BASE_URL: url } })).toBeNull()
    }
  })

  it('tells a session whose folder sends it elsewhere', () => {
    const settings = { env: { ANTHROPIC_BASE_URL: 'https://other.example' } }
    expect(claudeGoesTo('other.example', {}, settings, 'linux')).toBe(true)
    expect(claudeGoesTo('gateway.example', {}, settings, 'linux')).toBe(false)
  })
})

describe('configuredCodexGateway', () => {
  const codex = (
    entry: Record<string, unknown>,
    options: { id?: string } = {},
  ) => {
    const id = options.id ?? 'gw'
    return configuredCodexGateway(
      { model_provider: id, model: 'kimi-k3', model_providers: { [id]: entry } },
      '/home/me/.codex/config.toml',
    )
  }
  const base_url = 'https://gateway.example/v1'

  it('reads the key and headers only from the selected provider entry', () => {
    expect(codex({ base_url, experimental_bearer_token: 'a' })).toMatchObject({
      baseUrl: base_url,
      protocol: 'responses',
      authKind: 'bearer',
      key: 'a',
      named: new Set(['kimi-k3']),
    })
    expect(codex({ base_url, http_headers: { 'X-Team': 'core' } })?.headers).toEqual({
      'X-Team': 'core',
    })
  })

  it('never borrows credentials from a sign-in or arbitrary environment names', () => {
    expect(codex({ base_url, requires_openai_auth: true })).toBeNull()
    expect(codex({ base_url, env_key: 'OPENAI_API_KEY' })).toBeNull()
    expect(codex({ base_url, env_http_headers: { 'X-Team': 'TEAM' } })).toBeNull()
    expect(codex({ base_url })?.key).toBeNull()
  })

  it("is none for OpenAI and for a provider of Kettu's", () => {
    const token = { experimental_bearer_token: 'a' }
    expect(codex({ ...token, base_url: 'https://api.openai.com/v1' })).toBeNull()
    expect(codex({ ...token, base_url }, { id: 'kettu_x' })).toBeNull()
    expect(configuredCodexGateway({}, '')).toBeNull()
  })

  it('takes the models a catalog shows', () => {
    const models = [
      { slug: 'kimi-k3', visibility: 'list' },
      { slug: 'inner', visibility: 'hide' },
    ]
    expect(catalogModels(JSON.stringify({ models }))).toEqual(['kimi-k3'])
    expect(catalogModels('{')).toEqual([])
  })
})

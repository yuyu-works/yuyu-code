import {
  isSensitiveFieldName,
  isSensitiveProviderHeader,
  LEFT_OUT,
  providerHeaderTokens,
  providerUrlSecrets,
  sanitizeProviderUrl,
} from '@shared/left-out-values'
import { addLogSecret } from '@shared/log/process-log'
import { createRedactor, REDACTED } from '@shared/log/redact'
import type { ProviderStatus, ProviderTestInput } from '@shared/providers'
import { HostError } from '../errors'

type ProviderHeaders = Record<string, string>

export function clientHeaders(headers: ProviderHeaders): ProviderHeaders {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      isSensitiveProviderHeader(name, value) ? LEFT_OUT : value,
    ]),
  )
}

/** The editor sends all rows back. Only reuse a masked value for its original header. */
export function resolveHeaders(input: ProviderHeaders, stored: ProviderHeaders): ProviderHeaders {
  const headers = { ...input }
  for (const [name, value] of Object.entries(input)) {
    if (value.trim() !== LEFT_OUT) continue
    if (!Object.hasOwn(stored, name) || !isSensitiveProviderHeader(name, stored[name])) {
      throw new HostError('invalid_params', 'The masked header must be entered again.')
    }
    headers[name] = stored[name]
  }
  return headers
}

type ProviderFields = Pick<
  ProviderTestInput,
  'headers' | 'endpoints' | 'baseUrl' | 'balanceSpec'
> & {
  status?: ProviderStatus
}

function providerSecrets(provider: ProviderFields): Set<string> {
  const secrets = new Set<string>()
  for (const [name, value] of Object.entries(provider.headers ?? {})) {
    if (!isSensitiveProviderHeader(name, value)) continue
    // An ordinary short header like X-Channel: 1 would corrupt every HTTP 401 message.
    const credential =
      isSensitiveFieldName(name) ||
      /(?:key|token|secret|authentication|protection-bypass)$/i.test(name)
    if (value.length >= 8 || credential) secrets.add(value)
    for (const token of providerHeaderTokens(value)) secrets.add(token)
  }
  const urls = [
    provider.baseUrl,
    provider.balanceSpec?.url,
    ...Object.values(provider.endpoints ?? {}),
    ...Object.values(provider.status?.protocols ?? {}).map((result) => result.url),
  ]
  for (const url of urls) {
    if (!url) continue
    for (const secret of providerUrlSecrets(url)) secrets.add(secret)
  }
  secrets.delete('')
  return secrets
}

export function maskProviderSecretsInLogs(provider: ProviderFields): void {
  for (const secret of providerSecrets(provider)) addLogSecret(secret)
}

export function providerErrorRedactor(apiKey: string | null, provider: ProviderFields) {
  // The process log ignores short secrets. An upstream error can echo even a short token.
  const secrets = [...providerSecrets(provider)].sort((a, b) => b.length - a.length)
  const redact = createRedactor({ secrets: () => (apiKey ? [apiKey] : []) })
  return (text: string) => {
    text = text.replace(/https?:\/\/[^\s"']+/gi, (raw) =>
      sanitizeProviderUrl(raw)?.stripped === false ? raw : REDACTED,
    )
    for (const secret of secrets) {
      text = text.replaceAll(secret, secret.length < REDACTED.length ? '*' : REDACTED)
    }
    return redact(text)
  }
}

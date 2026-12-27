import { isSensitiveProviderHeader, LEFT_OUT, sanitizeProviderUrl } from '@shared/left-out-values'
import { addLogSecret } from '@shared/log/process-log'
import { createRedactor, REDACTED } from '@shared/log/redact'
import { providerSecrets, type ProviderFields } from '@shared/yuyu/provider-secrets'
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

export function maskProviderSecretsInLogs(provider: ProviderFields): void {
  for (const secret of providerSecrets(provider)) addLogSecret(secret)
}

export function providerErrorRedactor(
  apiKey: string | null,
  provider: ProviderFields,
  /** Include even short keys and private header values in errors shown outside the host. */
  includeShortSecrets = false,
  extraSecrets: Iterable<string> = [],
) {
  // The process log ignores short secrets. An upstream error can echo even a short token.
  const values = providerSecrets(provider, includeShortSecrets)
  if (includeShortSecrets && apiKey) values.add(apiKey)
  for (const value of extraSecrets) if (value) values.add(value)
  const secrets = [...values].sort((a, b) => b.length - a.length)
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

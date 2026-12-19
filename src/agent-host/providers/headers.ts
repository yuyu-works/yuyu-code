import { isSensitiveProviderHeader, LEFT_OUT, sanitizeProviderUrl } from '@shared/left-out-values'
import { addLogSecret } from '@shared/log/process-log'
import { createRedactor, REDACTED } from '@shared/log/redact'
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

function headerSecrets(headers: ProviderHeaders): string[] {
  const secrets: string[] = []
  for (const [name, value] of Object.entries(headers)) {
    if (!isSensitiveProviderHeader(name, value)) continue
    secrets.push(value)
    const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)?.[1]
    if (token) secrets.push(token)
  }
  return secrets
}

export function maskHeaderSecretsInLogs(headers: ProviderHeaders): void {
  for (const secret of headerSecrets(headers)) addLogSecret(secret)
}

export function providerErrorRedactor(apiKey: string | null, headers: ProviderHeaders = {}) {
  // The process log ignores short secrets. An upstream error can echo even a short token.
  const secrets = headerSecrets(headers)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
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

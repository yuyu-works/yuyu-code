import type { ProviderBalanceSpec, ProviderTestResult } from '@shared/providers'

/**
 * The balance spec a new provider is saved with after its connection test: the reader detection
 * found, none when the provider answered without a balance endpoint, else the one asked for. A
 * detection that could not ask the provider settles nothing, so `auto` stays and asks again.
 */
export function balanceSpecAfterTest(
  asked: ProviderBalanceSpec | null,
  testResult: ProviderTestResult | null,
): ProviderBalanceSpec | null {
  if (asked?.reader !== 'auto' || !testResult) return asked
  if (testResult.detectedBalanceSpec) return testResult.detectedBalanceSpec
  const answered = testResult.outcome === 'ok' || testResult.outcome === 'no_models_endpoint'
  return answered && !testResult.balanceDetectionFailed ? null : asked
}

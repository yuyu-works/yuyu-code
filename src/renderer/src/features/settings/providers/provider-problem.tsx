import { useTranslation } from 'react-i18next'
import { providerProblemLabelKey, type ProviderProblem } from './provider-problem-kind'

export function ProviderProblemLabel({ problem }: { problem: ProviderProblem }) {
  const { t } = useTranslation('settings')
  const label = t(providerProblemLabelKey(problem.kind))
  const warn =
    problem.kind === 'notRunning' || problem.kind === 'keyHeld' || problem.kind === 'headersHeld'
  return (
    <span className="kmp-st" data-tone={warn ? 'warn' : 'bad'} title={label}>
      <span>{label}</span>
    </span>
  )
}

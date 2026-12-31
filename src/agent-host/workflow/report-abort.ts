import type { ReportAbortCode, ReportStage } from './engine'

export function reportAbortMessage(
  code: ReportAbortCode,
  stage: ReportStage,
  timeoutMs: number,
): string {
  if (code === 'cancelled') {
    if (stage === 'commit') {
      return 'report_step was cancelled while committing the step report. Check the step status before retrying.'
    }
    return `report_step was cancelled during ${stage}; the report was not committed.`
  }
  switch (stage) {
    case 'lock_wait':
      return `report_step timed out after ${timeoutMs}ms while waiting for the workflow engine lock. The report was not committed; please retry report_step.`
    case 'verify_document':
      return `report_step timed out after ${timeoutMs}ms while verifying the document artifact. The report was not committed; please retry report_step.`
    case 'verify_deliverables':
      return `report_step timed out after ${timeoutMs}ms while checking deliverable files. The report was not committed; please retry report_step.`
    case 'commit':
      return `report_step timed out after ${timeoutMs}ms while committing the step report. Please retry or check the step status.`
    default:
      return `report_step timed out after ${timeoutMs}ms before validation started. The report was not committed; please retry report_step.`
  }
}

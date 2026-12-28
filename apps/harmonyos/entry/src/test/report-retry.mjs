import { AccountService, AccountSession } from '../../../yuyu_kit/src/main/ets/index.ts';

// Exercise the real multipart encoder without a sign-in or network access.
export function recordReportRetries(accountSession, firstStatus = 408) {
  const uploads = [];
  const session = new AccountSession(new AccountService({}), {}, { randomToken: () => 'sample' }, () => {});
  session.request = async ({ body, headers }) => {
    uploads.push(await new Response(body, { headers }).formData());
    if (uploads.length === 1) return { status: firstStatus, body: '' };
    if (uploads.length === 2) return { status: 429, body: '' };
    return { status: 201, body: '{"id":"KR-123ABC"}' };
  };
  accountSession.supportsReportAssistant = async () => true;
  accountSession.submitReport = session.submitReport.bind(session);
  return uploads;
}

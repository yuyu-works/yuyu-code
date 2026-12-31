// Signing in to a team's server, for every page that can ask for it: where the browser goes, and
// why it brought no account back.

import type { TFunction } from 'i18next'
import type { AccountStatus } from '@shared/account'
import type { InstanceAccountSession, SavedInstanceRecord } from '@shared/instances'
import { openSettings, openTeamServerAdd } from '@renderer/stores/view'
import type { TeamTranslate } from './team-i18n'

export interface SignInProblem {
  title: string
  body: string
  /** What has to be done before signing in again can work. */
  fix?: { text: string; run: () => void }
}

/** Where the browser signs in to a company server. */
export function companyLoginHost({
  identityProviders,
  origin,
}: Pick<SavedInstanceRecord, 'identityProviders' | 'origin'>): string {
  const oidc = identityProviders.find((provider) => provider.type === 'oidc')
  return (oidc && URL.parse(oidc.issuer)?.host) ?? URL.parse(origin)?.host ?? origin
}

/** Waits for the browser, or for the user to open its address there when the app could not. */
export function isSignInOpen(session: InstanceAccountSession | null | undefined): boolean {
  return (
    session?.state === 'signing-in' || (session?.failure === 'local' && Boolean(session.signInUrl))
  )
}

/** Null when no sign-in was tried, or it is still open or was given up here. */
export function companySignInProblem(
  t: TeamTranslate,
  { name, origin }: Pick<SavedInstanceRecord, 'name' | 'origin'>,
  session: InstanceAccountSession | null | undefined,
  clientVersion: string,
  returnToInvite?: string,
): SignInProblem | null {
  if (!session || isSignInOpen(session)) return null
  switch (session.failure) {
    case 'certificate-changed':
      return {
        title: t('teamInstances.home.certChangedTitle', { server: name }),
        body: t('teamInstances.home.certChangedBody'),
        fix: {
          text: t('teamInstances.invite.checkServerAction'),
          run: () => openTeamServerAdd({ initialUrl: origin, returnToInvite }),
        },
      }
    case 'instance-mismatch':
      return {
        title: t('teamInstances.home.differentServerTitle', {
          host: URL.parse(origin)?.host ?? origin,
        }),
        body: t('teamInstances.home.differentServerBody'),
        fix: {
          text: t('teamInstances.home.addAgain'),
          run: () => openTeamServerAdd({ initialUrl: origin, returnToInvite }),
        },
      }
    case 'upgrade-required':
      return {
        title: t('teamInstances.home.upgradeTitle'),
        body: t('teamInstances.home.upgradeBody', {
          server: name,
          minimum: session.minimumClientVersion ?? '',
          current: clientVersion,
        }),
        fix: {
          text: t('teamInstances.common.checkForUpdates'),
          run: () => openSettings('about'),
        },
      }
    case 'policy-blocked':
      return {
        title: t('teamInstances.home.policyUpdateTitle', { server: name }),
        body: t('teamInstances.home.policyUpdateBody'),
      }
    case 'disabled':
      return {
        title: t('teamInstances.home.disabledTitle', { server: name }),
        body: t('teamInstances.home.disabledBody'),
      }
    case 'not-provisioned':
      return {
        title: t('teamInstances.browserSignIn.notProvisionedTitle'),
        body: t('teamInstances.browserSignIn.notProvisionedBody'),
      }
    case 'provider-failed':
      return {
        title: t('teamInstances.browserSignIn.rejectedTitle'),
        body: t('teamInstances.browserSignIn.providerFailedBody'),
      }
    case 'wrong-server':
      return {
        title: t('teamInstances.browserSignIn.wrongServerTitle'),
        body: t('teamInstances.browserSignIn.wrongServerBody'),
      }
    case 'no-access':
      return {
        title: t('teamInstances.home.noAccessTitle', { server: name }),
        body: t('teamInstances.home.noAccessBody'),
      }
    case 'signed-out-for-safety':
      return {
        title: t('teamInstances.home.signedOutForSafetyTitle', { server: name }),
        body: t('teamInstances.home.signedOutForSafetyBody'),
      }
    case 'signed-out-elsewhere':
      return {
        title: t('teamInstances.home.signedOutElsewhereTitle', { server: name }),
        body: t('teamInstances.home.signedOutElsewhereBody'),
      }
    case 'signed-out-by-admin':
      return {
        title: t('teamInstances.home.signedOutByAdminTitle', { server: name }),
        body: t('teamInstances.home.signedOutByAdminBody'),
      }
    case 'sign-in-unconfirmed':
      return {
        title: t('teamInstances.home.unconfirmedTitle'),
        body: t('teamInstances.home.unconfirmedBody', { server: name }),
      }
    case 'network':
      return {
        title: t('teamInstances.home.unreachableTitle', { server: name }),
        body: t('teamInstances.home.unreachableBody'),
      }
    case 'timeout':
      return {
        title: t('teamInstances.browserSignIn.timeoutTitle'),
        body: t('teamInstances.browserSignIn.timeoutBody'),
      }
    case 'cancelled':
      // The browser reports access_denied for both a cancellation and an account without access.
      return {
        title: t('teamInstances.browserSignIn.rejectedTitle'),
        body: t('teamInstances.browserSignIn.cancelledBody'),
      }
    case 'local':
    case 'service':
      return {
        title: t('teamInstances.browserSignIn.rejectedTitle'),
        body: t('teamInstances.browserSignIn.rejectedBody', { server: name }),
      }
    default:
      return null
  }
}

/**
 * Why a sign-in came to nothing, for a toast where no page shows it. A server that was not reached,
 * or is in trouble, is worth another try later.
 */
export function failedSignInText(
  t: TeamTranslate,
  instance: Pick<SavedInstanceRecord, 'name' | 'origin'>,
  session: InstanceAccountSession,
  clientVersion: string,
): Pick<SignInProblem, 'title' | 'body'> | null {
  const server = instance.name
  if (session.failure === 'network') {
    return {
      title: t('teamInstances.home.unreachableTitle', { server }),
      body: t('teamInstances.home.unreachableTryLater'),
    }
  }
  if (session.failure === 'service') {
    return {
      title: t('teamInstances.home.serverErrorTitle', { server }),
      body: t('teamInstances.home.serverErrorBody'),
    }
  }
  return companySignInProblem(t, instance, session, clientVersion)
}

/** The same for the user's own account. */
export function ownSignInProblem(
  t: TeamTranslate,
  ts: TFunction<'settings'>,
  status: AccountStatus | null,
): SignInProblem | null {
  const failure = status?.state === 'signed-out' ? status.failure : null
  return (
    failure && {
      title: t('teamInstances.browserSignIn.rejectedTitle'),
      body: ts(`account.failures.${failure}`),
    }
  )
}

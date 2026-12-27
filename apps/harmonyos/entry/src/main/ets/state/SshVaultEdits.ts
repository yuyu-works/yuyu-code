import type {
  SshCredentialUpsertInput,
  SshServerUpsertInput,
  SshVaultFullSnapshot,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { HostRequestNotStarted, isUnsentHostRequest } from './HostSessions';
import { classifyHostLoadFailure } from '../yuyu/YuyuServerCopy';

export type SshSaveProblem = 'none' | 'notSent' | 'rejected' | 'unsupported' | 'uncertain' | 'ambiguous' | 'matched';

export function sshSaveProblem(error: Error): SshSaveProblem {
  if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error)) return 'notSent';
  const failure = classifyHostLoadFailure(error);
  if (failure.kind === 'older') return 'unsupported';
  if (failure.code === 'invalid_params' || failure.code === 'forbidden' || failure.code === 'unavailable') {
    return 'rejected';
  }
  return 'uncertain';
}

// A new credential may share its name with an older one. Only a new id can be our lost reply.
// Keep just identifying metadata while waiting for a read, never the credential input.
export interface SshSaveCheck {
  kind: 'server' | 'credential';
  matches: (snapshot: SshVaultFullSnapshot) => string[];
}

export function serverSaveCheck(input: SshServerUpsertInput, before: SshVaultFullSnapshot): SshSaveCheck {
  const known = new Set(before.servers.map(server => server.id));
  return {
    kind: 'server',
    matches: (snapshot: SshVaultFullSnapshot): string[] => snapshot.servers.filter(server =>
      !server.deletedAt && (input.id ? server.id === input.id :
        !known.has(server.id) && server.alias === input.alias && server.host === input.host &&
        server.port === input.port && server.username === input.username)).map(server => server.id),
  };
}

export function credentialSaveCheck(input: SshCredentialUpsertInput, before: SshVaultFullSnapshot): SshSaveCheck {
  const known = new Set(before.credentials.map(credential => credential.id));
  const id = input.id;
  const label = input.label.trim().slice(0, 80).trim(); // MAX_CRED_NAME_CHARS on the host.
  const type = input.authType;
  const provider = input.agentProvider ?? 'system';
  return {
    kind: 'credential',
    matches: (snapshot: SshVaultFullSnapshot): string[] => snapshot.credentials.filter(credential =>
      !credential.deletedAt && (id ? credential.id === id :
        !known.has(credential.id) && credential.label === label && credential.authType === type &&
        (type !== 'agent' || (credential.agentProvider ?? 'system') === provider))).map(credential => credential.id),
  };
}

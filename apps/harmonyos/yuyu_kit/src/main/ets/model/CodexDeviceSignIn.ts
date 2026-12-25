// Remote Codex ChatGPT device-code sign-in protocol helpers and ephemeral state machine.
// Matches desktop host (`src/shared/codex-login.ts`, `src/agent-host/agents.ts`),
// iOS (`CodexDeviceSignIn.swift`), and Android (`HostClientAdmin.kt`).
// Device codes stay strictly in ephemeral memory and are never logged or persisted.

import { encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { AgentAuthMethod, RichAgentStatus } from './HostAdminModels';

export const CODEX_DEVICE_METHOD_ID: string = 'chat-gpt-device-code';
export const CODEX_DEVICE_PAGE: string = 'https://auth.openai.com/codex/device';
export const CODEX_DEVICE_CODE_REGEX: RegExp = /^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/;
export const CODEX_SIGN_IN_ID_MAX_LEN: number = 128;

export interface AgentSignInLinkEvent {
  agentId: string;
  url: string;
  signInId?: string;
  deviceCode?: string;
}

export type CodexDeviceSignInPhase =
  | 'idle'
  | 'starting'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'unsupported'
  | 'offline'
  | 'cancelled';

export type CodexDeviceSignInFailureKind = 'unsupported' | 'offline' | 'failed';

export interface CodexDeviceSignInErrorClassification {
  kind: CodexDeviceSignInFailureKind;
  code: string | null;
}

export interface CodexDeviceSignInSnapshot {
  phase: CodexDeviceSignInPhase;
  attemptId: string | null;
  code: string | null;
  page: string;
  errorCode: string | null;
}

export interface CodexDeviceSignInTransport {
  authenticate(agentId: string, methodId: string, signInId: string): Promise<void>;
  cancelSignIn(agentId: string, signInId: string): Promise<void>;
  subscribeSignInLink(listener: (event: AgentSignInLinkEvent) => void): () => void;
}

export class CodexSignInTransportError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CodexSignInTransportError';
    this.code = code;
  }
}

export function isValidCodexDeviceCode(value: string | undefined): boolean {
  return typeof value === 'string' && CODEX_DEVICE_CODE_REGEX.test(value);
}

/**
 * Generates a lowercase RFC 4122 UUID v4 for scoping a single `agents.authenticate` /
 * `agents.signInLink` / `agents.cancelSignIn` attempt.
 */
export function createCodexSignInId(): string {
  const bytes = currentCryptoPrimitives().randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = encodeHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Older hosts offer the same method in a terminal (or omit `delegated: true`) and cannot
 * hand a one-time device code back to a paired phone.
 */
export function supportsCodexDeviceSignIn(agent: RichAgentStatus | undefined): boolean {
  if (agent === undefined || !agent.enabled) return false;
  const harness = agent.harnessId !== undefined && agent.harnessId.length > 0 ? agent.harnessId : agent.id;
  if (harness !== 'codex') return false;
  const methods: AgentAuthMethod[] | undefined = agent.authMethods;
  if (!Array.isArray(methods)) return false;
  for (let i = 0; i < methods.length; i++) {
    const method = methods[i];
    if (method.id === CODEX_DEVICE_METHOD_ID && method.type === 'agent' && method.delegated === true) {
      return true;
    }
  }
  return false;
}

/** Whether the UI should offer remote Codex device-code sign-in for this agent. */
export function offersCodexDeviceSignIn(
  agent: RichAgentStatus | undefined,
  officialDisabled: boolean = false,
): boolean {
  if (!supportsCodexDeviceSignIn(agent) || agent === undefined) return false;
  if (!agent.available) return false;
  if (officialDisabled || agent.officialDisabled === true) return false;
  return (
    agent.signIn === 'required' ||
    agent.signIn === 'expired' ||
    agent.credentialExpired === true
  );
}

/**
 * Extracts a validated one-time device code only when the event belongs to the active
 * agent and sign-in attempt and names the exact official Codex device verification page.
 */
export function matchCodexDeviceSignInCode(
  event: AgentSignInLinkEvent | undefined,
  expectedAgentId: string,
  expectedSignInId: string,
): string | null {
  if (event === undefined) return null;
  if (expectedAgentId.length === 0 || expectedSignInId.length === 0) return null;
  if (event.agentId !== expectedAgentId) return null;
  if (event.signInId !== expectedSignInId) return null;
  if (event.url !== CODEX_DEVICE_PAGE) return null;
  if (!isValidCodexDeviceCode(event.deviceCode)) return null;
  return event.deviceCode!;
}

/** Classifies RPC errors from `agents.authenticate` into user-facing failure categories. */
export function classifyCodexSignInError(code: string, message?: string): CodexDeviceSignInErrorClassification {
  const normCode = code.trim().toLowerCase();
  if (
    normCode === 'unknown_method' ||
    normCode === 'method_not_found' ||
    normCode === 'forbidden' ||
    normCode === 'invalid_params' ||
    normCode === 'not_implemented' ||
    normCode === 'unsupported'
  ) {
    return { kind: 'unsupported', code: normCode };
  }
  if (normCode === 'transport' || normCode === 'offline' || normCode === 'host_restarted') {
    return { kind: 'offline', code: normCode };
  }
  const normMsg = (message ?? '').trim().toLowerCase();
  if (normMsg === 'offline' || normMsg === 'host is offline') {
    return { kind: 'offline', code: 'offline' };
  }
  if (normMsg === 'host_restarted' || normMsg === 'transport') {
    return { kind: 'offline', code: normMsg };
  }
  if (
    normMsg.includes('unknown method') ||
    normMsg.includes('method not found') ||
    normMsg.includes('not implemented')
  ) {
    return { kind: 'unsupported', code: 'unknown_method' };
  }
  return { kind: 'failed', code: normCode.length > 0 ? normCode : null };
}

/**
 * Ephemeral controller for one Codex device-code sign-in flow.
 * Subscribes to `agents.signInLink` before sending `agents.authenticate`, wipes the device
 * code immediately on completion/failure/cancel/disconnect, and scopes cancellation to the
 * active `signInId`.
 */
export class CodexDeviceSignInController {
  private readonly agentId: string;
  private readonly transport: CodexDeviceSignInTransport;
  private readonly onChange: (snapshot: CodexDeviceSignInSnapshot) => void;
  private readonly generateId: () => string;

  private phase: CodexDeviceSignInPhase = 'idle';
  private attemptId: string | null = null;
  private code: string | null = null;
  private errorCode: string | null = null;
  private unsubscribe: (() => void) | null = null;
  private disposed: boolean = false;

  constructor(
    agentId: string,
    transport: CodexDeviceSignInTransport,
    onChange: (snapshot: CodexDeviceSignInSnapshot) => void,
    generateId: () => string = createCodexSignInId,
  ) {
    this.agentId = agentId;
    this.transport = transport;
    this.onChange = onChange;
    this.generateId = generateId;
  }

  snapshot(): CodexDeviceSignInSnapshot {
    return {
      phase: this.phase,
      attemptId: this.attemptId,
      code: this.code,
      page: CODEX_DEVICE_PAGE,
      errorCode: this.errorCode,
    };
  }

  isActive(): boolean {
    return this.attemptId !== null && (this.phase === 'starting' || this.phase === 'waiting');
  }

  async start(online: boolean, supported: boolean): Promise<boolean> {
    if (this.disposed) return false;
    if (this.isActive()) return false;
    if (!online) {
      this.clearAttempt();
      this.phase = 'offline';
      this.errorCode = 'offline';
      this.emit();
      return false;
    }
    if (!supported) {
      this.clearAttempt();
      this.phase = 'unsupported';
      this.errorCode = 'unsupported';
      this.emit();
      return false;
    }
    const signInId = this.generateId();
    if (signInId.length === 0 || signInId.length > CODEX_SIGN_IN_ID_MAX_LEN) {
      this.clearAttempt();
      this.phase = 'failed';
      this.errorCode = 'invalid_attempt';
      this.emit();
      return false;
    }

    this.attemptId = signInId;
    this.code = null;
    this.errorCode = null;
    this.phase = 'starting';
    // Subscribe before sending the request. Only the final RPC response confirms sign-in.
    this.unsubscribe = this.transport.subscribeSignInLink((event: AgentSignInLinkEvent): void => {
      if (this.disposed || this.attemptId !== signInId || this.code !== null) return;
      const matched = matchCodexDeviceSignInCode(event, this.agentId, signInId);
      if (matched === null) return;
      this.code = matched;
      this.phase = 'waiting';
      this.emit();
    });
    this.emit();

    try {
      await this.transport.authenticate(this.agentId, CODEX_DEVICE_METHOD_ID, signInId);
      if (this.disposed || this.attemptId !== signInId) return false;
      this.clearAttempt();
      this.phase = 'succeeded';
      this.errorCode = null;
      this.emit();
      return true;
    } catch (err) {
      if (this.disposed || this.attemptId !== signInId) return false;
      this.clearAttempt();
      const rawCode = err instanceof CodexSignInTransportError ? err.code : '';
      const rawMessage = err instanceof Error ? err.message : '';
      const classified = classifyCodexSignInError(rawCode, rawMessage);
      this.phase = classified.kind;
      this.errorCode = classified.code;
      this.emit();
      return false;
    }
  }

  cancel(): void {
    const activeId = this.attemptId;
    this.clearAttempt();
    if (activeId !== null) {
      this.phase = this.disposed ? 'idle' : 'cancelled';
      this.errorCode = null;
      if (!this.disposed) this.emit();
      void this.transport.cancelSignIn(this.agentId, activeId).catch((): void => {});
      return;
    }
    if (!this.disposed && this.phase !== 'idle') {
      this.phase = 'idle';
      this.errorCode = null;
      this.emit();
    }
  }

  handleConnectionChange(online: boolean): void {
    if (this.disposed || online) return;
    const activeId = this.attemptId;
    if (activeId === null) return;
    this.clearAttempt();
    this.phase = 'offline';
    this.errorCode = 'offline';
    this.emit();
    void this.transport.cancelSignIn(this.agentId, activeId).catch((): void => {});
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
  }

  private clearAttempt(): void {
    if (this.unsubscribe !== null) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.attemptId = null;
    this.code = null;
  }

  private emit(): void {
    if (!this.disposed) {
      this.onChange(this.snapshot());
    }
  }
}

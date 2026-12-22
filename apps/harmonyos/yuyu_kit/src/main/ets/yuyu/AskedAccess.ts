// What a request asks to use beyond what its title and command name, such as the network or a folder.

import type { PermissionRequest, RequestText } from '../model/DomainModels';

export function parseRequestTexts(_content: unknown): RequestText[] | undefined {
  return undefined;
}

/**
 * Whether it asks to use something its title and command don't name: it can only be allowed where
 * askedAccess is shown.
 */
export function asksForAccess(_permission: PermissionRequest): boolean {
  return false;
}

/** What it asks to use, a line each, in the language given. */
export function askedAccess(_permission: PermissionRequest, _shown: string): string[] {
  return [];
}

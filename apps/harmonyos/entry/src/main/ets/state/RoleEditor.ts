import type { EditableRole, EditableRoles, RoleDraft, SaveRoleParams } from '../../../../../yuyu_kit/src/main/ets/index';
import { utf8Encode } from '../../../../../yuyu_kit/src/main/ets/index';
import type { RolesProtocol } from './RolesProtocol';

export function roleDraft(source?: RoleDraft): RoleDraft {
  return {
    title: source?.title ?? '', description: source?.description ?? '', body: source?.body ?? '',
    suggests: {
      agent: source?.suggests.agent, model: source?.suggests.model, effort: source?.suggests.effort,
    },
    needs: { skills: source?.needs.skills.slice() ?? [], mcp: source?.needs.mcp.slice() ?? [] },
  };
}

export function roleTooLarge(body: string): boolean {
  return body.length > 32768 || utf8Encode(body).length > 32768;
}

export function roleSlug(title: string, taken: string[]): string {
  const words = title.toLowerCase().match(/[a-z0-9]+/g);
  const base = words?.join('-').slice(0, 48) || 'role';
  const occupied = new Set<string>(taken.map((s: string): string => s.toLowerCase()));
  let slug = base;
  let n = 2;
  while (occupied.has(slug)) slug = base + '-' + n++;
  return slug;
}

export function sameRole(a: RoleDraft | null, b: RoleDraft | null): boolean {
  if (a === null || b === null) return a === b;
  return a.title === b.title && a.description === b.description && a.body === b.body &&
    (a.suggests.agent ?? '') === (b.suggests.agent ?? '') &&
    (a.suggests.model ?? '') === (b.suggests.model ?? '') &&
    (a.suggests.effort ?? '') === (b.suggests.effort ?? '') &&
    JSON.stringify(a.needs.skills) === JSON.stringify(b.needs.skills) &&
    JSON.stringify(a.needs.mcp) === JSON.stringify(b.needs.mcp);
}

function userRole(list: EditableRoles, slug: string): EditableRole | null {
  return list.roles.find((r: EditableRole): boolean => r.origin.kind === 'user' && r.slug === slug) ?? null;
}

// The editor and its last unacknowledged write belong to the draft, not to a layout.
export interface RoleEdit {
  key: string;
  source: EditableRole | null;
  draft: RoleDraft;
  editor: RoleEditor;
  busy: boolean;
  question: '' | 'overwrite' | 'changed';
  failure: '' | 'save' | 'delete';
  notify?: (closed: boolean) => void;
}

export function closeRoleEdit(drafts: Map<string, RoleEdit[]>, hostId: string, edit: RoleEdit): void {
  edit.editor.close();
  const remaining = drafts.get(hostId)?.filter((item: RoleEdit): boolean => item !== edit);
  if (remaining?.length) drafts.set(hostId, remaining);
  else drafts.delete(hostId);
  edit.notify?.(true);
  edit.notify = undefined;
}

export class RoleEditor {
  private api: RolesProtocol;
  private original: EditableRole | null;
  private attempted?: SaveRoleParams;
  latest: EditableRole | null = null;
  private closed: boolean = false;

  constructor(api: RolesProtocol, original?: EditableRole) {
    this.api = api;
    this.original = original ?? null;
  }

  close(): void {
    this.closed = true;
  }

  private async read(): Promise<EditableRoles> {
    if (this.original?.origin.kind === 'plugin') throw new Error('Plugin roles are read-only');
    const generation = this.api.generation();
    const list = await this.api.editable();
    if (this.closed || generation !== this.api.generation()) throw new Error('offline');
    return list;
  }

  // A null result requires a decision. Confirm only the copy that prompted the question.
  async save(draft: RoleDraft, overwrite: boolean = false): Promise<EditableRole | null> {
    if (!draft.title.trim() || !draft.body.trim() || roleTooLarge(draft.body)) throw new Error('Invalid role');
    const next = roleDraft(draft);
    // Match the host's saved form without changing the text still in the editor.
    next.title = next.title.replace(/\s+/g, ' ').trim();
    next.description = next.description.replace(/\s+/g, ' ').trim();
    next.body = next.body.replace(/\r\n?/g, '\n').trim();
    next.suggests.agent = next.suggests.agent?.replace(/\s+/g, ' ').trim();
    next.suggests.model = next.suggests.model?.replace(/\s+/g, ' ').trim();
    next.suggests.effort = next.suggests.effort?.replace(/\s+/g, ' ').trim();
    const list = await this.read();
    // A lost reply can hide a successful create or rename. Reconcile before generating another slug.
    if (this.attempted !== undefined) {
      const written = userRole(list, this.attempted.slug);
      if (written !== null && sameRole(written, this.attempted)) {
        if (sameRole(written, next)) return written;
        this.original = written;
      }
    }
    const original = this.original;
    const current = original === null ? null : userRole(list, original.slug);
    const expected = overwrite ? this.latest : original;
    if (!sameRole(current, expected)) {
      this.latest = current;
      return null;
    }
    const taken = list.occupiedSlugs.concat(list.roles.map((r: EditableRole): string => r.slug))
      .filter((slug: string): boolean => slug !== current?.slug);
    const slug = current !== null && next.title === original?.title ? current.slug : roleSlug(next.title, taken);
    const params: SaveRoleParams = {
      slug, title: next.title, description: next.description, body: next.body, suggests: next.suggests,
      needs: current?.needs ?? next.needs,
    };
    if (current !== null) params.previousSlug = current.slug;
    this.attempted = params;
    return this.api.save(params);
  }

  async remove(): Promise<boolean> {
    if (this.original === null) throw new Error('No role to delete');
    const list = await this.read();
    this.latest = userRole(list, this.original.slug);
    if (!sameRole(this.latest, this.original)) return false;
    await this.api.remove(this.original.slug);
    return true;
  }
}

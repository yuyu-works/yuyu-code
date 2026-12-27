import type {
  EditableRole, EditableRoles, RoleNeeds, RoleOrigin, RoleSuggests, SaveRoleParams, YuyuRole,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { HostCallError } from './HostSessions';

interface RoleHost {
  requestHost(hostId: string, method: string, params: Object | null): Promise<Object | null>;
  hostConnectionGeneration(hostId: string): number;
}

interface RoleReply {
  roles?: EditableRole[];
  rolesDir?: string;
  occupiedSlugs?: string[];
  role?: EditableRole;
}

interface DeleteRoleParams {
  slug: string;
}

export function rolesUnsupported(error: Error): boolean {
  return error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found');
}

function names(values?: string[]): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values) || !values.every((v: string): boolean => typeof v === 'string')) {
    throw new Error('Invalid role names');
  }
  return values;
}

function summary(item: EditableRole): YuyuRole {
  const origin: RoleOrigin = item.origin;
  const ref = item.ref ?? item.slug;
  const suggests: RoleSuggests = item.suggests ?? {};
  if ((origin?.kind !== 'user' && origin?.kind !== 'plugin') || typeof ref !== 'string' || !ref ||
    typeof (item.title ?? ref) !== 'string' || typeof (item.description ?? '') !== 'string' ||
    typeof suggests !== 'object' || Array.isArray(suggests) ||
    [suggests.agent, suggests.model, suggests.effort].some((s?: string): boolean => s !== undefined && typeof s !== 'string')) {
    throw new Error('Invalid role');
  }
  return { ref, title: item.title ?? ref, description: item.description ?? '', suggests, origin };
}

function editableRole(item: EditableRole): EditableRole {
  const role = summary(item);
  if (typeof item.slug !== 'string' || !item.slug || typeof item.body !== 'string' ||
    (item.needs !== undefined && (typeof item.needs !== 'object' || item.needs === null || Array.isArray(item.needs)))) {
    throw new Error('Invalid editable role');
  }
  const needs: RoleNeeds = { skills: names(item.needs?.skills), mcp: names(item.needs?.mcp) };
  return {
    ref: role.ref, slug: item.slug, title: role.title, description: role.description, suggests: role.suggests,
    origin: role.origin, file: item.file, needs, body: item.body,
  };
}

export class RolesProtocol {
  private host: RoleHost;
  private hostId: string;

  constructor(host: RoleHost, hostId: string) {
    this.host = host;
    this.hostId = hostId;
  }

  generation(): number {
    return this.host.hostConnectionGeneration(this.hostId);
  }

  async list(): Promise<YuyuRole[]> {
    const reply = await this.host.requestHost(this.hostId, 'roles.list', null) as RoleReply | null;
    if (!reply || !Array.isArray(reply.roles)) throw new Error('Invalid roles list');
    return reply.roles.map(summary);
  }

  async editable(): Promise<EditableRoles> {
    const reply = await this.host.requestHost(this.hostId, 'roles.listEditable', null) as RoleReply | null;
    if (!reply || !Array.isArray(reply.roles) || typeof reply.rolesDir !== 'string') throw new Error('Invalid editable roles');
    return { roles: reply.roles.map(editableRole), rolesDir: reply.rolesDir, occupiedSlugs: names(reply.occupiedSlugs) };
  }

  async save(params: SaveRoleParams): Promise<EditableRole> {
    const reply = await this.host.requestHost(this.hostId, 'roles.save', params) as RoleReply | null;
    if (!reply?.role) throw new Error('Invalid saved role');
    return editableRole(reply.role);
  }

  async remove(slug: string): Promise<void> {
    const params: DeleteRoleParams = { slug };
    await this.host.requestHost(this.hostId, 'roles.delete', params);
  }
}

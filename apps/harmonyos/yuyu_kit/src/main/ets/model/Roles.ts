export interface RoleOrigin {
  kind: 'plugin' | 'user';
  id?: string;
  name?: string;
  title?: string;
}

export interface RoleSuggests {
  agent?: string;
  model?: string;
  effort?: string;
}

export interface RoleNeeds {
  skills: string[];
  mcp: string[];
}

export interface YuyuRole {
  ref: string;
  title: string;
  description: string;
  suggests: RoleSuggests;
  origin: RoleOrigin;
}

export interface EditableRole extends YuyuRole {
  slug: string;
  body: string;
  file?: string;
  needs: RoleNeeds;
}

export interface EditableRoles {
  roles: EditableRole[];
  rolesDir: string;
  occupiedSlugs: string[];
}

export interface RoleDraft {
  title: string;
  description: string;
  suggests: RoleSuggests;
  needs: RoleNeeds;
  body: string;
}

export interface SaveRoleParams extends RoleDraft {
  slug: string;
  previousSlug?: string;
}

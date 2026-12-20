// Git branch list, worktree creation request, and branch name validator/template formatter,
// ported 1:1 from Kettu for iOS ProjectTypes.swift (BranchList, NewWorktree, BranchName).
// Pure ArkTS-strict TypeScript with zero Node/DOM globals.

import { DEFAULT_WORKTREE_BRANCH_TEMPLATE } from './DomainModels';

export interface BranchInfo {
  name: string;
  oid?: string;
  committedAt?: number;
  current: boolean;
  worktree?: string;
}

export interface RemoteBranchInfo {
  name: string;
  oid: string;
  committedAt?: number;
}

export interface BranchRemote {
  name: string;
  url: string;
}

export interface BranchList {
  branches: BranchInfo[];
  remoteBranches: RemoteBranchInfo[];
  remotes: BranchRemote[];
}

export interface NewWorktree {
  base: string;
  branch?: string;
}

export interface BranchTemplateFrame {
  before: string;
  after: string;
}

export const BRANCH_NAME_MAX_LENGTH: number = 100;

const SPECIAL_BRANCH_CHARS: string = '~^:?*[\\';

/** Returns a problem description if Git would refuse `name` as a branch name, or undefined if valid. */
export function branchNameProblem(name: string): string | undefined {
  if (name.length === 0) return 'it is empty';
  if (name.length > BRANCH_NAME_MAX_LENGTH) return `it is longer than ${BRANCH_NAME_MAX_LENGTH} characters`;
  if (name.startsWith('-')) return 'it starts with "-"';
  if (name === '@' || name === 'HEAD') return 'it is reserved';
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || SPECIAL_BRANCH_CHARS.includes(name.charAt(i))) {
      return 'it has a space, a control or a special character';
    }
  }
  if (name.includes('..')) return 'it has ".."';
  if (name.includes('@{')) return 'it has "@{"';
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) {
    return 'it has an empty path component';
  }
  if (name.endsWith('.')) return 'it ends with "."';
  const components = name.split('/');
  for (let i = 0; i < components.length; i++) {
    const comp = components[i];
    if (comp.startsWith('.')) return 'a path component starts with "."';
    if (comp.endsWith('.lock')) return 'a path component ends with ".lock"';
  }
  return undefined;
}

export function isValidBranchName(name: string): boolean {
  return branchNameProblem(name) === undefined;
}

function fillBranchTemplate(template: string, slug: string): string {
  let filled = template.trim().length === 0 ? DEFAULT_WORKTREE_BRANCH_TEMPLATE : template;
  const issuePatterns: string[] = ['{issue}-', '-{issue}', '{issue}'];
  for (let i = 0; i < issuePatterns.length; i++) {
    filled = filled.split(issuePatterns[i]).join('');
  }
  return filled.split('{slug}').join(slug).split('{type}').join('feat');
}

export function branchTemplateFrame(template: string): BranchTemplateFrame {
  const marker = '\u0000';
  const filled = fillBranchTemplate(template, marker);
  const idx = filled.indexOf(marker);
  if (idx < 0) return { before: '', after: '' };
  return {
    before: filled.substring(0, idx),
    after: filled.substring(idx + 1).split(marker).join(''),
  };
}

export function formatNamedBranch(slug: string | undefined, template: string): string | undefined {
  if (slug === undefined || slug.length === 0) return undefined;
  const frame = branchTemplateFrame(template);
  return frame.before + slug + frame.after;
}

export function shortGitOid(oid: string): string {
  return oid.substring(0, 7);
}

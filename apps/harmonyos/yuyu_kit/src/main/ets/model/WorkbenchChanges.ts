/**
 * What the workbench's Changes tile says: how many files have changed, `changed` with its `{count}`, and the pull
 * request. Without a count, `files` undefined, it is not known yet and nothing is said about it.
 */
export function changesTileText(
  files: number | undefined,
  pullRequest: number | undefined,
  changed: string,
  none: string,
): string {
  const count = files !== undefined && files > 0 ? changed.replace('{count}', `${files}`) : '';
  if (pullRequest !== undefined) return count.length > 0 ? `${count} · #${pullRequest}` : `PR #${pullRequest}`;
  if (count.length > 0) return count;
  return files === undefined ? '' : none;
}

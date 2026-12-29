/** Local tracking branches of remotes that still have a fetch URL. No network access. */
export async function remoteBranches(
  ask: (...args: string[]) => Promise<string>,
  contains?: string,
): Promise<string[]> {
  const names = (await ask('remote')).split(/\r?\n/).filter(Boolean)
  if (!names.length) return []
  const keys = new Set((await ask('config', '--name-only', '--list', '-z')).split('\0'))
  const remotes = names
    .filter((name) => keys.has(`remote.${name}.url`))
    .map((name) => `refs/remotes/${name}/`)
  if (!remotes.length) return []
  const refs = await ask(
    'for-each-ref',
    '--format=%(refname)%00%(symref)',
    ...(contains ? [`--contains=${contains}`] : []),
    'refs/remotes/',
  )
  return refs.split(/\r?\n/).flatMap((line) => {
    const [ref, target] = line.split('\0')
    if (!ref || target || ref.endsWith('/HEAD')) return []
    return remotes.some((prefix) => ref.startsWith(prefix)) ? [ref] : []
  })
}

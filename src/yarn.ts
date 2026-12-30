// yarn.lock (classic v1 and Berry) -> the production dependencies of a package: those reachable from package.json's
// "dependencies" (and "optionalDependencies") through the lockfile's dependency lists. yarn lockfiles do not mark
// development dependencies, so the closure is computed.

interface Entry { name: string, version: string, local: boolean, deps: Array<[string, string, boolean]> }

// Classic quotes each descriptor ("a@^1", "a@^2":), Berry the whole header ("a@npm:^1, a@npm:^2":): quotes are
// stripped from each part after splitting.
const unquote = (s: string): string => s.trim().replace(/^"/, '').replace(/"$/, '')

// "@scope/name@npm:^1.0.0" or "name@^1.0.0" -> [name, range] (Berry's "npm:" protocol dropped).
function descriptor (d: string): [string, string] | null {
  const s = unquote(d)
  const at = s.indexOf('@', s.startsWith('@') ? 1 : 0)
  if (at <= 0) return null
  return [s.slice(0, at), s.slice(at + 1).replace(/^npm:/, '')]
}

// An npm alias's range after "npm:" is dropped: "lodash@^4.17.0" -> "lodash" (a git URL such as
// "git+ssh://git@github.com/..." is not a package name).
const aliasTarget = (range: string): string | null => /^((?:@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*)@/i.exec(range)?.[1] ?? null

/** The entries of a yarn.lock, keyed by each descriptor ("name@range") they resolve. */
export function parseYarnLock (text: string): Map<string, Entry> {
  const out = new Map<string, Entry>()
  const blocks = text.split(/\r?\n(?=\S)/)
  for (const block of blocks) {
    const lines = block.split(/\r?\n/)
    const head = lines[0] ?? ''
    if (!head.endsWith(':') || head.startsWith('#') || head.startsWith('__metadata')) continue
    const descriptors = head.slice(0, -1).split(',').map(descriptor).filter((d): d is [string, string] => d !== null)
    if (descriptors.length === 0) continue
    let version = ''
    let resolved: string | null = null
    const deps: Array<[string, string, boolean]> = []
    let inDeps: false | 'dependencies' | 'optionalDependencies' = false
    for (const line of lines.slice(1)) {
      const vm = /^ {2}version:? "?([^"\s]+)"?\s*$/.exec(line)
      if (vm !== null) { version = vm[1] as string; inDeps = false; continue }
      // Berry: resolution: "lodash@npm:4.17.21" names the real package (an alias's descriptor names the alias).
      const rm = /^ {2}resolution: "?((?:@[^@/"]+\/)?[^@"]+)@/.exec(line)
      if (rm !== null) { resolved = rm[1] as string; continue }
      const bm = /^ {2}(dependencies|optionalDependencies):\s*$/.exec(line)
      if (bm !== null) { inDeps = bm[1] as 'dependencies' | 'optionalDependencies'; continue }
      if (/^ {2}\S/.test(line)) { inDeps = false; continue }
      const dm = inDeps !== false ? /^ {4}("?[^"\s:]+"?):?\s+"?([^"]+)"?\s*$/.exec(line) : null
      if (dm !== null) deps.push([unquote(dm[1] as string), (dm[2] as string).replace(/^npm:/, ''), inDeps === 'optionalDependencies'])
    }
    if (version === '') continue
    // Berry workspaces ("name@workspace:path", version 0.0.0-use.local): the repository's own code, followed.
    const local = version === '0.0.0-use.local' || descriptors.some(([, r]) => r.startsWith('workspace:'))
    // Classic aliases: "alias@npm:lodash@4.17.21" (the range, "npm:" dropped, names the real package).
    const entry = { name: resolved ?? aliasTarget(descriptors[0]?.[1] ?? '') ?? (descriptors[0]?.[0] as string), version, local, deps }
    for (const [n, r] of descriptors) out.set(`${n}@${r}`, entry)
  }
  return out
}

/**
 * The production dependencies (name, version) of package.json `pkg` according to yarn.lock `lock`. A dependency
 * that the lockfile does not resolve (other than an optional one) is added to `unresolved`, if given.
 */
export function yarnProductionDependencies (lockText: string, packageJson: string, unresolved?: string[]): Array<{ name: string, version: string }> | null {
  let pkg: { dependencies?: Record<string, string>, optionalDependencies?: Record<string, string>, peerDependencies?: Record<string, string> }
  try { pkg = JSON.parse(packageJson) } catch { return null }
  if (typeof pkg !== 'object' || pkg === null) return null
  const lock = parseYarnLock(lockText)
  if (lock.size === 0) return null
  const localByName = new Map<string, Entry>()
  for (const e of lock.values()) if (e.local) localByName.set(e.name, e)
  const seen = new Map<string, { name: string, version: string }>()
  const visited = new Set<Entry>()
  const stack: Array<[string, string, boolean]> = [
    ...Object.entries(pkg.peerDependencies ?? {}).map(([n, r]): [string, string, boolean] => [n, r, true]),
    ...Object.entries(pkg.optionalDependencies ?? {}).map(([n, r]): [string, string, boolean] => [n, r, true]),
    ...Object.entries(pkg.dependencies ?? {}).map(([n, r]): [string, string, boolean] => [n, r, false])
  ]
  while (stack.length > 0) {
    const [name, range, optional] = stack.pop() as [string, string, boolean]
    if (typeof range !== 'string') continue
    const r = range.replace(/^npm:/, '')
    const entry = lock.get(`${name}@${r}`) ?? (r.startsWith('workspace:') ? localByName.get(name) : undefined)
    if (entry === undefined) { if (!optional) unresolved?.push(`${name}@${range}`); continue }
    if (visited.has(entry)) continue
    visited.add(entry)
    if (!entry.local) seen.set(`${entry.name}@${entry.version}`, { name: entry.name, version: entry.version })
    stack.push(...entry.deps)
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}

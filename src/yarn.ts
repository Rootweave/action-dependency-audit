// yarn.lock (classic v1 and Berry) -> the production dependencies of a package: those reachable from package.json's
// "dependencies" (and "optionalDependencies") through the lockfile's dependency lists. yarn lockfiles do not mark
// development dependencies, so the closure is computed.

interface Entry { name: string, version: string, deps: Array<[string, string]> }

const unquote = (s: string): string => s.trim().replace(/^"(.*)"$/, '$1')

// "@scope/name@npm:^1.0.0" or "name@^1.0.0" -> [name, range] (Berry's "npm:" protocol dropped).
function descriptor (d: string): [string, string] | null {
  const s = unquote(d)
  const at = s.indexOf('@', s.startsWith('@') ? 1 : 0)
  if (at <= 0) return null
  return [s.slice(0, at), s.slice(at + 1).replace(/^npm:/, '')]
}

/** The entries of a yarn.lock, keyed by each descriptor ("name@range") they resolve. */
export function parseYarnLock (text: string): Map<string, Entry> {
  const out = new Map<string, Entry>()
  const blocks = text.split(/\r?\n(?=\S)/)
  for (const block of blocks) {
    const lines = block.split(/\r?\n/)
    const head = lines[0] ?? ''
    if (!head.endsWith(':') || head.startsWith('#') || head.startsWith('__metadata')) continue
    const descriptors = head.slice(0, -1).split(/,\s*/).map(descriptor).filter((d): d is [string, string] => d !== null)
    if (descriptors.length === 0) continue
    let version = ''
    let resolved: string | null = null
    const deps: Array<[string, string]> = []
    let inDeps = false
    for (const line of lines.slice(1)) {
      const vm = /^ {2}version:? "?([^"\s]+)"?\s*$/.exec(line)
      if (vm !== null) { version = vm[1] as string; inDeps = false; continue }
      // Berry: resolution: "lodash@npm:4.17.21" names the real package (an alias's descriptor names the alias).
      const rm = /^ {2}resolution: "?((?:@[^@/"]+\/)?[^@"]+)@/.exec(line)
      if (rm !== null) { resolved = rm[1] as string; continue }
      if (/^ {2}(dependencies|optionalDependencies):\s*$/.test(line)) { inDeps = true; continue }
      if (/^ {2}\S/.test(line)) { inDeps = false; continue }
      const dm = inDeps ? /^ {4}("?[^"\s:]+"?):?\s+"?([^"]+)"?\s*$/.exec(line) : null
      if (dm !== null) deps.push([unquote(dm[1] as string), (dm[2] as string).replace(/^npm:/, '')])
    }
    if (version === '' || version === '0.0.0-use.local') continue
    // Classic aliases: "alias@npm:lodash@4.17.21" as the descriptor's range.
    const aliasOf = /^npm:((?:@[^@/]+\/)?[^@]+)@/.exec(descriptors[0]?.[1] ?? '')
    const entry = { name: resolved ?? aliasOf?.[1] ?? (descriptors[0]?.[0] as string), version, deps }
    for (const [n, r] of descriptors) out.set(`${n}@${r}`, entry)
  }
  return out
}

/** The production dependencies (name, version) of package.json `pkg` according to yarn.lock `lock`. */
export function yarnProductionDependencies (lockText: string, packageJson: string): Array<{ name: string, version: string }> | null {
  let pkg: { dependencies?: Record<string, string>, optionalDependencies?: Record<string, string> }
  try { pkg = JSON.parse(packageJson) } catch { return null }
  const lock = parseYarnLock(lockText)
  if (lock.size === 0) return null
  const seen = new Map<string, { name: string, version: string }>()
  const stack: Array<[string, string]> = Object.entries({ ...(pkg.optionalDependencies ?? {}), ...(pkg.dependencies ?? {}) })
  while (stack.length > 0) {
    const [name, range] = stack.pop() as [string, string]
    const entry = lock.get(`${name}@${range.replace(/^npm:/, '')}`)
    if (entry === undefined) continue
    const key = `${entry.name}@${entry.version}`
    if (seen.has(key)) continue
    seen.set(key, { name: entry.name, version: entry.version })
    stack.push(...entry.deps)
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}

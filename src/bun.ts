// bun.lock (Bun's text lockfile, JSON with trailing commas) -> the production dependencies of the root workspace: its
// dependencies and optionalDependencies, then the closure through `packages`, whose entries are
// ["name@version", registry, { dependencies, optionalDependencies, peerDependencies }, integrity]. A package that
// another one needs in a different version is keyed "parent/name" (looked up before "name").

// Trailing commas before } or ] (outside strings) removed, so that JSON.parse reads it.
function relaxed (text: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (inString) {
      out += c
      if (c === '\\') { out += text[i + 1] ?? ''; i++ } else if (c === '"') inString = false
      continue
    }
    if (c === '"') { inString = true; out += c; continue }
    if (c === ',') {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j] as string)) j++
      if (text[j] === '}' || text[j] === ']') continue
    }
    out += c
  }
  return out
}

// "a/@scope/b/c" -> ["a", "@scope/b", "c"]
function segments (key: string): string[] {
  const out: string[] = []
  const parts = key === '' ? [] : key.split('/')
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as string
    if (p.startsWith('@') && i + 1 < parts.length) { out.push(`${p}/${parts[i + 1] as string}`); i++ } else out.push(p)
  }
  return out
}

/**
 * The production dependencies of workspace `workspace` ("" for the root; null if the lockfile has no such workspace).
 * Workspace packages ("name@workspace:path") are followed into that workspace. Dependencies that the lockfile does not
 * resolve (other than optional ones) are added to `unresolved`, if given.
 */
export function bunProductionDependencies (text: string, workspace = '', unresolved?: string[]): Array<{ name: string, version: string }> | null {
  type Deps = Record<string, string>
  let lock: { workspaces?: Record<string, { name?: unknown, dependencies?: Deps, optionalDependencies?: Deps, peerDependencies?: Deps }>, packages?: Record<string, unknown> }
  try { lock = JSON.parse(relaxed(text)) } catch { return null }
  const workspaces = lock?.workspaces
  const packages = lock?.packages
  if (typeof workspaces !== 'object' || workspaces === null || typeof packages !== 'object' || packages === null) return null
  if (typeof workspaces[workspace] !== 'object' || workspaces[workspace] === null) return null
  const out = new Map<string, { name: string, version: string }>()
  const seen = new Set<string>()
  const followed = new Set<string>()
  // [dependency name, key of the package that needs it ('' for a workspace), optional]
  const stack: Array<[string, string, boolean]> = []
  const pushWorkspace = (path: string): void => {
    if (followed.has(path)) return
    followed.add(path)
    const ws = workspaces[path]
    if (typeof ws !== 'object' || ws === null) { unresolved?.push(`workspace:${path}`); return }
    for (const [field, optional] of [['peerDependencies', true], ['optionalDependencies', true], ['dependencies', false]] as const) {
      const deps = ws[field]
      // A workspace's own versions of a package are keyed "<workspace name>/<package>" (looked up first).
      const scope = path !== '' && typeof ws.name === 'string' ? ws.name : ''
      if (typeof deps === 'object' && deps !== null) for (const d of Object.keys(deps)) stack.push([d, scope, optional])
    }
  }
  pushWorkspace(workspace)
  while (stack.length > 0) {
    const [name, parent, optional] = stack.pop() as [string, string, boolean]
    // Like Node's resolution: "a/b/name", then "a/name", then "name" (keys are package names joined by "/").
    let key: string | null = null
    const segs = segments(parent)
    for (let n = segs.length; n >= 0 && key === null; n--) {
      const candidate = [...segs.slice(0, n), name].join('/')
      if (candidate in packages) key = candidate
    }
    if (key === null) { if (!optional) unresolved?.push(parent === '' ? name : `${parent} > ${name}`); continue }
    if (seen.has(key)) continue
    seen.add(key)
    const entry = packages[key]
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') { unresolved?.push(key); continue }
    const at = entry[0].lastIndexOf('@')
    if (at <= 0) { unresolved?.push(key); continue }
    const [pkgName, version] = [entry[0].slice(0, at), entry[0].slice(at + 1)]
    if (version.startsWith('workspace:')) { pushWorkspace(version.slice('workspace:'.length)); continue }
    // file:, link:, git and tarball entries: not registry versions.
    if (/^\d/.test(version)) out.set(`${pkgName}@${version}`, { name: pkgName, version })
    const meta = entry.find((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x))
    for (const [field, opt] of [['dependencies', false], ['optionalDependencies', true], ['peerDependencies', true]] as const) {
      const deps = meta?.[field]
      if (typeof deps === 'object' && deps !== null) for (const d of Object.keys(deps)) stack.push([d, key, opt])
    }
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}

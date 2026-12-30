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

export function bunProductionDependencies (text: string, workspace = ''): Array<{ name: string, version: string }> | null {
  let lock: { workspaces?: Record<string, { dependencies?: Record<string, string>, optionalDependencies?: Record<string, string> }>, packages?: Record<string, unknown> }
  try { lock = JSON.parse(relaxed(text)) } catch { return null }
  const ws = lock?.workspaces?.[workspace] ?? lock?.workspaces?.['']
  const packages = lock?.packages
  if (ws === undefined || typeof packages !== 'object' || packages === null) return null
  const out = new Map<string, { name: string, version: string }>()
  const seen = new Set<string>()
  const stack: Array<[string, string]> = Object.keys({ ...(ws.optionalDependencies ?? {}), ...(ws.dependencies ?? {}) }).map((n) => [n, ''])
  while (stack.length > 0) {
    const [name, parent] = stack.pop() as [string, string]
    const key = parent !== '' && `${parent}/${name}` in packages ? `${parent}/${name}` : name
    if (seen.has(key)) continue
    seen.add(key)
    const entry = packages[key]
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue
    const at = entry[0].lastIndexOf('@')
    if (at <= 0) continue
    const [pkgName, version] = [entry[0].slice(0, at), entry[0].slice(at + 1)]
    // Workspace and file/link entries ("name@workspace:..."): the repository's own code.
    if (/^\d/.test(version)) out.set(`${pkgName}@${version}`, { name: pkgName, version })
    const meta = entry.find((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x))
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      const deps = meta?.[field]
      if (typeof deps === 'object' && deps !== null) for (const d of Object.keys(deps)) stack.push([d, key])
    }
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}

// pnpm-lock.yaml -> production dependencies. lockfileVersion 9: the root importer's dependencies and
// optionalDependencies, then the closure through `snapshots`; lockfileVersion 6/7: `packages` entries not marked
// `dev: true`. The file is read by indentation (no YAML parser): the sections used are regular.

const unq = (s: string): string => s.trim().replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1')
// "1.2.3(react@18.0.0)" -> "1.2.3"
const plain = (v: string): string => v.replace(/\(.*$/, '')

export function pnpmProductionDependencies (text: string, importer = '.'): Array<{ name: string, version: string }> | null {
  const lines = text.split(/\r?\n/)
  const versionLine = /^lockfileVersion:\s*'?([\d.]+)'?/m.exec(text)
  if (versionLine === null) return null
  const major = Number((versionLine[1] as string).split('.')[0])
  const out = new Map<string, { name: string, version: string }>()
  const add = (name: string, version: string): void => { out.set(`${name}@${version}`, { name, version }) }
  if (major < 9) {
    // packages: '/name@1.2.3:' or '/name/1.2.3:' with 'dev: true' for development packages.
    let section = ''
    let current: { name: string, version: string } | null = null
    let dev = false
    const flush = (): void => { if (current !== null && !dev) add(current.name, current.version); current = null; dev = false }
    for (const line of lines) {
      if (/^\S/.test(line)) { flush(); section = line.replace(/:.*/, ''); continue }
      if (section !== 'packages') continue
      const key = /^ {2}'?\/((?:@[^/]+\/)?[^/@]+)[@/]([^:(/']+)[^:]*'?:\s*$/.exec(line)
      // v5 writes peers after "_" (/react-dom/18.0.0_react@18.0.0).
      if (key !== null) { flush(); current = { name: key[1] as string, version: (key[2] as string).replace(/_.*$/, '') }; continue }
      if (/^ {4}dev:\s*true/.test(line)) dev = true
    }
    flush()
    return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  // v9: importers -> root deps; snapshots -> dependency graph.
  const roots: Array<[string, string]> = []
  const graph = new Map<string, Array<[string, string]>>()
  let section = ''
  let inImporter = false
  let depBlock = false
  let pendingName: string | null = null
  let snapKey: string | null = null
  let inSnapDeps = false
  for (const line of lines) {
    if (/^\S/.test(line)) { section = line.replace(/:.*/, ''); inImporter = false; snapKey = null; continue }
    if (section === 'importers') {
      const imp = /^ {2}(\S.*):\s*$/.exec(line)
      if (imp !== null) { inImporter = unq(imp[1] as string) === importer; depBlock = false; continue }
      if (!inImporter) continue
      const blk = /^ {4}(\w+):\s*$/.exec(line)
      if (blk !== null) { depBlock = blk[1] === 'dependencies' || blk[1] === 'optionalDependencies'; continue }
      if (!depBlock) continue
      const name = /^ {6}(\S.*):\s*$/.exec(line)
      if (name !== null) { pendingName = unq(name[1] as string); continue }
      const ver = /^ {8}version:\s*(\S+)/.exec(line)
      if (ver !== null && pendingName !== null) { roots.push([pendingName, unq(ver[1] as string)]); pendingName = null }
    } else if (section === 'snapshots') {
      const key = /^ {2}(\S.*):\s*$/.exec(line)
      if (key !== null) { snapKey = unq(key[1] as string); graph.set(snapKey, []); inSnapDeps = false; continue }
      if (snapKey === null) continue
      const blk = /^ {4}(\w+):\s*$/.exec(line)
      if (blk !== null) { inSnapDeps = blk[1] === 'dependencies' || blk[1] === 'optionalDependencies'; continue }
      const dep = inSnapDeps ? /^ {6}(\S+?):\s*(\S+)\s*$/.exec(line) : null
      if (dep !== null) graph.get(snapKey)?.push([unq(dep[1] as string), unq(dep[2] as string)])
    }
  }
  if (roots.length === 0 && graph.size === 0) return null
  const seen = new Set<string>()
  const stack = [...roots]
  while (stack.length > 0) {
    const [name, version] = stack.pop() as [string, string]
    if (version.startsWith('link:') || version.startsWith('file:')) continue
    // An alias: "foo: lodash@4.17.15" is lodash 4.17.15 (its snapshot is keyed by the real name).
    const alias = /^((?:@[^@/]+\/)?[^@]+)@(\d.*)$/.exec(version)
    const [realName, realVersion] = alias !== null ? [alias[1] as string, alias[2] as string] : [name, version]
    const key = `${realName}@${realVersion}`
    if (seen.has(key)) continue
    seen.add(key)
    add(realName, plain(realVersion))
    stack.push(...(graph.get(key) ?? []))
  }
  return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1))
}
